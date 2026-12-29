import { thirdGoal } from "./orderMix.js";
// Background question reserve: which lectures get a ready-to-go set of
// reviewed, unseen questions, and how far each is filled. Pure planning only;
// useQuestionReserveBuilder runs the generation.
import { hasReusableQuestionReview } from "../../engine/questionReuse.js";
import { isRemoved, isUnconfirmed } from "../../lectureProvenance.js";
import { isQuestionReviewDue, isQuestionUnseen } from "../../stores/generatedQuestions.js";

/** A lecture counts as "ready" once it can open a full 10-question quiz. */
export const RESERVE_QUIZ = 10;
export const RESERVE_FIRST = 20;
export const RESERVE_CEILING = 40;
export const RESERVE_BATCH = 5;
export const RESERVE_MAX_LECTURES = 24;
const DAY = 86400000;
const WINDOW_DAYS = 7;
const RECENT_UPLOAD_DAYS = 3;

/** Reviewed, unseen v2 questions a lecture quiz can open with immediately. */
export function readyReserve(questions = []) {
  return questions.filter(question => question?.stem
    && question.generationMode !== "grounded-fallback"
    && (question.generationVersion || "v2") === "v2"
    && isQuestionUnseen(question)
    && hasReusableQuestionReview(question));
}

/**
 * Questions a lecture quiz can start with right now, without generating:
 * the ready reserve plus reviewed saved questions due for spaced review.
 */
export function instantQuestionCount(questions = [], now = Date.now()) {
  const ready = readyReserve(questions).length;
  const due = questions.filter(question => question?.stem
    && question.generationMode !== "grounded-fallback"
    && hasReusableQuestionReview(question)
    && isQuestionReviewDue(question, now)).length;
  return ready + due;
}

const time = value => {
  if (!value) return NaN;
  if (typeof value === "number") return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  const text = String(value);
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T12:00:00` : text);
};

/**
 * Lectures to keep a ready reserve for, in priority order:
 * 1. `priorityIds`: Today's plan order (today's frozen queue, then the next
 *    days' planned first passes and reviews), as published by Today.
 * 2. Anything uploaded in the last few days, then lectures dated within a
 *    week of today, nearest first.
 * 3. Later upcoming lectures in the block, soonest first.
 *
 * A prior-term lecture does not count as a recent upload until it is confirmed:
 * loading a whole term of old decks would otherwise start a paid question bank
 * for each. It is still picked up when Today plans it or its date is near, and
 * the cloud bank works through the rest slowly (nextUnconfirmedLecture).
 */
export function reserveLectures(lectures = [], { blockId, now = Date.now(), priorityIds = [], includeOlder = false } = {}) {
  const inBlock = lectures.filter(lecture => lecture?.id && !isRemoved(lecture) && (!blockId || lecture.blockId === blockId));
  const byId = new Map(inBlock.map(lecture => [lecture.id, lecture]));
  const picked = [];
  const seen = new Set();
  const take = lecture => { if (lecture && !seen.has(lecture.id)) { seen.add(lecture.id); picked.push(lecture); } };
  for (const id of priorityIds) take(byId.get(id));
  const rows = [];
  const later = [];
  for (const lecture of inBlock) {
    const uploaded = isUnconfirmed(lecture) ? NaN : time(lecture.confirmedAt || lecture.createdAt || lecture.uploadedAt || lecture.importedAt);
    const date = time(lecture.lectureDate || lecture.date);
    const recentUpload = Number.isFinite(uploaded) && now - uploaded <= RECENT_UPLOAD_DAYS * DAY;
    const inWindow = Number.isFinite(date) && Math.abs(date - now) <= WINDOW_DAYS * DAY;
    if (recentUpload || inWindow) rows.push({ lecture, recentUpload, distance: Number.isFinite(date) ? Math.abs(date - now) : Infinity, future: date >= now });
    else if (Number.isFinite(date) && date > now && !isUnconfirmed(lecture)) later.push({ lecture, date });
  }
  rows
    .sort((a, b) => Number(b.recentUpload) - Number(a.recentUpload) || a.distance - b.distance || Number(b.future) - Number(a.future))
    .forEach(row => take(row.lecture));
  later.sort((a, b) => a.date - b.date).forEach(row => take(row.lecture));
  if (includeOlder) {
    inBlock.filter(l => !isUnconfirmed(l)).forEach(take);
    return picked;
  }
  return picked.slice(0, RESERVE_MAX_LECTURES);
}

/**
 * The next lecture to add a batch to, in the given (priority) order: every
 * lecture first reaches one full quiz (RESERVE_QUIZ), then RESERVE_FIRST,
 * before any grows toward RESERVE_CEILING. Lectures in `pausedIds` are skipped.
 */
export function nextReserveLecture(lectures = [], readyOf, pausedIds = new Set()) {
  const open = lectures.filter(lecture => !pausedIds.has(lecture.id));
  for (const target of [RESERVE_QUIZ, RESERVE_FIRST, RESERVE_CEILING]) {
    const lecture = open.find(item => readyOf(item) < target);
    if (lecture) return { lecture, target, ready: readyOf(lecture) };
  }
  return null;
}

/** How many of these lectures can open a full quiz right now. */
export function readyLectureCount(lectureIds = [], instantOf, min = RESERVE_QUIZ) {
  return [...new Set(lectureIds)].filter(id => instantOf(id) >= min).length;
}

/**
 * Last-resort opening set when the targeted reserve is empty, so a quiz never
 * waits on generation: reviewed, unseen questions at any difficulty first,
 * then reviewed saved questions due for spaced review (latest misses first).
 * `exclude(question)` drops questions the caller cannot use (already shown,
 * flagged, already in the quiz).
 */
export function instantFallbackQuestions(pool = [], { count = 10, now = Date.now(), exclude = () => false } = {}) {
  const usable = pool.filter(question => question?.stem
    && question.generationMode !== "grounded-fallback"
    && (question.generationVersion || "v2") === "v2"
    && hasReusableQuestionReview(question)
    && !exclude(question));
  const unseen = usable.filter(isQuestionUnseen);
  const due = usable.filter(question => !isQuestionUnseen(question) && isQuestionReviewDue(question, now))
    .sort((a, b) => Number(b.lastCorrect === false) - Number(a.lastCorrect === false)
      || String(a.lastAnsweredAt || "").localeCompare(String(b.lastAnsweredAt || "")));
  return [...unseen, ...due].slice(0, Math.max(0, count));
}

// Recovery is limited to spaced reviews. A displayed but unanswered question
// is neither a new item nor a due review. Never recycle the current session.
export function dueLectureReviews(pool, { count, current = [], eligible, now = Date.now() }) {
  const key = q => String(q.stem || "").trim().toLowerCase().replace(/\s+/g, " ");
  const seen = new Set(current.map(key));
  const ids = new Set(current.map(q => q.id).filter(Boolean));
  return instantFallbackQuestions(pool, { count: pool.length, now, exclude: q =>
    !isQuestionReviewDue(q, now) || !eligible(q) }).filter(q => {
    if (!key(q) || seen.has(key(q)) || (q.id && ids.has(q.id))) return false;
    seen.add(key(q));
    if (q.id) ids.add(q.id);
    return true;
  }).slice(0, Math.max(0, count - current.length));
}

// Keep the same eligibility boundary in the worker, the ready count and quiz launch.
export function advancedReserve(pool, objectives, exclude = () => false) {
  const ids = objectives && new Set(objectives.map(o => String(o.id || o.code)));
  const seen = new Set();
  const openings = new Set();
  return readyReserve(pool).filter(q => {
    const key = q.stem.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key || seen.has(key) || exclude(q) || !["second-order", "third-order"].includes(q.orderLevel)
      || !q.objectiveIds?.some(id => id && !String(id).startsWith("concept:") && (!ids || ids.has(String(id))))) return false;
    // A rewritten lead-in does not make a fresh case. Keep numbers and
    // laterality intact, and leave short stems out of the opening check.
    const words = key.match(/[\p{L}\p{N}]+/gu) || [];
    if (words.length >= 28) {
      const opening = words.slice(0, 18).join(" ");
      if (openings.has(opening)) return false;
      openings.add(opening);
    }
    seen.add(key);
    return true;
  });
}

// Rotate through underrepresented objectives. Draft application first, then
// integration for an objective with application examples in stock.
export function reserveTargets(objectives, stock, size, rotation = 0) {
  const rows = objectives.map(o => {
    const own = stock.filter(q => q.objectiveIds?.includes(o.id || o.code));
    return { o, total: own.length, integrations: own.filter(q => q.orderLevel === "third-order").length };
  });
  if (!rows.length) return [];
  const offset = rotation % rows.length;
  const ranked = [...rows.slice(offset), ...rows.slice(0, offset)].sort((a,b) => a.total - b.total);
  const selected = ranked.slice(0, size);
  const want = Math.max(0, thirdGoal(stock.length + size) - stock.filter(q => q.orderLevel === "third-order").length);
  const integration = new Set([...selected].sort((a,b) => a.integrations - b.integrations ||
    Number(/pathway|route|mechanism|predict|integrat/i.test(b.o.objective)) - Number(/pathway|route|mechanism|predict|integrat/i.test(a.o.objective)) ||
    b.total - a.total).slice(0, Math.min(want, selected.length === 1 ? 1 : selected.length - 1)));
  return selected.map(row => {
    const order = integration.has(row) ? "third-order" : "second-order";
    return { ...row.o, _transferOrder: order, _targetOrder: order };
  });
}

// Fill any remaining regular practice slots from the same lecture. Prefer
// unused objectives and interleave integration without discarding valid stock.
export function takePreparedQuiz(stock, count, seed = [], protectedCount = seed.length) {
  const selected = seed.slice(0, count);
  const key = q => q.stem.trim().toLowerCase().replace(/\s+/g, " ");
  const seen = new Set(selected.map(key));
  const used = new Map();
  for (const q of selected) used.set(q.objectiveIds?.[0], (used.get(q.objectiveIds?.[0]) || 0) + 1);
  while (selected.length < count) {
    const order = thirdGoal(selected.length+1) > selected.filter(q => q.orderLevel === "third-order").length ? "third-order" : "second-order";
    const score = q => (used.get(q.objectiveIds[0]) || 0) * 2 + Number(q.orderLevel !== order);
    const next = stock.filter(q => !seen.has(key(q))).sort((a,b) => score(a) - score(b))[0];
    if (!next) break;
    selected.push(next);
    seen.add(key(next));
    used.set(next.objectiveIds[0], (used.get(next.objectiveIds[0]) || 0) + 1);
  }
  // Change only unstarted seats. Never displace answers in a resumed session.
  if (selected.length === count && count >= 2) {
    const need = thirdGoal(count) - selected.filter(q => q.orderLevel === "third-order").length;
    const order = need > 0 ? "third-order" : "second-order";
    let remaining = Math.abs(need);
    for (let i=count-1; remaining && i>=protectedCount; i--) {
      if (selected[i].orderLevel === order) continue;
      const replacement = stock.find(q => q.orderLevel === order && !seen.has(key(q)));
      if (!replacement) break;
      selected[i] = replacement;
      seen.add(key(replacement));
      remaining--;
    }
  }
  return selected;
}
