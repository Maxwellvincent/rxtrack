# Three short answers per concept: implementation plan

**Goal:** after Done, the Lecture Companion asks for three short written answers per concept, grades them in the background, and brings each concept back on an FSRS schedule until it is learned.

**Spec:** "Three short answers per concept: design" (approved by Louis 2026-12-24).

**Architecture:** prompts are written ahead of time per lecture concept by the cloud question bank job. Answers are saved first, then graded by a callable Cloud Function that never blocks the screen. All scoring and scheduling is pure code in `src/engine`, shared by the browser and the function.

## Global constraints

- Nothing in the study path waits on AI. No prompts yet: the companion behaves as before.
- The AI marks ideas; code computes the score. Got it 1, partly ½, left out 0, mixed up 0. Small facts never score.
- Under 70 is a miss, 70–84 a shaky pass (FSRS Hard), 85+ a strong pass (Good). Retention target 90%.
- Learned: 2+ passed checks since the last miss and a next gap of 45+ days. Five checks a day.
- Prompt writing in normal bank runs is off by default (`EXPLAIN_PROMPTS=off`) until Louis has seen quality and cost for one lecture.

## Review focus

1. The tab closes while a grade is pending: the answer is kept and graded later.
2. The grader leaves out an idea or returns nonsense: retried, never scored as a miss.
3. The grader reports a mix-up the student never wrote: dropped.
4. The lecture is re-uploaded: prompts whose quotes still exist are kept, and old checks still open.
5. Two devices grade the same answer: it is applied once.

## Tasks

1. `src/engine/explainSchedule.js`: FSRS card, learned rule, exam week, reopen, daily limit.
2. `src/engine/explain.js`: prompt pack, quote check, grading prompt, marks, score, applying a grade.
3. `src/server/explainPacks.js` and `functions/explainGrade.js`: build prompts in the bank job; grade callable; spending cap.
4. `src/stores/explain.js`, `explainActions.js`, `useExplainSync.js`: save, submit, retry, self-mark, reopen.
5. `ExplainSheet.jsx` in the companion; Today and the due banner show the checks.
6. Concept bar, concept map and Retest weaknesses read the latest explanation.
7. README, full test run, review.
