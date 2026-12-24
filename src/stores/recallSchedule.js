import { readCloud, isHydrated as hydrated, readError as cloudReadError, subscribeToCloudStore, updateCloudAwait } from "./cloudBase.js";
import { readJson, writeJson } from "./base.js";
import { DEFAULT_RECALL_MINUTES } from "../engine/lectureCompanion.js";

/**
 * Index of every Lecture Companion unit with a recall schedule, so Today, the
 * shell's due banner and notifications can see checks across lectures without
 * loading each lecture's record. Entries: `${lectureId}:${unitId}` →
 * { lectureId, unitId, unitTitle, lectureTitle, dueAt, step, done }. Concepts explained
 * in your own words are here too (kind "explain", engine/explain.js). The
 * lecture's own record (stores/lectureCompanion.js) stays the source of truth.
 */
export const key = "rxt-recall-schedule-v1";
export const settingsKey = "rxt-recall-settings-v1";
const empty = () => ({ entries: {} });
export const read = (userId) => (userId ? readCloud(userId, key, empty()) : readJson(null, key, empty())) || empty();
export const isHydrated = (userId) => !userId || hydrated(userId, key);
export const readError = (userId) => (userId ? cloudReadError(userId, key) : null);
export const subscribe = (cb) => subscribeToCloudStore(key, cb);
export const entryKey = (lectureId, unitId) => `${lectureId}:${unitId}`;

async function update(userId, storeKey, fallback, fn) {
  if (!userId) { const next = fn(readJson(null, storeKey, fallback()) || fallback()); writeJson(null, storeKey, next); return next; }
  return updateCloudAwait(userId, storeKey, (current) => fn(current || fallback()));
}

/** Put (or with null, remove) one unit's entry. */
export function setEntry(userId, lectureId, unitId, entry) {
  const id = entryKey(lectureId, unitId);
  return update(userId, key, empty, (current) => {
    const entries = { ...(current.entries || {}) };
    if (entry) entries[id] = { lectureId, unitId, ...entry }; else delete entries[id];
    return { ...current, entries };
  });
}

/** Drop entries for a lecture's units that no longer exist. Explain checks belong to concepts, so they stay. */
export function pruneLecture(userId, lectureId, unitIds) {
  const keep = new Set(unitIds.map((id) => entryKey(lectureId, id)));
  return update(userId, key, empty, (current) => ({ ...current, entries: Object.fromEntries(Object.entries(current.entries || {})
    .filter(([id, e]) => e.lectureId !== lectureId || e.kind === "explain" || keep.has(id))) }));
}

const emptySettings = () => ({ minutes: DEFAULT_RECALL_MINUTES });
export const settings = {
  read: (userId) => (userId ? readCloud(userId, settingsKey, emptySettings()) : readJson(null, settingsKey, emptySettings())) || emptySettings(),
  isHydrated: (userId) => !userId || hydrated(userId, settingsKey),
  readError: (userId) => (userId ? cloudReadError(userId, settingsKey) : null),
  subscribe: (cb) => subscribeToCloudStore(settingsKey, cb),
  save: (userId, minutes) => update(userId, settingsKey, emptySettings, (current) => ({ ...current, minutes })),
};
