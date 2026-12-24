// gradeExplanation (callable): grades one saved "explain it in your own words"
// answer and moves the concept's memory schedule. The app saves the answer
// first and never waits for this, so a closed tab or a failed call loses
// nothing: the app asks again later, and after MAX_TRIES the learner can mark
// themselves. Handlers take their dependencies as arguments so they test
// without emulators.

const MAX_TRIES = 3;
const CLAIM_MS = 100_000; // longer than one grading call can take

const loadEngine = () => require("./lib/questionEngine.cjs");
const dayKey = (now) => new Date(now).toISOString().slice(0, 10);

async function gradeExplanationHandler(req, { db, assertAllowed, providers, dailyCapUsd, now = () => Date.now(), logger = console, serverTimestamp, increment }) {
  assertAllowed(req);
  const uid = req.auth.uid;
  const [lectureId, conceptId, attemptId] = ["lectureId", "conceptId", "attemptId"].map((key) => String(req.data?.[key] || "").slice(0, 300));
  if (!lectureId || !conceptId || !attemptId) throw new Error("A lecture, concept and answer are required.");
  const { encodeDocId, explain, gradeExplanation } = loadEngine();
  const kv = (key) => db.doc(`users/${uid}/kv/${encodeDocId(key)}`);
  const recordRef = kv(`rxt-explain-v1:${lectureId}`), indexRef = kv("rxt-recall-schedule-v1");
  const writeIndex = async (tx, state, index) => {
    const unitId = explain.explainUnitId(conceptId), id = `${lectureId}:${unitId}`;
    const previous = index?.entries?.[id] || { unitTitle: conceptId, lectureTitle: "" };
    const entry = explain.explainIndexEntry(state, conceptId, { ...previous, lectureId, unitId });
    tx.set(indexRef, { data: { ...index, entries: { ...index?.entries, [id]: entry } }, updatedAt: serverTimestamp() });
  };
  const find = (state) => state?.attempts?.[conceptId]?.find((row) => row.id === attemptId);

  // Checked before the claim, so a capped day never uses up a try.
  const spendRef = db.doc(`questionBankSpend/${dayKey(now())}`);
  const remainingUsd = dailyCapUsd - (Number((await spendRef.get()).data()?.usd) || 0);
  if (remainingUsd <= 0) return { status: "capped" };
  const pack = (await kv(`rxt-explain-packs-v1:${lectureId}`).get()).data()?.data?.packs?.[conceptId];

  const claim = await db.runTransaction(async (tx) => {
    const state = (await tx.get(recordRef)).data()?.data;
    const attempt = find(state);
    if (!attempt) return { status: "missing" };
    if (attempt.status !== "pending") return { status: attempt.status };
    if (attempt.gradingAt && now() - attempt.gradingAt < CLAIM_MS) return { status: "running" };
    const next = explain.patchAttempt(state, conceptId, attemptId, { gradingAt: now(), tries: (attempt.tries || 0) + 1 });
    tx.set(recordRef, { data: next, updatedAt: serverTimestamp() });
    return { attempt: find(next) };
  });
  if (!claim.attempt) {
    // The answer is settled but the app still thinks it is waiting: its row on Today missed an update.
    if (claim.status !== "running") await db.runTransaction(async (tx) => { await writeIndex(tx, (await tx.get(recordRef)).data()?.data, (await tx.get(indexRef)).data()?.data); });
    return claim;
  }

  const result = pack
    ? await gradeExplanation({ pack, attempt: claim.attempt, providers, spendCapUsd: remainingUsd })
    : { grade: null, error: "This concept's prompts are missing.", spentUsd: 0, calls: 0 };
  if (result.spentUsd > 0) await spendRef.set({ usd: increment(result.spentUsd), calls: increment(result.calls), updatedAt: serverTimestamp() }, { merge: true });
  if (result.error) logger.warn("explanation grading failed", { uid, lectureId, conceptId, error: result.error });

  const status = await db.runTransaction(async (tx) => {
    // Read both documents as they are now: the learner may have answered other concepts meanwhile.
    const state = (await tx.get(recordRef)).data()?.data;
    const index = (await tx.get(indexRef)).data()?.data;
    const attempt = find(state);
    if (attempt?.status !== "pending") return attempt?.status || "missing";
    const next = result.grade ? explain.applyGrade(state, conceptId, attemptId, result.grade, now())
      : explain.patchAttempt(state, conceptId, attemptId, { gradingAt: null, status: attempt.tries >= MAX_TRIES ? "failed" : "pending" });
    tx.set(recordRef, { data: next, updatedAt: serverTimestamp() });
    await writeIndex(tx, next, index);
    return find(next).status;
  });
  return { status };
}

module.exports = { gradeExplanationHandler, MAX_TRIES };
