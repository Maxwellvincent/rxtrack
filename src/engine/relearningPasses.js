import { isIndependentAttempt } from "./practiceAssistance.js";
import { studyDayKey } from "../studyDay.js";

/**
 * Passes through a lecture, counted the successive-relearning way (Rawson &
 * Dunlosky): a pass is one study day on which every objective was answered
 * correctly at least once without help. A miss is relearned in the same day
 * (re-asked until right), so the pass costs more where it is needed and about
 * one question per objective where it is not.
 *
 * Pass 1 is the first pass (every objective part answered once). Every later
 * study day that meets the criterion adds one. The first answer to each
 * objective on a day is the honest retention measure, so weakness is judged on
 * first answers only, never on the relearning re-asks.
 */
export const PASS_REQUIRED = 2;
export const PASS_TARGET = 3;
export const WEAK_PASS_TARGET = 4;
export const WEAK_ACCURACY = 0.7;
export const WEAK_DROP = 0.15;

const objectiveId = (objective) => String(objective?.id || objective?.code || "");

export function lecturePasses(objectives = [], journal = [], { firstPassComplete = false, todayKey = null, dayKeyOf = studyDayKey } = {}) {
  const ids = objectives.map(objectiveId).filter(Boolean);
  const alias = new Map();
  for (const objective of objectives) {
    const id = objectiveId(objective);
    if (!id) continue;
    alias.set(id, id);
    if (objective.code) alias.set(String(objective.code), id);
  }
  const days = new Map();
  for (const event of [...journal].sort((a, b) => (a?.at || 0) - (b?.at || 0))) {
    if (!Number.isFinite(event?.at) || typeof event.correct !== "boolean" || !isIndependentAttempt(event)) continue;
    const hit = [...new Set((event.objectiveIds || []).map((id) => alias.get(String(id))).filter(Boolean))];
    if (!hit.length) continue;
    const key = dayKeyOf(event.at);
    if (!key) continue;
    if (!days.has(key)) days.set(key, { day: key, first: new Map(), correct: new Set() });
    const day = days.get(key);
    for (const id of hit) {
      if (!day.first.has(id)) day.first.set(id, event.correct);
      if (event.correct) day.correct.add(id);
    }
  }
  const ordered = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
  const summarize = (day) => {
    const firsts = [...day.first.values()];
    return { day: day.day, complete: ids.every((id) => day.correct.has(id)), firstCorrect: firsts.filter(Boolean).length, firstAnswered: firsts.length, firstAccuracy: firsts.length ? firsts.filter(Boolean).length / firsts.length : null };
  };

  // The day the first pass finished: the first day by which every objective had an answer.
  let firstPassDay = null;
  if (firstPassComplete && ids.length) {
    const seen = new Set();
    for (const day of ordered) {
      for (const id of day.first.keys()) seen.add(id);
      if (ids.every((id) => seen.has(id))) { firstPassDay = day.day; break; }
    }
    firstPassDay ||= ordered.at(-1)?.day || null;
  }
  const sessions = firstPassDay ? ordered.filter((day) => day.day > firstPassDay).map(summarize) : [];
  const completed = sessions.filter((session) => session.complete);
  const done = firstPassComplete && ids.length ? 1 + completed.length : 0;

  // Weak: under 70% on first answers across the last two review days, or a drop of 15+ points.
  const recent = sessions.filter((session) => session.firstAnswered > 0).slice(-2);
  let weak;
  if (recent.length) {
    const pooled = recent.reduce((n, s) => n + s.firstCorrect, 0) / recent.reduce((n, s) => n + s.firstAnswered, 0);
    const drop = recent.length === 2 ? recent[0].firstAccuracy - recent[1].firstAccuracy : 0;
    weak = pooled < WEAK_ACCURACY || drop >= WEAK_DROP - 1e-9;
  } else {
    const before = ordered.filter((day) => !firstPassDay || day.day <= firstPassDay).map(summarize);
    const answered = before.reduce((n, s) => n + s.firstAnswered, 0);
    weak = answered > 0 && before.reduce((n, s) => n + s.firstCorrect, 0) / answered < WEAK_ACCURACY;
  }

  const todayDay = todayKey ? days.get(todayKey) : null;
  const today = {
    started: Boolean(todayDay),
    complete: Boolean(todayDay) && ids.every((id) => todayDay.correct.has(id)),
    remaining: ids.filter((id) => !todayDay?.correct.has(id)),
  };
  return {
    done,
    target: weak ? WEAK_PASS_TARGET : PASS_TARGET,
    required: PASS_REQUIRED,
    weak,
    firstPassDay,
    lastPassDay: completed.at(-1)?.day || firstPassDay,
    sessions,
    today,
  };
}
