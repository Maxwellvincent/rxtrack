// A cloudBase backend for the server: the browser stores read a preloaded
// snapshot of the user's documents synchronously, and their writes are
// collected and handed to a server writer (Firestore Admin in the Cloud
// Function, an in-memory map in tests). Installed with
// cloudBase.__setCloudBackendForTests, the seam the store tests already use.

/**
 * @param {Map<string, any>} docs  path ("users/<uid>/kv/<encoded key>") -> stored `data` value
 * @param {(path: string, value: object) => Promise<void>} write  persists one `{ data, updatedAt }` document
 * @param {Function} [transact]  runs `fn({ get(path), set(path, value) })` as a real Firestore transaction.
 *   A run lasts minutes, so transactions must read the documents as they are now, not as preloaded.
 */
export function createServerBackend(docs, write, transact) {
  const pending = new Set();
  const snapshot = (path) => {
    const has = docs.has(path);
    return { exists: () => has, data: () => (has ? { data: docs.get(path) } : undefined), metadata: { fromCache: false, hasPendingWrites: false } };
  };
  const track = (promise) => {
    const tracked = Promise.resolve(promise).finally(() => pending.delete(tracked));
    pending.add(tracked);
    return tracked;
  };
  const put = (path, value) => {
    docs.set(path, value?.data);
    return track(write(path, value));
  };
  return {
    api: {
      doc: (_db, ...segments) => segments.join("/"),
      onSnapshot: (path, next) => { next(snapshot(path)); return () => {}; },
      setDoc: (path, value) => put(path, value),
      serverTimestamp: () => new Date().toISOString(),
      runTransaction: async (_db, update) => transact ? track(transact(async (tx) => {
        const staged = [];
        const result = await update({
          get: async (path) => { const found = await tx.get(path); return { exists: () => found.exists, data: () => found.data }; },
          set: (path, value) => { staged.push([path, value.data]); tx.set(path, value); },
        });
        return { result, staged };
      }).then(({ result, staged }) => { for (const [path, data] of staged) docs.set(path, data); return result; })) : update({
        get: async (path) => snapshot(path),
        set: (path, value) => { put(path, value); },
      }),
    },
    /** Resolves once every write issued so far has been persisted. */
    flush: async () => { while (pending.size) await Promise.all([...pending]); },
  };
}
