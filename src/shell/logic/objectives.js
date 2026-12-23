import { repairSourceObjectiveLinks, sourceObjectiveTextConflict } from "../../engine/sourceObjectiveScope.js";
import { isObjectiveTableHeader } from "../../engine/objectiveTableHeader.js";
import { repairCranialLectureLinks } from "../../engine/cranialLectureScope.js";
import { objectiveLectureNumberConflict } from "../../engine/lectureIdentity.js";
/**
 * SP1 T1.1 — objectives logic, extracted from App.jsx.
 *
 * Two layers, deliberately separated:
 *
 *  1. PURE REDUCERS + ROLLUPS — flat objective array in, flat array (or a
 *     summary) out. No localStorage, no React, no App import, no clock unless
 *     a `now` is passed in explicitly.
 *  2. COMMAND HANDLERS — `createObjectiveCommands({ read, write, now, notify })`.
 *     Effects are injected, so a test can assert the exact write-set a command
 *     produces without touching storage.
 *
 * Behavior is ported 1:1 from App.jsx (`getMSKObjectives`, `saveMSKObjectives`,
 * `updateSingleObjectiveStatus`, `assignObjectiveToLecture`, …). Where App had a
 * quirk that data depends on — the legacy `msk` storage slot, the
 * imported/extracted bucket preservation — it is reproduced here, not cleaned up.
 */

// ── Storage shape (pure) ─────────────────────────────────────────────

/** Read the raw entry for a block. Legacy "msk" slot only when blockId is msk. */
export function readEntry(store, blockId) {
  if (!store || typeof store !== "object") return null;
  if (blockId == null || blockId === "") return null;
  if (store[blockId] !== undefined) return store[blockId];
  if (blockId === "msk" && store.msk !== undefined) return store.msk;
  return null;
}

/** Key to write a block's objectives under — preserves the existing slot. */
export function storageKeyFor(store, blockId) {
  if (!store || typeof store !== "object") return blockId;
  if (blockId == null || blockId === "") return blockId;
  if (store[blockId] !== undefined) return blockId;
  if (blockId === "msk" && store.msk !== undefined) return "msk";
  return blockId;
}

/** Flatten one entry: array, { imported, extracted, … }, or numeric-keyed {0:{…}}. */
export function flattenEntry(entry) {
  if (entry == null) return [];
  if (Array.isArray(entry)) return [...entry];
  const values = Object.values(entry);
  if (values.length === 0) return [];
  if (Array.isArray(values[0])) return values.filter(Array.isArray).flat();
  if (values[0] && typeof values[0] === "object" && values[0].id != null) {
    return values.filter((v) => v && typeof v === "object" && v.id != null);
  }
  const out = [];
  values.forEach((val) => { if (Array.isArray(val)) out.push(...val); });
  return out;
}

/** Drop duplicate ids, keeping first occurrence. Id-less entries are all kept. */
export function dedupeById(objectives) {
  const seen = new Set();
  const out = [];
  for (const o of objectives || []) {
    if (!o || typeof o !== "object") continue;
    if (o.id == null) { out.push(o); continue; }
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    out.push(o);
  }
  return out;
}

const objectiveWords = (objective) => String(objective?.objective || objective?.text || "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// Discipline + number ("nsci.0543"): the prefix carries school typos (BPM2/BMP2)
// and competency tags that differ between copies of the same objective.
const objectiveCode = (objective) => String(objective?.code || objective?.objectiveCode || "").replace(/\s/g, "").toLowerCase().split(".").slice(-2).join(".");
const lectureOf = (objective) => (objective?.linkedLecId && objective.linkedLecId !== "imported" ? objective.linkedLecId : null);
function bigrams(text) {
  const out = new Map();
  for (let index = 0; index < text.length - 1; index += 1) { const pair = text.slice(index, index + 2); out.set(pair, (out.get(pair) || 0) + 1); }
  return out;
}
/** Same wording, allowing typos, punctuation and a truncated copy. */
export function sameObjectiveWording(a, b) {
  const x = objectiveWords(a), y = objectiveWords(b);
  if (x.length < 12 || y.length < 12) return x === y && !!x;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 40 && long.startsWith(short) && short.length / long.length >= 0.8) return true;
  const bx = bigrams(x), by = bigrams(y);
  let shared = 0;
  for (const [pair, count] of bx) shared += Math.min(count, by.get(pair) || 0);
  return (2 * shared) / Math.max(1, x.length - 1 + y.length - 1) >= 0.95;
}

/**
 * True when `candidate` repeats `other`: same wording, and either the same
 * lecture or the candidate is unlinked. Distinct school codes are never
 * duplicates (the school repeats wording across sessions on purpose), and the
 * same wording linked to two different lectures is kept.
 */
export function isDuplicateObjective(candidate, other) {
  if (!candidate || !other || candidate === other || (candidate.id && candidate.id === other.id)) return false;
  const [codeA, codeB] = [objectiveCode(candidate), objectiveCode(other)];
  if (codeA && codeB && codeA !== codeB) return false;
  const [lecA, lecB] = [lectureOf(candidate), lectureOf(other)];
  if (lecA && lecA !== lecB) return false;
  return sameObjectiveWording(candidate, other);
}

/**
 * Objectives an upload or import is ADDING (ids not in `existingFlat`) that
 * repeat one already in the block are dropped. Existing rows are never removed
 * here, so evidence keyed to them is safe.
 */
export function withoutNewDuplicateObjectives(existingFlat = [], nextFlat = []) {
  const existingIds = new Set((existingFlat || []).map((o) => o?.id).filter(Boolean));
  const isNew = (objective) => (objective?.id ? !existingIds.has(objective.id) : true);
  const keptExisting = (nextFlat || []).filter((objective) => !isNew(objective));
  const keptNew = [];
  const out = [];
  for (const objective of nextFlat || []) {
    if (isNew(objective)) {
      if ([...keptExisting, ...keptNew].some((other) => isDuplicateObjective(objective, other))) continue;
      keptNew.push(objective);
    }
    out.push(objective);
  }
  return out;
}

/**
 * Fold a flat list back into an entry, preserving the existing storage shape.
 * The codebase migrated from a flat legacy array to { imported, extracted };
 * writing an array over an object destroys the buckets, so items stay in
 * whichever bucket they came from and brand-new items go to `extracted`.
 */
export function toEntry(existingEntry, nextFlat) {
  // Every import, upload and re-extract writes through here: refuse to add a
  // copy of an objective the block already has.
  const deduped = withoutNewDuplicateObjectives(flattenEntry(existingEntry), dedupeById(nextFlat));
  if (existingEntry && typeof existingEntry === "object" && !Array.isArray(existingEntry)) {
    const importedIds = new Set(
      (Array.isArray(existingEntry.imported) ? existingEntry.imported : [])
        .map((o) => o?.id)
        .filter(Boolean)
    );
    const imported = [];
    const extracted = [];
    for (const o of deduped) {
      if (o?.id && importedIds.has(o.id)) imported.push(o);
      else extracted.push(o);
    }
    return { ...existingEntry, imported, extracted };
  }
  return deduped;
}

/**
 * Coded school objectives are distinct by SOM code, even when the school
 * intentionally repeats the same wording in two sessions. Uncoded legacy rows
 * still fall back to normalized text.
 */
export function dedupeByText(objectives, learnerEvidence = null) {
  const seen = new Map();
  const out = [];
  const attempts = obj => Number(learnerEvidence?.objectives?.[obj?.id]?.attempts ?? obj?.attempts ?? obj?.totalAttempts) || 0;
  for (const obj of objectives || []) {
    const code = String(obj?.code || obj?.objectiveCode || "").replace(/\s/g, "").toLowerCase();
    const text = (obj?.objective || obj?.text || "")
      .slice(0, 60)
      .toLowerCase()
      .replace(/\W/g, "");
    const key = code ? `code:${code}` : text ? `text:${text}` : obj?.id && obj?.linkedLecId ? `id:${obj.id}` : null;
    if (!key) continue;
    if (seen.has(key)) {
      const index = seen.get(key);
      // Display one exact school-code record without discarding its practiced
      // identity in favor of an older, untested import. No evidence is copied,
      // merged, or semantically reassigned here.
      if (learnerEvidence && attempts(obj) > attempts(out[index])) out[index] = obj;
    } else { seen.set(key, out.length); out.push(obj); }
  }
  return out;
}

/** Supplementary sources stay available without counting toward lecture progress. */
export function supplementaryObjective(value = {}) {
  return [value.activity, value.lectureType, value.sourceType].some(label => /^(?:SG|LAB|TBL|IMCQ)\b|small[\s_-]*group|(?:mini[\s_-]*)?anatomy[\s_-]+lab|laborator/i.test(String(label || "").trim()))
    || [value.sourceName,value.sourceFile,value.title,value.lectureTitle].some(label=>/\bsmall[\s_-]*group\b|\b(?:mini[\s_-]*)?anatomy[\s_-]+lab(?:oratory)?\b|\bmini[\s_-]*lab\b/i.test(String(label || '')));
}

/** Same lecture-scoped objective projection for study, Today and the library. */
export function selectLectureObjectives(objectives, lecture, learnerEvidence = null) {
  if (!lecture?.id || supplementaryObjective(lecture)) return [];
  return dedupeByText((objectives || []).filter(o =>
    (o.linkedLecId === lecture.id || (lecture.mergedFrom || []).some(m => m?.id === o.linkedLecId))
      && !supplementaryObjective(o) && !objectiveLectureNumberConflict(o, lecture)
      && !isObjectiveTableHeader(o.objective || o.text || "")
  ), learnerEvidence);
}

/** Active flat objective list for a block; out-of-scope small groups stay stored. */
export function selectBlockObjectives(store, blockId) {
  // Small-group sessions are not uploaded as lecture material. Keep their
  // source rows in storage, but keep them out of the active study map,
  // readiness totals, and the unlinked-objective inventory.
  return flattenEntry(readEntry(store, blockId)).filter((objective) => !isSmallGroupObjective(objective));
}

/** Small-group objectives are out of scope for lecture-linked progress. */
export function isSmallGroupObjective(objective) {
  return [objective?.activity, objective?.lectureType].some((value) => {
    const activity = String(value || "").trim().toLowerCase();
    return activity === "sg" || /^small[\s_-]*group\b/.test(activity);
  });
}

// ── Pure reducers ────────────────────────────────────────────────────

/** Patch one objective by id. Unknown id → list returned unchanged. */
export function updateObjective(objectives, objId, patch) {
  const list = objectives || [];
  const idx = list.findIndex((o) => o?.id === objId);
  if (idx === -1) return list;
  const next = [...list];
  next[idx] = { ...next[idx], ...patch };
  return next;
}

/**
 * Status change from the UI. Mirrors App's `updateSingleObjectiveStatus`:
 * stamps both lastUpdated and lastTested, and lastDrilled only when asked.
 */
export function setStatus(objectives, objId, status, now, { includeLastDrilled = false } = {}) {
  return updateObjective(objectives, objId, {
    status,
    lastUpdated: now,
    lastTested: now,
    ...(includeLastDrilled ? { lastDrilled: now } : {}),
  });
}

/** Self-rating from the UI — status + lastTested only (App's `onSelfRate`). */
export function selfRate(objectives, objId, status, now) {
  if(status === 'reviewed') {
    const objective=(objectives || []).find(row=>row.id===objId);
    return updateObjective(objectives,objId,{reviewedAt:objective?.reviewedAt ? null : now});
  }
  return updateObjective(objectives, objId, { status, lastTested: now, reviewedAt: now });
}

/** Record objective evidence immediately for an objective-linked question. */
export function recordObjectiveAttempt(objectives, objId, correct, now = new Date()) {
  const list = objectives || [];
  const objective = list.find((o) => o?.id === objId);
  if (!objective) return list;
  const attempts = (objective.attempts || objective.totalAttempts || 0) + 1;
  const correctCount = (objective.correctCount || 0) + (correct ? 1 : 0);
  const consecutiveCorrect = correct ? (objective.consecutiveCorrect || 0) + 1 : 0;
  let status = objective.status || "untested";
  if (!correct) status = "struggling";
  else if (consecutiveCorrect >= 2) status = "mastered";
  else if (status === "untested" || status === "struggling") status = "inprogress";
  return updateObjective(list, objId, {
    attempts,
    totalAttempts: attempts,
    correctCount,
    consecutiveCorrect,
    status,
    lastTested: now,
    lastUpdated: now,
  });
}

/**
 * Derive the visible status from objective-linked question evidence without
 * writing it back as a manual rating. Any linked attempt counts as seen;
 * recent misses surface as repair, while correct exposure is developing (not
 * mastered). A newer explicit status change remains authoritative.
 */
export function objectiveStatusWithEvidence(objective, evidence = {}) {
  const savedStatus = objective?.status || "untested";
  const attempts = Math.max(0, Number(evidence?.attempts) || 0);
  if (!attempts) return savedStatus;

  const evidenceAt = Number(evidence.lastSeen) || Date.parse(evidence.lastSeen) || 0;
  const statusAt = Number(objective?.lastUpdated) || Date.parse(objective?.lastUpdated) || 0;
  // An explicit reset to "untested" must not erase the fact that a learner has
  // already encountered this objective. Coverage is an exposure measure; keep
  // deriving its visible status from durable attempts even when a later metadata
  // or status timestamp is newer than the last quiz event.
  if (statusAt > evidenceAt && savedStatus !== "untested") return savedStatus;

  const recent = Array.isArray(evidence.recent) ? evidence.recent : [];
  const lastCorrect = recent.length ? recent[recent.length - 1] === true : null;
  if (lastCorrect === false) return "struggling";
  if (lastCorrect === true) return savedStatus === "mastered" ? "mastered" : "inprogress";
  return savedStatus === "mastered" ? "mastered" : "inprogress";
}

/** Link an objective to a lecture, marking it manually aligned. */
export function assignToLecture(objectives, objId, lecId, now) {
  if (!objId || !lecId) return objectives || [];
  return updateObjective(objectives, objId, {
    linkedLecId: lecId,
    sourceFile: lecId,
    manuallyAligned: true,
    alignedAt: now,
  });
}

/**
 * Bulk link. App's bulk paths set no `alignedAt` — kept as-is so a bulk assign
 * stays distinguishable from a single one in existing data.
 */
export function assignManyToLecture(objectives, objIds, lecId) {
  if (!lecId || !objIds?.length) return objectives || [];
  const ids = new Set(objIds);
  return (objectives || []).map((o) =>
    ids.has(o?.id)
      ? { ...o, linkedLecId: lecId, sourceFile: lecId, manuallyAligned: true }
      : o
  );
}

/** Unlink an objective from its lecture. */
export function removeLectureLink(objectives, objId) {
  if (!objId) return objectives || [];
  return updateObjective(objectives, objId, { linkedLecId: null, sourceFile: null });
}

/** Delete by id. */
export function deleteObjectives(objectives, objIds) {
  if (!objIds?.length) return objectives || [];
  const ids = new Set(objIds);
  return (objectives || []).filter((o) => !ids.has(o?.id));
}

/** App's note-matching key: first 55 chars, lowercased, non-word stripped. */
function noteKey(text) {
  return String(text || "").slice(0, 55).toLowerCase().replace(/\W/g, "");
}

/**
 * Replace everything a previous extraction wrote for one lecture with a fresh
 * pass, which is what re-ingesting a lecture means. Objectives belonging to
 * other lectures are untouched, and a personal note written against an
 * objective survives when the same objective comes back — App carried notes
 * across a re-upload the same way, and losing them is real data loss.
 */
export function replaceLectureObjectives(objectives, lecId, incoming) {
  if (!lecId) return objectives || [];
  const list = objectives || [];
  const belongs = (o) => o?.linkedLecId === lecId || o?.sourceFile === lecId;

  const notes = new Map();
  for (const o of list) {
    if (!belongs(o) || !String(o?.personalNotes || "").trim()) continue;
    const k = noteKey(o.objective || o.text);
    if (k) notes.set(k, o.personalNotes);
  }

  // Answers, question links and recall checks are keyed by objective id, and
  // extraction mints new ids every time. The same objective coming back in a
  // newer deck keeps the id it had, so none of that is orphaned.
  const unclaimed = list.filter((o) => belongs(o) && o.id != null);
  const claim = (o) => {
    const code = objectiveCode(o);
    let index = unclaimed.findIndex((old) => sameObjectiveWording(old, o) && (!code || !objectiveCode(old) || objectiveCode(old) === code));
    if (index < 0 && code) index = unclaimed.findIndex((old) => objectiveCode(old) === code && !sourceObjectiveTextConflict(old, o));
    return index < 0 ? null : unclaimed.splice(index, 1)[0];
  };

  const added = (incoming || []).map((o) => {
    const carried = notes.get(noteKey(o?.objective || o?.text));
    const same = claim(o);
    return {
      ...o,
      ...(same ? { id: same.id, ...(same.status ? { status: same.status } : {}) } : {}),
      linkedLecId: lecId,
      sourceFile: lecId,
      ...(carried && !String(o?.personalNotes || "").trim() ? { personalNotes: carried } : {}),
    };
  });

  return [...list.filter((o) => !belongs(o)), ...added];
}

/** An objective counts as linked only when it points at a real lecture in the block. */
export function isLinked(objective, blockLectures) {
  const lid = objective?.linkedLecId;
  if (!lid || lid === "imported" || lid === "unknown") return false;
  return (blockLectures || []).some((l) => l.id === lid);
}

/** Objectives that can actually be studied through a lecture in this block. */
export function selectLinkedObjectives(objectives, blockLectures) {
  return (objectives || []).filter((objective) => isLinked(objective, blockLectures));
}

/** Drop every objective not linked to a lecture in this block. */
export function deleteUnlinked(objectives, blockLectures) {
  return (objectives || []).filter((o) => isLinked(o, blockLectures));
}

// ── Rollups (pure) ───────────────────────────────────────────────────

const MASTERED = "mastered";
const STRUGGLING = "struggling";
const IN_PROGRESS = "in_progress";

/** Counts per status bucket, with anything unrecognised counted as untested. */
export function statusCounts(objectives) {
  const list = objectives || [];
  const counts = { mastered: 0, in_progress: 0, struggling: 0, untested: 0, total: list.length };
  for (const o of list) {
    if (o?.status === MASTERED) counts.mastered += 1;
    else if (o?.status === STRUGGLING) counts.struggling += 1;
    else if (o?.status === IN_PROGRESS) counts.in_progress += 1;
    else counts.untested += 1;
  }
  return counts;
}

/** Mastered share, 0-100, rounded. Null when there is nothing to cover. */
export function coveragePct(objectives) {
  const { mastered, total } = statusCounts(objectives);
  if (!total) return null;
  return Math.round((mastered / total) * 100);
}

/** Objectives grouped by bloom level, each with its own status rollup. */
export function bloomRollup(objectives) {
  const byLevel = new Map();
  for (const o of objectives || []) {
    const level = o?.bloom_level ?? null;
    if (!byLevel.has(level)) byLevel.set(level, []);
    byLevel.get(level).push(o);
  }
  return [...byLevel.entries()]
    .map(([level, list]) => ({
      level,
      name: list.find((o) => o?.bloom_level_name)?.bloom_level_name ?? null,
      counts: statusCounts(list),
      coverage: coveragePct(list),
    }))
    .sort((a, b) => (a.level ?? Infinity) - (b.level ?? Infinity));
}

/** How much of the block is actually wired to lectures. */
export function alignmentStats(objectives, blockLectures) {
  const list = objectives || [];
  const linked = list.filter((o) => isLinked(o, blockLectures));
  const byLecture = {};
  for (const o of linked) {
    byLecture[o.linkedLecId] = (byLecture[o.linkedLecId] || 0) + 1;
  }
  return {
    total: list.length,
    linked: linked.length,
    unlinked: list.length - linked.length,
    pct: list.length ? Math.round((linked.length / list.length) * 100) : null,
    byLecture,
  };
}

// ── Command handlers (effects injected) ──────────────────────────────

/**
 * Bind the reducers to a store.
 *
 * @param {object} deps
 * @param {() => object} deps.read   full `rxt-block-objectives` map
 * @param {(next: object) => void} deps.write  authoritative replace of that map
 * @param {() => string} [deps.now]  ISO timestamp source (injected for tests)
 * @param {() => void} [deps.notify] called after a successful write
 *
 * Every command returns the write-set it produced — `{ blockId, key, entry,
 * objectives }` — or `null` when the reducer changed nothing, so callers (and
 * tests) can assert on the effect without reading storage back.
 */
export function createObjectiveCommands({ read, write, now = () => new Date().toISOString(), notify }) {
  function apply(blockId, reduce) {
    if (blockId == null || blockId === "") return null;
    const store = read() || {};
    const key = storageKeyFor(store, blockId);
    const current = flattenEntry(readEntry(store, blockId));
    const next = reduce(current);
    if (next === current) return null;
    const entry = toEntry(store[key], next);
    write({ ...store, [key]: entry });
    notify?.();
    return { blockId, key, entry, objectives: next };
  }

  return {
    setStatus: (blockId, objId, status, opts) =>
      apply(blockId, (objs) => setStatus(objs, objId, status, now(), opts)),
    selfRate: (blockId, objId, status) =>
      apply(blockId, (objs) => selfRate(objs, objId, status, now())),
    updateObjective: (blockId, objId, patch) =>
      apply(blockId, (objs) => updateObjective(objs, objId, patch)),
    assignToLecture: (blockId, objId, lecId) =>
      apply(blockId, (objs) => assignToLecture(objs, objId, lecId, now())),
    assignManyToLecture: (blockId, objIds, lecId) =>
      apply(blockId, (objs) => assignManyToLecture(objs, objIds, lecId)),
    removeLectureLink: (blockId, objId) =>
      apply(blockId, (objs) => removeLectureLink(objs, objId)),
    deleteObjectives: (blockId, objIds) =>
      apply(blockId, (objs) => deleteObjectives(objs, objIds)),
    deleteUnlinked: (blockId, blockLectures) =>
      apply(blockId, (objs) => deleteUnlinked(objs, blockLectures)),
    repairSourceLinks: (blockId, lecture, incoming) =>
      apply(blockId, objs => repairSourceObjectiveLinks(objs, lecture, incoming)),
    repairCranialLinks: (blockId, lecture, incoming, lectures) =>
      apply(blockId, objs => repairCranialLectureLinks(objs, lecture, incoming, lectures)),
    replaceLectureObjectives: (blockId, lecId, incoming) =>
      apply(blockId, (objs) => replaceLectureObjectives(objs, lecId, incoming)),
  };
}
