// Lecture Companion: a lecture split into conceptual units (slide ranges mapped
// to objectives), studied one at a time: read → close and reconstruct → verify
// against the slides → quiz the unit → progress. Coverage (what was studied)
// and mastery (what was shown on questions) are tracked separately.
import { isObjectiveIndexText } from "./schoolAlignment.js";

export const COVERAGE = { unstudied: "Unstudied", in_progress: "In progress", covered: "Covered" };
export const COVERAGE_MARK = { unstudied: "○", in_progress: "◐", covered: "✓" };
export const FRAMEWORKS = {
  pathology: ["Etiology", "Pathophysiology", "Clinical manifestations", "Diagnosis", "Management"],
  neuroanatomy: ["Origin", "Pathway", "Crossing", "Destination", "Function", "Lesion", "Clinical presentation"],
  pharmacology: ["Drug class", "Target", "Mechanism", "Physiological effect", "Indications", "Adverse effects"],
  physiology: ["Normal function", "Regulation", "Mechanism", "What happens when it fails"],
};

/** Slides of a lecture's text (pages are separated by form feeds). 1-based numbers. */
export function lecturePages(text) {
  const parts = String(text || "").split(/\f/);
  return parts.map((page, index) => ({ n: index + 1, text: page.trim() }));
}

const objectiveLabel = o => `${o.code ? `${o.code} ` : ""}${o.objective || o.text || o.title || ""}`.trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

export const SEGMENT_SYSTEM = "You are a medical educator. Split a lecture into conceptual study units. Group slides by concept (a disease, a pathway, a drug class), never by a fixed slide count. Reply with JSON only.";

/** Prompt asking for conceptual units over the lecture's slides. */
export function segmentPrompt({ title, pages, objectives = [] }) {
  const slides = pages.map(p => `[Slide ${p.n}] ${clip(p.text.replace(/\s+/g, " "), isObjectiveIndexText(p.text) ? 120 : 420) || "(no text)"}`).join("\n");
  const objs = objectives.map(o => `- id=${o.id}: ${clip(objectiveLabel(o), 220)}`).join("\n");
  return `Lecture: ${title}
Slides: ${pages.length}

Objectives:
${objs || "(none listed)"}

${slides}

Return {"units":[{"title":"short concept name","start":first slide number,"end":last slide number,"objectiveIds":["objective ids this unit teaches"],"framework":"pathology|neuroanatomy|pharmacology|physiology"}]}.
Rules: units are contiguous, in slide order, cover every slide from 1 to ${pages.length} with no overlap; title/objective/outline slides join the first unit; 4–12 units for a typical lecture; a unit is usually 2–8 slides but follow the concepts; use only objective ids listed above.`;
}

const unitId = () => `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Clean units into contiguous, non-overlapping, in-order ranges that cover
 * slides 1..pageCount. Unknown objective ids are dropped.
 */
export function normalizeUnits(raw, pageCount, objectives = []) {
  const valid = new Set(objectives.map(o => o.id));
  const list = (Array.isArray(raw) ? raw : [])
    .map(u => ({ title: String(u?.title || "").trim().slice(0, 80), start: Math.round(Number(u?.start)), end: Math.round(Number(u?.end)),
      objectiveIds: [...new Set((Array.isArray(u?.objectiveIds) ? u.objectiveIds : []).filter(id => valid.has(id)))],
      framework: FRAMEWORKS[u?.framework] ? u.framework : null, id: u?.id || null }))
    .filter(u => u.title && Number.isFinite(u.start) && Number.isFinite(u.end))
    .map(u => ({ ...u, start: Math.max(1, Math.min(pageCount, Math.min(u.start, u.end))), end: Math.max(1, Math.min(pageCount, Math.max(u.start, u.end))) }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (!pageCount) return [];
  const out = [];
  let next = 1;
  for (const u of list) {
    if (u.end < next) continue; // fully inside an earlier unit
    const start = next, end = u.end;
    out.push({ id: u.id || unitId(), title: u.title, start, end, objectiveIds: u.objectiveIds, framework: u.framework });
    next = end + 1;
  }
  if (next <= pageCount) {
    if (out.length) out[out.length - 1].end = pageCount;
    else out.push({ id: unitId(), title: "Whole lecture", start: 1, end: pageCount, objectiveIds: [...valid], framework: null });
  }
  return out;
}

/** Fallback when the AI is unavailable: fixed-size groups the learner can then merge or split. */
export function fallbackUnits(pageCount, objectives = [], size = 5) {
  const units = [];
  for (let start = 1; start <= pageCount; start += size) {
    const end = Math.min(pageCount, start + size - 1);
    units.push({ title: `Slides ${start}–${end}`, start, end, objectiveIds: [] });
  }
  return normalizeUnits(units, pageCount, objectives);
}

export function mergeWithNext(units, index) {
  if (index < 0 || index >= units.length - 1) return units;
  const a = units[index], b = units[index + 1];
  const merged = { ...a, title: `${a.title} + ${b.title}`.slice(0, 80), end: b.end, objectiveIds: [...new Set([...a.objectiveIds, ...b.objectiveIds])] };
  return [...units.slice(0, index), merged, ...units.slice(index + 2)];
}

/** Split a unit so `atSlide` starts the second half. */
export function splitUnit(units, index, atSlide) {
  const u = units[index];
  if (!u || atSlide <= u.start || atSlide > u.end) return units;
  const first = { ...u, end: atSlide - 1 };
  const second = { ...u, id: unitId(), title: `${u.title} (part 2)`.slice(0, 80), start: atSlide };
  return [...units.slice(0, index), first, second, ...units.slice(index + 1)];
}

/**
 * Set a unit's slide range. Units it swallows are absorbed (their objectives
 * join it), overlapping neighbours are trimmed, and any hole it leaves is
 * filled by the neighbour on that side, so ranges stay contiguous over 1..pageCount.
 */
export function setUnitRange(units, index, start, end, pageCount) {
  const u = units[index];
  if (!u || !pageCount) return units;
  start = Math.max(1, Math.min(pageCount, Math.round(start))); end = Math.max(start, Math.min(pageCount, Math.round(end)));
  const target = { ...u, start, end, objectiveIds: [...u.objectiveIds] };
  const out = [target];
  units.forEach((x, i) => {
    if (i === index) return;
    if (x.start >= start && x.end <= end) { target.objectiveIds = [...new Set([...target.objectiveIds, ...x.objectiveIds])]; return; }
    if (x.start < start && x.end > end) { out.push({ ...x, end: start - 1 }, { ...x, id: unitId(), title: `${x.title} (cont.)`.slice(0, 80), start: end + 1 }); return; }
    if (x.start < start && x.end >= start) out.push({ ...x, end: start - 1 });
    else if (x.start <= end && x.end > end) out.push({ ...x, start: end + 1 });
    else out.push(x);
  });
  const sorted = out.sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i].start - sorted[i - 1].end - 1;
    if (gap <= 0) continue;
    if (sorted[i - 1] === target) sorted[i] = { ...sorted[i], start: sorted[i - 1].end + 1 };
    else sorted[i - 1] = { ...sorted[i - 1], end: sorted[i].start - 1 };
  }
  sorted[0] = { ...sorted[0], start: 1 };
  sorted[sorted.length - 1] = { ...sorted[sorted.length - 1], end: pageCount };
  return sorted;
}

export function renameUnit(units, index, title) {
  return units.map((u, i) => (i === index ? { ...u, title: String(title || "").trim().slice(0, 80) || u.title } : u));
}

/** Slide text for a unit, with slide labels. */
export function unitText(unit, pages, budget = 9000) {
  return pages.filter(p => p.n >= unit.start && p.n <= unit.end && p.text)
    .map(p => `[Slide ${p.n}]\n${p.text}`).join("\n\n").slice(0, budget);
}

export function unitCoverage(progress = {}, unitIdValue) {
  return progress?.[unitIdValue]?.coverage || "unstudied";
}

/**
 * Mastery shown on questions for a unit's objectives (from objectivePracticePlan
 * rows). Never inferred from coverage.
 */
export function unitMastery(unit, planRows = []) {
  const rows = planRows.filter(r => unit.objectiveIds.includes(r.id));
  if (!rows.length) return { label: "No objectives linked", mark: "—", attempts: 0, ready: 0, total: 0, accuracy: null };
  const attempts = rows.reduce((n, r) => n + (r.attempts || 0), 0);
  const correct = rows.reduce((n, r) => n + (r.correct || 0), 0);
  const ready = rows.filter(r => r.ready).length;
  const struggling = rows.some(r => r.state === "struggling");
  const accuracy = attempts ? correct / attempts : null;
  const base = { attempts, ready, total: rows.length, accuracy };
  if (!attempts) return { ...base, label: "Not assessed", mark: "○" };
  if (ready === rows.length) return { ...base, label: "Demonstrated", mark: "✓" };
  if (struggling || (accuracy != null && accuracy < 0.6)) return { ...base, label: "Needs reinforcement", mark: "⚠" };
  return { ...base, label: "Developing", mark: "◐" };
}

/** Index of the unit to work on: the saved current one, else the first not covered. */
export function currentUnitIndex(units, state = {}) {
  const saved = units.findIndex(u => u.id === state.currentUnitId);
  if (saved >= 0) return saved;
  const open = units.findIndex(u => unitCoverage(state.progress, u.id) !== "covered");
  return open >= 0 ? open : 0;
}

export const VERIFY_SYSTEM = "You are a strict medical-school tutor. Compare a student's from-memory reconstruction with the lecture slides it covers. Judge only against the slides; label anything the slides do not support as unsupported, even if true. Reply with JSON only.";

export function verifyPrompt({ unit, slideText, explanation, objectives = [] }) {
  const frame = unit.framework && FRAMEWORKS[unit.framework] ? `Expected structure (${unit.framework}): ${FRAMEWORKS[unit.framework].join(" → ")}` : "";
  const objs = objectives.filter(o => unit.objectiveIds.includes(o.id)).map(o => `- ${clip(objectiveLabel(o), 220)}`).join("\n");
  return `Unit: ${unit.title} (slides ${unit.start}–${unit.end})
${frame}
Objectives for this unit:
${objs || "(none linked)"}

LECTURE SLIDES:
${slideText}

STUDENT RECONSTRUCTION (written from memory, slides hidden):
${explanation}

Return {"correct":["points the student got right"],"missing":[{"point":"testable point left out","slide":n}],"incorrect":[{"claim":"what the student wrote","fix":"what the slide says","slide":n}],"incomplete":[{"point":"mechanism or chain the student left half-done","fix":"the full chain from the slide","slide":n}],"unsupported":["claims the slides do not support"],"summary":"one sentence verdict"}.
Keep items short (≤ 25 words). Missing = important, testable content from these slides only. Use slide numbers from the labels.`;
}

const items = v => (Array.isArray(v) ? v : []);
const slideOf = (v, unit) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= unit.start && n <= unit.end ? n : null; };

export function normalizeVerify(raw, unit) {
  const text = v => String(v || "").trim();
  return {
    correct: items(raw?.correct).map(text).filter(Boolean).slice(0, 20),
    missing: items(raw?.missing).map(m => ({ point: text(m?.point ?? m), slide: slideOf(m?.slide, unit) })).filter(m => m.point).slice(0, 15),
    incorrect: items(raw?.incorrect).map(m => ({ claim: text(m?.claim), fix: text(m?.fix), slide: slideOf(m?.slide, unit) })).filter(m => m.claim || m.fix).slice(0, 10),
    incomplete: items(raw?.incomplete).map(m => ({ point: text(m?.point ?? m), fix: text(m?.fix), slide: slideOf(m?.slide, unit) })).filter(m => m.point).slice(0, 10),
    unsupported: items(raw?.unsupported).map(text).filter(Boolean).slice(0, 10),
    summary: text(raw?.summary).slice(0, 300),
  };
}

/** Share of checked points the reconstruction got right (0–1), or null when nothing was checked. */
export function reconstructionScore(result) {
  const good = result.correct.length;
  const bad = result.missing.length + result.incorrect.length + result.incomplete.length;
  return good + bad ? good / (good + bad) : null;
}

/** Coverage after an action on a unit. Covered needs a checked reconstruction. */
export function nextCoverage(current = "unstudied", action) {
  if (action === "covered") return "covered";
  if (action === "reset") return "unstudied";
  return current === "covered" ? "covered" : "in_progress";
}

/**
 * Miss reasons suggested from what is known without asking: a question whose
 * objectives sit only in units never studied is a coverage gap (U), not forgetting.
 */
export function suggestMissReasons(question, companion) {
  const ids = Array.isArray(question?.objectiveIds) ? question.objectiveIds : [];
  const units = companion?.units || [];
  if (!ids.length || !units.length) return [];
  const owners = units.filter(u => u.objectiveIds?.some(id => ids.includes(id)));
  if (owners.length && owners.every(u => unitCoverage(companion.progress, u.id) === "unstudied")) return ["unstudied"];
  return [];
}

/**
 * Objectives for a quiz on one unit, each limited to the slides it teaches
 * there (_pageRange, honored by withPartTargets). Broad objectives that span
 * the whole lecture keep only their parts on this unit's slides; one whose
 * known parts all sit elsewhere is left out.
 */
export function scopeObjectivesToUnit(objectives = [], unit) {
  const inUnit = part => Number(part?.page) >= unit.start && Number(part?.page) <= unit.end;
  const linked = objectives.filter(o => unit.objectiveIds.includes(o.id));
  const scoped = linked.filter(o => !o._parts?.some(p => p.page) || o._parts.some(inUnit));
  return (scoped.length ? scoped : linked).map(o => ({ ...o, _pageRange: [unit.start, unit.end] }));
}

// ── Spaced recall per unit ──
// After a unit is first rebuilt or marked covered, closed-book recall checks
// come due at growing intervals (minutes). Passing moves the unit one step out;
// missing moves it one step back, so the next check comes sooner.
// One question check at 15 min by default: longer-term memory is covered by the explain checks
// (engine/explainSchedule.js). More checks can be added in the interval editor.
export const DEFAULT_RECALL_MINUTES = [15];
export const RECALL_PASS = 0.7;
const MIN = 60000;

export function recallIntervals(value) {
  const list = (Array.isArray(value) ? value : []).map(Number).filter(n => Number.isFinite(n) && n > 0);
  return list.length ? list : DEFAULT_RECALL_MINUTES;
}

/** Parse "5, 15, 1d, 3d, 7 d, 2w" style input into minutes. */
export function parseRecallIntervals(text) {
  const unit = { m: 1, min: 1, h: 60, d: 1440, w: 10080 };
  const out = String(text || "").split(/[,;\s]+(?=\d)/).map(s => s.trim()).filter(Boolean).map(s => {
    const m = s.match(/^(\d+(?:\.\d+)?)\s*(min|m|h|d|w)?$/i);
    return m ? Math.round(Number(m[1]) * unit[(m[2] || "m").toLowerCase()]) : NaN;
  });
  return out.length && out.every(n => n > 0) ? out : null;
}

export function formatInterval(minutes) {
  if (minutes % 10080 === 0) return `${minutes / 10080} w`;
  if (minutes % 1440 === 0) return `${minutes / 1440} d`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

/** Start a unit's schedule if it has none: the first check is due one interval from now. */
export function startRecall(recall, now, minutes = DEFAULT_RECALL_MINUTES) {
  if (recall?.dueAt || recall?.done) return recall;
  return { step: 0, dueAt: now + recallIntervals(minutes)[0] * MIN, history: recall?.history || [], startedAt: now };
}

/** Whether an attempt now counts as the scheduled check (due, or within a minute of due). */
export const countsAsRecall = (recall, now) => Boolean(recall?.dueAt) && now >= recall.dueAt - MIN;
export const recallDue = (recall, now) => Boolean(recall?.dueAt) && now >= recall.dueAt;

/** Record a recall check (score 0–1) and move the schedule up or down. */
export function recordRecall(recall, { score, at, mode = "write-up" }, minutes = DEFAULT_RECALL_MINUTES) {
  const list = recallIntervals(minutes);
  const current = recall || { step: 0, history: [] };
  const passed = Number(score) >= RECALL_PASS;
  const history = [...(current.history || []), { at, score: Number(score) || 0, passed, mode, step: current.step || 0, independent: true }].slice(-20);
  const step = passed ? (current.step || 0) + 1 : Math.max(0, (current.step || 0) - 1);
  if (passed && step >= list.length) return { ...current, step, history, dueAt: null, done: true, doneAt: at, recalledAt: list };
  return { ...current, step, history, dueAt: at + list[Math.min(step, list.length - 1)] * MIN, done: false };
}

/** Retention for a unit from its recall checks (separate from coverage and question mastery). */
/** "Recalled at 5 and 15 min" / "Recalled at 5 min, 15 min and 1 d". */
export function recalledLabel(minutes = DEFAULT_RECALL_MINUTES) {
  const list = recallIntervals(minutes);
  const allMin = list.every(m => formatInterval(m).endsWith(" min"));
  const parts = allMin ? list.map(String) : list.map(formatInterval);
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `Recalled at ${joined}${allMin ? " min" : ""}`;
}

export function retentionStatus(recall, minutes = DEFAULT_RECALL_MINUTES) {
  const total = recallIntervals(minutes).length;
  if (!recall) return { mark: "○", label: "No recall yet", key: "none" };
  if (recall.done) return { mark: "✓", label: recalledLabel(recall.recalledAt || minutes), key: "verified" };
  const last = recall.history?.at(-1);
  if (last && !last.passed) return { mark: "⚠", label: `Slipping · step ${recall.step}/${total}`, key: "slipping" };
  return { mark: "◐", label: `Recall ${recall.step}/${total}`, key: "building" };
}

export function formatCountdown(ms) {
  if (ms <= 0) return "due now";
  const s = Math.ceil(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.round(s / 86400)} d`;
}
