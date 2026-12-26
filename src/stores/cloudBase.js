import {evidenceStorageValue} from './evidenceStorage.js';
import { releaseConfirmedCloudCopy } from "../browserStorage.js";
import { applyLocalCap, skipLocalRestore } from "./capped.js";
/**
 * Firestore-backed store primitives — the same read/write/subscribe contract
 * `base.js` exposes, with Firestore as the source of truth instead of a
 * localStorage blob that has to be merged back afterwards.
 *
 * `read` stays synchronous because every consumer is written that way. It
 * serves an in-memory cache filled by an `onSnapshot` listener, which is
 * started lazily on the first read of a key. Until the first snapshot lands the
 * cache reports itself un-hydrated, which is what makes `loading` real in
 * useStoreResource — previously it was hardcoded false.
 *
 * Firestore is the source of truth; firebase.js uses the SDK memory cache to
 * avoid persistent multi-tab coordination records exhausting localStorage.
 * The bounded app-owned local mirrors below still bridge synchronous legacy
 * readers while snapshots hydrate from Firestore.
 *
 * Docs live at users/{uid}/kv/{key} in the shape the existing sync already
 * writes — `{ data: value }` — so a converted store reads what is there today
 * with no migration.
 */
import { doc, onSnapshot, setDoc, serverTimestamp, runTransaction } from "firebase/firestore";
import { db } from "../firebase.js";
import { encodeDocId } from "../idCodec.js";
import { notifyStoreChanged, subscribeToStore, writeJson } from "./base.js";

/** `${userId}:${logicalKey}` -> { value, hydrated, unsub, error } */
const entries = new Map();
let localMirrorQuotaWarned = false;

// Test seam, mirroring functions/index.js: vi.mock of firebase/firestore does
// not reliably intercept these calls, so tests swap the backend directly.
let backend = null;
export function __setCloudBackendForTests(fake) {
  backend = fake;
  entries.clear();
}
function api() {
  return backend || { doc, onSnapshot, setDoc, serverTimestamp, runTransaction };
}

const cacheKey = (userId, logicalKey) => `${userId || "anon"}:${logicalKey}`;

/**
 * Firestore rejects `undefined` outright — one field kills the whole write.
 *
 * localStorage never cared: JSON.stringify drops undefined silently, so the data
 * has been carrying fields like `lastConfidence: undefined` for as long as it
 * has existed. An absent field reads back the same as an undefined one, so
 * dropping them changes nothing for any consumer.
 */
export function stripUndefined(value) {
  if (Array.isArray(value)) return value.filter((item) => item !== undefined).map(stripUndefined);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = stripUndefined(v);
    }
    return out;
  }
  return value;
}

/**
 * Where each key actually lives in Firestore.
 *
 * Not everything is a `kv` document. Five stores were promoted to their own
 * `state/{name}` documents by the original sync, with names that do not match
 * the localStorage key — rxt-weak-concepts is state/weak_concepts, rxt-tracker-v2
 * is state/tracker. Reading them from kv/{key} finds nothing, which is exactly
 * what happened on the first live run of this: terms came back empty.
 *
 * Two keys are not single documents at all and cannot be served from here:
 * rxt-lec-meta is a document per lecture and rxt-block-objectives is a document
 * per block. They need a collection-backed store, not this one.
 */
const STATE_DOCS = {
  "rxt-terms": "terms",
  "rxt-performance": "performance",
  "rxt-completion": "completion",
  "rxt-weak-concepts": "weak_concepts",
  "rxt-tracker-v2": "tracker",
};

const COLLECTION_BACKED = new Set(["rxt-lec-meta", "rxt-block-objectives"]);

export function docPathFor(userId, logicalKey) {
  if (COLLECTION_BACKED.has(logicalKey)) {
    throw new Error(`${logicalKey} is a collection, not a single document — it needs a collection-backed store`);
  }
  const stateName = STATE_DOCS[logicalKey];
  return stateName
    ? ["users", userId, "state", stateName]
    : ["users", userId, "kv", encodeDocId(logicalKey)];
}

function docRef(userId, logicalKey) {
  const { doc: docFn } = api();
  return docFn(db, ...docPathFor(userId, logicalKey));
}

const LEARNER_EVIDENCE_KEY = "rxt-learner-evidence-v1";
const LEARNER_EVIDENCE_SHARD_PREFIX = `${LEARNER_EVIDENCE_KEY}-shard-`;
function notifyCloudChange(logicalKey, detail) {
  notifyStoreChanged(logicalKey, detail);
  // Learner-evidence consumers subscribe to the logical profile, not every
  // dynamically created archive shard. Wake that subscription when a shard
  // hydrates or changes so read() can rebuild the complete journal.
  if (logicalKey.startsWith(LEARNER_EVIDENCE_SHARD_PREFIX)) {
    notifyStoreChanged(LEARNER_EVIDENCE_KEY, { ...detail, shardKey: logicalKey });
  }
}

function entryFor(userId, logicalKey) {
  const id = cacheKey(userId, logicalKey);
  let entry = entries.get(id);
  if (!entry) {
    entry = { value: undefined, hydrated: false, unsub: null, error: null };
    entries.set(id, entry);
  }
  return entry;
}

/**
 * Keys still read straight out of localStorage somewhere get a mirrored copy.
 *
 * This list existed for App.jsx. App.jsx is gone, and the list is still here,
 * because deleting App did not delete every direct localStorage read:
 *
 *   rxt-performance, rxt-completion  DeepLearn.jsx, 7 sites
 *   rxt-terms, rxt-lec-meta,
 *   rxt-block-objectives             shell/data.js — readTerms/readLectures/
 *                                    blockCoverage, called from BlockHome,
 *                                    Sidebar, Shell and ScheduleImportModal
 *   rxt-weak-concepts                weakConcepts.js + ObjectiveTracker
 *   rxt-terms                        AnkiSyncModal
 *   all of them                      firebaseData.js, the legacy merge-sync
 *
 * Firestore is the source of truth either way; localStorage is a read-only
 * shadow for those readers. An entry comes off this list when its last direct
 * reader is converted to a store — at which point the key becomes cloud-only
 * and stops costing storage. Emptying it before then hands those readers a copy
 * that silently stops updating.
 */
const MIRRORED_TO_LOCAL = new Set([
  "rxt-terms",
  "rxt-performance",
  "rxt-completion",
  "rxt-weak-concepts",
  "rxt-lec-meta",
  "rxt-block-objectives",
  "rxt-tracker-v2",
]);

export function isMirrored(logicalKey) {
  return MIRRORED_TO_LOCAL.has(logicalKey);
}

function mirrorLocally(userId, logicalKey, value) {
  if (!isMirrored(logicalKey) || value === undefined) return;
  try {
    // silent: the caller announces this change itself, and notifying here too
    // would run every subscriber twice per write.
    // Mirror only the bounded working set for stores whose cloud history can
    // grow indefinitely; Firestore still receives the complete value below.
    writeJson(userId, logicalKey, applyLocalCap(logicalKey, value), { silent: true });
  } catch (e) {
    // A full quota must not break the cloud write that already succeeded, and
    // should not produce one console error for every hydrated store.
    if (/quota|storage/i.test(String(e?.message || e))) {
      if (!localMirrorQuotaWarned) {
        localMirrorQuotaWarned = true;
        console.warn(`local cache is full while mirroring ${logicalKey}; Firestore remains authoritative and this copy stays in memory`);
      }
      return;
    }
    console.warn(`store ${logicalKey}: local mirror failed`, e?.message || e);
  }
}

/**
 * Start listening, once per user+key. Safe to call on every read: the listener
 * is memoised and Firestore serves repeat reads from its own cache.
 */
export function ensureSubscribed(userId, logicalKey) {
  if (!userId) return;
  const entry = entryFor(userId, logicalKey);
  if (entry.unsub) return;

  const { onSnapshot: watch } = api();
  entry.unsub = watch(
    docRef(userId, logicalKey),
    (snap) => {
      entry.value = snap.exists() ? snap.data()?.data : undefined;
      entry.hydrated = true;
      entry.error = null;
      if (skipLocalRestore(logicalKey) && snap.metadata?.fromCache === false && snap.metadata?.hasPendingWrites === false) {
        releaseConfirmedCloudCopy(logicalKey, entry.value);
        releaseConfirmedCloudCopy(`rxt:${userId}:${logicalKey}`, entry.value);
      }
      // Legacy readers use the bare key. Once both slots match the confirmed
      // projection, resolveWriteKey will keep just that slot up to date.
      if (logicalKey === "rxt-weak-concepts" && entry.value &&
          snap.metadata?.fromCache === false && snap.metadata?.hasPendingWrites === false) {
        const scoped = `rxt:${userId}:${logicalKey}`;
        try {
          const raw = localStorage.getItem(scoped);
          if (raw && raw === localStorage.getItem(logicalKey)) {
            releaseConfirmedCloudCopy(scoped, applyLocalCap(logicalKey, entry.value));
          }
        } catch { /* unavailable storage must not interrupt hydration */ }
      }
      // A change made on another device has to reach App's copy too.
      mirrorLocally(userId, logicalKey, entry.value);
      notifyCloudChange(logicalKey, { userId, source: "firestore" });
    },
    (error) => {
      // Leave the last good value in place; a listener error must not blank the UI.
      entry.error = error;
      entry.hydrated = true;
      console.warn(`store ${logicalKey}: snapshot failed`, error?.message || error);
      notifyCloudChange(logicalKey, { userId, source: "firestore-error" });
    }
  );
}

/** True once the first snapshot for this key has arrived. */
export function isHydrated(userId, logicalKey) {
  if (!userId) return true; // nothing to wait for when signed out
  return entryFor(userId, logicalKey).hydrated;
}

export function readError(userId, logicalKey) {
  if (!userId) return null;
  return entryFor(userId, logicalKey).error;
}

/** Synchronous read from the cache; starts the listener the first time. */
export function readCloud(userId, logicalKey, fallback) {
  if (!userId) return fallback;
  ensureSubscribed(userId, logicalKey);
  const entry = entryFor(userId, logicalKey);
  return entry.value === undefined ? fallback : entry.value;
}

/**
 * Authoritative replace, matching what a store `write` has always meant: a
 * delete has to stay deleted. The cache is updated first so the UI does not
 * wait for the round trip, and Firestore's own queue handles offline.
 */
export function writeCloud(userId, logicalKey, value, { merge = false } = {}) {
  if (!userId) return value;
  const entry = entryFor(userId, logicalKey);
  entry.value = value;
  entry.hydrated = true;
  mirrorLocally(userId, logicalKey, value);
  notifyStoreChanged(logicalKey, { userId, source: "local-write" });

  const { setDoc: put, serverTimestamp: stamp } = api();
  Promise.resolve(
    put(docRef(userId, logicalKey), { data: stripUndefined(evidenceStorageValue(logicalKey,value)), updatedAt: stamp() }, { merge })
  ).catch((e) => console.warn(`store ${logicalKey}: write failed`, e?.message || e));

  return value;
}

/**
 * Awaitable, non-swallowing sibling of `writeCloud`. Same optimistic local-
 * cache update (the UI does not wait on the round trip), but the returned
 * promise genuinely reflects whether the Firestore write succeeded — no
 * `.catch()` swallows the rejection here, unlike `writeCloud`. Callers that
 * need to know for certain whether the write landed (e.g. exam-tab
 * finalization marking a completion marker true) should await this instead.
 */
export function writeCloudAwait(userId, logicalKey, value) {
  if (!userId) return Promise.resolve(value);
  const entry = entryFor(userId, logicalKey);
  entry.value = value;
  entry.hydrated = true;
  mirrorLocally(userId, logicalKey, value);
  notifyStoreChanged(logicalKey, { userId, source: "local-write" });

  const { setDoc: put, serverTimestamp: stamp } = api();
  return Promise.resolve(
    put(docRef(userId, logicalKey), { data: stripUndefined(evidenceStorageValue(logicalKey,value)), updatedAt: stamp() }, { merge: false })
  ).then(() => value); // deliberately no .catch — rejection must propagate to the caller
}

/** Atomic read/modify/write; publish cache state only after the transaction commits. */
export async function updateCloudAwait(userId, logicalKey, update) {
  if (!userId) throw new Error("Sign in before changing this record.");
  const {runTransaction: transact, serverTimestamp: stamp} = api();
  const ref = docRef(userId, logicalKey);
  const value = await transact(db, async transaction => {
    const snapshot = await transaction.get(ref);
    const next = stripUndefined(update(snapshot.exists() ? snapshot.data()?.data : undefined));
    transaction.set(ref, {data: evidenceStorageValue(logicalKey,next), updatedAt: stamp()});
    return next;
  });
  const entry = entryFor(userId, logicalKey);
  entry.value = value; entry.hydrated = true; entry.error = null;
  mirrorLocally(userId, logicalKey, value);
  notifyStoreChanged(logicalKey, {userId, source: "confirmed-transaction"});
  return value;
}

/** Atomic primary-document update with a dynamic set of sibling KV writes.
 * All reads happen before writes, satisfying Firestore transaction ordering. */
export async function updateCloudGroupAwait(userId, logicalKey, childKeysFor, update) {
  if (!userId) throw new Error("Sign in before changing this record.");
  const {runTransaction: transact, serverTimestamp: stamp} = api();
  const ref = docRef(userId, logicalKey);
  const result = await transact(db, async transaction => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists() ? snapshot.data()?.data : undefined;
    const childKeys = [...new Set((childKeysFor(current) || []).filter(Boolean))];
    const childSnapshots = await Promise.all(childKeys.map(key => transaction.get(docRef(userId, key))));
    const children = Object.fromEntries(childKeys.map((key, index) => [key, childSnapshots[index].exists() ? childSnapshots[index].data()?.data : undefined]));
    const prepared = update(current, children) || {};
    const value = stripUndefined(prepared.value);
    const writes = (prepared.writes || []).map(write => ({ logicalKey: write.logicalKey, value: stripUndefined(write.value) }));
    transaction.set(ref, {data: evidenceStorageValue(logicalKey, value), updatedAt: stamp()});
    for (const write of writes) transaction.set(docRef(userId, write.logicalKey), {data: write.value, updatedAt: stamp()});
    return {value, writes};
  });
  for (const write of result.writes) {
    const child = entryFor(userId, write.logicalKey);
    child.value = write.value; child.hydrated = true; child.error = null;
    notifyCloudChange(write.logicalKey, {userId, source: "confirmed-transaction"});
  }
  const entry = entryFor(userId, logicalKey);
  entry.value = result.value; entry.hydrated = true; entry.error = null;
  mirrorLocally(userId, logicalKey, result.value);
  notifyCloudChange(logicalKey, {userId, source: "confirmed-transaction"});
  return result.value;
}

/** Same change notification channel as the localStorage stores. */
export function subscribeToCloudStore(logicalKey, cb) {
  return subscribeToStore(logicalKey, cb);
}

/** Drop listeners — sign-out, or a test. */
export function resetCloudStores() {
  for (const entry of entries.values()) {
    try { entry.unsub?.(); } catch { /* already gone */ }
  }
  entries.clear();
  localMirrorQuotaWarned = false;
}
