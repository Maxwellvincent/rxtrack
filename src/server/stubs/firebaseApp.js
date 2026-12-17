// Server bundle stand-in for src/firebase.js. The cloud question bank runs the
// browser engine inside a Cloud Function; Firestore access there goes through
// the cloudBase backend seam (see src/server/adminBackend.js), never the web SDK.
export const app = null;
export const auth = { currentUser: null };
export const db = null;
export const storage = null;
export const isFirebaseConfigured = false;
