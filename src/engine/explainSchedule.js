// Memory schedule for concepts explained in the learner's own words. FSRS picks
// each gap: it grows with every good explanation and shrinks after a miss. A
// concept leaves the queue once it is learned, and returns only when a later
// question on it is missed. Pure: shared by the app and the grading function.
import { createEmptyCard, forgetting_curve, fsrs, generatorParameters, Rating } from "ts-fsrs";

const DAY = 86400000;
export const EXPLAIN_PASS = 70;
export const EXPLAIN_STRONG = 85;
export const LEARNED_GAP_DAYS = 45;
export const LEARNED_CHECKS = 2;
export const EXPLAIN_CHECKS_PER_DAY = 5;
const EXAM_WEEK_DAYS = 7;

const params = generatorParameters({ request_retention: 0.9, enable_fuzz: false, enable_short_term: false });
const scheduler = fsrs(params);

export const ratingFor = (score) => (score < EXPLAIN_PASS ? Rating.Again : score < EXPLAIN_STRONG ? Rating.Hard : Rating.Good);

const toFsrs = (card) => ({
  due: new Date(card.dueAt ?? card.lastReviewAt), last_review: new Date(card.lastReviewAt), stability: card.stability, difficulty: card.difficulty,
  elapsed_days: 0, scheduled_days: card.gapDays || 0, learning_steps: 0, reps: card.reps || 0, lapses: card.lapses || 0, state: card.state,
});

/** A check that would land after the exam moves to the week before it, when there is still room. */
export function dueBeforeExam(dueAt, at, examDate) {
  const exam = Number(examDate);
  if (!Number.isFinite(exam) || exam <= at || dueAt < exam) return dueAt;
  const examWeek = exam - EXAM_WEEK_DAYS * DAY;
  return examWeek > at + DAY ? examWeek : dueAt;
}

/**
 * Record one graded explanation (score 0–100). The first starts the schedule;
 * later ones count as checks. A pass well before the due date is extra practice
 * and moves nothing; a miss always counts.
 */
export function recordExplanation(card, { score, at, examDate = null }) {
  const passed = score >= EXPLAIN_PASS;
  const early = card && (card.learnedAt || at < (card.dueAt ?? Infinity) - DAY);
  if (early && passed) return card;
  const next = scheduler.next(card ? toFsrs(card) : createEmptyCard(new Date(at)), new Date(at), ratingFor(score)).card;
  const gapDays = Math.max(1, Math.round((next.due.getTime() - at) / DAY));
  const passes = !passed ? 0 : card ? (card.passes || 0) + 1 : 0;
  const learned = passes >= LEARNED_CHECKS && gapDays >= LEARNED_GAP_DAYS;
  return {
    stability: next.stability, difficulty: next.difficulty, reps: next.reps, lapses: next.lapses, state: next.state,
    lastReviewAt: at, gapDays, passes, checks: (card?.checks || 0) + (card ? 1 : 0),
    dueAt: learned ? null : dueBeforeExam(at + gapDays * DAY, at, examDate), learnedAt: learned ? at : null,
  };
}

/** A question on a learned concept was missed: one check tomorrow decides whether it leaves again. */
export function reopenCard(card, at) {
  if (!card?.learnedAt) return card;
  return { ...card, learnedAt: null, dueAt: at + DAY, passes: LEARNED_CHECKS - 1, reopenedAt: at };
}

/** Chance (0–1) the concept can still be recalled now. */
export function recallChance({ stability, lastReviewAt } = {}, now = Date.now()) {
  if (!(stability > 0) || !lastReviewAt) return 0;
  return forgetting_curve(params.w, Math.max(0, (now - lastReviewAt) / DAY), stability);
}

const startOfDay = (value) => { const d = new Date(value); d.setHours(0, 0, 0, 0); return d.getTime(); };

/**
 * Today's explain checks from the recall index: due any time today, likeliest to
 * be forgotten first, at most five a day counting those already done.
 */
export function explainChecksToday(entries = [], now = Date.now(), limit = EXPLAIN_CHECKS_PER_DAY) {
  const today = startOfDay(now);
  const done = entries.filter((e) => e.lastCheckAt && startOfDay(e.lastCheckAt) === today).length;
  return entries.filter((e) => e.dueAt && !e.done && startOfDay(e.dueAt) <= today)
    .sort((a, b) => recallChance(a, now) - recallChance(b, now) || a.dueAt - b.dueAt)
    .slice(0, Math.max(0, limit - done));
}
