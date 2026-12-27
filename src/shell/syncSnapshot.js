import * as lectures from '../stores/lectures.js';
import * as objectives from '../stores/blockObjectives.js';
import * as banks from '../stores/questionBanks.js';
import * as figures from '../stores/questionFigures.js';
import * as stats from '../stores/lectureQuestionStats.js';
import * as reviews from '../stores/completion.js';
import * as performance from '../stores/performance.js';
import * as weak from '../stores/weakConcepts.js';
import * as evidence from '../stores/learnerEvidence.js';
import * as quizzes from '../stores/lectureQuizSessions.js';
import {manualPracticeStore as manual} from '../stores/manualPractice.js';
import {whenHydrated} from '../stores/whenHydrated.js';
import {listExamSessions} from '../firebaseData.js';

// No content leaves this window. Sort map keys because Firestore can reorder
// fields. Preserve ordered arrays, including answers and review history.
export async function snapshotCode(value) {
  const json = JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
      : v);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return Array.from(new Uint8Array(bytes).slice(0, 8), n => n.toString(16).padStart(2, '0')).join('');
}

export async function snapshotRows(uid, blockId) {
  if (!uid || !blockId) throw new Error('Choose a block');
  const stores = [
    ['Lecture list', lectures], ['Objective blocks', objectives],
    ['Question banks', banks], ['Lecture scores', stats],
    ['Review history', reviews], ['Performance', performance],
    ['Weak concepts', weak], ['Learning evidence', evidence],
    ['Manual practice', manual],
  ];
  await Promise.all([whenHydrated(stores.map(([,store]) => store), uid), quizzes.hydrate(uid)]);
  if (quizzes.readError(uid)) throw new Error('Quiz history unavailable');
  const rows = [];
  async function add(label, value) {
    rows.push([label, Object.keys(value || {}).length, await snapshotCode(value)]);
  }
  for (const [label, store] of stores) {
    if (store === banks) {
      const files = Object.keys(banks.read(uid));
      await Promise.all(files.map(name => figures.load(uid, name)));
    }
    await add(label, store.read(uid));
  }
  await add('Saved lecture quizzes', quizzes.read(uid).sort((a,b) => a.id.localeCompare(b.id)));
  await add('Current block exam sessions', await listExamSessions(uid, blockId));
  return rows;
}

// An empty active block says nothing about prior exam attempts. Keep this
// deeper server check opt-in and release each page before reading the next.
export async function archiveRows(uid) {
  if (!uid) throw new Error('Sign in first');
  const {collection, documentId, getDocsFromServer, limit, orderBy, query, startAfter} = await import('firebase/firestore');
  const {db} = await import('../firebase.js');
  const rows = [];
  for (const [name,label] of [
    ['examSessions','All exam sessions'],
    ['lectureQuizSessions','Cloud lecture quizzes'],
    ['mentalModels','Saved models'],
    ['tutorSessions','Tutor checkpoints'],
    ['tutorHistory','Tutor history'],
  ]) {
    const ref = collection(db, 'users', uid, name);
    const codes = [];
    const pageSize = 20;
    let cursor;
    while (true) {
      const page = await getDocsFromServer(query(ref, orderBy(documentId()),
        ...(cursor ? [startAfter(cursor)] : []), limit(pageSize)));
      if (page.metadata.hasPendingWrites) throw new Error('Waiting for saved records');
      for (const item of page.docs) codes.push(await snapshotCode([item.id, item.data()]));
      if (page.size < pageSize) break;
      cursor = page.docs.at(-1).id;
    }
    rows.push([label, codes.length, await snapshotCode(codes)]);
  }
  return rows;
}
