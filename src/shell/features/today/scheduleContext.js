import { multipartHistory } from "../../logic/multipartLectures.js";
/**
 * SP1 T4.3 — assemble the ScheduleContext the pure schedulers consume.
 *
 * This is the piece App used to do implicitly through closures: filter lectures
 * to the block, dedupe objectives, resolve block metadata, and pre-compute the
 * per-lecture study mode and performance lookups. Doing it here keeps
 * `schedule.js` free of App and makes the whole input inspectable.
 */
import { dedupeByText, selectBlockObjectives, selectLectureObjectives } from "../../logic/objectives.js";
import { detectStudyMode } from "../../logic/studyMode.js";
import { objectivesForLecture } from "../../logic/schedule.js";
import { isRemoved, withoutRemovedObjectives } from "../../../lectureProvenance.js";
import { withPartTargets } from "../../../engine/objectiveParts.js";

/** Block record from the terms tree — the resolved `blockMeta`. */
export function resolveBlockMeta(terms, blockId) {
  if (!blockId) return null;
  for (const term of terms || []) {
    const block = (term.blocks || []).find((b) => b?.id === blockId);
    if (block) return block;
  }
  return null;
}

/**
 * App's getLecPerf, which the daily scheduler reads per lecture: exact key
 * first, then any older key belonging to the same lecture, and never a fall
 * back to lecture number — a re-upload has to start clean.
 */
export function lecturePerformanceFor(performance, lectureId, blockId) {
  const history = performance || {};
  const exact = lectureId ? `${lectureId}__${blockId}` : `block__${blockId}`;
  if (history[exact]) return history[exact];
  if (!lectureId) return null;
  const byId = Object.keys(history).find((k) => k.startsWith(`${lectureId}__`));
  return byId ? history[byId] : null;
}

/**
 * @param {object} stores raw store data straight off the hooks
 * @returns {object} ScheduleContext — data only, no callbacks
 */
export function buildScheduleContext({
  blockId,
  terms = [],
  lectures = [],
  objectives = {},
  performance = {},
  completion = {},
  examDates = {},
  reviewedLectures = {},
  weakConcepts = {},
  learnerEvidence = {},
  parts = null,
  now = new Date(),
}) {
  const allBlockLectures = (lectures || []).filter((l) => l?.blockId === blockId);
  const blockLectures = allBlockLectures.filter((l) => !isRemoved(l));
  completion = multipartHistory(blockLectures, completion, blockId);
  performance = multipartHistory(blockLectures, performance, blockId);
  const blockMeta = resolveBlockMeta(terms, blockId);
  // Same de-dupe the objectives UI applies, so Today counts what the tracker shows.
  const rawObjectives = withoutRemovedObjectives(selectBlockObjectives(objectives, blockId), allBlockLectures);
  const lectureIds = new Set(blockLectures.flatMap(l => [l.id, ...(l.mergedFrom || []).map(m => m?.id)]));
  const selectedObjectives = [
    ...blockLectures.flatMap(lecture => selectLectureObjectives(rawObjectives, lecture, learnerEvidence)),
    ...dedupeByText(rawObjectives.filter(o => !lectureIds.has(o.linkedLecId)), learnerEvidence),
  ];
  // Objective parts: Today's plan, readiness and reviews use the same
  // every-part rule as the lecture flow, exam page and CBSE dashboard.
  const blockObjectives = parts ? withPartTargets(selectedObjectives, parts, learnerEvidence?.learningJournal || []) : selectedObjectives;

  const studyModeByLecture = {};
  const lecturePerformance = {};
  for (const lecture of blockLectures) {
    studyModeByLecture[lecture.id] = detectStudyMode(
      lecture,
      objectivesForLecture(blockObjectives, lecture)
    );
    lecturePerformance[lecture.id] = lecturePerformanceFor(performance, lecture.id, blockId);
  }

  return {
    blockId,
    now: now instanceof Date ? now.toISOString() : now,
    terms,
    blockMeta,
    lectures: blockLectures,
    removedLectures: allBlockLectures.filter(isRemoved),
    objectives: blockObjectives,
    examDates,
    examDate: examDates?.[blockId] ?? blockMeta?.examDate ?? null,
    performance,
    lecturePerformance,
    completion,
    reviewedLectures,
    weakConcepts,
    learnerEvidence,
    studyModeByLecture,
  };
}
