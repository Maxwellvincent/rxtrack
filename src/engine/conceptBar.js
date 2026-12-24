// Concept bar: "Main concepts: 7 of 10 solid" for one lecture, from data the app
// already keeps (objective practice rows + the mastery ladder). No AI call.
//
// Each lecture objective is one main concept:
//   solid  — ready (objectivePractice), or climbed to Application or higher on the
//            mastery ladder (two verified independent applications) with no repair due
//   weak   — struggling (latest miss / under 60%), or a ladder repair is due
//   shaky  — answered, but neither solid nor weak yet
//   unseen — never answered independently
import { ladderForObjective } from "./masteryLadder.js";
import { lectureConceptBarFromConcepts } from "./lectureConcepts.js";

export const CONCEPT_STATUSES = ["solid", "shaky", "weak", "unseen"];
export const CONCEPT_MARK = { solid: "✓", shaky: "◐", weak: "✕", unseen: "○" };
export const CONCEPT_WORD = { solid: "solid", shaky: "shaky", weak: "weak", unseen: "not tested yet" };

const ORDER = { weak: 0, unseen: 1, shaky: 2, solid: 3 };

/** One objective's status from its practice row and ladder result. */
export function conceptStatus(row = {}, ladder = null) {
  if (!row.worked && !(row.attempts > 0)) return "unseen";
  if (row.state === "struggling" || ladder?.repairDue) return "weak";
  if (row.ready || (ladder && ladder.rung >= 2)) return "solid";
  return "shaky";
}

/**
 * Summarise a lecture's objectives.
 * rows: objectivePracticePlan(...).rows; objectives: the same objectives (for
 * _parts and _schoolEmphasis); evidence: learner evidence model.
 * Returns counts, the solid share and the concepts still to work on (weak first,
 * then unseen, then shaky; more school-tested concepts first within a status).
 */
export function lectureConceptBar(rows = [], { objectives = [], evidence = {}, now = Date.now(), examDate = null } = {}) {
  const byId = new Map((objectives || []).map((objective) => [objective.id, objective]));
  const counts = { solid: 0, shaky: 0, weak: 0, unseen: 0 };
  const concepts = (rows || []).filter((row) => row?.id).map((row) => {
    const objective = byId.get(row.id) || {};
    const ladder = ladderForObjective(evidence?.objectives?.[row.id], { now, examDate, parts: objective._parts || null });
    const status = conceptStatus(row, ladder);
    counts[status] += 1;
    return {
      id: row.id,
      code: row.code || "",
      text: row.text || objective.objective || objective.text || "",
      status,
      accuracy: row.accuracy ?? null,
      attempts: row.attempts || 0,
      emphasis: Number(objective._schoolEmphasis) || 0,
    };
  });
  const total = concepts.length;
  const toWork = concepts
    .filter((concept) => concept.status !== "solid")
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.emphasis - a.emphasis);
  return { total, counts, solidShare: total ? counts.solid / total : 0, concepts, toWork };
}

/** "7 of 10 solid · 2 weak · 1 not tested yet" */
export function conceptBarLabel(bar) {
  if (!bar?.total) return "";
  const extra = [
    bar.counts.weak ? `${bar.counts.weak} weak` : "",
    bar.counts.shaky ? `${bar.counts.shaky} shaky` : "",
    bar.counts.unseen ? `${bar.counts.unseen} not tested yet` : "",
  ].filter(Boolean);
  return [`${bar.counts.solid} of ${bar.total} solid`, ...extra].join(" · ");
}

/**
 * The bar a lecture shows: one entry per lecture concept when the lecture has an
 * extracted concept list (engine/lectureConcepts.js), else one per objective.
 * A concept with no answered questions borrows its linked objectives' status.
 * explanations: { conceptId: { score } } from written explanations (engine/explain.js).
 */
export function conceptBarFor(rows = [], { objectives = [], evidence = {}, now = Date.now(), examDate = null, lectureConcepts = null, questions = [], explanations = null } = {}) {
  const objectiveBar = lectureConceptBar(rows, { objectives, evidence, now, examDate });
  if (!lectureConcepts?.length) return objectiveBar;
  const objectiveStatus = new Map(objectiveBar.concepts.map((concept) => [String(concept.id), concept.status]));
  return lectureConceptBarFromConcepts(lectureConcepts, questions, { objectiveStatus, explanations: explanations || {} });
}
