import { objectiveCodeOf } from "./ankiSearch.js";
import { isIndependentAttempt } from "./practiceAssistance.js";

/**
 * Lecture Companion phase 3: targeted Anki cards. Cards come only from
 * identified weaknesses (points missed or wrong in a unit rebuild, independent
 * question misses, recurring wrong associations), never from every sentence.
 * Format follows the approved Proper Learning atomic style: note type
 * AnKingOverhaul, one fact per blank, Text / Extra / Lecture Notes, tags
 * PL_Lec::… + PL_Obj::<last 4> plus PL_Companion, unit, error code and priority.
 */

export const NOTE_TYPE = "AnKingOverhaul (AnKing Step Deck / AnKingMed)";
export const MAX_CARDS = 30;
const compact = (v, n = 400) => String(v || "").replace(/\s+/g, " ").trim().slice(0, n);
const norm = v => String(v || "").normalize("NFKC").toLowerCase().replace(/\{\{c\d+::(.*?)(?:::.*?)?\}\}/g, "$1").replace(/<[^>]+>/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
export const tagSlug = v => String(v || "").normalize("NFKD").replace(/[^\w]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "x";
const idsOf = e => (e.objectiveIds || (e.objectiveId ? [e.objectiveId] : [])).map(String);

/**
 * Weak spots to card. Error codes: K knowledge (wrong claim / missed fact on a
 * question), T retrieval (left out of a rebuild), M mechanism (incomplete
 * mechanism), D discrimination (recurring wrong association).
 */
export function weaknessTargets({ units = [], progress = {}, objectives = [], evidence = {}, misconceptions = [] } = {}) {
  const ids = new Set(objectives.map(o => String(o.id)));
  const unitFor = (slide, objectiveIds = []) => units.find(u => slide && slide >= u.start && slide <= u.end)
    || units.find(u => objectiveIds.some(id => u.objectiveIds.includes(id))) || null;
  const out = [];
  for (const u of units) {
    const r = progress?.[u.id]?.reconstruction?.result;
    if (!r) continue;
    const objs = u.objectiveIds;
    (r.incorrect || []).forEach((x, i) => out.push({ id: `${u.id}:x${i}`, kind: "wrong claim", code: "K", priority: "high", unitId: u.id, objectiveIds: objs, slide: x.slide, text: `Wrote "${compact(x.claim, 200)}"; slides: ${compact(x.fix, 300)}` }));
    (r.missing || []).forEach((x, i) => out.push({ id: `${u.id}:m${i}`, kind: "missed fact", code: "T", priority: "medium", unitId: u.id, objectiveIds: objs, slide: x.slide, text: compact(x.point, 300) }));
    (r.incomplete || []).forEach((x, i) => out.push({ id: `${u.id}:i${i}`, kind: "incomplete mechanism", code: "M", priority: "medium", unitId: u.id, objectiveIds: objs, slide: x.slide, text: `${compact(x.point, 200)}${x.fix ? ` · missing: ${compact(x.fix, 200)}` : ""}` }));
  }
  for (const m of misconceptions.filter(m => !m.resolved)) {
    const u = unitFor(null, m.objectiveIds);
    out.push({ id: `mis:${m.key}`, kind: "recurring wrong association", code: "D", priority: "high", unitId: u?.id || null, objectiveIds: m.objectiveIds, text: `Picked "${m.selected}" on ${m.count} questions; the answer was ${m.keyed.map(k => `"${k}"`).join(" / ") || "different"}` });
  }
  const latest = new Map();
  for (const e of (evidence.learningJournal || []).filter(e => isIndependentAttempt(e) && idsOf(e).some(id => ids.has(id)))) latest.set(e.questionKey || e.eventId, e);
  [...latest.values()].filter(e => !e.correct && e.learningContext?.keyed).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 12).forEach((e, i) => {
    const objectiveIds = idsOf(e).filter(id => ids.has(id));
    const u = unitFor(Number(e.learningContext.sourcePage) || null, objectiveIds);
    out.push({ id: `q:${e.questionKey || i}`, kind: "missed question", code: "K", priority: "medium", unitId: u?.id || null, objectiveIds,
      text: `Question on ${compact(e.learningContext.topic || e.learningContext.stem, 160)}: answer "${compact(e.learningContext.keyed, 160)}", picked "${compact(e.learningContext.selected, 160)}"` });
  });
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.priority] - rank[b.priority]);
}

export const CARD_SYSTEM = "You write atomic Anki cloze cards for a medical student from his own identified weaknesses. Use only the lecture text given. Never invent facts.";

export function cardPrompt({ title, targets, unitTexts }) {
  return `Write cloze cards ONLY for these weak spots (no other content). Rules: one fact per card, exactly one cloze {{c1::...}} per card holding a single fact (no lists inside a blank); short stems; drug names, receptors, adverse effects, pathways and clinical distinctions are good blanks; for a recurring wrong association write a discrimination card whose blank is the feature that separates the two. At most 2 cards per weak spot, ${MAX_CARDS} total. Extra = one casual sentence on why it is true or how to tell them apart (not a restatement). Skip a weak spot the lecture text does not support.
DATA ${JSON.stringify({ lecture: title, weakSpots: targets.slice(0, 25).map(t => ({ id: t.id, kind: t.kind, slide: t.slide || null, text: t.text })), lectureText: unitTexts })}
Return JSON only: {"cards":[{"targetId":"…","text":"… {{c1::…}} …","extra":"…"}]}`;
}

/** Keep well-formed single-fact clozes tied to a known weak spot. */
export function normalizeCards(raw, targets) {
  const byId = new Map(targets.map(t => [t.id, t]));
  const seen = new Set();
  return (Array.isArray(raw?.cards) ? raw.cards : []).map(c => ({ target: byId.get(String(c?.targetId)), text: compact(c?.text, 400), extra: compact(c?.extra, 300) }))
    .filter(c => c.target && /\{\{c1::[^}]+\}\}/.test(c.text) && !/\{\{c[2-9]::/.test(c.text) && !seen.has(norm(c.text)) && seen.add(norm(c.text)))
    .slice(0, MAX_CARDS)
    .map((c, i) => ({ id: `card${i}`, text: c.text, extra: c.extra, targetId: c.target.id, code: c.target.code, priority: c.target.priority, unitId: c.target.unitId, objectiveIds: c.target.objectiveIds, kind: c.target.kind }));
}

/** Near-duplicate of an existing note's Text (token overlap ≥ 0.8, cloze markup ignored). */
export function isDuplicate(text, existingTexts = []) {
  const a = new Set(norm(text).split(" ").filter(w => w.length > 2));
  if (!a.size) return false;
  return existingTexts.some(t => {
    const b = new Set(norm(t).split(" ").filter(w => w.length > 2));
    if (!b.size) return false;
    const inter = [...a].filter(w => b.has(w)).length;
    return inter / Math.min(a.size, b.size) >= 0.8 && inter / Math.max(a.size, b.size) >= 0.6;
  });
}

/** Lecture tag(s) from the Proper Learning tag map for these objectives. */
export function lectureTags(objectives = [], tagMap = null) {
  const out = new Set();
  for (const o of objectives) for (const [, lecTag] of (tagMap?.objectives?.[objectiveCodeOf(o)] || [])) out.add(lecTag);
  return [...out];
}

export function cardTags(card, { objectives = [], units = [], tagMap = null } = {}) {
  const objs = objectives.filter(o => card.objectiveIds.includes(String(o.id)) || card.objectiveIds.includes(o.id));
  const unit = units.find(u => u.id === card.unitId);
  return [...new Set(["PL_Atomic", "PL_Companion", ...lectureTags(objs, tagMap),
    ...objs.map(o => objectiveCodeOf(o).slice(-4)).filter(Boolean).map(c => `PL_Obj::${c}`),
    ...(unit ? [`PL_Unit::${tagSlug(unit.title)}`] : []), `PL_Err::${card.code}`, `PL_Priority::${card.priority}`])];
}

export function lectureNotesField(card, { lectureTitle, objectives = [], units = [] }) {
  const objs = objectives.filter(o => card.objectiveIds.includes(String(o.id)) || card.objectiveIds.includes(o.id));
  const unit = units.find(u => u.id === card.unitId);
  const esc = s => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return [esc(lectureTitle), unit ? `Unit: ${esc(unit.title)} (slides ${unit.start}–${unit.end})` : "",
    ...objs.map(o => `Objective ${esc(objectiveCodeOf(o).slice(-4))}: ${esc(o.objective || o.text || "")}`), `Weak spot: ${card.kind} (${card.code})`].filter(Boolean).join("<br>");
}

/** Anki-importable text file (File → Import): notetype, deck and tags declared in the header. */
export function ankiImportText(cards, ctx) {
  const cell = s => String(s || "").replace(/[\t\n\r]+/g, " ");
  return [`#separator:tab`, `#html:true`, `#notetype:${NOTE_TYPE}`, `#deck:${ctx.deck}`, `#tags column:4`,
    ...cards.map(c => [cell(c.text), cell(c.extra), cell(lectureNotesField(c, ctx)), cardTags(c, ctx).join(" ")].join("\t"))].join("\n") + "\n";
}

/** Find the lecture's Proper Learning deck ("…::NB Lecture-62: …") and add ::Companion; else a fallback deck. */
export function companionDeck(deckNames = [], lectureTitle = "") {
  const t = String(lectureTitle);
  const num = (t.match(/(?:lec(?:ture)?|dla)\s*-?\s*(\d{1,3})\b/i) || t.match(/\b(\d{2,3})\b/) || t.match(/\b(\d{1,3})\b/))?.[1];
  const hit = num && deckNames.filter(d => d.startsWith("AnKing::Proper Learning::") && new RegExp(`::[^:]*(?:Lecture|DLA)[- ]${num}:[^:]*$`, "i").test(d)).sort((a, b) => a.length - b.length)[0];
  return hit ? `${hit}::Companion` : `AnKing::Proper Learning::RxTrack Companion::${String(lectureTitle).replace(/::/g, " ")}`;
}

export function ankiNotes(cards, ctx) {
  return cards.map(c => ({ deckName: ctx.deck, modelName: NOTE_TYPE, fields: { Text: c.text, Extra: c.extra, "Lecture Notes": lectureNotesField(c, ctx) }, tags: cardTags(c, ctx), options: { allowDuplicate: false } }));
}
