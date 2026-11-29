/**
 * Objectives the quiz builder targeted but could not write an accepted
 * question for. A lecture whose extracted text is too thin (slides that are
 * images, a partial upload) leaves the same objectives uncovered quiz after
 * quiz, so its first pass can never complete. Recording each miss lets the
 * lecture page, Today and the Coverage tab say so instead of failing silently.
 *
 * Store shape: { objectives: { [objectiveId]: { lectureId, misses, firstMissAt, lastMissAt, reason } } }
 */
export const SOURCE_GAP_THRESHOLD = 2;

const idOf = objective => String(objective?.id || objective?.code || "");

/**
 * What one finished preparation run says about source support: objectives it
 * targeted but never covered (missed) and objectives that got a question
 * (covered). Returns null when the run says nothing about the source, e.g. a
 * provider outage or a cancelled run.
 */
export function sourceGapOutcome({ plan = [], questions = [], unsupportedIds = [], providerFailed = false, aborted = false } = {}) {
  if (providerFailed || aborted || !plan.length) return null;
  const covered = new Set(questions.flatMap(question => (question?.objectiveIds || []).map(String)));
  const unsupported = new Set([...unsupportedIds].map(String));
  const missed = [];
  for (const objective of plan) {
    const id = idOf(objective);
    if (!id || covered.has(id)) continue;
    missed.push({ id, reason: unsupported.has(id) ? "writer_reported_shortfall" : "no_accepted_question" });
  }
  return { missed, covered: [...covered] };
}

/** Apply one run's outcome. A covered objective's record is cleared. */
export function recordSourceGaps(store, { lectureId, outcome, at = Date.now() } = {}) {
  const current = store?.objectives || {};
  if (!outcome || !lectureId) return store || { objectives: {} };
  const next = { ...current };
  for (const id of outcome.covered || []) delete next[id];
  for (const { id, reason } of outcome.missed || []) {
    const previous = next[id];
    next[id] = {
      lectureId,
      misses: (previous?.misses || 0) + 1,
      firstMissAt: previous?.firstMissAt || at,
      lastMissAt: at,
      reason,
    };
  }
  return { objectives: next };
}

/**
 * This lecture's objectives that repeatedly could not be quizzed. Ignores an
 * objective that now has answers, and misses older than the lecture's last
 * re-extraction (`contentUpdatedAt`), since new text may support it.
 */
export function lectureSourceGaps(store, objectives = [], { evidence = {}, contentUpdatedAt = null, threshold = SOURCE_GAP_THRESHOLD } = {}) {
  const records = store?.objectives || {};
  const refreshedAt = contentUpdatedAt ? Date.parse(contentUpdatedAt) || Number(contentUpdatedAt) || 0 : 0;
  return objectives.filter(objective => {
    const record = records[idOf(objective)];
    if (!record || record.misses < threshold) return false;
    if (refreshedAt && record.lastMissAt <= refreshedAt) return false;
    return !(Number(evidence?.objectives?.[idOf(objective)]?.attempts) > 0);
  });
}

/** Lectures in a block with objectives that repeatedly could not be quizzed, most blocked first. */
export function blockSourceGapLectures(store, lectures = [], objectives = [], { evidence = {}, threshold = SOURCE_GAP_THRESHOLD } = {}) {
  return lectures.map(lecture => {
    const own = objectives.filter(objective => (objective?.linkedLecId || objective?.lectureId) === lecture.id);
    const blocked = lectureSourceGaps(store, own, { evidence, contentUpdatedAt: lecture.contentUpdatedAt, threshold });
    return { lecture, blocked, total: own.length };
  }).filter(row => row.blocked.length).sort((a, b) => b.blocked.length - a.blocked.length);
}
