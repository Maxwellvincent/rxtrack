import { readCloud, isHydrated as hydrated, subscribeToCloudStore, updateCloudAwait } from "./cloudBase.js";
import { readJson, writeJson } from "./base.js";

/**
 * One Lecture Companion record per lecture (engine/lectureCompanion.js):
 * { units:[{id,title,start,end,objectiveIds,framework}], currentUnitId,
 *   progress:{ [unitId]:{ coverage, studyMs, lastSlide, reconstruction:{explanation,result,score,at}, quizzes } },
 *   source: "ai"|"fallback"|"manual", updatedAt }
 */
export const keyFor = (lectureId) => `rxt-lecture-companion-v1:${lectureId}`;
export const empty = () => ({ units: [], currentUnitId: null, progress: {}, source: null, updatedAt: 0 });
export const read = (userId, lectureId) => (userId ? readCloud(userId, keyFor(lectureId), empty()) : readJson(null, keyFor(lectureId), empty())) || empty();
export const isHydrated = (userId, lectureId) => !userId || hydrated(userId, keyFor(lectureId));
export const subscribe = (lectureId, callback) => subscribeToCloudStore(keyFor(lectureId), callback);

const queues = new Map();
/** Read-modify-write of one lecture's record; this tab's writes are queued in order. */
export async function change(userId, lectureId, update) {
  const apply = (current) => ({ ...empty(), ...(current || {}), ...update({ ...empty(), ...(current || {}) }), updatedAt: Date.now() });
  if (!userId) { const next = apply(read(null, lectureId)); writeJson(null, keyFor(lectureId), next); return next; }
  const id = `${userId}:${lectureId}`;
  const previous = queues.get(id) || Promise.resolve();
  const op = previous.catch(() => {}).then(() => updateCloudAwait(userId, keyFor(lectureId), apply));
  queues.set(id, op);
  try { return await op; } finally { if (queues.get(id) === op) queues.delete(id); }
}

/** Patch one unit's progress entry. */
export const changeUnit = (userId, lectureId, unitId, update) => change(userId, lectureId, (state) => ({
  progress: { ...state.progress, [unitId]: { ...(state.progress[unitId] || {}), ...update(state.progress[unitId] || {}) } },
}));
