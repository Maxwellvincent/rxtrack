import { readCloud, isHydrated as hydrated, subscribeToCloudStore, writeCloudAwait } from "./cloudBase.js";
import { readJson, writeJson } from "./base.js";

/**
 * One concept list per lecture (see engine/lectureConcepts.js), written by the
 * cloud question bank: { version, sourceVersion, concepts, builtAt, model }.
 * Read-only in the app; a missing list means "use the objectives".
 */
export const keyFor = (lectureId) => `rxt-lecture-concepts-v1:${lectureId}`;
export const read = (userId, lectureId) => (userId ? readCloud(userId, keyFor(lectureId), null) : readJson(null, keyFor(lectureId), null));
export const isHydrated = (userId, lectureId) => !userId || hydrated(userId, keyFor(lectureId));
export const subscribe = (lectureId, callback) => subscribeToCloudStore(keyFor(lectureId), callback);

export async function save(userId, lectureId, value) {
  if (!userId) { writeJson(null, keyFor(lectureId), value); return value; }
  return writeCloudAwait(userId, keyFor(lectureId), value);
}
