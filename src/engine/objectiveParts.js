// Objective parts: the lecture elements one objective asks the learner to handle.
//
// "Clinically differentiate the psychotic disorders from other conditions" names
// one task, but the lecture behind it teaches several separate things to tell
// apart (duration thresholds, schizoaffective vs mood disorder, delusional
// disorder, catatonia...). Those elements live in the lecture, not in the
// objective's wording, so they are extracted once per lecture, each anchored to
// a quotation that must occur on the cited source page.
//
// Coverage is read from the learner's independent answers. A part is EARNED
// after PART_EARN_CORRECT independent correct answers with the latest one
// correct; a part whose latest answer was wrong is STRUGGLING. An objective is
// not "Mastered" until every part is earned.
//
// A comparison item (one that makes the learner tell two or three parts apart)
// tags every part it tests in objectivePartIds and counts for each of them. A
// lucky elimination can pass a comparison while knowing one side only, so a
// part is earned only once at least one of its correct answers came from an
// item that tested that part alone.
import { stableRecordId } from "./sourceUse.js";
import { isIndependentAttempt } from "./practiceAssistance.js";

export const PARTS_VERSION = 1;
export const MAX_PARTS = 8;
/** Independent correct answers a part needs (latest one correct) to be earned. */
export const PART_EARN_CORRECT = 2;
/** Most parts one comparison item may claim. */
export const MAX_PARTS_PER_ITEM = 3;
/**
 * First-pass planning: one question per open part. The writer may still pair
 * two parts into a comparison item, but sizing on that guess left parts open
 * and forced another sitting, so a first pass is sized to finish in one go.
 */
export const FIRST_PASS_PARTS_PER_QUESTION = 1;
const norm = (value) => String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const objectiveKey = (objective) => String(objective?.id || objective?.code || "");
// Same hash as stores/learnerEvidence.questionEvidenceKey (journal events carry
// this form); kept local so the engine does not import a store.
const evidenceKey = (value) => {
  const input = String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!input) return "";
  if (/^e_[a-z0-9]+$/.test(input)) return input;
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) { hash ^= input.charCodeAt(index); hash = Math.imul(hash, 16777619); }
  return `e_${(hash >>> 0).toString(36)}`;
};

/**
 * Stable identity for the lecture text the inventory was built from. Words only,
 * so the lecture flow (chunk pages) and exam generation (joined text) agree.
 */
export function partsSourceVersion(pages = []) {
  return stableRecordId([words(pages.map((page) => page.text).join(" ")).join(" ")], "parts-src2");
}

/** The first-release identity (page split + whitespace), still accepted. */
export function legacyPartsSourceVersion(pages = []) {
  return stableRecordId(pages.map((page) => [Number(page.page), norm(page.text)]), "parts-src");
}

/** True when an inventory was built from this lecture text. */
export function sourceMatches(inventory, pages = []) {
  const version = inventory?.sourceVersion;
  return Boolean(version) && (version === partsSourceVersion(pages) || version === legacyPartsSourceVersion(pages));
}

/**
 * One inventory across several lectures (block and CBSE dashboards, exams).
 * Objective ids and part ids are unique per lecture, so maps merge directly.
 */
export function combineInventories(inventories = []) {
  const out = { ...emptyPartsInventory(), lectureId: null, objectives: {}, questionParts: {} };
  for (const inventory of inventories) {
    if (!inventory || inventory.version !== PARTS_VERSION) continue;
    Object.assign(out.objectives, inventory.objectives || {});
    Object.assign(out.questionParts, inventory.questionParts || {});
  }
  return out;
}

export function emptyPartsInventory() {
  return { version: PARTS_VERSION, lectureId: null, sourceVersion: null, objectives: {}, questionParts: {}, builtAt: null };
}

/** Pages trimmed to a character budget, keeping every page represented. */
function pagesForPrompt(pages = [], budget = 60000) {
  const per = Math.max(400, Math.floor(budget / Math.max(1, pages.length)));
  return pages.map((page) => `[page ${page.page}]\n${String(page.text || "").slice(0, per)}`).join("\n\n");
}

/**
 * One prompt that (a) splits every objective into the lecture elements it covers
 * and (b) assigns already-answered questions to those parts, so past practice keeps
 * its credit.
 */
export function buildObjectivePartsPrompt({ objectives = [], pages = [], answered = [] } = {}) {
  const rows = objectives.map((objective) => ({ objectiveId: objectiveKey(objective), objective: String(objective.objective || objective.text || "").trim() }))
    .filter((row) => row.objectiveId && row.objective);
  const history = answered.slice(0, 60).map((question) => ({
    questionKey: question.questionKey,
    objectiveId: question.objectiveId,
    stem: String(question.stem || "").slice(0, 260),
    keyed: String(question.keyed || "").slice(0, 80),
    facet: question.facet || null,
  }));
  return `You are mapping medical-school learning objectives to the lecture content they cover.

For EACH objective, list its PARTS: the distinct lecture elements a student must be able to handle to meet the objective. Use the lecture, not general knowledge, to decide what the objective covers.
- An objective that names a group ("the psychotic disorders", "the feeding and eating disorders, including any subtypes", "the cranial nerves") covers each member or contrast THIS lecture teaches. One part per member or per explicitly taught contrast.
- An objective with several clauses ("describe X, its mechanism and side effects") gets one part per clause the lecture supports.
- A single narrow objective gets exactly one part.
- Split only where the lecture teaches a different fact, mechanism or contrast. Two names, synonyms, abbreviations or rewordings of the same thing are ONE part (e.g. "Type 1 hypersensitivity" and "IgE-mediated reaction" are one part).
- At most ${MAX_PARTS} parts per objective; merge the least important when there are more. Never invent a part the lecture does not teach.
- label: 2-10 words naming what is tested (e.g. "Brief psychotic vs schizophreniform: duration").
- quote: a short verbatim sentence or phrase (16-200 characters) copied EXACTLY from the cited page that teaches this part.
- page: the page number the quote is copied from.

Then assign each ALREADY-ANSWERED question below to the one part of its objective that it tested (partIndex, 0-based, into that objective's parts list), or null when none fits.

OBJECTIVES:
${JSON.stringify(rows)}

ALREADY-ANSWERED QUESTIONS:
${JSON.stringify(history)}

LECTURE PAGES:
${pagesForPrompt(pages)}

Return ONLY JSON: {"objectives":[{"objectiveId":"...","parts":[{"label":"...","quote":"...","page":1}]}],"history":[{"questionKey":"...","objectiveId":"...","partIndex":0}]}`;
}

const words = (text) => String(text || "").normalize("NFKC").toLowerCase().replace(/[\u2018\u2019\u201c\u201d"'`]/g, "").split(/[^a-z0-9]+/).filter((word) => word.length > 2);

/**
 * True when the quotation's words occur close together in the source. Slide
 * extraction often interleaves two text columns, so an exact substring test
 * rejects genuine quotes; this requires ~90% of the quote's distinct words inside
 * a window about twice the quote's length.
 */
export function quoteSupported(quote, sourceText) {
  const want = [...new Set(words(quote))];
  if (want.length < 3) return false;
  const tokens = words(sourceText);
  const size = Math.max(want.length * 2 + 6, 12);
  const need = Math.ceil(want.length * 0.9);
  const wanted = new Set(want);
  const counts = new Map();
  let present = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const word = tokens[index];
    if (wanted.has(word)) { counts.set(word, (counts.get(word) || 0) + 1); if (counts.get(word) === 1) present += 1; }
    const out = tokens[index - size];
    if (index >= size && wanted.has(out)) { counts.set(out, counts.get(out) - 1); if (counts.get(out) === 0) present -= 1; }
    if (present >= need) return true;
  }
  return false;
}

/** Keep only parts whose quotation is supported by the lecture; ids are stable per label. */
export function normalizeObjectiveParts(raw, { lectureId, objectives = [], pages = [], answered = [], now = Date.now() } = {}) {
  const known = new Map(objectives.map((objective) => [objectiveKey(objective), objective]));
  const pageText = new Map(pages.map((page) => [Number(page.page), norm(page.text)]));
  const allText = norm(pages.map((page) => page.text).join(" "));
  // attempted: every objective sent, so one the model could not split is not re-requested each quiz.
  const inventory = { ...emptyPartsInventory(), lectureId, sourceVersion: partsSourceVersion(pages), legacySourceVersion: legacyPartsSourceVersion(pages), builtAt: now, attempted: [...known.keys()] };
  const partIdsByObjective = new Map();
  for (const row of Array.isArray(raw?.objectives) ? raw.objectives : []) {
    const id = String(row?.objectiveId || "");
    if (!known.has(id) || inventory.objectives[id]) continue;
    const seen = new Set();
    const parts = [];
    for (const part of Array.isArray(row.parts) ? row.parts : []) {
      const label = String(part?.label || "").trim().slice(0, 120);
      const quote = String(part?.quote || "").trim();
      const page = Number(part?.page);
      if (norm(label).length < 3 || seen.has(norm(label))) continue;
      // A misnumbered page still counts when the quote is supported elsewhere in the lecture.
      if (norm(quote).length < 12 || !(pageText.get(page)?.includes(norm(quote)) || quoteSupported(quote, pageText.get(page) || "") || quoteSupported(quote, allText))) continue;
      seen.add(norm(label));
      parts.push({ id: stableRecordId([lectureId, id, norm(label)], "part"), label, quote: quote.slice(0, 240), page: Number.isFinite(page) ? page : null });
      if (parts.length >= MAX_PARTS) break;
    }
    if (parts.length) {
      inventory.objectives[id] = { parts };
      partIdsByObjective.set(id, parts.map((part) => part.id));
    }
  }
  const answeredKeys = new Map(answered.map((question) => [question.questionKey, question.objectiveId]));
  for (const row of Array.isArray(raw?.history) ? raw.history : []) {
    const key = String(row?.questionKey || "");
    const objectiveId = String(row?.objectiveId || "");
    const ids = partIdsByObjective.get(objectiveId);
    const index = Number(row?.partIndex);
    if (!ids || answeredKeys.get(key) !== objectiveId || !Number.isInteger(index) || !ids[index]) continue;
    inventory.questionParts[evidenceKey(key)] = ids[index];
  }
  return inventory;
}

/** True when the stored inventory still matches this lecture text and covers these objectives. */
export function inventoryIsCurrent(inventory, { pages = [], objectives = [] } = {}) {
  if (!inventory || inventory.version !== PARTS_VERSION || !sourceMatches(inventory, pages)) return false;
  return objectives.every((objective) => inventory.objectives?.[objectiveKey(objective)] || inventory.attempted?.includes(objectiveKey(objective)));
}

/** Answered questions on these objectives, ready for the history-mapping prompt. */
export function answeredForParts(history = [], objectives = [], keyOf = (question) => question.poolId || question.id || question.questionId || question.questionKey) {
  const ids = new Set(objectives.map(objectiveKey));
  const out = [];
  for (const question of history) {
    if (!(Number(question?.timesAnswered) > 0 || typeof question?.lastCorrect === "boolean")) continue;
    const objectiveId = (question.objectiveIds || []).map(String).find((id) => ids.has(id));
    const key = keyOf(question);
    if (!objectiveId || !key || !question.stem) continue;
    out.push({ questionKey: String(key), objectiveId, stem: question.stem, keyed: question.choices?.[question.correct] || "", facet: question.objectiveFacet || null });
  }
  return out;
}

/** The part ids a question or event claims, primary first, without duplicates. */
export function partIdsOf(item) {
  const ids = [...(Array.isArray(item?.objectivePartIds) ? item.objectivePartIds : []), item?.objectivePartId].filter(Boolean).map(String);
  return [...new Set(ids)];
}

/** Every part an answer event tested: its own tags first, else the history mapping. */
export function partsOfEvent(event, inventory) {
  let ids = partIdsOf(event);
  if (!ids.length) {
    const mapped = inventory?.questionParts?.[evidenceKey(event?.questionKey)];
    ids = (Array.isArray(mapped) ? mapped : [mapped]).filter(Boolean).map(String);
  }
  return [...new Set(ids)];
}

/** The primary part an answer event tested (first of partsOfEvent). */
export function partOfEvent(event, inventory) {
  return partsOfEvent(event, inventory)[0] || null;
}

/**
 * Per-part independent attempts and correct answers for one objective.
 * covered: at least one correct answer (tested correctly once).
 * earned: PART_EARN_CORRECT correct answers and the latest answer correct.
 * struggling: the latest answer on this part was wrong.
 */
export function partCoverage(inventory, objectiveId, journal = []) {
  const parts = inventory?.objectives?.[String(objectiveId)]?.parts || [];
  if (!parts.length) return [];
  const byId = new Map(parts.map((part) => [part.id, { ...part, attempts: 0, correct: 0, focusedCorrect: 0, lastAt: null, lastCorrect: null, covered: false, earned: false, struggling: false, earnedAt: null }]));
  const events = journal.filter((event) => typeof event?.correct === "boolean" && (event.objectiveIds || []).map(String).includes(String(objectiveId)) && isIndependentAttempt(event))
    .map((event, index) => ({ event, index }))
    .sort((a, b) => (Number(a.event.at) || 0) - (Number(b.event.at) || 0) || a.index - b.index);
  for (const { event } of events) {
    const tested = partsOfEvent(event, inventory).filter((id) => byId.has(id));
    for (const id of tested) {
      const row = byId.get(id);
      row.attempts += 1;
      if (event.correct) { row.correct += 1; row.covered = true; if (tested.length === 1) row.focusedCorrect += 1; }
      row.lastCorrect = event.correct;
      row.lastAt = Math.max(row.lastAt || 0, Number(event.at) || 0) || null;
      const earned = row.correct >= PART_EARN_CORRECT && row.focusedCorrect >= 1 && event.correct;
      if (earned && !row.earned) row.earnedAt = Number(event.at) || null;
      if (!earned) row.earnedAt = null;
      row.earned = earned;
    }
  }
  for (const row of byId.values()) row.struggling = row.lastCorrect === false;
  return [...byId.values()];
}

/** "earned" | "struggling" | "tested" | "untested" for one part row. */
export function partStatus(part) {
  if (part?.earned) return "earned";
  if (part?.struggling) return "struggling";
  return part?.attempts > 0 || part?.covered ? "tested" : "untested";
}

/** Text-backed mark for a part: never colour alone. */
export const PART_MARK = { earned: "✓", struggling: "✕", tested: "◐", untested: "○" };

/**
 * Part totals for one objective. credit is the earned share (fractional credit);
 * allAttempted gates first pass; mostlyStruggling is true when more than half
 * the parts are struggling (the objective, not one part, is struggling).
 */
export function partsSummary(parts = []) {
  const rows = Array.isArray(parts) ? parts : [];
  const total = rows.length;
  const earned = rows.filter((part) => part.earned).length;
  const struggling = rows.filter((part) => part.struggling).length;
  const attempted = rows.filter((part) => part.attempts > 0 || part.covered).length;
  return { total, earned, struggling, attempted, credit: total ? earned / total : 0, allAttempted: total > 0 && attempted === total, mostlyStruggling: total > 0 && struggling * 2 > total };
}

/** Parts earned in [from, to) across every objective, from part rows carrying earnedAt. */
export function partsEarnedBetween(partsLists = [], from = 0, to = Infinity) {
  let count = 0;
  for (const parts of partsLists) for (const part of parts || []) if (part.earned && part.earnedAt >= from && part.earnedAt < to) count += 1;
  return count;
}

/** Coverage summary for every objective with an inventory, keyed by objective id. */
export function partsByObjective(inventory, journal = []) {
  const out = {};
  for (const id of Object.keys(inventory?.objectives || {})) out[id] = partCoverage(inventory, id, journal);
  return out;
}

/** Struggling parts first (repair), then untested, then tested-not-earned, then earned; least recent first. */
export function nextParts(coverage = [], limit = 3) {
  const score = (row) => ({ struggling: 0, untested: 1, tested: 2, earned: 3 })[partStatus(row)];
  return [...coverage].sort((a, b) => score(a) - score(b) || (a.correct / Math.max(1, a.attempts)) - (b.correct / Math.max(1, b.attempts)) || (a.lastAt || 0) - (b.lastAt || 0)).slice(0, limit);
}

/** Attach part targets to the objectives in a quiz plan. */
export function withPartTargets(objectives = [], inventory, journal = []) {
  return objectives.map((objective) => {
    const all = partCoverage(inventory, objectiveKey(objective), journal);
    if (!all.length) return objective;
    // A Lecture Companion quiz sets _pageRange(s): only parts taught on those slides.
    const ranges = objective._pageRanges || (objective._pageRange ? [objective._pageRange] : null);
    const inRange = ranges ? all.filter((part) => ranges.some(([from, to]) => Number(part.page) >= from && Number(part.page) <= to)) : [];
    const coverage = inRange.length ? inRange : all;
    const targets = nextParts(coverage, Math.max(1, Number(objective._targetQuestionCount) || 1));
    return { ...objective, _parts: coverage.map(({ id, label, covered, earned, struggling, attempts, earnedAt, quote, page }) => ({ id, label, covered, earned, struggling, attempts, earnedAt, ...(quote ? { quote } : {}), ...(page ? { page } : {}) })), _targetPartIds: targets.map((part) => part.id) };
  });
}

/** Parts of a multi-part objective not yet answered once (first pass still needs them). */
export function unattemptedParts(objective) {
  const parts = objective?._parts || [];
  if (parts.length < 2) return [];
  return parts.filter((part) => !(part.attempts > 0 || part.covered));
}

/**
 * The open part a quiz still owes this question's objective but the question
 * does not test. A first-pass slot is planned for a part never answered; an
 * item on an already-answered part must not fill it, or the last open part is
 * never asked (LEC 74 got four items on one part while another stayed open).
 * Null when the question covers an owed part or nothing is owed.
 */
/**
 * A first-pass slot the question would steal. While every remaining slot is
 * owed to a planned part never answered (on any objective in the quiz), an
 * item that tests none of them cannot be accepted, whichever objective it is
 * filed under. Returns { part, objectiveId } for the first owed part, or null.
 */
export function unfilledFirstPassPart(question, objectives = [], accepted = [], slotsLeft = 1) {
  const covered = new Set(accepted.flatMap((item) => partIdsOf(item)));
  // Every never-answered part is owed, targeted or not: a missed part can take
  // an objective's target and leave the untouched one unprotected (LEC 74).
  const owed = [];
  for (const objective of objectives) {
    for (const part of unattemptedParts(objective)) {
      if (!covered.has(part.id)) owed.push({ part, objectiveId: String(objective.id || objective.code) });
    }
  }
  if (!owed.length || owed.length < slotsLeft) return null;
  const tested = partIdsOf(question);
  return owed.some((row) => tested.includes(row.part.id)) ? null : owed[0];
}

export function missedOpenPart(question, objectives = [], accepted = []) {
  const covered = new Set(accepted.flatMap((item) => partIdsOf(item)));
  const tested = partIdsOf(question);
  for (const id of question?.objectiveIds || []) {
    const objective = objectives.find((row) => String(row?.id || row?.code) === String(id));
    const targets = new Set(objective?._targetPartIds || []);
    const owed = unattemptedParts(objective).filter((part) => targets.has(part.id) && !covered.has(part.id));
    if (owed.length && !owed.some((part) => tested.includes(part.id))) return owed[0];
  }
  return null;
}

/** First-pass items planned for an objective with this many open parts (comparison items cover two). */
export function firstPassSlots(openParts = 0) {
  return Math.ceil(Math.max(0, Number(openParts) || 0) / FIRST_PASS_PARTS_PER_QUESTION);
}

/**
 * Questions still needed to finish a lecture's first pass. A multi-part
 * objective needs one item per unanswered part (maxQuestions is the same count).
 * An objective without parts that has never been answered needs one.
 */
export function firstPassQuestionsRemaining(objectives = [], isWorked = () => false) {
  let questions = 0, maxQuestions = 0, parts = 0, partsTotal = 0;
  for (const objective of objectives) {
    const all = objective?._parts || [];
    if (all.length > 1) {
      const open = unattemptedParts(objective).length;
      questions += firstPassSlots(open); maxQuestions += open; parts += open; partsTotal += all.length;
    } else if (!isWorked(objective)) { questions += 1; maxQuestions += 1; }
  }
  return { questions, maxQuestions, parts, partsTotal };
}

/**
 * Part targets for an allocation of n questions: every unanswered part (first
 * pass; comparison items may cover two per item), then the usual repair order,
 * never a part already used by an item in this quiz while another part is open.
 * Returns at least n ids, more when more parts are still unanswered.
 */
export function partTargetsFor(objective, n = 1, usedPartIds = new Set()) {
  const parts = objective?._parts || [];
  if (!parts.length) return objective?._targetPartIds || [];
  const open = unattemptedParts(objective).filter((part) => !usedPartIds.has(part.id));
  const rest = nextParts(parts, parts.length).filter((part) => !usedPartIds.has(part.id) && !open.includes(part));
  const fallback = nextParts(parts, parts.length);
  const ordered = [...open, ...rest, ...fallback];
  const ids = [];
  const limit = Math.max(1, n, open.length);
  for (const part of ordered) {
    if (ids.length >= limit) break;
    if (!ids.includes(part.id)) ids.push(part.id);
  }
  return ids;
}

/** Writer instructions: test the listed parts and tag each item with its part id. */
export function objectivePartsPrompt(objectives = []) {
  const rows = objectives.filter((objective) => objective._parts?.length).map((objective) => ({
    objectiveId: objectiveKey(objective),
    parts: objective._parts.map((part) => ({ partId: part.id, label: part.label, tested: part.covered, earned: Boolean(part.earned), missedLast: Boolean(part.struggling) })),
    testNext: objective._targetPartIds || [],
    // The lecture text each part to test was taken from. The excerpts sent with
    // the prompt are chosen by objective, not part, and can miss the slide a
    // part lives on; without this the writer refuses the slot as unsupported
    // (LEC 74: FTD management on slide 9 never reached the writer).
    taughtAs: (objective._targetPartIds || []).map((id) => objective._parts.find((part) => part.id === id))
      .filter((part) => part?.quote).map((part) => ({ partId: part.id, ...(part.page ? { page: part.page } : {}), lectureQuote: String(part.quote).slice(0, 400) })),
  }));
  if (!rows.length) return "";
  return `OBJECTIVE PARTS (required): each objective below covers several lecture elements. testNext lists the parts to test, in order; it can list more parts than the objective has items. Cover as many listed parts as the items allow, in order:
- When the lecture contrasts two (at most ${MAX_PARTS_PER_ITEM}) of the listed parts, write ONE comparison item whose correct answer requires telling those parts apart (the distractors come from the other parts), and list every part it truly tests.
- Otherwise the item tests one part.
- Never write an item on a part an earlier item already covered while a listed part is untested. Never claim a part the item does not require the learner to know.
- taughtAs quotes the lecture text where each part to test is taught. It is lecture evidence: build the item on it (with any matching excerpt), and quote it in the reasoning audit.
Return "objectivePartIds": the exact partIds the item tests (1-${MAX_PARTS_PER_ITEM}), and "objectivePartId": the first of them. They must belong to the item's objective.\n${JSON.stringify(rows)}`;
}

/**
 * The part ids a returned question may claim: those belonging to its
 * objective, at most MAX_PARTS_PER_ITEM. A comparison item keeps every
 * valid part; an untagged item falls back to validatedPartId's facet match.
 */
export function validatedPartIds(question, inventory) {
  const parts = (question?.objectiveIds || []).flatMap((objectiveId) => inventory?.objectives?.[String(objectiveId)]?.parts || []);
  if (!parts.length) return [];
  const claimed = partIdsOf(question);
  if (claimed.length) return claimed.filter((id) => parts.some((part) => part.id === id)).slice(0, MAX_PARTS_PER_ITEM);
  const one = validatedPartId(question, inventory);
  return one ? [one] : [];
}

/** Part tags for a question: objectivePartId (primary) and objectivePartIds (all). */
export function withValidatedParts(question, inventory) {
  const ids = validatedPartIds(question, inventory);
  return { ...question, objectivePartId: ids[0] || null, objectivePartIds: ids };
}

/** Keep a returned part id only when it belongs to the question's objective. */
export function validatedPartId(question, inventory) {
  const parts = (question?.objectiveIds || []).flatMap((objectiveId) => inventory?.objectives?.[String(objectiveId)]?.parts || []);
  if (!parts.length) return null;
  const claimed = partIdsOf(question);
  if (claimed.length) return claimed.find((id) => parts.some((part) => part.id === id)) || null;
  // A reviewer's replacement can drop the tag; recover it from the facet label
  // only when one part clearly matches (most of its words appear in the facet).
  const words = (text) => new Set(norm(text).split(/[^a-z0-9]+/).filter((word) => word.length > 3));
  const facet = words(`${question.objectiveFacet || ""} ${question.topic || ""}`);
  if (!facet.size) return null;
  const scored = parts.map((part) => {
    const label = words(part.label);
    const hits = [...label].filter((word) => facet.has(word)).length;
    return { id: part.id, share: label.size ? hits / label.size : 0 };
  }).sort((a, b) => b.share - a.share);
  return scored[0].share >= 0.6 && (scored.length === 1 || scored[1].share < scored[0].share) ? scored[0].id : null;
}

const WEEK = 7 * 86_400_000;
/**
 * Parts growth for one lecture's objectives (each carrying _parts): parts
 * earned in the last 7 days, the 7 days before, and the running total.
 * Only multi-part objectives count; a part lost to a later miss drops out.
 */
export function lecturePartsTrend(objectives = [], now = Date.now()) {
  const lists = objectives.map((objective) => objective?._parts || []).filter((parts) => parts.length > 1);
  const total = lists.reduce((sum, parts) => sum + parts.length, 0);
  const earned = lists.reduce((sum, parts) => sum + parts.filter((part) => part.earned).length, 0);
  return {
    objectives: lists.length, total, earned,
    thisWeek: partsEarnedBetween(lists, now - WEEK, now + 1),
    lastWeek: partsEarnedBetween(lists, now - 2 * WEEK, now - WEEK),
  };
}
