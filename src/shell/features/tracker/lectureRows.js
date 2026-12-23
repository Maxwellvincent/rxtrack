import { isUnconfirmed } from "../../../lectureProvenance.js";
import {contextBlockReviewPolicy} from '../../../engine/blockReviewPolicy.js';
import {lectureCompletion} from '../../../engine/lectureCompletion.js';
import { lectureProgressCounts, blockProgressProjection } from "../../logic/blockProgress.js";
import { studyDayDate } from "../../../studyDay.js";
import { objectivePracticePlan } from "../../../engine/objectivePractice.js";
/**
 * SP1 T4.4 — the block's full lecture list.
 *
 * Today shows the six most urgent lectures; this is the rest of Tracker's
 * day-to-day surface: every lecture with its coverage, last activity and
 * urgency, filterable. The scoring is already done — `generateDailySchedule`
 * ranks every lecture in the block — so this only projects and filters.
 */

import {
  availableDateFor,
  lecDateMap,
  lectureUrgency,
  pressureZone,
  recommendedSessionsFor,
  weakConceptsForLecture,
} from "../../logic/schedule.js";
import { isLandmine, rankConcepts } from "./weakConcepts.js";

export const FILTERS = ["active", "repairs", "today", "struggling", "untested", "unstarted", "done", "unconfirmed", "all"];
export const ACTIVITY_TYPES = ["all", "LEC", "DLA", "SG", "TBL", "LAB", "IMCQ"];

export function inferActivityType(lecture = {}) {
  const explicit = String(lecture.lectureType || "").toUpperCase();
  if (explicit && explicit !== "UNKNOWN") return explicit;
  const source = `${lecture.lectureTitle || ""} ${lecture.fileName || lecture.filename || ""}`;
  return source.match(/\b(DLA|CLIN|LEC|SG|TBL|LAB|US|IMCQ)\b/i)?.[1]?.toUpperCase() || "LEC";
}

// A lecture dated "today" may not have happened yet, so pre-read should not
// vanish at midnight. 3pm local is a reasonable "you've probably had it by now"
// cutoff for a same-day lecture.
const PRE_READ_CUTOFF_HOUR = 15;

/**
 * Score every lecture in the block, independently of whether the exam is still
 * ahead.
 *
 * `generateDailySchedule` early-returns an empty result once the exam has
 * passed — correct for scheduling, useless for a list, and it made this surface
 * show "0 lectures" for every finished block. This reuses the same exported
 * primitives (same urgency formula, same tallies), so where both produce rows
 * they agree.
 */
export function scoreLectures(context) {
  const { blockId, lectures = [], objectives = [], completion = {}, reviewedLectures = {}, lecturePerformance = {}, weakConcepts = {} } = context || {};
  const now = context?.now ? new Date(context.now) : new Date();
  const today = studyDayDate(now);
  today.setHours(0, 0, 0, 0);
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const examDate = context?.examDate ?? null;
  // No exam, or one already gone: score without pressure inflation.
  const zone = examDate ? pressureZone(examDate, now).zone : "normal";
  const blockStart = context?.blockMeta?.startDate ? new Date(context.blockMeta.startDate) : null;
  if (blockStart) blockStart.setHours(0, 0, 0, 0);

  const reviewsSuspended=contextBlockReviewPolicy(context).suspended;
  const _lecDates = lecDateMap(lectures);
  const catalog=blockProgressProjection({blockId,lectures,catalog:objectives,evidence:context?.learnerEvidence || {}}).linked;
  return lectures.map((lec) => {
    const lecObjs = catalog.filter(objective=>objective.linkedLecId===lec.id);
    // Use the same evidence projection as Today so a question attempt cannot
    // make one queue say "developing" while the other still says "untested".
    const practice = objectivePracticePlan(lecObjs, context?.learnerEvidence);
    const tally = lectureProgressCounts(lecObjs, context?.learnerEvidence);
    const practiced = practice.worked;
    const perf = lecturePerformance[lec.id] ?? null;
    const sessions = perf?.sessions?.length || 0;
    const lastScore = perf?.lastScore ?? null;
    const confidence = perf?.confidenceLevel || "Low";
    const nextReview = !reviewsSuspended && perf?.nextReview ? new Date(perf.nextReview) : null;
    const avgBloom =
      tally.total > 0 ? lecObjs.reduce((s, o) => s + (o.bloom_level ?? 2), 0) / tally.total : 2;
    const pairedDate = (!lec.lectureDate && !lec.date && lec.lectureType === "DLA" && lec.lectureNumber != null)
      ? (_lecDates[lec.lectureNumber] ?? null) : null;
    const { date: availableDate } = availableDateFor(lec, blockStart, pairedDate);
    const preReadCutoff = availableDate ? new Date(availableDate) : null;
    if (preReadCutoff) preReadCutoff.setHours(PRE_READ_CUTOFF_HOUR, 0, 0, 0);
    const lecWeakConcepts = weakConceptsForLecture(weakConcepts, blockId, lec.id);

    return {
      lec,
      reviewsSuspended,
      ...tally,
      practiced,
      firstPass:lectureCompletion(lecObjs,context?.learnerEvidence),
      avgBloom,
      sessions,
      lastScore,
      confidence,
      nextReview,
      availableDate,
      todayKey,
      scheduledToday: !!(availableDate && availableDate.getTime() === today.getTime()),
      isFuture: !!(availableDate && availableDate > today),
      hasNoDate: !availableDate,
      preReadOpen: !availableDate || now < preReadCutoff,
      urgency: lectureUrgency({
        tally,
        avgBloom,
        lastScore,
        confidence,
        sessions,
        nextReview,
        today,
        reviewed: !!reviewedLectures[`${lec.id}__${blockId}`],
        completion: completion[`${lec.id}__${blockId}`] || null,
        zone,
        weakConceptCount: lecWeakConcepts.length,
        hasLandmineWeakConcept: lecWeakConcepts.some(isLandmine),
      }),
      recommendedSessions: reviewsSuspended ? [] : recommendedSessionsFor({ sessions, tally, nextReview, today, lastScore }),
      studyMode: context?.studyModeByLecture?.[lec.id] ?? null,
      topWeakConcepts: rankConcepts(lecWeakConcepts).slice(0, 3).map((c) => c.concept || c.description).filter(Boolean),
    };
  });
}

/** One row per lecture, from the daily scheduler's lecScores. */
export function lectureRow(score, { completion = {}, blockId } = {}) {
  const lecture = score.lec || {};
  const entry = completion[`${lecture.id}__${blockId}`] || null;
  const covered=score.firstPass?.covered ?? score.practiced ?? (score.total-score.untested);
  const done=score.total>0 && covered>=score.total;

  return {
    lectureId: lecture.id,
    lec: lecture,
    // `subject` before giving up: this data has nameless import stubs that still
    // carry objectives, and "Untitled lecture" repeated 13 times tells you nothing.
    title:
      lecture.lectureTitle ||
      lecture.fileName ||
      lecture.filename ||
      (lecture.subject ? `${lecture.subject} (unnamed)` : "Untitled lecture"),
    type: inferActivityType(lecture),
    number: lecture.lectureNumber ?? null,
    urgency: score.urgency,
    mastered: score.mastered,
    practiced: score.practiced ?? 0,
    inprogress: score.inprogress ?? 0,
    struggling: score.struggling,
    untested: score.untested,
    total: score.total,
    coverage: score.total > 0 ? Math.round((covered / score.total) * 100) : null,
    sessions: score.sessions,
    lastScore: score.lastScore,
    confidence: score.confidence,
    lastActivityDate: entry?.lastActivityDate ?? null,
    completedToday: !!(entry?.lastActivityDate && entry.lastActivityDate === score.todayKey),
    scheduledToday: !!score.scheduledToday,
    lastConfidence: entry?.lastConfidence ?? null,
    nextReview: score.reviewsSuspended ? null : entry?.reviewDates?.[0] ?? null,
    reviewsSuspended: !!score.reviewsSuspended,
    ankiInRotation: !!entry?.ankiInRotation,
    availableDate: score.availableDate ?? null,
    weekNumber: lecture.weekNumber ?? null,
    dayOfWeek: lecture.dayOfWeek ?? null,
    isFuture: !!score.isFuture,
    hasNoDate: !!score.hasNoDate,
    preReadOpen: !!score.preReadOpen,
    hasPreRead: !!entry?.preRead,
    recommendedSessions: score.recommendedSessions || [],
    studyMode: score.studyMode ?? null,
    topWeakConcepts: score.topWeakConcepts || [],
    covered,
    remaining:Math.max(0,score.total-covered),
    done,
  };
}

export function matchesFilter(row, filter) {
  switch (filter) {
    case "repairs":
      return row.repairCount > 0;
    case "active":
      return !row.done;
    case "today":
      return row.scheduledToday || row.completedToday;
    case "struggling":
      return row.struggling > 0;
    case "untested":
      return row.untested > 0;
    case "unstarted":
      return row.sessions === 0;
    case "done":
      return row.done;
    case "unconfirmed":
      return isUnconfirmed(row.lec);
    default:
      return true;
  }
}

export function matchesSearch(row, search) {
  const q = String(search || "").trim().toLowerCase();
  if (!q) return true;
  return `${row.type} ${row.number ?? ""} ${row.title}`.toLowerCase().includes(q);
}

export const SORTS = {
  repairs: (a, b) => (b.repairCount || 0) - (a.repairCount || 0) || b.urgency - a.urgency,
  // The ranking Today and the Focus tab use.
  urgency: (a, b) => b.urgency - a.urgency,
  // The Library default: lectures in number order, then DLAs in theirs.
  lecture: (a, b) => (b.type === "LEC") - (a.type === "LEC") || a.type.localeCompare(b.type) || (a.number ?? Infinity) - (b.number ?? Infinity) || a.title.localeCompare(b.title),
  coverage: (a, b) => (a.coverage ?? -1) - (b.coverage ?? -1),
  recent: (a, b) => String(b.lastActivityDate || "").localeCompare(String(a.lastActivityDate || "")),
  date: (a, b) => (a.availableDate?.getTime?.() ?? Infinity) - (b.availableDate?.getTime?.() ?? Infinity) || SORTS.lecture(a, b),
  type: (a, b) => a.type.localeCompare(b.type) || SORTS.lecture(a, b),
};

export function buildLectureRows(scores, { completion, blockId, atomProgress = {}, filter = "active", activityType = "all", search = "", sort = "urgency" } = {}) {
  const rows = (scores || [])
    .map((score) => lectureRow(score, { completion, blockId }))
    .map((row) => ({ ...row, repairCount: Object.values(atomProgress[row.lectureId] || {}).filter((entry) => entry?.status === "needs-review").length }))
    .filter((row) => matchesFilter(row, filter) && (activityType === "all" || row.type === activityType) && matchesSearch(row, search));

  return [...rows].sort(SORTS[sort] || SORTS.urgency);
}

/** Counts for the filter chips — computed over everything, not the filtered view. */
export function lectureCounts(scores, { completion, blockId, atomProgress = {} } = {}) {
  const rows = (scores || [])
    .map((score) => lectureRow(score, { completion, blockId }))
    .map((row) => ({
      ...row,
      repairCount: Object.values(atomProgress[row.lectureId] || {})
        .filter((entry) => entry?.status === "needs-review").length,
    }));
  return {
    all: rows.length,
    active: rows.filter((r) => matchesFilter(r, "active")).length,
    today: rows.filter((r) => matchesFilter(r, "today")).length,
    struggling: rows.filter((r) => matchesFilter(r, "struggling")).length,
    repairs: rows.filter((r) => matchesFilter(r, "repairs")).length,
    untested: rows.filter((r) => matchesFilter(r, "untested")).length,
    unstarted: rows.filter((r) => matchesFilter(r, "unstarted")).length,
    done: rows.filter((r) => matchesFilter(r, "done")).length,
    unconfirmed: rows.filter((r) => matchesFilter(r, "unconfirmed")).length,
  };
}
