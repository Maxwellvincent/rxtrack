import { readCloud, isHydrated as hydrated, readError as cloudReadError, subscribeToCloudStore, updateCloudAwait } from "./cloudBase.js";
import { readJson, writeJson } from "./base.js";
import { emptyExplain } from "../engine/explain.js";

/**
 * Written explanations, one record per lecture (engine/explain.js):
 *   packs    rxt-explain-packs-v1:<lectureId>  prompts and model answers, written by the cloud question bank
 *   answers  rxt-explain-v1:<lectureId>        { attempts, cards }, also written by the grading function
 */
export const packKeyFor = (lectureId) => `rxt-explain-packs-v1:${lectureId}`;
export const keyFor = (lectureId) => `rxt-explain-v1:${lectureId}`;

const lectureStore = (key, empty) => ({
  read: (userId, lectureId) => (userId ? readCloud(userId, key(lectureId), empty()) : readJson(null, key(lectureId), empty())) || empty(),
  isHydrated: (userId, lectureId) => !userId || hydrated(userId, key(lectureId)),
  readError: (userId, lectureId) => (userId ? cloudReadError(userId, key(lectureId)) : null),
  subscribe: (lectureId, callback) => subscribeToCloudStore(key(lectureId), callback),
  async update(userId, lectureId, change) {
    const apply = (current) => change(current || empty());
    if (userId) return updateCloudAwait(userId, key(lectureId), apply);
    const next = apply(readJson(null, key(lectureId), empty()));
    writeJson(null, key(lectureId), next);
    return next;
  },
});

export const packs = lectureStore(packKeyFor, () => ({ packs: {} }));
export const answers = lectureStore(keyFor, emptyExplain);

/** One lecture's store in the shape useStoreResource expects. */
export const forLecture = (store, lectureId) => ({
  read: (userId) => store.read(userId, lectureId),
  isHydrated: (userId) => store.isHydrated(userId, lectureId),
  readError: (userId) => store.readError(userId, lectureId),
  subscribe: (callback) => store.subscribe(lectureId, callback),
});
