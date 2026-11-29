// Objectives the quiz builder repeatedly could not write a question for
// (engine/objectiveSourceGaps.js). Synced so every device shows the warning.
import { readJson, writeJson } from './base.js';
import { readCloud, isHydrated as hydrated, readError as error, subscribeToCloudStore, updateCloudAwait } from './cloudBase.js';
import { recordSourceGaps } from '../engine/objectiveSourceGaps.js';

export const key = 'rxt-objective-source-gaps-v1';
const empty = () => ({ objectives: {} });
export const read = userId => userId ? readCloud(userId, key, empty()) : readJson(userId, key, empty());
export const isHydrated = userId => !userId || hydrated(userId, key);
export const readError = userId => userId ? error(userId, key) : null;
export const subscribe = callback => subscribeToCloudStore(key, callback);

/** Record one preparation run's outcome for a lecture. */
export async function record(userId, { lectureId, outcome, at = Date.now() }) {
  if (!outcome || !lectureId) return read(userId);
  const apply = current => recordSourceGaps(current || empty(), { lectureId, outcome, at });
  if (userId) return updateCloudAwait(userId, key, apply);
  const next = apply(read(null)); writeJson(null, key, next); return next;
}
