// Background side of "explain it in your own words". Asks the gradeExplanation
// function to grade saved answers, asks again for any still waiting (closed tab,
// failed call, spending cap), and brings back a learned concept when a later
// question on it is missed. Nothing on screen waits for this.
import { useEffect } from "react";
import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../../firebase.js";
import * as recallStore from "../../stores/recallSchedule.js";
import * as lectureConceptsStore from "../../stores/lectureConcepts.js";
import * as generatedQuestionsStore from "../../stores/generatedQuestions.js";
import { conceptForQuestion } from "../../engine/lectureConcepts.js";
import { conceptIdFromUnit } from "../../engine/explain.js";
import { reopenConcept } from "../../stores/explainActions.js";

const TICK_MS = 60_000;
const FIRST_TICK_MS = 20_000;
const WAIT_MS = 2 * 60_000; // the request sent with the answer gets this long first
const PAUSE_MS = 30 * 60_000; // capped for the day, offline or not deployed
const PER_TICK = 3;

let callable = null;
export async function requestGrade({ lectureId, conceptId, attemptId }) {
  callable ||= httpsCallable(getFunctions(app), "gradeExplanation");
  return (await callable({ lectureId, conceptId, attemptId }))?.data?.status;
}

/** Saved answers still waiting for a grade, oldest first. */
export function waitingGrades(entries = {}, now = Date.now(), asked = new Map()) {
  return Object.values(entries).filter((entry) => entry?.kind === "explain" && entry.pendingAttemptId && now - Math.max(entry.pendingAt || 0, asked.get(entry.pendingAttemptId) || 0) > WAIT_MS)
    .sort((a, b) => a.pendingAt - b.pendingAt)
    .map((entry) => ({ lectureId: entry.lectureId, conceptId: conceptIdFromUnit(entry.unitId), attemptId: entry.pendingAttemptId }));
}

/** Learned concepts with a question missed after they were learned. */
export function missedAfterLearned(entries = {}, { questionsFor, conceptsFor }) {
  const learned = new Map();
  for (const entry of Object.values(entries)) if (entry?.kind === "explain" && entry.done && entry.learnedAt) learned.set(entry.lectureId, [...(learned.get(entry.lectureId) || []), entry]);
  return [...learned].flatMap(([lectureId, rows]) => {
    const since = Math.min(...rows.map((row) => row.learnedAt));
    const missed = questionsFor(lectureId).filter((question) => question.lastCorrect === false && Date.parse(question.lastAnsweredAt || "") > since);
    if (!missed.length) return [];
    const concepts = conceptsFor(lectureId);
    return rows.flatMap((row) => {
      const conceptId = conceptIdFromUnit(row.unitId);
      const times = missed.filter((question) => conceptForQuestion(question, concepts) === conceptId).map((question) => Date.parse(question.lastAnsweredAt)).filter((at) => at > row.learnedAt);
      return times.length ? [{ lectureId, conceptId, at: Math.max(...times) }] : [];
    });
  });
}

/** Mount once in the shell. */
export function useExplainSync(userId, { grade = requestGrade } = {}) {
  useEffect(() => {
    if (!userId) return undefined;
    const asked = new Map();
    let running = false, pausedUntil = 0;
    const tick = async () => {
      if (running || !recallStore.isHydrated(userId)) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      running = true;
      try {
        const entries = recallStore.read(userId)?.entries || {};
        if (generatedQuestionsStore.isHydrated(userId)) {
          for (const row of missedAfterLearned(entries, {
            questionsFor: (id) => generatedQuestionsStore.questionsForLecture(userId, id),
            conceptsFor: (id) => lectureConceptsStore.read(userId, id)?.concepts || [],
          })) await reopenConcept({ userId, ...row });
        }
        if (Date.now() < pausedUntil) return;
        for (const row of waitingGrades(entries, Date.now(), asked).slice(0, PER_TICK)) {
          asked.set(row.attemptId, Date.now());
          if (await grade(row) === "capped") { pausedUntil = Date.now() + PAUSE_MS; break; }
        }
      } catch (error) {
        pausedUntil = Date.now() + PAUSE_MS;
        console.warn("Explanation grading:", error?.message || error);
      } finally { running = false; }
    };
    const first = setTimeout(tick, FIRST_TICK_MS), timer = setInterval(tick, TICK_MS);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [userId, grade]);
}
