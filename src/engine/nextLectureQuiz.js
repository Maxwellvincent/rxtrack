/**
 * The one quiz a lecture's Practice panel should offer next, sized for you:
 *
 * 1. First pass open: one question per objective part not answered yet (at
 *    most 20 a sitting). This is the understanding pass.
 * 2. Today's review pass (pass count below its target): only the objectives
 *    not yet answered correctly today, weakest first, at most 10 a quiz; misses
 *    come back in the next quiz until each objective has been right once.
 * 3. Pass done today or target met: saved questions due for spaced review (at
 *    most 10), else two questions per weak objective (3–10), else nothing is
 *    owed today ("rest"), with an optional 5-question set.
 */
export const FIRST_PASS_QUIZ_MAX = 20;
export const PASS_QUIZ_MAX = 10;

export function nextLectureQuiz({ firstPassLeft = null, passes = null, dueSaved = 0, weakIds = [], focusFor = (ids) => ids } = {}) {
  const firstLeft = firstPassLeft?.questions || 0;
  if (firstLeft > 0) return { kind: "first", count: Math.min(FIRST_PASS_QUIZ_MAX, firstLeft), focusIds: [], sittings: Math.ceil(firstLeft / FIRST_PASS_QUIZ_MAX) };
  if (passes && passes.done >= 1 && passes.done < passes.target && !passes.today?.complete && passes.today?.remaining?.length) {
    const focusIds = focusFor(passes.today.remaining).slice(0, PASS_QUIZ_MAX);
    return { kind: "pass", count: focusIds.length, focusIds, pass: passes.done + 1, target: passes.target, left: passes.today.remaining.length };
  }
  if (dueSaved > 0) return { kind: "due", count: Math.min(PASS_QUIZ_MAX, dueSaved), focusIds: [] };
  if (weakIds.length) return { kind: "extra", count: Math.max(3, Math.min(PASS_QUIZ_MAX, weakIds.length * 2)), focusIds: weakIds.slice(0, PASS_QUIZ_MAX) };
  if (passes) return { kind: "rest", count: 5, focusIds: [] };
  return { kind: "extra", count: 5, focusIds: [] };
}

/** Fresh correct answers in a row that clear a weak concept. */
export const WEAK_CONCEPT_CLEAR_AT = 4;

/** Questions a weak concept still needs to clear: the correct answers in a row it is short of. */
export function weakConceptQuizCount(consecutiveCorrect = 0, clearAt = WEAK_CONCEPT_CLEAR_AT) {
  return Math.max(1, clearAt - Math.min(clearAt, Number(consecutiveCorrect) || 0));
}
