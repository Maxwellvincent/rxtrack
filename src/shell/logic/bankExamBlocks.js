// Which exams a school question bank counts for. A bank is filed under one
// block, but an IMCQ or ESoft quiz given during NB 3 can test NB 2 lectures,
// and NB 3 is then the exam it prepares for. The learner can mark a bank as
// another block's exam material: it then appears in that block's bank list and
// shapes that block's question wording, while its lecture and objective links
// stay on the lectures its questions actually test.

/** Blocks the learner marked this bank as exam material for. */
export function markedExamBlockIds(entry) {
  return Array.isArray(entry?.examBlockIds) ? entry.examBlockIds.filter(Boolean) : [];
}

/** Filed block, block where linking found it was taught, and marked exams. */
export function bankBlockIds(entry) {
  return [...new Set([entry?.blockId, entry?.mappingProgress?.scope?.homeBlockId, ...markedExamBlockIds(entry)].filter(Boolean))];
}

/** Whether a bank belongs in a block's question bank list. */
export function listedForBlock(entry, blockId) {
  return !!blockId && (entry?.blockId === blockId || markedExamBlockIds(entry).includes(blockId));
}

/** Meta with `filename` marked (or unmarked) as `blockId` exam material. */
export function withExamBlock(meta = {}, filename, blockId, marked) {
  const next = {};
  for (const [id, entry] of Object.entries(meta || {})) {
    if (entry?.filename !== filename) { next[id] = entry; continue; }
    const current = markedExamBlockIds(entry).filter(id2 => id2 !== blockId);
    next[id] = { ...entry, examBlockIds: marked && blockId !== entry.blockId ? [...current, blockId] : current };
  }
  return next;
}

const newBankId = () => typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
  ? crypto.randomUUID() : `bank-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Meta with `filename` filed under `blockId` (its home block, which also sets
 * its term). A bank with no meta entry gets one. The new home block is dropped
 * from its "also exam material for" marks, since it now belongs there.
 */
export function withHomeBlock(meta = {}, filename, blockId) {
  if (!filename || !blockId) return meta || {};
  const next = {}; let found = false;
  for (const [id, entry] of Object.entries(meta || {})) {
    if (entry?.filename !== filename) { next[id] = entry; continue; }
    found = true;
    next[id] = { ...entry, blockId, examBlockIds: markedExamBlockIds(entry).filter(item => item !== blockId) };
  }
  if (!found) next[newBankId()] = { filename, blockId, sourceKind: "school", analysisStatus: "ready", uploadedAt: Date.now() };
  return next;
}

/**
 * Meta with `filename` taken out of `fromBlockId`'s bank list and filed under
 * `toBlockId`. A bank listed in `fromBlockId` only because it was marked as
 * that block's exam material is unmarked there, so the move always removes it
 * from the block it was moved out of.
 */
export function withBankMoved(meta = {}, filename, fromBlockId, toBlockId) {
  if (!filename || !toBlockId || fromBlockId === toBlockId) return meta || {};
  return withExamBlock(withHomeBlock(meta, filename, toBlockId), filename, fromBlockId, false);
}

const compact = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
/**
 * Block a quiz most likely belongs to, from its name: the words before
 * "ESoft"/"IMCQ"/"Quiz" ("CPR 1 ESoft Quiz 2" → CPR 1; "NB ESOFT 2" → NB 2).
 * Only an unambiguous match is returned.
 */
export function guessHomeBlock(filename, blocks = []) {
  const match = String(filename || "").match(/^(.*?)\s*(e-?soft|imcq|quiz)\s*(\d+)?/i);
  if (!match) return null;
  let key = compact(match[1]);
  if (!key) return null;
  // "NB ESOFT 2": the number after ESoft names the block; after "Quiz" it is the quiz number.
  if (!/\d/.test(key) && match[3] && !/quiz/i.test(match[2])) key += match[3];
  const candidates = blocks.filter(block => block?.kind !== "cbse");
  const exact = candidates.filter(block => compact(block.name) === key);
  if (exact.length === 1) return exact[0];
  const prefix = candidates.filter(block => compact(block.name).startsWith(key));
  return prefix.length === 1 ? prefix[0] : null;
}
