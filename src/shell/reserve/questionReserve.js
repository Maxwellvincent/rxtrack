// Background question reserve: which lectures get a ready-to-go set of
// reviewed, unseen questions, and how far each is filled. Pure planning only;
// useQuestionReserveBuilder runs the generation.
import { hasReusableQuestionReview } from "../../engine/questionReuse.js";
import { isQuestionUnseen } from "../../stores/generatedQuestions.js";

export const RESERVE_FIRST = 20;
export const RESERVE_CEILING = 40;
export const RESERVE_BATCH = 5;
export const RESERVE_MAX_LECTURES = 12;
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

const time = value => {
  if (!value) return NaN;
  if (typeof value === "number") return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  const text = String(value);
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T12:00:00` : text);
};

/**
 * Lectures in this block that are this week or next up, plus anything
 * uploaded in the last few days, nearest first (recent uploads lead).
 */
export function reserveLectures(lectures = [], { blockId, now = Date.now() } = {}) {
  const rows = [];
  for (const lecture of lectures) {
    if (!lecture?.id || (blockId && lecture.blockId !== blockId)) continue;
    const uploaded = time(lecture.createdAt || lecture.uploadedAt || lecture.importedAt);
    const date = time(lecture.lectureDate || lecture.date);
    const recentUpload = Number.isFinite(uploaded) && now - uploaded <= RECENT_UPLOAD_DAYS * DAY;
    const inWindow = Number.isFinite(date) && Math.abs(date - now) <= WINDOW_DAYS * DAY;
    if (!recentUpload && !inWindow) continue;
    rows.push({ lecture, recentUpload, distance: Number.isFinite(date) ? Math.abs(date - now) : Infinity, future: date >= now });
  }
  return rows
    .sort((a, b) => Number(b.recentUpload) - Number(a.recentUpload) || a.distance - b.distance || Number(b.future) - Number(a.future))
    .slice(0, RESERVE_MAX_LECTURES)
    .map(row => row.lecture);
}

/**
 * The next lecture to add a batch to: every lecture reaches RESERVE_FIRST
 * before any grows toward RESERVE_CEILING. Lectures in `pausedIds` are skipped.
 */
export function nextReserveLecture(lectures = [], readyOf, pausedIds = new Set()) {
  const open = lectures.filter(lecture => !pausedIds.has(lecture.id));
  for (const target of [RESERVE_FIRST, RESERVE_CEILING]) {
    const lecture = open.find(item => readyOf(item) < target);
    if (lecture) return { lecture, target, ready: readyOf(lecture) };
  }
  return null;
}
