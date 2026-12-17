// Server bundle stand-in for the firebase/* web SDK packages. Every export the
// question engine's module graph imports exists so the bundle links; none of
// them is meant to run on the server. Anything that does call one fails loudly.
const unavailable = (name) => () => { throw new Error(`firebase web SDK ${name} is not available in the cloud question bank`); };
export const initializeApp = () => null;
export const getAuth = () => ({ currentUser: null });
export const connectAuthEmulator = () => {};
export const connectFirestoreEmulator = () => {};
export const initializeFirestore = () => null;
export const memoryLocalCache = () => null;
export const getStorage = () => null;
export const connectStorageEmulator = () => {};
export const getFunctions = () => null;
export const httpsCallable = (_functions, name) => unavailable(`callable ${name}`);
export const doc = unavailable("doc");
export const onSnapshot = unavailable("onSnapshot");
export const setDoc = unavailable("setDoc");
export const serverTimestamp = () => new Date().toISOString();
export const runTransaction = unavailable("runTransaction");
export const collection = unavailable("collection");
export const deleteDoc = unavailable("deleteDoc");
