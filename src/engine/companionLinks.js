import { objectivePracticePlan } from "./objectivePractice.js";

/**
 * Lecture Companion phase 3: links between lectures in a block. A unit is
 * related to another lecture when the unit's objectives and title share at
 * least two distinctive terms with that lecture's objectives (terms used in at
 * most a third of the block's lectures, so "patient" or "describe" never link).
 */

const STOP = new Set("about above after again against also among apply assess based basic between both cause caused causes clinical common compare contrast define describe determine development differentiate discuss distinguish effect effects explain factors features following function functions identify include including involved list major manage management mechanism mechanisms normal outline patient patients present presentation process recognize related relationship relevant role roles selected several signs specific structure structures summarize symptoms their these through treatment types understand using various which while within would".split(" "));
export function conceptTerms(text) {
  return new Set(String(text || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]+/g, " ").split(/[\s-]+/)
    .map(w => w.replace(/(ies)$/, "y").replace(/(?<=[a-z]{4})s$/, "")).filter(w => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)));
}
const textOf = o => o?.objective || o?.text || o?.title || "";

/** { lectureId → Set(terms) } and how many lectures use each term. */
export function blockTermIndex(blockObjectives = []) {
  const byLecture = new Map();
  for (const o of blockObjectives) {
    if (!o?.linkedLecId) continue;
    const set = byLecture.get(o.linkedLecId) || new Set();
    conceptTerms(textOf(o)).forEach(t => set.add(t));
    byLecture.set(o.linkedLecId, set);
  }
  const df = new Map();
  for (const set of byLecture.values()) for (const t of set) df.set(t, (df.get(t) || 0) + 1);
  return { byLecture, df, lectureCount: byLecture.size };
}

/**
 * Related lectures for each unit: [{ lectureId, label, terms, objectives }] (top 3),
 * where objectives are the other lecture's objectives that share a term.
 */
export function relatedLecturesForUnits({ units = [], objectives = [], blockObjectives = [], lectureId, lectures = [], labelOf = l => l?.title || l?.id }) {
  const index = blockTermIndex(blockObjectives);
  // A shared term is in at least 2 lectures by definition; above a third of the block it is too common to link.
  const limit = Math.max(2, Math.floor(index.lectureCount / 3));
  const distinctive = t => (index.df.get(t) || 0) <= limit;
  const byLecture = new Map();
  for (const o of blockObjectives) if (o?.linkedLecId && o.linkedLecId !== lectureId) byLecture.set(o.linkedLecId, [...(byLecture.get(o.linkedLecId) || []), o]);
  const out = {};
  for (const u of units) {
    const mine = new Set([...conceptTerms(u.title), ...objectives.filter(o => u.objectiveIds.includes(o.id)).flatMap(o => [...conceptTerms(textOf(o))])].filter(distinctive));
    const rows = [];
    for (const [otherId, objs] of byLecture) {
      const shared = [...(index.byLecture.get(otherId) || [])].filter(t => mine.has(t));
      if (shared.length < 2) continue;
      const lecture = lectures.find(l => l?.id === otherId);
      rows.push({ lectureId: otherId, label: lecture ? labelOf(lecture) : "another lecture", terms: shared.slice(0, 4), objectives: objs.filter(o => [...conceptTerms(textOf(o))].some(t => shared.includes(t))) });
    }
    out[u.id] = rows.sort((a, b) => b.terms.length - a.terms.length).slice(0, 3);
  }
  return out;
}

/** Weak or untested-after-misses objectives from related lectures (for an optional integration focus). */
export function relatedWeakSpots(related = {}, evidence = {}) {
  const seen = new Map();
  for (const rows of Object.values(related)) for (const r of rows) for (const o of r.objectives) if (!seen.has(o.id)) seen.set(o.id, { o, label: r.label });
  if (!seen.size) return [];
  const plan = objectivePracticePlan([...seen.values()].map(x => x.o), evidence);
  return plan.rows.filter(r => r.attempts > 0 && !r.ready && (r.state === "struggling" || (r.correct || 0) / r.attempts < 0.8))
    .map(r => ({ objective: seen.get(r.id).o, label: seen.get(r.id).label })).slice(0, 6);
}

export function relatedFocusNote(spots = []) {
  if (!spots.length) return "";
  return `Integration with related weak spots from other lectures in this block (use only where this lecture's content genuinely connects; at least one item should integrate them):\n${spots.map(s => `- ${s.label}: ${textOf(s.objective)}`).join("\n")}`;
}
