import { isObjectiveIndexText } from "./schoolAlignment.js";

/**
 * Lecture Companion: study by a slide range you pick, and leave filler slides
 * (title, copyright/recording warnings, objective lists, reading lists,
 * "Questions?"/thank-you, blank) out of reading, checks, quizzes and coverage.
 * Slide numbers always stay the lecture's real numbers.
 */

export const FILLER_LABEL = { title: "title", warning: "warnings", objectives: "objectives", references: "reading lists", closing: "closing", blank: "blank" };

const lead = text => String(text || "").replace(/^\s*\d{1,3}\s+/, "").trim();
const letters = text => (String(text || "").match(/[a-z]/gi) || []).length;

/** What kind of filler a slide is, or null for a teaching slide. Text heuristics only. */
export function fillerKind(text, n, total = Infinity) {
  const raw = String(text || "");
  const t = lead(raw);
  const flat = t.replace(/\s+/g, " ");
  if (letters(flat) < 3) return "blank";
  // Import marker for a multi-part upload ("## Part 1 · file.pdf") or a slide that is only a file name.
  if (/^#{1,3}\s*part\s+\d+\b/i.test(flat) || /^[\w+%.()&\- ]+\.(pdf|pptx?|docx?)$/i.test(flat)) return "title";
  if (/^(copyright|disclaimer|notice|recording|confidential)\b/i.test(flat)
    || /protected by copyright|all rights reserved|may not be (copied|distributed|reproduced|shared)|this (lecture|session|presentation) (is|will be|was) (being )?recorded/i.test(flat)
    || (/^warning\b/i.test(flat) && !/black box/i.test(flat))
    || (flat.length <= 1500 && /emotionally challenging|safe and supportive|trigger warning|content (warning|note)\b|your well-?being matters/i.test(flat))) return "warning";
  if (/^((lecture|learning|session)\s+)?objectives\b|^aims? of (the )?(session|lecture)\b|^session aims?\b/i.test(flat) || isObjectiveIndexText(raw)) return "objectives";
  if (/^(recommended|suggested|further|required) reading\b|^(references|bibliography|works cited|reading list)\b/i.test(flat)) return "references";
  if (flat.length <= 160 && /^(any )?questions\b|^(thank you|thanks)\b|^connect with me\b|^contact( me| information)?\b|^the end\b/i.test(flat)) return "closing";
  if (n === 1 && (flat.length <= 400 || /\blecture\s*(no\.?|nb|\d)|\bmodule\s*:/i.test(flat.slice(0, 300)))) return "title";
  if (n <= 3 && flat.length <= 600 && /^basic principles of medicine\b|\blecture\s*(no\.?|nb)\s*:?\s*\d/i.test(flat.slice(0, 200)) && /\blecture\b/i.test(flat)) return "title";
  if (n > 3 && n < total && flat.length <= 200 && /^basic principles of medicine\b.*\blecture\b/i.test(flat)) return "title";
  return null;
}

/** Slides left out: Map real slide number → kind, minus the ones put back for this lecture. */
export function skippedSlides(pages = [], unskipped = []) {
  const back = new Set(unskipped.map(Number));
  const out = new Map();
  for (const p of pages) {
    const kind = fillerKind(p.text, p.n, pages.length);
    if (kind && !back.has(p.n)) out.set(p.n, kind);
  }
  return out;
}

/** Every slide a heuristic flags, including ones put back (for the "show" list). */
export function fillerCandidates(pages = []) {
  return pages.map(p => ({ n: p.n, kind: fillerKind(p.text, p.n, pages.length) })).filter(x => x.kind);
}

/** "Skipped 4 slides (title, warnings, objectives)" or "" when nothing is skipped. */
export function skippedSummary(skipped) {
  if (!skipped?.size) return "";
  const kinds = [...new Set(skipped.values())].map(k => FILLER_LABEL[k] || k);
  return `Skipped ${skipped.size} slide${skipped.size === 1 ? "" : "s"} (${kinds.join(", ")})`;
}

/** The teaching slides of a range (real numbers). */
export function contentSlides(start, end, skipped = new Map()) {
  const out = [];
  for (let n = start; n <= end; n += 1) if (!skipped.has(n)) out.push(n);
  return out;
}

/** Contiguous runs of teaching slides in a range, e.g. 1–6 with 1–2 skipped → [[3, 6]]. */
export function contentRanges(start, end, skipped = new Map()) {
  const runs = [];
  for (const n of contentSlides(start, end, skipped)) {
    const last = runs.at(-1);
    if (last && last[1] === n - 1) last[1] = n; else runs.push([n, n]);
  }
  return runs;
}

/**
 * Parse "14-22", "14–22", "14 to 22" or "14" into a range of real slide numbers,
 * clamped to 1…total. Empty, unreadable or backwards input gives { error }.
 */
export function parseSlideRange(input, total) {
  const s = String(input ?? "").trim();
  if (!s) return { error: "Enter the slides you're studying, e.g. 14–22." };
  const m = s.match(/^(\d{1,4})\s*(?:(?:-|–|—|to|through)\s*(\d{1,4}))?$/i);
  if (!m) return { error: "Use two slide numbers, e.g. 14–22." };
  const a = Number(m[1]), b = m[2] == null ? a : Number(m[2]);
  if (b < a) return { error: `✕ ${a}–${b} runs backwards. Put the first slide first, e.g. ${b}–${a}.` };
  const max = Math.max(1, Number(total) || 1);
  if (a > max) return { error: `✕ This lecture has ${max} slides.` };
  return { start: Math.max(1, a), end: Math.min(max, b), clamped: a < 1 || b > max };
}

export const rangeUnitId = (start, end) => `range:${start}-${end}`;
export const isRangeUnit = unit => String(unit?.id || "").startsWith("range:");

/** A study unit for a picked range: objectives from the AI units it overlaps, else all of the lecture's. */
export function rangeUnit(start, end, units = [], objectives = []) {
  const overlap = units.filter(u => u.start <= end && u.end >= start);
  const ids = [...new Set(overlap.flatMap(u => u.objectiveIds || []))];
  return { id: rangeUnitId(start, end), title: `Slides ${start}–${end}`, start, end, objectiveIds: ids.length ? ids : objectives.map(o => o.id), kind: "range" };
}

/** The next range of the same length after `last`, starting on a teaching slide; null at the end. */
export function nextRange(last, total, skipped = new Map()) {
  if (!last) return null;
  const size = Math.max(1, last.end - last.start + 1);
  let start = last.end + 1;
  while (start <= total && skipped.has(start)) start += 1;
  if (start > total) return null;
  return { start, end: Math.min(total, start + size - 1) };
}

/** The previous range of the same length before `current`, ending on a teaching slide; null at the start. */
export function prevRange(current, total, skipped = new Map()) {
  if (!current) return null;
  const size = Math.max(1, current.end - current.start + 1);
  let end = current.start - 1;
  while (end >= 1 && skipped.has(end)) end -= 1;
  if (end < 1) return null;
  let start = Math.max(1, end - size + 1);
  while (start < end && skipped.has(start)) start += 1;
  if (skipped.has(start) && start === end) return null;
  return { start, end: Math.min(total, end) };
}

/** A range trimmed to its first and last teaching slides (real numbers), or null when it is all filler. */
export function trimToContent(start, end, skipped = new Map()) {
  const slides = contentSlides(start, end, skipped);
  return slides.length ? { start: slides[0], end: slides.at(-1) } : null;
}
