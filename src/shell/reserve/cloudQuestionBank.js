import { hasPracticeMix, THIRD_GOAL } from "./orderMix.js";
// App side of the cloud question bank (functions/questionBank.js). The app
// sends each upcoming or newly uploaded lecture's snapshot (text, atoms,
// objectives) to the enqueueQuestionBank callable; the Cloud Function builds
// the lecture's full reviewed bank and saves it into the same question store
// the app reads. Nothing here waits on AI, and nothing needs the Mac bridge.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { app, db } from "../../firebase.js";
import { fetchLectureContent } from "../../firebaseData.js";
import { decodeDocId } from "../../idCodec.js";
import * as objectivePartsStore from "../../stores/objectiveParts.js";
import * as learnerEvidenceStore from "../../stores/learnerEvidence.js";
import { statsForLecture } from "../../stores/lectureQuestionStats.js";
import { withPartTargets } from "../../engine/objectiveParts.js";
import { objectivesWithPracticeEvidence } from "../../engine/objectivePractice.js";
import { selectBlockObjectives, selectLectureObjectives } from "../logic/objectives.js";
import { hasLectureContent } from "../logic/lectureIngest.js";
import { isUnconfirmed } from "../../lectureProvenance.js";
import * as generatedQuestions from "../../stores/generatedQuestions.js";
import { readReservePriority } from "./reservePriority.js";
import { RESERVE_FIRST, advancedReserve, reserveLectures } from "./questionReserve.js";

const TICK_MS = 2 * 60_000;
const FIRST_TICK_MS = 15_000;
const PER_TICK = 2;
// Resend a lecture's snapshot when it is this old, so new objectives or edits reach the bank.
const REFRESH_INPUT_MS = 3 * 24 * 60 * 60_000;
const UNAVAILABLE_PAUSE_MS = 60 * 60_000;
const NOT_READY_PAUSE_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** New unconfirmed lectures started per day: a whole term is ready in about two weeks. */
export const UNCONFIRMED_PER_DAY = 5;

// ── Job status store: users/<uid>/questionBankJobs, live ───────────────────
let jobs = new Map();
let jobsLoaded = false; // until the first snapshot, "no job" may only mean "not known yet"
let watchedUser = null;
let unsubscribe = null;
const listeners = new Set();
const emit = () => listeners.forEach((listener) => listener());

function watch(userId) {
  if (watchedUser === userId) return;
  unsubscribe?.();
  watchedUser = userId;
  jobs = new Map();
  jobsLoaded = false;
  unsubscribe = null;
  if (!userId || !db) return;
  try {
    unsubscribe = onSnapshot(collection(db, "users", userId, "questionBankJobs"), (snap) => {
      const next = new Map();
      snap.forEach((doc) => { const data = doc.data() || {}; next.set(data.lectureId || decodeDocId(doc.id), data); });
      jobs = next;
      jobsLoaded = true;
      emit();
    }, (error) => console.warn("cloud question bank status:", error?.message || error));
  } catch (error) {
    console.warn("cloud question bank status:", error?.message || error);
  }
}

export function readQuestionBankJob(userId, lectureId) {
  watch(userId);
  return jobs.get(lectureId) || null;
}
export const subscribeQuestionBankJobs = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
export function useQuestionBankJob(userId, lectureId) {
  return useSyncExternalStore(subscribeQuestionBankJobs, () => readQuestionBankJob(userId, lectureId));
}
/** Test seam. */
export function __setQuestionBankJobsForTests(userId, entries) {
  unsubscribe?.(); unsubscribe = null;
  watchedUser = userId; jobs = new Map(entries); jobsLoaded = true; emit();
}

/** A queued or running cloud job: the in-app builder leaves that lecture alone. */
export function cloudBankActive(job) {
  return job?.status === "codex-pending" || job?.status === "pending" || job?.status === "queued" || job?.status === "running";
}

/** Whether this lecture's snapshot should be (re)sent to the cloud. */
export function needsCloudEnqueue(job, now = Date.now(), advancedReady = null, integrationReady = null) {
  if (!job) return true;
  if (cloudBankActive(job)) return false;
  if (advancedReady != null && job.status === "ready" && advancedReady < Math.min(RESERVE_FIRST, job.target))
    return now - (Number(job.finishedAtMs || job.inputUpdatedAtMs) || 0) > NOT_READY_PAUSE_MS;
  // Legacy banks can be full and still have no integration questions.
  // Try at most once per day rather than consuming capacity on every visit.
  if (advancedReady >= 5 && integrationReady != null && !hasPracticeMix(advancedReady-integrationReady,integrationReady) ||
      (advancedReady == null && job.secondOrder != null && job.thirdOrder != null &&
       !hasPracticeMix(job.secondOrder, job.thirdOrder) && job.ready >= job.target))
    return now - (Number(job.finishedAtMs || job.inputUpdatedAtMs) || 0) > DAY_MS;
  if (Number(job.ready) >= Number(job.target) && Number(job.target) > 0) return false;
  return now - (Number(job.inputUpdatedAtMs) || 0) > REFRESH_INPUT_MS;
}

/**
 * The next earlier-term lecture to build while nothing more urgent is waiting,
 * or null. A whole term of decks arrives at once, so these go one at a time, in
 * course order, a few a day: never while any bank is building, and not again
 * today once the spending cap was reached.
 */
export function nextUnconfirmedLecture(lectures = [], { blockId, jobs: known, now = Date.now(), skip = () => false }) {
  const all = [...known.values()];
  if (all.some(cloudBankActive)) return null;
  if (all.some((job) => job.status === "capped" && now - (Number(job.finishedAtMs) || 0) < DAY_MS)) return null;
  const mine = lectures.filter((l) => l?.id && l.blockId === blockId && isUnconfirmed(l) && hasLectureContent(l));
  const startedToday = mine.filter((l) => now - (Number(known.get(l.id)?.inputUpdatedAtMs) || 0) < DAY_MS).length;
  if (startedToday >= UNCONFIRMED_PER_DAY) return null;
  const isLec = (l) => (l.lectureType || "LEC") === "LEC";
  return mine
    .filter((l) => needsCloudEnqueue(known.get(l.id), now) && !skip(l))
    // Lectures with nothing yet come before ones being topped up.
    .sort((a, b) => known.has(a.id) - known.has(b.id)
      || (a.lectureNumber ?? Infinity) - (b.lectureNumber ?? Infinity) || 0
      || isLec(b) - isLec(a))[0] || null;
}

/** Short text for a lecture: "Bank: 54/60 ready · building in the cloud". */
export function bankStatusLabel(job, ready) {
  if (!job?.target) return null;
  const count = `Bank: ${Math.min(ready, job.target)}/${job.target} ready`;
  if (job.secondOrder != null && job.thirdOrder != null && ready >= RESERVE_FIRST && !hasPracticeMix(job.secondOrder,job.thirdOrder))
    return count + (job.thirdOrder < THIRD_GOAL ? " · needs third-order practice" : " · needs second-order practice") + " · " + job.thirdOrder + "/" + THIRD_GOAL + " third-order";
  if (job.status === "codex-pending") return count + " · queued for Codex on Mac";
  if (job.status === "pending") return `${count} · waiting for a cloud worker`;
  if (cloudBankActive(job)) return `${count} · building in the cloud`;
  if (job.status === "capped") return `${count} · paused for today's spending cap, resumes tomorrow`;
  if (ready < job.target && (job.status === "short" || job.status === "failed")) return `${count} · topping up overnight`;
  return count;
}

/** The snapshot the Cloud Function needs; school examples and evidence it reads itself. */
export async function buildCloudBankInput({ userId, blockId, lecture, objectives, evidence }) {
  // Keep the writer and audit engine off the initial study dashboard.
  const [{ resolveDefaultDifficulty }, { loadLecture }] = await Promise.all([
    import("../features/objectives/quizLaunch.js"),
    import("../features/lectures/lectureStudy.js"),
  ]);
  const loaded = await loadLecture(lecture, { fetchContent: fetchLectureContent, userId });
  if (!loaded?.text) return null;
  const lectureObjectives = objectivesWithPracticeEvidence(withPartTargets(
    selectLectureObjectives(selectBlockObjectives(objectives, blockId), lecture, evidence),
    objectivePartsStore.read(userId, lecture.id), evidence?.learningJournal || [],
  ), evidence);
  if (!lectureObjectives.length) return null;
  return {
    lectureId: lecture.id, blockId,
    lectureTitle: lecture.lectureTitle || lecture.title || lecture.fileName || "Lecture",
    lectureText: loaded.text, atoms: loaded.atoms || [], objectives: lectureObjectives,
    difficulty: resolveDefaultDifficulty(statsForLecture(userId, lecture.id)?.accuracy),
  };
}

let callable = null;
export async function enqueueQuestionBank(input, force = false) {
  callable ||= httpsCallable(getFunctions(app), "enqueueQuestionBank");
  const result = await callable({ input, force });
  return result?.data;
}

/**
 * Mount once in the shell. Sends recently uploaded and upcoming lectures to the
 * cloud bank, a couple at a time, whenever their bank has no fresh snapshot.
 * With none of those waiting, it works slowly through unconfirmed lectures.
 */
export function useCloudQuestionBank({ userId, blockId, lectures, objectives, enabled = true, deps = {} }) {
  const inputs = useRef({});
  inputs.current = { userId, blockId, lectures, objectives };
  const sent = useRef(new Map());
  useEffect(() => {
    if (!enabled || !userId || !blockId) return undefined;
    watch(userId);
    const enqueue = deps.enqueue || enqueueQuestionBank;
    const build = deps.buildInput || buildCloudBankInput;
    let alive = true, running = false, pausedUntil = 0;
    const tick = async () => {
      const { userId: uid, blockId: bid, lectures: all, objectives: objs } = inputs.current;
      if (!alive || running || !uid || !objs || Date.now() < pausedUntil) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const now = Date.now();
      const recentlySent = (lecture) => now - (sent.current.get(lecture.id) || 0) <= NOT_READY_PAUSE_MS;
      const pool = generatedQuestions.isHydrated(uid) && !generatedQuestions.readError(uid) ? generatedQuestions.read(uid) : null;

      const blockObjectives = selectBlockObjectives(objs, bid);
      const due = reserveLectures(all || [], { blockId: bid, now, includeOlder: true, priorityIds: readReservePriority(bid) })
        .filter((lecture) => !recentlySent(lecture))
        .filter(lecture => {
          const job = readQuestionBankJob(uid, lecture.id);
          if (!pool || job?.status !== "ready") return needsCloudEnqueue(job, now);
          const targets = selectLectureObjectives(blockObjectives, lecture);
          if (!targets.length) return false;
          const stock = advancedReserve(pool[lecture.id]?.questions || [], targets);
          return needsCloudEnqueue(job, now, stock.length, stock.filter(q => q.orderLevel === "third-order").length);
        })
        .slice(0, PER_TICK);
      if (!due.length && jobsLoaded) {
        const slow = nextUnconfirmedLecture(all || [], { blockId: bid, jobs, now, skip: recentlySent });
        if (slow) due.push(slow);
      }
      if (!due.length) return;
      running = true;
      try {
        for (const lecture of due) {
          sent.current.set(lecture.id, now);
          const input = await build({ userId: uid, blockId: bid, lecture, objectives: objs, evidence: learnerEvidenceStore.read(uid) });
          // Its text or objectives may still be on their way: look again in an hour.
          if (!input) { sent.current.set(lecture.id, now); continue; }
          if (!alive) return;
          await enqueue(input, readQuestionBankJob(uid, lecture.id)?.status === "ready");
        }
      } catch (error) {
        // Not deployed yet, offline, or not allowlisted: try again later, quietly.
        pausedUntil = Date.now() + UNAVAILABLE_PAUSE_MS;
        console.warn("Cloud question bank:", error?.message || error);
      } finally {
        running = false;
      }
    };
    const first = setTimeout(tick, FIRST_TICK_MS);
    const timer = setInterval(tick, TICK_MS);
    return () => { alive = false; clearTimeout(first); clearInterval(timer); };
  }, [enabled, userId, blockId]); // eslint-disable-line react-hooks/exhaustive-deps
}
