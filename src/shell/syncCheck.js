import {doc, getDocFromServer, onSnapshot, runTransaction} from 'firebase/firestore';
import {db} from '../firebase.js';

const kind = 'rxtrack-sync-check-v1';
function probeRef(uid, id) {
  if (!uid || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid check');
  return doc(db, 'users', uid, 'kv', kind + '-' + id);
}

export async function replyToCheck(uid, id) {
  const ref = probeRef(uid, id);
  return runTransaction(db, async tx => {
    const row = (await tx.get(ref)).data();
    if (row?.kind !== kind || row.id !== id || row.reply || row.expires < Date.now()) return false;
    tx.update(ref, {reply: crypto.randomUUID()});
    return true;
  });
}

export async function runSyncCheck(uid, send) {
  const id = crypto.randomUUID();
  const ref = probeRef(uid, id);
  await runTransaction(db, async tx => {
    if ((await tx.get(ref)).exists()) throw new Error('Check already exists');
    tx.set(ref, {kind, id, expires: Date.now() + 30000});
  });
  let off, timer, failure;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No reply')), 30000);
      off = onSnapshot(ref, {includeMetadataChanges: true}, snap => {
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
        const row = snap.data();
        if (row?.kind === kind && row.id === id && row.reply) resolve();
      }, reject);
      send(id);
    });
  } catch (error) {
    failure = error;
  } finally {
    clearTimeout(timer);
    off?.();
  }
  try {
    await runTransaction(db, async tx => {
      const row = (await tx.get(ref)).data();
      if (row?.kind === kind && row.id === id) tx.delete(ref);
    });
    if ((await getDocFromServer(ref)).exists()) throw new Error();
  } catch {
    throw new Error('Cleanup unconfirmed');
  }
  if (failure) throw failure;
}
