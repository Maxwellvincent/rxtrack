import { unitCoverage, unitMastery, recallDue, formatCountdown, retentionStatus } from "./lectureCompanion.js";
import { isIndependentAttempt } from "./practiceAssistance.js";

/**
 * Lecture Companion phase 2: misconception tracking, weakness retest, the
 * mastery dashboard (unit rows + objective matrix) and the Lecture Mastery Exam.
 * Pure functions over the companion record, objective plan rows and learner
 * evidence (stores/learnerEvidence.js projection: learningJournal holds
 * independent answer events with learningContext.selected / keyed on misses).
 */

const norm = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const idsOf = event => (event.objectiveIds || (event.objectiveId ? [event.objectiveId] : [])).map(String);

/**
 * A misconception is a recurring wrong association: the same wrong choice text
 * picked on two or more different questions for this lecture's objectives.
 * Resolved once every objective it touched has a correct independent answer
 * after the last time it was picked.
 */
export function recurringMisconceptions(evidence = {}, objectives = []) {
  const ids = new Set(objectives.map(o => String(o.id)));
  const events = (evidence.learningJournal || evidence.evidenceJournal || [])
    .filter(e => isIndependentAttempt(e) && idsOf(e).some(id => ids.has(id)));
  const groups = new Map();
  for (const e of events) {
    const selected = e.learningContext?.selected;
    if (e.correct || !selected || norm(selected).length < 3) continue;
    const key = norm(selected);
    const g = groups.get(key) || { key, selected, keyed: new Map(), questions: new Set(), objectiveIds: new Set(), lastAt: 0 };
    g.questions.add(e.questionKey || e.eventId || `${e.at}`);
    idsOf(e).filter(id => ids.has(id)).forEach(id => g.objectiveIds.add(id));
    if (e.learningContext?.keyed) g.keyed.set(norm(e.learningContext.keyed), e.learningContext.keyed);
    g.lastAt = Math.max(g.lastAt, Number(e.at) || 0);
    groups.set(key, g);
  }
  return [...groups.values()].filter(g => g.questions.size >= 2).map(g => {
    const objectiveIds = [...g.objectiveIds];
    const resolved = objectiveIds.every(id => events.some(e => e.correct && (Number(e.at) || 0) > g.lastAt && idsOf(e).includes(id)));
    return { key: g.key, selected: g.selected, keyed: [...g.keyed.values()].slice(0, 3), count: g.questions.size, objectiveIds, lastAt: g.lastAt, resolved };
  }).sort((a, b) => Number(a.resolved) - Number(b.resolved) || b.count - a.count || b.lastAt - a.lastAt);
}

/** Objectives with open gaps, misconception objectives first, then struggling, then developing. */
export function weakObjectives(objectives = [], planRows = [], misconceptions = []) {
  const open = new Set(misconceptions.filter(m => !m.resolved).flatMap(m => m.objectiveIds));
  const rank = o => {
    const row = planRows.find(r => r.id === o.id);
    if (open.has(String(o.id))) return 0;
    if (!row?.attempts || row.ready) return null;
    if (row.state === "struggling" || (row.correct || 0) / row.attempts < 0.6) return 1;
    return 2;
  };
  return objectives.map(o => ({ o, r: rank(o) })).filter(x => x.r != null).sort((a, b) => a.r - b.r).map(x => x.o);
}

const misconceptionLines = misconceptions => misconceptions.filter(m => !m.resolved).slice(0, 4)
  .map(m => `- Picked "${m.selected}" on ${m.count} questions${m.keyed.length ? ` when the answer was "${m.keyed.join('" / "')}"` : ""}: write an item where "${m.selected}" is a tempting distractor and the discriminating feature decides.`);

const explanationLines = explained => explained.slice(0, 4).map(({ concept, missed, mixups }) => `- ${concept.name}: ${[
  missed.length ? `could not explain "${missed.slice(0, 3).join('"; "')}"` : "", ...mixups.slice(0, 2).map(m => `wrote "${m.said}" (correct: ${m.fix})`)].filter(Boolean).join("; ")}`);

export function weaknessRetestNote(misconceptions = [], explained = []) {
  const lines = misconceptionLines(misconceptions);
  return ["Weakness retest on unresolved gaps: fresh clinical scenarios that test the same relationship from a different angle (new patient, different presentation, or the reverse direction: finding to mechanism and mechanism to finding). Never repeat or lightly reword an earlier question.",
    lines.length ? `Recurring wrong associations to target first:\n${lines.join("\n")}` : "",
    explained.length ? `Concepts the learner could not explain in writing; test these relationships:\n${explanationLines(explained).join("\n")}` : ""].filter(Boolean).join("\n");
}

/**
 * Weakness retest launch: null when nothing is open. explained: concepts whose
 * latest written explanation was weak (weakExplanations in engine/explain.js).
 */
export function weaknessRetest(objectives, planRows, misconceptions, units = [], explained = []) {
  const weakExplained = explained.filter(({ concept }) => objectives.some(o => concept.objectiveIds?.includes(String(o.id))));
  const weak = [...new Set([...weakObjectives(objectives, planRows, misconceptions),
    ...objectives.filter(o => weakExplained.some(({ concept }) => concept.objectiveIds.includes(String(o.id))))])];
  if (!weak.length) return null;
  const ranges = id => {
    const own = units.filter(u => u.objectiveIds.includes(id)).map(u => [u.start, u.end]);
    return own.length ? own : weakExplained.filter(({ concept }) => concept.pages && concept.objectiveIds.includes(String(id))).map(({ concept }) => concept.pages);
  };
  return {
    count: Math.min(10, Math.max(3, weak.length * 2)),
    objectives: weak.map(o => (ranges(o.id).length ? { ...o, _pageRanges: ranges(o.id) } : o)),
    note: weaknessRetestNote(misconceptions, weakExplained),
  };
}

/** Lecture Mastery Exam: 15–25 questions covering every objective, earlier misses and misconceptions first. */
export function masteryExamPlan(objectives = [], planRows = [], misconceptions = []) {
  if (!objectives.length) return null;
  const weak = weakObjectives(objectives, planRows, misconceptions);
  const ordered = [...weak, ...objectives.filter(o => !weak.includes(o))];
  const count = Math.min(25, Math.max(15, objectives.length * 3));
  const lines = misconceptionLines(misconceptions);
  return { count, objectives: ordered, note: [
    `Lecture Mastery Exam (${count} questions): cover every listed objective at least once; weight earlier misses and weak objectives with fresh retests (new scenarios, never a reworded earlier item); mix identification, mechanism, forward and reverse clinical application and discrimination between similar conditions; exam-style vignettes.`,
    lines.length ? `Recurring wrong associations to retest:\n${lines.join("\n")}` : ""].filter(Boolean).join("\n") };
}

/** Unit rows for the dashboard: coverage, mastery, retention and the next action. */
export function unitDashboardRows(units = [], progress = {}, planRows = [], now = Date.now()) {
  return units.map(u => {
    const p = progress?.[u.id] || {};
    const coverage = unitCoverage(progress, u.id);
    const mastery = unitMastery(u, planRows);
    const recall = p.recall;
    let next;
    if (coverage === "unstudied") next = { key: "study", label: "Study this unit" };
    else if (recallDue(recall, now)) next = { key: "recall", label: "⏰ Recall check due" };
    else if (!p.reconstruction) next = { key: "rebuild", label: "Rebuild from memory" };
    else if (mastery.total && !mastery.attempts) next = { key: "quiz", label: "Quiz this unit" };
    else if (mastery.mark === "⚠" || mastery.mark === "◐") next = { key: "retest", label: "Retest weaknesses" };
    else if (coverage !== "covered") next = { key: "cover", label: "Mark covered after checking" };
    else if (recall?.dueAt) next = { key: "wait", label: `Next recall in ${formatCountdown(recall.dueAt - now)}` };
    else next = { key: "done", label: recall?.done ? `✓ ${retentionStatus(recall).label}` : "✓ Nothing due" };
    return { unit: u, coverage, mastery, recall, next };
  });
}

export const MATRIX_COLUMNS = [
  { key: "studied", label: "Studied" },
  { key: "reconstructed", label: "Reconstructed" },
  { key: "tested", label: "Tested" },
  { key: "applied", label: "Applied" },
  { key: "retained", label: "Retained" },
];

/**
 * Objective × studied / reconstructed / tested / applied / retained.
 * studied: a linked unit is in progress or covered; reconstructed: a linked
 * unit's rebuild scored ≥ 70%; tested: any question answered; applied: a
 * correct second- or third-order (clinical application) answer; retained: a
 * linked unit finished its recall schedule (or passed a third check, when longer
 * intervals are configured).
 */
export function objectiveMatrix(objectives = [], units = [], progress = {}, planRows = [], evidence = {}) {
  return objectives.map(o => {
    const owners = units.filter(u => u.objectiveIds.includes(o.id));
    const row = planRows.find(r => r.id === o.id);
    const levels = evidence?.objectives?.[o.id]?.orderLevels || {};
    const cells = {
      studied: owners.some(u => unitCoverage(progress, u.id) !== "unstudied"),
      reconstructed: owners.some(u => (progress?.[u.id]?.reconstruction?.score ?? 0) >= 0.7),
      tested: Boolean(row?.attempts),
      applied: ["second-order", "third-order"].some(k => (levels[k]?.correct || 0) > 0),
      retained: owners.some(u => { const r = progress?.[u.id]?.recall; return r?.done || (r?.history || []).some(h => h.passed && h.step >= 2); }),
    };
    return { objective: o, owners, cells, ready: Boolean(row?.ready) };
  });
}

/**
 * Miss reasons (error codes) the learner picked on this lecture's questions,
 * replayed from the reflection journal: { questionKey → Set(reason) } plus the
 * time each label was last set, for the export and error-code trends.
 */
export function lectureReflections(evidence = {}, objectives = []) {
  const ids = new Set(objectives.map(o => String(o.id)));
  const keys = new Set((evidence.evidenceJournal || evidence.learningJournal || []).filter(e => idsOf(e).some(id => ids.has(id))).map(e => e.questionKey).filter(Boolean));
  const byQuestion = new Map();
  for (const e of evidence.reflectionJournal || []) {
    if (!e?.questionKey || !keys.has(e.questionKey)) continue;
    const labels = byQuestion.get(e.questionKey) || new Map();
    if (e.previousReason) labels.delete(e.previousReason);
    if (e.reason) labels.set(e.reason, Number(e.at) || 0);
    byQuestion.set(e.questionKey, labels);
  }
  const events = [...byQuestion.entries()].flatMap(([questionKey, labels]) => [...labels.entries()].map(([reason, at]) => ({ questionKey, reason, at })));
  const counts = events.reduce((m, e) => ({ ...m, [e.reason]: (m[e.reason] || 0) + 1 }), {});
  return { events, counts };
}
