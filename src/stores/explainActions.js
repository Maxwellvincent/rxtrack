// Changes to a lecture's written explanations that also move its row in the
// cross-lecture recall index (Today). The lecture's own record is saved first
// and stays the source of truth.
import * as explainStore from "./explain.js";
import * as recallStore from "./recallSchedule.js";
import { addAttempt, applyGrade, explainIndexEntry, explainUnitId, latestAttempt } from "../engine/explain.js";
import { reopenCard } from "../engine/explainSchedule.js";

const index = (userId, lectureId, conceptId, state, info = {}) => {
  const unitId = explainUnitId(conceptId);
  const previous = recallStore.read(userId)?.entries?.[recallStore.entryKey(lectureId, unitId)] || {};
  return recallStore.setEntry(userId, lectureId, unitId, explainIndexEntry(state, conceptId, { ...previous, ...info }));
};

/** Save a finished explanation. Rejects when it could not be saved, so the caller keeps the draft. */
export async function submitExplanation({ userId, lectureId, conceptId, conceptName, lectureTitle = "", kind, answers, examDate = null, at = Date.now() }) {
  const id = `${at.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const state = await explainStore.answers.update(userId, lectureId, (current) => addAttempt(current, conceptId, { id, kind, answers, at, examDate }));
  // The grading function writes this row again, so a failure here only delays a retry.
  await index(userId, lectureId, conceptId, state, { unitTitle: conceptName, lectureTitle }).catch(() => {});
  return latestAttempt(state, conceptId);
}

/** Record a grade made on this device (the learner marked themselves). */
export async function saveGrade({ userId, lectureId, conceptId, attemptId, grade, now = Date.now() }) {
  const state = await explainStore.answers.update(userId, lectureId, (current) => applyGrade(current, conceptId, attemptId, grade, now));
  await index(userId, lectureId, conceptId, state).catch(() => {});
  return state;
}

/** A question on a learned concept was missed: bring back one check. */
export async function reopenConcept({ userId, lectureId, conceptId, at }) {
  const state = await explainStore.answers.update(userId, lectureId, (current) => ({ ...current, cards: { ...current.cards, [conceptId]: reopenCard(current.cards?.[conceptId], at) } }));
  if (state.cards[conceptId]) await index(userId, lectureId, conceptId, state);
}
