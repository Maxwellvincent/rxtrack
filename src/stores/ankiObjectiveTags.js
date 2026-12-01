import { readCloud, isHydrated as hydrated, subscribeToCloudStore } from "./cloudBase.js";

/**
 * Objective code → Anki tag pairs from the Proper Learning refactor
 * (engine/ankiSearch.js). Written by the refactor pipeline; read-only here.
 */
export const key = "rxt-anki-objective-tags-v1";
const empty = { version: 1, objectives: {} };
export const read = (userId) => (userId ? readCloud(userId, key, empty) : empty);
export const isHydrated = (userId) => !userId || hydrated(userId, key);
export const readError = () => null;
export const subscribe = (callback) => subscribeToCloudStore(key, callback);
