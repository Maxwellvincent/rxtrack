import { readCloud, updateCloudAwait, subscribeToCloudStore, isHydrated as hydrated, readError as error } from './cloudBase.js';
// Daily projected-score snapshots per block, for predicted vs real score
// (engine/predictedVsActual.js): { [blockId]: { [YYYY-MM-DD]: snapshot } }.
export const key='rxt-score-projections-v1';
export const read = uid => uid ? readCloud(uid,key,{}) : {};
export const update = (uid,fn) => { if(!uid) throw new Error('Sign in to save score projections.'); return updateCloudAwait(uid,key,current=>fn(current || {})); };
export const subscribe = cb => subscribeToCloudStore(key,cb);
export const isHydrated = uid => hydrated(uid,key);
export const readError = uid => error(uid,key);
