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
import { resolveDefaultDifficulty } from "../features/objectives/quizLaunch.js";
import { loadLecture } from "../features/lectures/lectureStudy.js";
import { reserveLectures } from "./questionReserve.js";

const TICK_MS = 2 * 60_000;
const FIRST_TICK_MS = 15_000;
const PER_TICK = 2;
// Resend a lecture's snapshot when it is this old, so new objectives or edits reach the bank.
const REFRESH_INPUT_MS = 3 * 24 * 60 * 60_000;
const UNAVAILABLE_PAUSE_MS = 60 * 60_000;

// ── Job status store: users/<uid>/questionBankJobs, live ───────────────────
let jobs = new Map();
let watchedUser = null;
let unsubscribe = null;
const listeners = new Set();
const emit = () => listeners.forEach((listener) => listener());

function watch(userId) {
  if (watchedUser === userId) return;
  unsubscribe?.();
  watchedUser = userId;
  jobs = new Map();
  unsubscribe = null;
  if (!userId || !db) return;
  try {
    unsubscribe = onSnapshot(collection(db, "users", userId, "questionBankJobs"), (snap) => {
      const next = new Map();
      snap.forEach((doc) => { const data = doc.data() || {}; next.set(data.lectureId || decodeDocId(doc.id), data); });
      jobs = next;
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
  watchedUser = userId; jobs = new Map(entries); emit();
}

/** A queued or running cloud job: the in-app builder leaves that lecture alone. */
export function cloudBankActive(job) {
  return job?.status === "queued" || job?.status === "running";
}

/** Whether this lecture's snapshot should be (re)sent to the cloud. */
export function needsCloudEnqueue(job, now = Date.now()) {
  if (!job) return true;
  if (cloudBankActive(job)) return false;
  if (Number(job.ready) >= Number(job.target) && Number(job.target) > 0) return false;
  return now - (Number(job.inputUpdatedAtMs) || 0) > REFRESH_INPUT_MS;
}

/** Short text for a lecture: "Bank: 54/60 ready · building in the cloud". */
export function bankStatusLabel(job, ready) {
  if (!job?.target) return null;
  const count = `Bank: ${Math.min(ready, job.target)}/${job.target} ready`;
  if (cloudBankActive(job)) return `${count} · building in the cloud`;
  if (job.status === "capped") return `${count} · paused for today's spending cap, resumes tomorrow`;
  if (ready < job.target && (job.status === "short" || job.status === "failed")) return `${count} · topping up overnight`;
  return count;
}

/** The snapshot the Cloud Function needs; school examples and evidence it reads itself. */
export async function buildCloudBankInput({ userId, blockId, lecture, objectives, evidence }) {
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
export async function enqueueQuestionBank(input) {
  callable ||= httpsCallable(getFunctions(app), "enqueueQuestionBank");
  const result = await callable({ input });
  return result?.data;
}

/**
 * Mount once in the shell. Sends recently uploaded and upcoming lectures to the
 * cloud bank, a couple at a time, whenever their bank has no fresh snapshot.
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
      const due = reserveLectures(all || [], { blockId: bid, now })
        .filter((lecture) => now - (sent.current.get(lecture.id) || 0) > REFRESH_INPUT_MS)
        .filter((lecture) => needsCloudEnqueue(readQuestionBankJob(uid, lecture.id), now))
        .slice(0, PER_TICK);
      if (!due.length) return;
      running = true;
      try {
        for (const lecture of due) {
          sent.current.set(lecture.id, now);
          const input = await build({ userId: uid, blockId: bid, lecture, objectives: objs, evidence: learnerEvidenceStore.read(uid) });
          if (!input) continue;
          await enqueue(input);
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
