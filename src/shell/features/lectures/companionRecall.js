import * as companionStore from "../../../stores/lectureCompanion.js";
import * as recallStore from "../../../stores/recallSchedule.js";
import { countsAsRecall, nextCoverage, recallIntervals, recordRecall, startRecall } from "../../../engine/lectureCompanion.js";

/** The cross-lecture recall index entry (Today, due banner, notifications, block trends) for a unit. */
export function recallIndexEntry(unit, recall, progress = {}, lectureTitle = "", slides = null) {
  if (!unit || !recall) return null;
  return {
    unitTitle: unit.title, lectureTitle, dueAt: recall.dueAt || null, step: recall.step || 0, done: Boolean(recall.done),
    slides: slides ?? (unit.end - unit.start + 1),
    coveredAt: progress.coverage === "covered" ? (progress.coveredAt || recall.startedAt || null) : null,
    checks: (recall.history || []).map(h => ({ at: h.at, passed: Boolean(h.passed) })).slice(-20),
  };
}

/**
 * A closed-book recall question set on a unit or slide range was submitted.
 * When a check is due it is scored (≥ 70% passes) and moves the 5/15 min
 * schedule; otherwise it counts as practice and starts the schedule if needed.
 */
export async function recordRecallQuiz({ userId, lectureId, lectureTitle = "", unitId, slides = null, correct = 0, total = 0, at = Date.now() }) {
  if (!lectureId || !unitId || !(total > 0)) return null;
  const intervals = recallIntervals(recallStore.settings.read(userId)?.minutes);
  const score = correct / total;
  let unit = null, recall = null, progress = null, counted = false;
  await companionStore.change(userId, lectureId, s => {
    unit = [...(s.units || []), ...(s.ranges || [])].find(u => u.id === unitId) || null;
    const p = s.progress?.[unitId] || {};
    counted = countsAsRecall(p.recall, at);
    recall = counted ? recordRecall(p.recall, { score, at, mode: "questions" }, intervals) : startRecall(p.recall, at, intervals);
    progress = { ...p, recall, coverage: nextCoverage(p.coverage, "studied"),
      recallQuizzes: [...(p.recallQuizzes || []), { at, correct, total, counted }].slice(-20) };
    return { progress: { ...s.progress, [unitId]: progress } };
  });
  if (unit && recall) await recallStore.setEntry(userId, lectureId, unitId, recallIndexEntry(unit, recall, progress, lectureTitle, slides)).catch(() => {});
  return { recall, score, counted };
}
