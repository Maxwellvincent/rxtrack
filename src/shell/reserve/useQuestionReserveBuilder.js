// Keeps a ready set of reviewed, unseen questions for upcoming lectures (in
// Today's plan order, then this week's and later lectures) so a lecture quiz
// opens without waiting. Runs one small batch at a time while
// the app is open and visible and no quiz is being prepared; uses the
// Codex and Ollama Cloud only: never pay-per-call Gemini, and never Claude,
// whose subscription limit is kept for foreground work.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { callAIJSON } from "../../aiClient.js";
import { questionPreparationDeps } from "../../questionPreparation.js";
import { readPreparationJobs } from "../../questionPreparationJobs.js";
import { fetchLectureContent } from "../../firebaseData.js";
import * as generatedQuestionsStore from "../../stores/generatedQuestions.js";
import * as objectivePartsStore from "../../stores/objectiveParts.js";
import * as questionBanksStore from "../../stores/questionBanks.js";
import * as questionBankMetaStore from "../../stores/questionBankMeta.js";
import * as sourceUseStore from "../../stores/sourceUse.js";
import * as learnerEvidenceStore from "../../stores/learnerEvidence.js";
import { statsForLecture } from "../../stores/lectureQuestionStats.js";
import { withPartTargets } from "../../engine/objectiveParts.js";
import { objectivesWithPracticeEvidence } from "../../engine/objectivePractice.js";
import { buildClinicalCorrelateLibrary } from "../../engine/clinicalCorrelates.js";
import { selectBlockObjectives, selectLectureObjectives } from "../logic/objectives.js";
import { ensureObjectiveParts } from "../features/objectives/objectivePartsLoader.js";
import { RESERVE_BATCH, instantQuestionCount, nextReserveLecture, advancedReserve, reserveTargets, reserveLectures } from "./questionReserve.js";
import { readReservePriority } from "./reservePriority.js";
import { cloudBankActive, readQuestionBankJob } from "./cloudQuestionBank.js";

const TICK_MS = 45_000;
const FIRST_TICK_MS = 20_000;
const LECTURE_PAUSE_MS = 30 * 60_000;
const ROUTE_PAUSE_MS = 15 * 60_000;

// Small observable status so a view can show "building" without polling.
let status = { running: null, lastAdded: null, pausedUntil: 0 };
const listeners = new Set();
const setStatus = next => { status = { ...status, ...next }; listeners.forEach(listener => listener()); };
export const subscribeReserveStatus = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const readReserveStatus = () => status;
export const useReserveStatus = () => useSyncExternalStore(subscribeReserveStatus, readReserveStatus);

export const lectureReadyCount = (userId, lectureId) => advancedReserve(generatedQuestionsStore.questionsForLecture(userId, lectureId)).length;
/** Questions a quiz on this lecture can open with right now (reserve + saved reviews due). */
export const lectureInstantCount = (userId, lectureId, now = Date.now()) => instantQuestionCount(generatedQuestionsStore.questionsForLecture(userId, lectureId), now);

const foregroundPreparationRunning = () => [...readPreparationJobs().values()].some(job => job.status === "running");

/** Add one reviewed batch to one lecture's reserve. Returns the number saved. */
export async function buildReserveBatch({ userId, blockId, lecture, objectives, evidence, examDate = null }) {
  // Keep the writer and audit engine off the initial study dashboard.
  const [{ prepareObjectiveQuiz, readClinicalAnalysesForBlock, resolveDefaultDifficulty, selectClinicalExamplesForBlock, selectExemplarsForBlock }, { loadLecture }] = await Promise.all([
    import("../features/objectives/quizLaunch.js"),
    import("../features/lectures/lectureStudy.js"),
  ]);
  const loaded = await loadLecture(lecture, { fetchContent: fetchLectureContent, userId });
  if (!loaded?.text) throw new Error("Lecture text is not available yet.");
  const lectureObjectives = objectivesWithPracticeEvidence(withPartTargets(
    selectLectureObjectives(selectBlockObjectives(objectives, blockId), lecture, evidence),
    objectivePartsStore.read(userId, lecture.id), evidence?.learningJournal || [],
  ), evidence);
  if (!lectureObjectives.length) throw new Error("No objectives linked to this lecture.");
  const exemplars = sourceUseStore.isHydrated(userId) && !sourceUseStore.readError(userId)
    ? selectExemplarsForBlock(questionBanksStore.read(userId) || {}, questionBankMetaStore.read(userId) || {}, blockId, sourceUseStore.read(userId))
    : [];
  const title = lecture.lectureTitle || lecture.title || lecture.fileName || "Lecture";
  const clinicalCorrelateLibrary = buildClinicalCorrelateLibrary({
    atoms: loaded.atoms || [], examples: selectClinicalExamplesForBlock(exemplars, blockId),
    analyses: readClinicalAnalysesForBlock(userId, blockId), lecture, lectureTitle: title,
  });
  const history = generatedQuestionsStore.questionsForAllLectures(userId);
  const stock = advancedReserve(generatedQuestionsStore.questionsForLecture(userId, lecture.id), lectureObjectives);
  const targets = reserveTargets(lectureObjectives, stock, RESERVE_BATCH);
  let saved = 0;
  await prepareObjectiveQuiz({
    objectives: targets, evidenceModel: evidence, examDate,
    lectureTitle: title, lectureText: loaded.text, lectureIdHint: lecture.id, blockId, atoms: loaded.atoms || [], userId,
    difficulty: resolveDefaultDifficulty(statsForLecture(userId, lecture.id)?.accuracy), generationVersion: "v2",
    questionCount: RESERVE_BATCH, exemplars, clinicalCorrelateLibrary,
    avoidStems: history.map(question => question.stem).filter(Boolean), avoidQuestions: history,
  }, {
    ...await questionPreparationDeps(callAIJSON, { backgroundReserve:true, excludeBackends: ["ollama-cloud", "gemini-api", "claude", "openrouter", "openai"] }),
    ensureObjectiveParts, maxPrepareAttempts: 2, maxPreparationMs: 300_000, prepareConcurrency: 2,
    onAccepted: batch => { const ready = advancedReserve(batch, targets); if (ready.length) generatedQuestionsStore.addQuestions(userId, lecture.id, ready); saved += ready.length; },
  });
  return saved;
}

/** Mount once in the shell for the active block. */
export function useQuestionReserveBuilder({ userId, blockId, lectures, objectives, examDate = null, enabled = true }) {
  const inputs = useRef({});
  inputs.current = { userId, blockId, lectures, objectives, examDate };
  const paused = useRef(new Map());
  useEffect(() => {
    if (!enabled || !userId || !blockId) return undefined;
    let alive = true, running = false;
    const tick = async () => {
      const { userId: uid, blockId: bid, lectures: all, objectives: objs, examDate } = inputs.current;
      if (!alive || running || !uid || !objs || typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (Date.now() < status.pausedUntil || foregroundPreparationRunning()) return;
      const now = Date.now();
      const pausedIds = new Set([...paused.current].filter(([, until]) => until > now).map(([id]) => id));
      // The cloud bank is building this lecture: no need to spend Mac/bridge calls on it too.
      for (const lecture of all || []) if (cloudBankActive(readQuestionBankJob(uid, lecture.id))) pausedIds.add(lecture.id);
      const snapshot = generatedQuestionsStore.read(uid);
      const blockObjectives = selectBlockObjectives(objs, bid);
      const counts = new Map();
      const readyOf = lecture => {
        if (!counts.has(lecture.id)) {
          const targets = selectLectureObjectives(blockObjectives, lecture);
          counts.set(lecture.id, targets.length
            ? advancedReserve(snapshot?.[lecture.id]?.questions || [], targets).length : Infinity);
        }
        return counts.get(lecture.id);
      };
      const next = nextReserveLecture(reserveLectures(all || [], {
        blockId: bid, now, includeOlder: true, priorityIds: readReservePriority(bid),
      }), readyOf, pausedIds);
      if (!next) return;
      running = true;
      setStatus({ running: { lectureId: next.lecture.id, title: next.lecture.lectureTitle || next.lecture.title, ready: next.ready, target: next.target } });
      try {
        const saved = await buildReserveBatch({ userId: uid, blockId: bid, lecture: next.lecture, objectives: objs, examDate, evidence: learnerEvidenceStore.read(uid) });
        if (!saved) paused.current.set(next.lecture.id, Date.now() + LECTURE_PAUSE_MS);
        setStatus({ lastAdded: { lectureId: next.lecture.id, saved, at: Date.now() } });
      } catch (error) {
        if (error?.questionRouteExhausted || /provider route is unavailable/i.test(String(error?.message))) setStatus({ pausedUntil: Date.now() + ROUTE_PAUSE_MS });
        else paused.current.set(next.lecture.id, Date.now() + LECTURE_PAUSE_MS);
        console.warn("Question reserve:", error?.message || error);
      } finally {
        running = false;
        setStatus({ running: null });
      }
    };
    const first = setTimeout(tick, FIRST_TICK_MS);
    const timer = setInterval(tick, TICK_MS);
    return () => { alive = false; clearTimeout(first); clearInterval(timer); };
  }, [enabled, userId, blockId]);
}
