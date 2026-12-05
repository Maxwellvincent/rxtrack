// A missed school question (ExamSoft, IMCQ, homework, lecture-slide) is the
// strongest evidence of what will surprise the learner on test day. Each miss
// becomes a template: the next lecture quizzes write same-pattern questions
// in new cases until one is answered correctly, then one more a day or more
// later in another session. Derived from saved answers only.
import { isIndependentAttempt } from "./practiceAssistance.js";

const DAY = 86400000;
const time = event => Number(event?.at || event?.ts) || 0;

/** Stable template id the writer echoes back in questionPlan.templateId. */
export function schoolVariantId(questionKey) {
  let hash = 2166136261;
  for (const char of String(questionKey || "")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return `V-${hash.toString(36)}`;
}

/** Variant id carried by an answered generated question, if any. */
export function variantIdOf(question) {
  const id = question?.schoolVariantOf || question?.questionPlan?.templateId;
  return typeof id === "string" && id.startsWith("V-") ? id : null;
}

/**
 * Rows for missed school questions in scope:
 * state "variant" (no correct variant yet), "due" (one correct, ≥1 day passed),
 * "waiting" (one correct, not due). Fully repaired misses are dropped.
 */
export function schoolMissVariantPlan(evidence = {}, { blockId = null, lectureId = null, objectiveIds = [], now = Date.now() } = {}) {
  const events = (evidence.learningJournal || evidence.evidenceJournal || []).filter(event => time(event) > 0 && time(event) <= now && typeof event.correct === "boolean");
  const scope = new Set((objectiveIds || []).map(String));
  const inScope = event => (!blockId || !event.blockId || event.blockId === blockId)
    && ((lectureId && event.lectureId === lectureId) || (event.objectiveIds || []).some(id => scope.has(String(id))));
  const misses = new Map();
  for (const event of events) {
    if (event.source !== "school-practice" || !isIndependentAttempt(event) || !inScope(event)) continue;
    const context = event.learningContext || {};
    if (!event.correct && context.stem && context.choices && context.correctLetter) misses.set(event.questionKey, event);
  }
  const rows = [];
  for (const [key, miss] of misses) {
    const id = schoolVariantId(key);
    const answers = events.filter(event => event.schoolVariantOf === id && time(event) > time(miss) && isIndependentAttempt(event)).sort((a, b) => time(a) - time(b));
    const lastWrong = answers.filter(event => !event.correct).pop();
    const correct = answers.filter(event => event.correct && (!lastWrong || time(event) > time(lastWrong)));
    const first = correct[0];
    const delayed = first && correct.find(event => time(event) >= time(first) + DAY && event.sessionKey && event.sessionKey !== first.sessionKey);
    if (delayed) continue;
    const dueAt = first ? time(first) + DAY : null;
    const context = miss.learningContext;
    rows.push({
      id, questionKey: key, missedAt: time(miss), state: !first ? "variant" : now >= dueAt ? "due" : "waiting", dueAt,
      objectiveIds: (miss.objectiveIds || []).map(String), lectureId: miss.lectureId || null,
      stem: context.stem, choices: context.choices, correct: context.correctLetter, selected: context.selectedLetter || null,
      sourceFile: context.sourceFile || null,
    });
  }
  return rows.sort((a, b) => b.missedAt - a.missedAt);
}

/** Active rows (not waiting) to write variants for in the next quiz. */
export function schoolVariantTargets(rows = [], limit = 3) {
  return rows.filter(row => row.state !== "waiting").slice(0, limit);
}
