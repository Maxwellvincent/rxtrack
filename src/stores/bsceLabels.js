// AI-assigned BSCE blueprint labels for school questions, keyed by the
// content key cbseQuestionKey() gives (so a question shared by two banks gets
// one label). Each label: { s: system id, d: discipline, sub: subtopic,
// n: 180-topic number or null, at }. The BSCE map files a labeled question by
// its label instead of by keywords.
import { readJson } from './base.js';
import { readCloud, isHydrated as hydrated, readError as error, subscribeToCloudStore } from './cloudBase.js';

export const key = 'rxt-bsce-labels-v1';
const empty = () => ({ labels: {} });
export const read = userId => userId ? readCloud(userId, key, empty()) : readJson(userId, key, empty());
export const isHydrated = userId => !userId || hydrated(userId, key);
export const readError = userId => userId ? error(userId, key) : null;
export const subscribe = callback => subscribeToCloudStore(key, callback);
