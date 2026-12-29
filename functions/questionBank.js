// Cloud question bank: builds each lecture's full set of reviewed questions in
// the cloud after upload, so studying never waits on AI.
//
//   enqueueQuestionBank (callable)   the app sends a lecture's snapshot
//       (text, objectives, school examples, learner evidence) when the lecture
//       is ready or its bank is short. Saved to Storage; job doc set "queued".
//   processQuestionBankJob (Firestore trigger on users/{uid}/questionBankJobs/{id})
//       runs the app's own engine (lib/questionEngine.cjs, bundled from src/)
//       with Ollama Cloud deepseek-v4-pro writing and reviewing (writer configurable) and
//       Anthropic as backup, saves into the app's question shards, and
//       re-queues itself while the bank is still short and making progress.
//   dailyQuestionBankTopUp (schedule) re-queues short, failed or stuck jobs.
//
// Spending: every run is charged against questionBankSpend/{YYYY-MM-DD}; no run
// starts once that day's total reaches QUESTION_BANK_DAILY_USD.
//
// Handlers take their dependencies as arguments so they test without emulators.

const RUN_DEADLINE_MS = 500_000; // the trigger's timeout is 540 s
const STUCK_RUN_MS = 20 * 60_000;
const MAX_RUNS_PER_DAY = 10; // per lecture
const MAX_TOPUPS_PER_DAY = 40;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const REQUEUE_STATUSES = new Set(["short", "failed", "partial", "capped"]);

const dayKey = (now) => new Date(now).toISOString().slice(0, 10);
const token = () => Math.random().toString(36).slice(2, 12);

function loadEngine() {
  return require("./lib/questionEngine.cjs");
}

function jobPath(uid, lectureId, encodeDocId) {
  return `users/${uid}/questionBankJobs/${encodeDocId(lectureId)}`;
}

/** Validate and trim what the app sends; throws a message the app can show. */
function validateInput(data) {
  const input = data?.input || {};
  const lectureId = String(input.lectureId || "").trim();
  if (!lectureId || lectureId.length > 300) throw new Error("A lecture id is required.");
  if (!String(input.lectureText || "").trim()) throw new Error("This lecture has no text yet.");
  if (!Array.isArray(input.objectives) || !input.objectives.length) throw new Error("This lecture has no linked objectives yet.");
  if (input.objectives.length > 300) throw new Error("Too many objectives for one lecture.");
  const json = JSON.stringify(input);
  if (Buffer.byteLength(json) > MAX_INPUT_BYTES) throw new Error("This lecture's study material is too large for one cloud job.");
  return { input: { ...input, lectureId }, json };
}

/**
 * Callable. Saves the lecture snapshot and queues a run unless the bank is
 * already full or a run is in progress. Returns the job's status.
 */
async function enqueueQuestionBankHandler(req, { db, bucket, now = Date.now(), assertAllowed, pending = false, reserveOnly = false, codex = false }) {
  assertAllowed(req);
  const uid = req.auth.uid;
  const { encodeDocId, bankTarget } = loadEngine();
  const { input, json } = validateInput(req.data);
  const target = reserveOnly || codex ? 20 : bankTarget(input.objectives);
  const inputPath = `question-bank-jobs/${uid}/${encodeDocId(input.lectureId)}${reserveOnly ? ".reserve" : ""}.json`;
  await bucket.file(inputPath).save(json, { contentType: "application/json", resumable: false });

  const ref = db.doc(jobPath(uid, input.lectureId, encodeDocId));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const job = snap.exists ? snap.data() : {};
    const running = job.status === "running" && now - (Number(job.startedAtMs) || 0) < STUCK_RUN_MS;
    // A bank is full once it meets its target and the last run found no uncovered concept (status "short").
    const full = Number(job.ready) >= Math.max(target, Number(job.target) || 0) && !needsOrder(job) && job.status !== "short" && !req.data?.force;
    const day = dayKey(now);
    const runsToday = job.runsDay === day ? Number(job.runsToday) || 0 : 0;
    const base = {
      lectureId: input.lectureId, lectureTitle: String(input.lectureTitle || "").slice(0, 300), blockId: input.blockId || null,
      target, inputPath, reserveOnly, interactiveUpload: !reserveOnly, recentLecture: !!req.data?.recentLecture, ...(reserveOnly ? { reserveCheckedAtMs: now } : {}), inputUpdatedAtMs: now, runsDay: day, runsToday,
    };
    if ((reserveOnly || codex) && (running || job.status === "queued" || job.status === "codex-pending")) return { status: "active" };
    if (running || full || runsToday >= MAX_RUNS_PER_DAY) {
      tx.set(ref, base, { merge: true });
      return { status: running ? "running" : full ? "ready" : job.status || "short", ready: Number(job.ready) || 0, target };
    }
    // singleRun: a test run does exactly one pass and never re-queues itself.
    tx.set(ref, { ...base, status: codex ? "codex-pending" : pending ? "pending" : "queued", runToken: token(), queuedAtMs: now, lastError: null, singleRun: req.data?.singleRun === true }, { merge: true });
    return { status: "queued", ready: Number(job.ready) || 0, target };
  });
}

/** Every users/<uid>/kv and /state document, keyed by path, as cloudBase stores it. */
async function preloadUserDocs(db, uid) {
  const docs = new Map();
  for (const collection of ["kv", "state"]) {
    const snap = await db.collection(`users/${uid}/${collection}`).get();
    snap.forEach((doc) => { const data = doc.data(); if (data && "data" in data) docs.set(`users/${uid}/${collection}/${doc.id}`, data.data); });
  }
  return docs;
}

/**
 * Firestore trigger. Runs one queued job: claim it, check the day's spend,
 * build questions, save the result, and re-queue if still short and moving.
 */
async function processQuestionBankJobHandler({ uid, before, after, ref }, deps) {
  const { db, bucket, providers, dailyCapUsd, now = () => Date.now(), logger = console, serverTimestamp, increment } = deps;
  const expected = deps.macWorker ? "codex-pending" : "queued";
  if (!after || after.status !== expected) return { skipped: "not-queued" };
  if (before && before.status === "queued" && before.runToken === after.runToken) return { skipped: "same-token" };

  const startedAtMs = now();
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const job = snap.exists ? snap.data() : null;
    if (!job || job.status !== expected || job.runToken !== after.runToken) return null;
    if (!deps.macWorker && deps.codexUid && uid === deps.codexUid) {
      tx.set(ref, { status: "codex-pending", reserveOnly:true, target:20 }, {merge:true});
      return null;
    }
    const day = dayKey(startedAtMs);
    const runsToday = (job.runsDay === day ? Number(job.runsToday) || 0 : 0) + 1;
    tx.set(ref, { status: "running", startedAtMs, runsDay: day, runsToday }, { merge: true });
    return { ...job, runsToday };
  });
  if (!claimed) return { skipped: "claimed-elsewhere" };

  const spendRef = db.doc(`questionBankSpend/${dayKey(startedAtMs)}`);
  const spentToday = Number((await spendRef.get()).data()?.usd) || 0;
  // The isolated Mac worker can only call subscription Codex. Paid routes
  // continue to use the existing daily spending limit.
  const remainingUsd = deps.macWorker ? Infinity : dailyCapUsd - spentToday;
  if (remainingUsd <= 0) {
    await ref.set({ status: "capped", lastError: `Daily cloud question spending cap reached ($${dailyCapUsd}). It resumes tomorrow.`, finishedAtMs: now() }, { merge: true });
    return { status: "capped" };
  }

  let result;
  try {
    const [raw] = await bucket.file(claimed.inputPath).download();
    const input = JSON.parse(raw.toString("utf8"));
    const docs = await preloadUserDocs(db, uid);
    const writeDoc = (path, value) => db.doc(path).set({ data: value.data, updatedAt: serverTimestamp() });
    // Saves merge into the documents as they are now: the app may have saved questions since this run started.
    const transact = (fn) => db.runTransaction((tx) => fn({
      get: async (path) => { const found = await tx.get(db.doc(path)); return { exists: found.exists, data: found.data() }; },
      set: (path, value) => { tx.set(db.doc(path), { data: value.data, updatedAt: serverTimestamp() }); },
    }));
    result = await loadEngine().runQuestionBankJob({
      userId: uid, input: { ...input, target: deps.macWorker ? 20 : claimed.target, reserveOnly: deps.macWorker || claimed.reserveOnly === true, rotation: claimed.integrationCursor || 0 }, docs, writeDoc, transact, providers,
      deadline: startedAtMs + RUN_DEADLINE_MS, spendCapUsd: remainingUsd, now,
      log: (...args) => logger.warn(...args),
    });
  } catch (error) {
    await ref.set({ status: "failed", lastError: String(error?.message || error).slice(0, 400), finishedAtMs: now() }, { merge: true });
    logger.error("question bank job failed", { uid, lectureId: claimed.lectureId, error: error?.message });
    return { status: "failed" };
  }

  if (result.spentUsd > 0) await spendRef.set({ usd: increment(result.spentUsd), calls: increment(result.calls), updatedAt: serverTimestamp() }, { merge: true });
  // A timeout without an accepted item must not monopolize a worker
  // through ten identical retries. Resume it with the next daily rotation.
  const moving = result.added > 0 || (!claimed.reserveOnly && result.stopReason === "time");
  const requeue = !claimed.singleRun && result.status !== "ready" && result.status !== "capped" && moving && claimed.runsToday < MAX_RUNS_PER_DAY;
  await ref.set({
    status: requeue ? expected : result.status, ...(requeue ? { runToken: token(), queuedAtMs: now() } : {}),
    integrationCursor: (claimed.integrationCursor || 0) + (result.integrationAttempts || 0),
    ready: result.ready, secondOrder: result.secondOrder, thirdOrder: result.thirdOrder, target: result.target, finishedAtMs: now(),
    lastError: result.error, lastRun: {
      route: deps.macWorker ? "codex" : "cloud", integrationAttempts: result.integrationAttempts || 0, added: result.added, stopReason: result.stopReason, spentUsd: result.spentUsd, calls: result.calls,
      providerFailures: result.providerFailures, rejections: result.rejections, startedAtMs,
    },
  }, { merge: true });
  logger.info("question bank run", { uid, lectureId: claimed.lectureId, ...result, requeue });
  return { ...result, requeue };
}

function needsOrder(job) {
  return job.secondOrder != null && job.thirdOrder != null &&
    !loadEngine().hasPracticeMix(job.secondOrder, job.thirdOrder);
}

// Only the configured account participates. Read the same linked objectives and
// lecture text as the browser. No guesses from titles or other blocks.
async function discoverReserves({ db, bucket, uid, assertAllowed, now, logger, jobs, codex = false, limit = MAX_TOPUPS_PER_DAY }) {
  const auth = { uid };
  assertAllowed({ auth });
  const { decodeDocId, selectBlockObjectives, selectLectureObjectives, lectureTextFrom } = loadEngine();
  const blocks = {};
  const root = "users/" + uid + "/";
  for (const doc of (await db.collection(root + "objectives").get()).docs) {
    const id = decodeDocId(doc.id).replace(/__s\d+$/, "");
    (blocks[id] ??= []).push(...selectBlockObjectives({ [id]: doc.data().data }, id));
  }
  const known = new Map(jobs.filter(d => d.ref.path.startsWith(root)).map(d => [d.data().lectureId, d.data()]));
  const rows = [];
  let unlinked = 0, queued = 0, missingText = 0;
  const lectures = await db.collection(root + "lectures").select("data", "blockId").get();
  for (const doc of lectures.docs) {
    const { data: lecture, blockId } = doc.data();
    if (!lecture?.id || lecture.mergedInto || lecture.confirmation === "removed") continue;
    const objectives = selectLectureObjectives(blocks[blockId], lecture);
    if (!objectives.length) { unlinked++; continue; }
    const job = known.get(lecture.id) || {};
    if (job.status === "codex-pending" || job.status === "pending" || job.status === "queued" || (job.status === "running" && now - job.startedAtMs < STUCK_RUN_MS)) continue;
    if (job.status === "ready" && loadEngine().hasPracticeMix(job.secondOrder,job.thirdOrder) && now - job.finishedAtMs < 7 * 86400000) continue;
    if (job.runsDay === dayKey(now) && job.runsToday > 0 && (!codex || job.lastRun?.route === "codex")) continue;
    rows.push({ doc, lecture, blockId, objectives, job });
  }
  // Rotate across blocks, favor near-complete banks and recent lectures on ties.
  const priority = r => r.job.reserveCheckedAtMs || 0;
  rows.sort((a,b) => priority(a) - priority(b) ||
    Number(b.job.ready >= 20) - Number(a.job.ready >= 20) ||
    String(b.lecture.lectureDate || "").localeCompare(String(a.lecture.lectureDate || "")));
  for (const { doc, lecture, blockId, objectives } of rows) {
    if (queued >= limit) break;
    try {
      const source = (await doc.ref.get()).data();
      const lectureText = lectureTextFrom({ ...source, meta: source.data });
      if (!lectureText.trim()) { missingText++; continue; }
      const input = { lectureId: lecture.id, lectureTitle: lecture.lectureTitle || lecture.title,
        objectives, blockId, lectureText, atoms: source.atoms || [] };
      const result = await enqueueQuestionBankHandler({ auth, data: { input, force: true, recentLecture: Math.abs(now-Date.parse(lecture.lectureDate || lecture.uploadedAt || lecture.createdAt)) < 14*86400000 } },
        { db, bucket, assertAllowed, now, codex, reserveOnly: true, pending: queued >= 3 });
      if (result.status === "queued") queued++;
    } catch (error) {
      logger.warn("reserve snapshot unavailable", { code: error.code || "invalid-input" });
    }
  }
  logger.info("lecture reserve discovery", { queued, unlinked, missingText, candidates: rows.length });
  return queued;
}

// A Firestore event can miss the worker when all three instances are busy.
// A new token makes delayed deliveries harmless. Recheck state transactionally
// so a completed job or a new app request can never be reset by this scan.
async function resumeReserveJobs({ db, uid, assertAllowed, dailyCapUsd, now = Date.now() }) {
  if (!uid) return 0;
  assertAllowed({ auth: { uid } });
  const spend = await db.doc("questionBankSpend/" + dayKey(now)).get();
  if ((Number(spend.data()?.usd) || 0) >= dailyCapUsd) return 0;
  const { docs } = await db.collection("users/" + uid + "/questionBankJobs").get();
  const active = job => (job.status === "running" && now - job.startedAtMs < STUCK_RUN_MS)
    || (job.status === "queued" && now - job.queuedAtMs < 3 * 60000);
  const waiting = job => job.reserveOnly && ["pending", "queued", "running"].includes(job.status)
    && !active(job) && (job.runsDay !== dayKey(now) || job.runsToday < MAX_RUNS_PER_DAY);
  const capacity = Math.max(0, 3 - docs.filter(doc => active(doc.data())).length);
  const candidates = docs.filter(doc => waiting(doc.data()))
    .sort((a,b) => a.data().queuedAtMs - b.data().queuedAtMs).slice(0, capacity);
  let resumed = 0;
  for (const doc of candidates) {
    const changed = await db.runTransaction(async tx => {
      const current = await tx.get(doc.ref);
      if (!current.exists || !waiting(current.data()) || current.data().runToken !== doc.data().runToken) return false;
      tx.set(doc.ref, { status: "queued", runToken: token(), queuedAtMs: now }, { merge: true });
      return true;
    });
    if (changed) resumed++;
  }
  return resumed;
}

/** Scheduled. Re-queues lectures whose bank is still short, or whose run got stuck. */
async function dailyQuestionBankTopUpHandler({ db, bucket, uid, assertAllowed, now = Date.now(), logger = console }) {
  const snap = await db.collectionGroup("questionBankJobs").get();
  let queued = uid ? await discoverReserves({ db, bucket, uid, assertAllowed, now, logger, jobs: snap.docs }) : 0;
  for (const doc of snap.docs) {
    if (uid && doc.ref.path.startsWith("users/" + uid + "/")) continue;
    if (queued >= MAX_TOPUPS_PER_DAY) break;
    const job = doc.data() || {};
    const stuck = job.status === "running" && now - (Number(job.startedAtMs) || 0) > STUCK_RUN_MS;
    if (!(REQUEUE_STATUSES.has(job.status) || stuck || (job.status === "ready" && needsOrder(job))) || (Number(job.ready) >= Number(job.target) && !needsOrder(job))) continue;
    await doc.ref.set({ status: "queued", runToken: token(), queuedAtMs: now, runsDay: dayKey(now), runsToday: 0, singleRun: false }, { merge: true });
    queued += 1;
  }
  logger.info("question bank daily top-up", { queued, jobs: snap.size });
  return { queued };
}

/** Writer and reviewer chains. Keys are read from secrets at call time only. */
//
// Writer model: deepseek-v4-pro by default. In a live run (2026-12-17) through
// this exact engine, gemma4:31b drafts passed 0 of 12 independent reviews while
// deepseek-v4-pro drafts passed 3 of 6, matching the app, which also puts the
// "quality" tier (deepseek) first. Set QUESTION_BANK_WRITER=gemma4:31b to try
// the cheaper writer.
function questionBankProviders({ ollamaKey, anthropicKey, anthropicModel, anthropicBaseUrl, writerModel = "deepseek-v4-pro" }) {
  const { ollamaCloudProvider, anthropicProvider } = loadEngine();
  const deepseek = ollamaCloudProvider({ model: "deepseek-v4-pro", apiKey: ollamaKey });
  const writer = writerModel === "deepseek-v4-pro" ? deepseek : ollamaCloudProvider({ model: writerModel, apiKey: ollamaKey });
  const backup = anthropicProvider({ model: anthropicModel, apiKey: anthropicKey, baseUrl: anthropicBaseUrl });
  const integration = { ...ollamaCloudProvider({ model: "kimi-k3", apiKey: ollamaKey }), tier: "escalation" };
  return { writer: [...new Set([writer, deepseek]), integration, backup], reviewer: [deepseek, integration, backup] };
}

module.exports = {
  enqueueQuestionBankHandler, processQuestionBankJobHandler, dailyQuestionBankTopUpHandler,
  discoverReserves, resumeReserveJobs, questionBankProviders, validateInput, preloadUserDocs,
  MAX_RUNS_PER_DAY, RUN_DEADLINE_MS,
};
