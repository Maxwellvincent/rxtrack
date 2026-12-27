// @vitest-environment jsdom
import {webcrypto} from 'node:crypto';
import {describe, expect, it, beforeAll, afterAll, vi} from 'vitest';
import {initializeApp, deleteApp} from 'firebase/app';
import {getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword} from 'firebase/auth';
import {getFirestore, connectFirestoreEmulator, doc, collection, getDocsFromServer, onSnapshot, setDoc} from 'firebase/firestore';
import {auth, db} from '../firebase.js';
import {runSyncCheck, replyToCheck} from './syncCheck.js';
import {snapshotRows} from './syncSnapshot.js';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST)('app and website', () => {
  let uid, other, second;
  beforeAll(async () => {
    vi.stubGlobal('crypto', webcrypto);
    const email = crypto.randomUUID() + '@demo.test';
    uid = (await createUserWithEmailAndPassword(auth, email, 'test1234')).user.uid;
    other = initializeApp(auth.app.options, 'second-window');
    const login = getAuth(other);
    connectAuthEmulator(login, 'http://127.0.0.1:9099');
    second = getFirestore(other);
    connectFirestoreEmulator(second, '127.0.0.1', 8080);
    await signInWithEmailAndPassword(login, email, 'test1234');
  });
  afterAll(async () => {vi.unstubAllGlobals(); await deleteApp(other);});

  it('removes successful and interrupted probes without touching the other records', async () => {
    await runSyncCheck(uid, id => replyToCheck(uid, id));
    await expect(runSyncCheck(uid, () => {throw new Error('closed');})).rejects.toThrow('closed');
    expect((await getDocsFromServer(collection(second, 'users', uid, 'kv'))).empty).toBe(true);
    expect(await snapshotRows(uid, 'demo')).toHaveLength(11);
  }, 30000);

  it.each(['state/performance','state/completion','state/weak_concepts','lectures/example',
    'objectives/demo','kv/rxt-question-bank-index-v2','kv/rxt-lecture-qstats','kv/rxt-learner-evidence-v1',
    'lectureQuizSessions/demo','examSessions/demo','mentalModels/demo'])('propagates %s both ways', async path => {
    const refs = [db, second].map(client => doc(client, 'users', uid, ...path.split('/')));
    for (const [sender, receiver] of [refs, [...refs].reverse()]) {
      const nonce = crypto.randomUUID();
      let off;
      const seen = new Promise((resolve, reject) => {
        off = onSnapshot(receiver, {includeMetadataChanges:true}, snap => {
          if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites && snap.data()?.nonce === nonce) resolve();
        }, reject);
      });
      try {
        await setDoc(sender, {nonce});
        await seen;
      } finally {off();}
    }
  });
});
