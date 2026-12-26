/**
 * Per-lecture pool of AI-generated MCQs.
 *
 * Shape: { [lectureId]: { questions: MCQQuestion[], generatedAt: string } }
 *
 * Additive — new questions merge into the existing pool rather than replacing it.
 * This lets users build up a bank across multiple quiz runs without re-generating
 * questions they already have.
 *
 * Firestore is the source of truth through cloudBase. The legacy whole-pool KV
 * document is read for migration compatibility, but new writes use bounded
 * per-lecture chunks so the cache cannot grow past Firestore's 1 MiB limit.
 *
 * Nothing is evicted. Until 2026-12-17 each lecture kept only its newest 150
 * questions and the pool kept only the 30 most recently updated lectures; an
 * evicted lecture was marked `deleted` in the index while its shard documents
 * stayed in Firestore. read() restores those lectures from the surviving shards
 * (or the legacy pool) and the next save writes them back into the index.
 */
import { readCloud, updateCloudGroupAwait, writeCloudAwait, subscribeToCloudStore, isHydrated as cloudIsHydrated, readError as cloudReadError } from "./cloudBase.js";
import { readJson, writeJson } from "./base.js";
import { areNearDuplicateQuestions } from "../engine/questionSimilarity.js";

export const key = "rxt-gen-questions";
const indexKey = "rxt-gen-questions-index-v2";
const fallback = {};
const MAX_SHARD_BYTES = 350_000;
let activeUserId = null;
let persistQueue = Promise.resolve();
let pendingPersistError = null;
const optimisticValues = new Map();
const shardKey = (lectureId, part) => `rxt-gen-questions-v2:${lectureId}:${part}`;
// Evicted lectures have no part count in their index marker; probe this many shards.
const MAX_RESTORE_PARTS = 8;

function dedupeQuestions(questions) {
  const seen = new Set();
  return questions.filter((question) => {
    const id = question?.id || normalizedStem(question?.stem);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * Questions of a lecture the old caps marked deleted. Its shard documents were
 * never removed, so read them until the first missing part. Returns the legacy
 * entry (or null) while the first shard has not loaded.
 */
function restoreEvictedLecture(userId, lectureId, legacyEntry) {
  const questions = [];
  for (let part = 0; part < MAX_RESTORE_PARTS; part += 1) {
    const chunk = readCloud(userId, shardKey(lectureId, part), null);
    if (Array.isArray(chunk)) { questions.push(...chunk); continue; }
    if (part === 0 && !cloudIsHydrated(userId, shardKey(lectureId, part))) return legacyEntry || null;
    break;
  }
  const merged = dedupeQuestions([...questions, ...(legacyEntry?.questions || [])]);
  if (!merged.length) return null;
  return { questions: merged, generatedAt: legacyEntry?.generatedAt || "", restored: true };
}

export function read(userId) {
  const cacheId = userId || "anon";
  if (optimisticValues.has(cacheId)) return optimisticValues.get(cacheId);
  if (!userId) return readJson(userId, key, fallback) || {};
  activeUserId = userId;
  const legacy = readCloud(userId, key, fallback) || {};
  const index = readCloud(userId, indexKey, null);
  if (!index) return legacy;
  const result = { ...legacy };
  for (const [lectureId, metadata] of Object.entries(index)) {
    if (metadata?.deleted) {
      const restored = restoreEvictedLecture(userId, lectureId, legacy[lectureId]);
      if (restored) result[lectureId] = restored; else delete result[lectureId];
      continue;
    }
    if (!metadata || !Number.isInteger(metadata.parts)) continue;
    const questions = [];
    let complete = true;
    for (let part = 0; part < metadata.parts; part += 1) {
      const chunk = readCloud(userId, shardKey(lectureId, part), null);
      if (!Array.isArray(chunk)) { complete = false; break; }
      questions.push(...chunk);
    }
    // Keep serving the last legacy pool until all replacement shards hydrate.
    if (complete) result[lectureId] = { questions, generatedAt: metadata.generatedAt || "" };
  }
  return result;
}

function splitQuestions(questions) {
  const parts = [];
  let current = [];
  let bytes = 2;
  for (const question of questions) {
    const itemBytes = new TextEncoder().encode(JSON.stringify(question)).length + (current.length ? 1 : 0);
    if (itemBytes + 2 > MAX_SHARD_BYTES) throw new Error("A generated question is too large to save safely.");
    if (current.length && bytes + itemBytes > MAX_SHARD_BYTES) {
      parts.push(current);
      current = [];
      bytes = 2;
    }
    current.push(question);
    bytes += itemBytes;
  }
  if (current.length || !parts.length) parts.push(current);
  return parts;
}

async function persist(userId, value, previous) {
  if (!userId) {
    // Signed-out pool lives in localStorage. A full quota keeps the questions in
    // memory for this session instead of dropping any of them.
    try { writeJson(userId, key, value); } catch (error) {
      if (!/quota/i.test(String(error?.name || "") + String(error?.message || ""))) throw error;
      console.warn("generated questions: local storage is full; signed-out questions are kept for this session only");
    }
    return value;
  }
  activeUserId = userId;
  const legacy = readCloud(userId, key, fallback) || {};
  const priorIndex = readCloud(userId, indexKey, null) || {};
  for (const [lectureId, stored] of Object.entries(value || {})) {
    // A lecture restored from surviving shards is rewritten under a live index entry.
    const { restored: _restored, ...entry } = stored || {};
    const oldEntry = previous?.[lectureId] ?? legacy[lectureId];
    if (priorIndex[lectureId] && !priorIndex[lectureId].deleted && JSON.stringify(oldEntry) === JSON.stringify(stored)) continue;
    await saveLecture(userId, lectureId, entry, oldEntry);
  }
  return value;
}

/**
 * Save one lecture's change on top of what Firestore holds right now. The app
 * and a cloud bank run (which works for minutes from the copy it started with)
 * write the same documents, so replacing them from a local copy would drop the
 * other side's questions. Nothing here ever removes a question, and only this
 * lecture's index entry changes.
 */
async function saveLecture(userId, lectureId, entry, oldEntry) {
  const documentsFor = (index, children) => {
    const saved = Object.values(children).filter(Array.isArray).flat();
    const parts = splitQuestions(mergeQuestions(saved, entry.questions, oldEntry?.questions));
    return {
      value: { ...index, [lectureId]: { parts: parts.length, generatedAt: entry.generatedAt || new Date().toISOString() } },
      writes: parts.map((part, i) => ({ logicalKey: shardKey(lectureId, i), value: part })),
    };
  };
  // Without a live index entry, look for shards an older save left behind.
  const partsOf = (index) => {
    const metadata = index?.[lectureId];
    const count = metadata && !metadata.deleted ? Number(metadata.parts) || 0 : MAX_RESTORE_PARTS;
    return Array.from({ length: count }, (_, part) => shardKey(lectureId, part));
  };
  try {
    await updateCloudGroupAwait(userId, indexKey, partsOf, documentsFor);
  } catch (error) {
    // Transactions need a connection; plain writes are queued until there is one.
    if (error?.code !== "unavailable" && !/offline/i.test(String(error?.message || ""))) throw error;
    const index = readCloud(userId, indexKey, null) || {};
    const { value, writes } = documentsFor(index, Object.fromEntries(partsOf(index).map((name) => [name, readCloud(userId, name, null)])));
    // Publish the index only after every replacement chunk is confirmed saved.
    await Promise.all(writes.map((write) => writeCloudAwait(userId, write.logicalKey, write.value)));
    await writeCloudAwait(userId, indexKey, value);
  }
}

/** `saved` plus every question in `mine`; for shared questions, only the fields changed since `base` are applied. */
function mergeQuestions(saved, mine = [], base = []) {
  const idOf = (question) => normalizedStem(question?.stem) || question?.id;
  const baseById = new Map((base || []).map((question) => [idOf(question), question]));
  const merged = new Map(dedupeQuestions(saved).map((question) => [idOf(question), question]));
  for (const question of mine || []) {
    const id = idOf(question);
    const existing = merged.get(id);
    if (!existing) { merged.set(id, question); continue; }
    const before = baseById.get(id);
    if (!before) continue;
    const changed = Object.entries(question).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(before[field]));
    if (changed.length) merged.set(id, { ...existing, ...Object.fromEntries(changed) });
  }
  return [...merged.values()];
}

function queuePersist(userId, value, previous) {
  optimisticValues.set(userId || "anon", value);
  persistQueue = persistQueue.then(() => persist(userId, value, previous)).then((saved) => {
    pendingPersistError = null;
    if (userId) {
      if (optimisticValues.get(userId) === saved) optimisticValues.delete(userId);
    } else optimisticValues.set("anon", saved);
  }).catch((error) => {
    pendingPersistError = error;
    console.warn("generated questions: save failed; current quiz remains usable but this update was not confirmed in Firestore", error?.message || error);
  });
}

/**
 * Merge new questions into the stored pool for a lecture.
 * Deduplicates by normalized stem to avoid punctuation/case-only repeats across runs.
 */
function normalizedStem(stem) {
  return String(stem || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function questionId(question) {
  const input = normalizedStem(question?.stem);
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `q_${(hash >>> 0).toString(36)}`;
}

export function addQuestions(userId, lectureId, newQuestions) {
  if (!lectureId || !newQuestions?.length) return;
  const current = read(userId);
  const existing = current[lectureId]?.questions ?? [];
  const existingStems = new Set(existing.map((q) => normalizedStem(q.stem)));
  const now = new Date().toISOString();
  const fresh = [];
  for (const question of newQuestions) {
    const stemKey = normalizedStem(question?.stem);
    if (!stemKey || existingStems.has(stemKey) || [...existing, ...fresh].some((other) => areNearDuplicateQuestions(question, other))) continue;
    existingStems.add(stemKey);
    fresh.push({
      ...question,
      id: question.id || questionId(question),
      createdAt: question.createdAt || now,
      timesAnswered: Number(question.timesAnswered) || 0,
      timesCorrect: Number(question.timesCorrect) || 0,
    });
  }
  // No per-lecture or per-pool cap: questions are only ever added. Firestore
  // size is handled by per-lecture shards (see persist).
  const next = {
    ...current,
    [lectureId]: { questions: [...existing, ...fresh], generatedAt: now },
  };
  queuePersist(userId, next, current);
  return next;
}

/** Seen is separate from answered: displaying an item never awards performance credit. */
export function isQuestionUnseen(question) {
  return (Number(question?.timesAnswered) || 0) === 0 && !question?.firstPresentedAt && !question?.checkpointAssignedAt;
}

export function recordPresentation(userId, lectureId, stem) {
  const current = read(userId);
  const entry = current[lectureId];
  if (!entry || !stem) return current;
  const stemKey = normalizedStem(stem);
  const target = entry.questions.find(question => normalizedStem(question.stem) === stemKey);
  if (!target || target.firstPresentedAt) return current;
  const questions = entry.questions.map(question => question === target
    ? { ...question, firstPresentedAt: new Date().toISOString() } : question);
  const next = { ...current, [lectureId]: { ...entry, questions } };
  queuePersist(userId, next, current);
  return next;
}

/** Reserve issued checkpoint items without recording an answer or claiming they were displayed. */
export function reserveCheckpointQuestions(userId,lectureId,items,sessionId,at=Date.now()){
 const current=read(userId),entry=current[lectureId];if(!entry)return current;
 const stems=new Set(items.map(q=>normalizedStem(q.stem)));
 const questions=entry.questions.map(q=>stems.has(normalizedStem(q.stem))?{...q,checkpointAssignedAt:q.checkpointAssignedAt||at,checkpointSessionId:q.checkpointSessionId||sessionId}:q);
 const next={...current,[lectureId]:{...entry,questions}};queuePersist(userId,next,current);return next;
}

/** Record reserve usage so future quizzes serve unseen questions first. */
export function recordUse(userId, lectureId, stem, correct) {
  if (!lectureId || !stem) return read(userId);
  const current = read(userId);
  const entry = current[lectureId];
  if (!entry) return current;
  const stemKey = normalizedStem(stem);
  const questions = entry.questions.map((question) => normalizedStem(question.stem) === stemKey ? {
    ...question,
    timesAnswered: (Number(question.timesAnswered) || 0) + 1,
    timesCorrect: (Number(question.timesCorrect) || 0) + (correct ? 1 : 0),
    lastCorrect: !!correct,
    lastAnsweredAt: new Date().toISOString(),
  } : question);
  const next = { ...current, [lectureId]: { ...entry, questions } };
  queuePersist(userId, next, current);
  return next;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Answered questions leave the adaptive reserve. They return only for deliberate
 * review: immediately after the latest miss, or after a success-based spacing gap.
 */
export function isQuestionReviewDue(question, now = Date.now()) {
  const answered = Number(question?.timesAnswered) || 0;
  if (!answered) return false;
  const correct = Number(question?.timesCorrect) || 0;
  const latestWasWrong = question?.lastCorrect === false
    || (question?.lastCorrect == null && correct < answered);
  if (latestWasWrong) return true;
  const lastAnsweredAt = Date.parse(question?.lastAnsweredAt || "");
  if (!Number.isFinite(lastAnsweredAt)) return true;
  const successfulReviews = Math.max(1, correct);
  const spacingDays = successfulReviews === 1 ? 3 : successfulReviews === 2 ? 7 : 14;
  return Number(now) - lastAnsweredAt >= spacingDays * DAY_MS;
}

/**
 * Add one highlighted phrase to a question, matched by stem (the same key
 * addQuestions dedupes on). No-op if the question isn't in the pool — a
 * highlight on a question that never got saved has nothing to attach to.
 */
export function addHighlight(userId, lectureId, stem, phrase) {
  if (!lectureId || !stem || !phrase) return read(userId);
  const current = read(userId);
  const entry = current[lectureId];
  if (!entry) return current;
  const questions = entry.questions.map((q) => {
    if (q.stem !== stem) return q;
    const existing = q.highlights || [];
    if (existing.includes(phrase)) return q;
    return { ...q, highlights: [...existing, phrase] };
  });
  const next = { ...current, [lectureId]: { ...entry, questions } };
  queuePersist(userId, next, current);
  return next;
}

export function setHighlights(userId, lectureId, stem, highlights) {
  const current = read(userId);
  const entry = current[lectureId];
  if (!entry) return current;
  const questions = entry.questions.map(q => q.stem === stem ? { ...q, highlights } : q);
  const next = { ...current, [lectureId]: { ...entry, questions } };
  queuePersist(userId, next, current);
  return next;
}

export function questionsForLecture(userId, lectureId) {
  return read(userId)[lectureId]?.questions ?? [];
}

/** All retained generated questions, used to keep new quizzes fresh across blocks. */
export function questionsForAllLectures(userId) {
  return Object.values(read(userId) || {}).flatMap((entry) => entry?.questions || []);
}

export function countForLecture(userId, lectureId) {
  return questionsForLecture(userId, lectureId).length;
}

// React may reuse a subscribed snapshot between notifications. Keep direct
// reads for writers and generation synchronous, including optimistic updates.
export function snapshotMarker(userId) {
  return optimisticValues.get(userId || "anon");
}

export function subscribe(cb) {
  let shardUnsubs = [];
  const subscribeShards = () => {
    shardUnsubs.forEach((unsub) => unsub());
    const index = activeUserId ? (readCloud(activeUserId, indexKey, {}) || {}) : {};
    // Evicted lectures (old caps) have no part count: watch the shards they may still have.
    shardUnsubs = activeUserId ? Object.entries(index).flatMap(([lectureId, metadata]) =>
      Array.from({ length: metadata?.deleted ? MAX_RESTORE_PARTS : Math.max(0, Number(metadata?.parts) || 0) }, (_, part) =>
        subscribeToCloudStore(shardKey(lectureId, part), cb))) : [];
    cb();
  };
  const unsubs = [subscribeToCloudStore(key, cb), subscribeToCloudStore(indexKey, subscribeShards)];
  subscribeShards();
  return () => { unsubs.forEach((unsub) => unsub()); shardUnsubs.forEach((unsub) => unsub()); };
}

export function isHydrated(userId) {
  if (!userId) return true;
  activeUserId = userId;
  if (!cloudIsHydrated(userId, key) || !cloudIsHydrated(userId, indexKey)) return false;
  const index = readCloud(userId, indexKey, {}) || {};
  return Object.entries(index).filter(([, metadata]) => !metadata?.deleted).every(([lectureId, metadata]) =>
    Array.from({ length: Math.max(0, Number(metadata?.parts) || 0) }, (_, part) =>
      cloudIsHydrated(userId, shardKey(lectureId, part))).every(Boolean));
}

export function readError(userId) {
  if (!userId) return null;
  const index = readCloud(userId, indexKey, {}) || {};
  return cloudReadError(userId, key) || cloudReadError(userId, indexKey) ||
    Object.entries(index).filter(([, metadata]) => !metadata?.deleted).flatMap(([lectureId, metadata]) =>
      Array.from({ length: Math.max(0, Number(metadata?.parts) || 0) }, (_, part) =>
        cloudReadError(userId, shardKey(lectureId, part)))).find(Boolean) || null;
}

/** Await queued shard writes and reject if the latest save attempt was not confirmed. */
export async function flushPendingWrites() {
  await persistQueue;
  if (pendingPersistError) throw pendingPersistError;
}
