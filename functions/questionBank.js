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
async function enqueueQuestionBankHandler(req, { db, bucket, now = Date.now(), assertAllowed, explainPrompts = false }) {
  assertAllowed(req);
  // explainOnly: write just the explain-in-your-own-words prompts. While those are
  // switched off, only a forced test run may.
  const explainOnly = req.data?.explainOnly === true;
  if (explainOnly && !explainPrompts && !req.data?.force) return { status: "off" };
  const uid = req.auth.uid;
  const { encodeDocId, bankTarget } = loadEngine();
  const { input, json } = validateInput(req.data);
  const target = bankTarget(input.objectives);
  const inputPath = `question-bank-jobs/${uid}/${encodeDocId(input.lectureId)}.json`;
  await bucket.file(inputPath).save(json, { contentType: "application/json", resumable: false });

  const ref = db.doc(jobPath(uid, input.lectureId, encodeDocId));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const job = snap.exists ? snap.data() : {};
    const running = job.status === "running" && now - (Number(job.startedAtMs) || 0) < STUCK_RUN_MS;
    // A bank is full once it meets its target and the last run found no uncovered concept (status "short").
    const full = Number(job.ready) >= Math.max(target, Number(job.target) || 0) && job.status !== "short" && !req.data?.force;
    const day = dayKey(now);
    const runsToday = job.runsDay === day ? Number(job.runsToday) || 0 : 0;
    const base = {
      lectureId: input.lectureId, lectureTitle: String(input.lectureTitle || "").slice(0, 300), blockId: input.blockId || null,
      target, inputPath, inputUpdatedAtMs: now, runsDay: day, runsToday,
    };
    if (running || (full && !explainOnly) || runsToday >= MAX_RUNS_PER_DAY) {
      tx.set(ref, base, { merge: true });
      return { status: running ? "running" : full ? "ready" : job.status || "short", ready: Number(job.ready) || 0, target };
    }
    // singleRun: a test run does exactly one pass and never re-queues itself.
    tx.set(ref, { ...base, status: "queued", runToken: token(), queuedAtMs: now, lastError: null, singleRun: req.data?.singleRun === true, explainOnly }, { merge: true });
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
  const { db, bucket, providers, dailyCapUsd, explainPrompts = false, now = () => Date.now(), logger = console, serverTimestamp, increment } = deps;
  if (!after || after.status !== "queued") return { skipped: "not-queued" };
  if (before && before.status === "queued" && before.runToken === after.runToken) return { skipped: "same-token" };

  const startedAtMs = now();
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const job = snap.exists ? snap.data() : null;
    if (!job || job.status !== "queued" || job.runToken !== after.runToken) return null;
    const day = dayKey(startedAtMs);
    const runsToday = (job.runsDay === day ? Number(job.runsToday) || 0 : 0) + 1;
    tx.set(ref, { status: "running", startedAtMs, runsDay: day, runsToday }, { merge: true });
    return { ...job, runsToday };
  });
  if (!claimed) return { skipped: "claimed-elsewhere" };

  const spendRef = db.doc(`questionBankSpend/${dayKey(startedAtMs)}`);
  const spentToday = Number((await spendRef.get()).data()?.usd) || 0;
  const remainingUsd = dailyCapUsd - spentToday;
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
      userId: uid, input: { ...input, target: claimed.target }, docs, writeDoc, transact, providers,
      explain: claimed.explainOnly ? "only" : explainPrompts ? "on" : "off", deadline: startedAtMs + RUN_DEADLINE_MS, spendCapUsd: remainingUsd, now,
      log: (...args) => logger.warn(...args),
    });
  } catch (error) {
    await ref.set({ status: "failed", lastError: String(error?.message || error).slice(0, 400), finishedAtMs: now() }, { merge: true });
    logger.error("question bank job failed", { uid, lectureId: claimed.lectureId, error: error?.message });
    return { status: "failed" };
  }

  if (result.spentUsd > 0) await spendRef.set({ usd: increment(result.spentUsd), calls: increment(result.calls), updatedAt: serverTimestamp() }, { merge: true });
  const explainMoving = result.explain?.status === "short" && result.explain.built > 0;
  const moving = result.added > 0 || result.stopReason === "time" || explainMoving;
  const unfinished = claimed.explainOnly ? explainMoving : result.status !== "ready" || explainMoving;
  const requeue = !claimed.singleRun && unfinished && result.status !== "capped" && moving && claimed.runsToday < MAX_RUNS_PER_DAY;
  await ref.set({
    status: requeue ? "queued" : result.status, ...(requeue ? { runToken: token(), queuedAtMs: now() } : {}),
    ready: result.ready, target: result.target, finishedAtMs: now(),
    ...(result.explain ? { explain: { status: result.explain.status, ready: result.explain.ready, total: result.explain.total, atMs: now() } } : {}),
    lastError: result.error, lastRun: {
      added: result.added, stopReason: result.stopReason, spentUsd: result.spentUsd, calls: result.calls,
      providerFailures: result.providerFailures, rejections: result.rejections, startedAtMs,
      ...(result.explain ? { explain: result.explain } : {}),
    },
  }, { merge: true });
  logger.info("question bank run", { uid, lectureId: claimed.lectureId, ...result, requeue });
  return { ...result, requeue };
}

/** Scheduled. Re-queues lectures whose bank is still short, or whose run got stuck. */
async function dailyQuestionBankTopUpHandler({ db, now = Date.now(), logger = console }) {
  const snap = await db.collectionGroup("questionBankJobs").get();
  let queued = 0;
  for (const doc of snap.docs) {
    if (queued >= MAX_TOPUPS_PER_DAY) break;
    const job = doc.data() || {};
    const stuck = job.status === "running" && now - (Number(job.startedAtMs) || 0) > STUCK_RUN_MS;
    if (!(REQUEUE_STATUSES.has(job.status) || stuck) || Number(job.ready) >= Number(job.target)) continue;
    await doc.ref.set({ status: "queued", runToken: token(), queuedAtMs: now, runsDay: dayKey(now), runsToday: 0, singleRun: false, explainOnly: false }, { merge: true });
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
  return { writer: [...new Set([writer, deepseek]), backup], reviewer: [deepseek, backup] };
}

module.exports = {
  enqueueQuestionBankHandler, processQuestionBankJobHandler, dailyQuestionBankTopUpHandler,
  questionBankProviders, validateInput, preloadUserDocs,
  MAX_RUNS_PER_DAY, RUN_DEADLINE_MS,
};
