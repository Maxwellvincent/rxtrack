// Predicted vs real score: compare the app's projected score (Today → Projected,
// engine of shell/features/today/projectedScore.js) with each school exam or quiz
// result. No AI call.
//
// The projection is a live number, so RxTrack keeps one snapshot per block per
// day (kv `rxt-score-projections-v1`: { [blockId]: { [YYYY-MM-DD]: snapshot } }).
// A result is matched to the latest snapshot dated before the result date, at
// most MAX_SNAPSHOT_AGE_DAYS earlier. A result with no such snapshot falls back
// to the first snapshot on or up to AFTER_EXAM_DAYS after the exam date, shown as
// "after the exam" because later practice may already be in it.

const DAY = 86_400_000;
export const MAX_SNAPSHOTS_PER_BLOCK = 120;
export const MAX_SNAPSHOT_AGE_DAYS = 14;
export const AFTER_EXAM_DAYS = 3;

const dayMs = (date) => Date.parse(`${date}T00:00:00Z`);
const round1 = (n) => Math.round(Number(n) * 10) / 10;

/** Projection result (score 0-1) to a stored snapshot (percent, 1 decimal). */
export function projectionSnapshot(projection, { date, at = Date.now() } = {}) {
  if (!projection || !Number.isFinite(projection.score) || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return null;
  return {
    date,
    percent: round1(projection.score * 100),
    coverage: round1((projection.coverage || 0) * 100),
    answered: projection.answered || 0,
    objectives: projection.objectives || 0,
    at,
  };
}

/**
 * Add one day's snapshot for a block. Returns the same object when nothing
 * changed (same percent and coverage for that day), so callers can skip a write.
 */
export function withProjectionSnapshot(store = {}, blockId, snapshot) {
  if (!blockId || !snapshot) return store;
  const block = store?.[blockId] || {};
  const prev = block[snapshot.date];
  if (prev && prev.percent === snapshot.percent && prev.coverage === snapshot.coverage) return store;
  const days = Object.keys({ ...block, [snapshot.date]: true }).sort();
  const keep = new Set(days.slice(-MAX_SNAPSHOTS_PER_BLOCK));
  const next = {};
  for (const day of days) if (keep.has(day)) next[day] = day === snapshot.date ? snapshot : block[day];
  return { ...(store || {}), [blockId]: next };
}

/** Latest snapshot for a block dated before `resultDate`, within the age limit. */
export function projectionBefore(store = {}, blockId, resultDate, { maxAgeDays = MAX_SNAPSHOT_AGE_DAYS } = {}) {
  const end = dayMs(resultDate);
  if (!Number.isFinite(end)) return null;
  const candidates = Object.values(store?.[blockId] || {})
    .filter((snap) => snap && Number.isFinite(dayMs(snap.date)) && dayMs(snap.date) < end && dayMs(snap.date) >= end - maxAgeDays * DAY)
    .sort((a, b) => dayMs(b.date) - dayMs(a.date));
  return candidates[0] || null;
}

/** First snapshot on or shortly after the result date (fallback when none came before). */
export function projectionAfter(store = {}, blockId, resultDate, { maxDays = AFTER_EXAM_DAYS } = {}) {
  const start = dayMs(resultDate);
  if (!Number.isFinite(start)) return null;
  const candidates = Object.values(store?.[blockId] || {})
    .filter((snap) => snap && Number.isFinite(dayMs(snap.date)) && dayMs(snap.date) >= start && dayMs(snap.date) <= start + maxDays * DAY)
    .sort((a, b) => dayMs(a.date) - dayMs(b.date));
  return candidates[0] || null;
}

/**
 * One row per school result of the block, newest first:
 * { id, name, kind, date, actual, predicted, predictedDate, basis, gap }
 * basis: "before" (snapshot before the exam), "after" (snapshot from the exam day
 * or just after) or null (no projection). gap = actual - predicted, in points.
 * summary: mean signed and absolute gap over rows with a "before" prediction.
 */
export function predictedVsActual(results = [], store = {}, blockId) {
  const rows = (results || [])
    .filter((result) => result && result.blockId === blockId && Number.isFinite(Number(result.percent)) && /^\d{4}-\d{2}-\d{2}$/.test(result.date || ""))
    .map((result) => {
      const before = projectionBefore(store, blockId, result.date);
      const entered = before ? null : projectionAfter(store, blockId, result.date);
      const snap = before || entered;
      const actual = Number(result.percent);
      return {
        id: result.id || `${result.kind}:${result.date}:${result.name}`,
        name: result.name || "School result",
        kind: result.kind || "exam",
        date: result.date,
        actual,
        predicted: snap ? snap.percent : null,
        predictedDate: snap?.date || null,
        coverage: snap?.coverage ?? null,
        basis: before ? "before" : entered ? "after" : null,
        gap: snap ? round1(actual - snap.percent) : null,
      };
    })
    .sort((a, b) => dayMs(b.date) - dayMs(a.date));
  const matched = rows.filter((row) => row.basis === "before");
  const summary = matched.length ? {
    count: matched.length,
    meanGap: round1(matched.reduce((sum, row) => sum + row.gap, 0) / matched.length),
    meanAbsGap: round1(matched.reduce((sum, row) => sum + Math.abs(row.gap), 0) / matched.length),
  } : null;
  return { rows, summary };
}

/** "Real 78% vs predicted 72% · +6 (app under-predicted)" */
export function gapWords(gap) {
  if (gap == null) return "";
  if (Math.abs(gap) < 2) return "about right";
  return gap > 0 ? `you beat the prediction by ${Math.abs(gap)}` : `${Math.abs(gap)} below the prediction`;
}
