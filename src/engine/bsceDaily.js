/**
 * BSCE daily set sizing alongside an earlier block exam. Interleaved retrieval
 * practice beats cramming one exam after another: while another exam is still
 * ahead the BSCE gets a small mixed set every day, nothing on that exam's day,
 * and a larger set on the days between it and the BSCE.
 */
export const BSCE_PER_DAY = 20;
export const BSCE_FOCUS_PER_DAY = 60;
const day = (value) => String(value || "").slice(0, 10);

export function bsceDailyTarget({ todayKey, bsceExamDate, otherExamDates = [], perDay = BSCE_PER_DAY, focusPerDay = BSCE_FOCUS_PER_DAY } = {}) {
  const today = day(todayKey), bsce = day(bsceExamDate);
  if (!today || !bsce || today >= bsce) return { count: 0, phase: "none", nextOther: null };
  const others = otherExamDates.map(day).filter((date) => date && date < bsce && date >= today).sort();
  if (others[0] === today) return { count: 0, phase: "other-exam", nextOther: today };
  if (others.length) return { count: perDay, phase: "alongside", nextOther: others[0] };
  return { count: focusPerDay, phase: "focus", nextOther: null };
}

/** Answers given on one study day in sessions of the given block (each question once). */
export function bsceAnsweredOn(sessions = [], todayKey, { blockId, dayKeyOf }) {
  const seen = new Set();
  for (const session of sessions) {
    if (session?.blockId !== blockId) continue;
    const valid = new Map((session.questions || []).map((question) => [question.questionId, question]));
    for (const answer of session.answers || []) {
      const question = valid.get(answer.questionId);
      if (!question || !Object.hasOwn(question.choices || {}, answer.value) || !answer.answeredAt) continue;
      if (dayKeyOf(answer.answeredAt) === todayKey) seen.add(`${session.sessionId || session.id}:${answer.questionId}`);
    }
  }
  return seen.size;
}
