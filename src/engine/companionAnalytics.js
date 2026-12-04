import { isIndependentAttempt } from "./practiceAssistance.js";
import { unitCoverage } from "./lectureCompanion.js";

/**
 * Lecture Companion phase 3: learning analytics over time, per lecture or per
 * block. Periods are days while the data spans three weeks or less, else
 * weeks (Monday start). Every series is counts, never colour alone.
 */

const DAY = 86400000;
const idsOf = e => (e.objectiveIds || (e.objectiveId ? [e.objectiveId] : [])).map(String);
const localDay = at => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
const weekStart = at => { const d = new Date(localDay(at)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
const fmt = (ms, mode) => { const d = new Date(ms); const md = `${d.getMonth() + 1}/${d.getDate()}`; return mode === "week" ? `Week of ${md}` : md; };

/**
 * @param answers evidence events ({at, correct, assisted, objectiveIds})
 * @param reflections [{at, reason}] miss-reason labels
 * @param checks [{at, passed}] recall checks
 * @param covered [{at, slides}] units marked covered
 * @param totalSlides slides in scope (for coverage %), or null for a unit count
 */
export function learningTrends({ answers = [], reflections = [], checks = [], covered = [], totalSlides = null, now = Date.now(), maxPeriods = 8 } = {}) {
  const times = [...answers, ...reflections, ...checks, ...covered].map(e => Number(e.at)).filter(Number.isFinite);
  if (!times.length) return { mode: "day", rows: [] };
  const first = Math.min(...times);
  const mode = now - first <= 21 * DAY ? "day" : "week";
  const keyOf = at => (mode === "day" ? localDay(at) : weekStart(at));
  const rows = new Map();
  const row = key => rows.get(key) || rows.set(key, { key, label: fmt(key, mode), independent: { n: 0, correct: 0 }, assisted: { n: 0, correct: 0 }, recall: { n: 0, passed: 0 }, codes: {}, coveredSlides: 0, coveredUnits: 0 }).get(key);
  for (const a of answers) { if (!Number.isFinite(Number(a.at))) continue; const r = row(keyOf(a.at)); const bucket = isIndependentAttempt(a) ? r.independent : r.assisted; bucket.n++; if (a.correct) bucket.correct++; }
  for (const c of checks) { if (!Number.isFinite(Number(c.at))) continue; const r = row(keyOf(c.at)); r.recall.n++; if (c.passed) r.recall.passed++; }
  for (const f of reflections) { if (!Number.isFinite(Number(f.at)) || !f.reason) continue; const r = row(keyOf(f.at)); r.codes[f.reason] = (r.codes[f.reason] || 0) + 1; }
  for (const c of covered) { if (!Number.isFinite(Number(c.at))) continue; const r = row(keyOf(c.at)); r.coveredSlides += c.slides || 0; r.coveredUnits++; }
  let slides = 0, units = 0;
  const all = [...rows.values()].sort((a, b) => a.key - b.key).map(r => {
    slides += r.coveredSlides; units += r.coveredUnits;
    return { ...r, coverage: { units, slides, pct: totalSlides ? Math.min(100, Math.round((100 * slides) / totalSlides)) : null } };
  });
  return { mode, rows: all.slice(-maxPeriods) };
}

export const pctOf = (num, n) => (n ? Math.round((100 * num) / n) : null);

/** "↑ from 55% to 72%" style change between the first and last periods with data. */
export function trendWords(rows, pick) {
  const vals = rows.map(pick).filter(v => v != null);
  if (vals.length < 2) return null;
  const [a, b] = [vals[0], vals.at(-1)];
  return b > a + 2 ? `↑ up from ${a}% to ${b}%` : b < a - 2 ? `↓ down from ${a}% to ${b}%` : `→ steady around ${b}%`;
}

/** Inputs for one lecture, from its companion record and the learner evidence. */
export function lectureTrendInputs({ objectives = [], evidence = {}, reflections = [], units = [], progress = {}, totalSlides = null }) {
  const ids = new Set(objectives.map(o => String(o.id)));
  return {
    answers: (evidence.evidenceJournal || []).filter(e => idsOf(e).some(id => ids.has(id))),
    reflections,
    checks: units.flatMap(u => (progress?.[u.id]?.recall?.history || []).map(h => ({ at: h.at, passed: h.passed }))),
    covered: units.filter(u => unitCoverage(progress, u.id) === "covered").map(u => ({ at: progress[u.id].coveredAt || progress[u.id].recall?.startedAt, slides: u.end - u.start + 1 })),
    totalSlides,
  };
}

/** Inputs for a block, from the block's objectives and the cross-lecture recall index. */
export function blockTrendInputs({ blockObjectives = [], evidence = {}, reflections = [], recallEntries = {}, lectureIds = [] }) {
  const ids = new Set(blockObjectives.map(o => String(o.id)));
  const lectures = new Set(lectureIds);
  const entries = Object.values(recallEntries || {}).filter(e => lectures.has(e.lectureId));
  return {
    answers: (evidence.evidenceJournal || []).filter(e => idsOf(e).some(id => ids.has(id))),
    reflections,
    checks: entries.flatMap(e => e.checks || []),
    covered: entries.filter(e => e.coveredAt).map(e => ({ at: e.coveredAt, slides: e.slides || 0 })),
    totalSlides: null,
  };
}
