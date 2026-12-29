import { SECOND_GOAL, THIRD_GOAL, hasPracticeMix } from "../shell/reserve/orderMix.js";
export { hasPracticeMix };
// Cloud question bank: runs the same objective-first writer / independent
// review / repair engine the app uses (prepareObjectiveQuiz) inside a Cloud
// Function, so a lecture's full bank is built after upload instead of while
// the learner waits. Bundled for functions/ by scripts/build-functions-engine.mjs.
//
// The browser stores work unchanged here: createServerBackend() feeds them a
// preloaded copy of the user's kv/state documents and collects their writes,
// so saved questions land in exactly the format the app already reads
// (rxt-gen-questions-v2 shards + rxt-gen-questions-index-v2).
import { integrationSource } from "../engine/thirdOrderConstruction.js";
import { locallyValidClinicalQuestions } from "../engine/mcq.js";
import { __setCloudBackendForTests, resetCloudStores } from "../stores/cloudBase.js";
import * as generatedQuestions from "../stores/generatedQuestions.js";
import { prepareObjectiveQuiz, readClinicalAnalysesForBlock, selectClinicalExamplesForBlock, selectExemplarsForBlock } from "../shell/features/objectives/quizLaunch.js";
import * as questionBanksStore from "../stores/questionBanks.js";
import * as questionBankMetaStore from "../stores/questionBankMeta.js";
import * as sourceUseStore from "../stores/sourceUse.js";
import * as learnerEvidenceStore from "../stores/learnerEvidence.js";
import { buildClinicalCorrelateLibrary } from "../engine/clinicalCorrelates.js";
import { ensureObjectiveParts } from "../shell/features/objectives/objectivePartsLoader.js";
import { advancedReserve, readyReserve, reserveTargets, RESERVE_FIRST } from "../shell/reserve/questionReserve.js";
import { QUESTION_PREPARATION_POLICY } from "../questionPreparation.js";
import { createServerBackend } from "./adminBackend.js";
import { encodeDocId } from "../idCodec.js";
import { createChainCall, createRoutingState, SpendCapReached } from "./providerChain.js";
import * as lectureConceptsStore from "../stores/lectureConcepts.js";
import * as lectureCompanionStore from "../stores/lectureCompanion.js";
import { CONCEPT_SYSTEM, CONCEPT_VERSION, QUESTIONS_PER_CONCEPT, conceptAsObjective, conceptCoverage, conceptFocusNote, conceptForQuestion, conceptPrompt, conceptSourceVersion, conceptsForLecture, normalizeConcepts } from "../engine/lectureConcepts.js";

export { createServerBackend } from "./adminBackend.js";
export { encodeDocId, decodeDocId } from "../idCodec.js";
export { createChainCall, createRoutingState, ollamaCloudProvider, anthropicProvider, callCostUsd, SpendCapReached } from "./providerChain.js";

export const BANK_MIN = 20;
export const BANK_MAX = 80;
export const BANK_PER_OBJECTIVE = 3;
const ROUND_SIZE = 10;
const ROUND_RESERVE_MS = 75_000;
const CONCEPTS_PER_ROUND = 5;
const MIN_CONCEPT_TEXT = 500;

/**
 * The lecture's concept list: the stored one when it matches the lecture text,
 * else one AI call (same provider chain and spending cap) that is saved for
 * every later run. Falls back to the objectives when extraction is not possible.
 */
export async function ensureLectureConcepts({ userId, lectureId, input, callAIJSON, now = () => Date.now(), log = () => {} }) {
  const stored = lectureConceptsStore.read(userId, lectureId);
  const current = conceptsForLecture(stored, { lectureText: input.lectureText, objectives: input.objectives });
  if (current.source === "lecture" || String(input.lectureText || "").length < MIN_CONCEPT_TEXT) return { ...current, built: false };
  try {
    const reply = await callAIJSON(CONCEPT_SYSTEM, conceptPrompt({ title: input.lectureTitle, lectureText: input.lectureText, objectives: input.objectives, units: lectureCompanionStore.read(userId, lectureId)?.units || [] }), null, 3000, undefined, 0.2);
    const concepts = normalizeConcepts(reply, { objectives: input.objectives, pageCount: String(input.lectureText).split(/\f/).length, lectureText: input.lectureText });
    if (concepts.length < 3) { log("lecture concepts: too few concepts returned", { count: concepts.length }); return { ...current, built: false }; }
    await lectureConceptsStore.save(userId, lectureId, { version: CONCEPT_VERSION, sourceVersion: conceptSourceVersion(input.lectureText), concepts, builtAt: now() });
    return { source: "lecture", concepts, built: true };
  } catch (error) {
    if (error instanceof SpendCapReached || error?.code === "SPEND_CAP") throw error;
    log("lecture concepts: extraction failed", error?.message || String(error));
    return { ...current, built: false };
  }
}

/** About three reviewed questions per objective, 20 to 80 per lecture. */
export function bankTarget(objectives = []) {
  return Math.min(BANK_MAX, Math.max(BANK_MIN, Math.round((objectives.length || 0) * BANK_PER_OBJECTIVE)));
}

/**
 * Difficulty for the next round. Banks are built about half medium, half hard;
 * expert rounds join only when the lecture's level is expert and both lower
 * levels have produced questions. A level whose last round saved nothing sits
 * out one round. Review rules are the same at every level.
 */
export function nextBankDifficulty({ lectureDifficulty, byDifficulty = {}, coldLevel = null } = {}) {
  const levels = ["medium", "hard"];
  if (lectureDifficulty === "expert" && (byDifficulty.medium || 0) > 0 && (byDifficulty.hard || 0) > 0) levels.push("expert");
  const candidates = levels.filter((level) => level !== coldLevel);
  return (candidates.length ? candidates : levels).reduce((best, level) => ((byDifficulty[level] || 0) < (byDifficulty[best] || 0) ? level : best));
}

/** Ready = reviewed, unseen, non-fallback questions (the same rule the app's reserve uses). */
export function readyCount(questions = []) {
  return readyReserve(questions).length;
}

/**
 * Build questions for one lecture until its bank reaches the target, time runs
 * short, the spending cap is hit, or providers are exhausted.
 *
 * @param {object} job
 * @param {string} job.userId
 * @param {object} job.input   snapshot the app enqueued: { lectureId, lectureTitle, blockId, objectives, evidence, lectureText, atoms, exemplars, clinicalCorrelateLibrary, difficulty }
 * @param {Map<string, any>} job.docs  preloaded users/<uid>/kv/* and state/* data, by path
 * @param {(path: string, value: object) => Promise<void>} job.writeDoc
 * @param {Function} [job.transact]  see createServerBackend
 * @param {{ writer: object[], reviewer: object[] }} job.providers  provider lists for createChainCall
 * @param {number} job.deadline   epoch ms by which the run must have returned
 * @param {number} [job.spendCapUsd]  what this run may still spend
 */
export async function runQuestionBankJob({ userId, input, docs, writeDoc, transact, providers, deadline, spendCapUsd = Infinity, now = () => Date.now(), log = () => {} }) {
  const lectureId = input?.lectureId;
  if (!userId || !lectureId) throw new Error("Question bank job needs a user and a lecture.");
  if (!input.lectureText) throw new Error("Lecture text was not included in the job.");
  if (!(input.objectives || []).length) throw new Error("No objectives are linked to this lecture.");

  const backend = createServerBackend(docs, writeDoc, transact);
  resetCloudStores();
  __setCloudBackendForTests(backend.api);
  const state = createRoutingState({ spendCapUsd, now });
  const callAIJSON = createChainCall(providers.writer, state);
  const reviewAIJSON = createChainCall(providers.reviewer, state);
  const readyNow = () => readyCount(generatedQuestions.questionsForLecture(userId, lectureId));
  const objectiveStock = () => advancedReserve(locallyValidClinicalQuestions(lectureQuestions()), input.objectives);
  // School examples, clinical correlates and learner evidence come from the
  // user's own documents (preloaded above), exactly as the app reads them.
  const evidence = input.evidence || learnerEvidenceStore.read(userId);
  const exemplars = input.exemplars || selectExemplarsForBlock(questionBanksStore.read(userId) || {}, questionBankMetaStore.read(userId) || {}, input.blockId, sourceUseStore.read(userId));
  const clinicalCorrelateLibrary = input.clinicalCorrelateLibrary || buildClinicalCorrelateLibrary({
    atoms: input.atoms || [], examples: selectClinicalExamplesForBlock(exemplars, input.blockId),
    analyses: readClinicalAnalysesForBlock(userId, input.blockId), lecture: { id: lectureId, lectureTitle: input.lectureTitle }, lectureTitle: input.lectureTitle || "Lecture",
  });
  let integrationAttempts = 0, added = 0, emptyRounds = 0, stopReason = null, lastError = null, coldLevel = null;
  let conceptInfo = { source: "objectives", concepts: [], built: false }, conceptSummary = null;
  let target = Number(input.target) || bankTarget(input.objectives);
  const lectureQuestions = () => generatedQuestions.questionsForLecture(userId, lectureId);
  const uncoveredConcepts = () => (conceptInfo.source === "lecture" ? conceptCoverage(conceptInfo.concepts, lectureQuestions()).uncovered : []);
  const byDifficulty = {}, roundsByDifficulty = {};
  const rejections = {};
  const rejectionNotes = [];

  try {
    try { if (!input.reserveOnly) conceptInfo = await ensureLectureConcepts({ userId, lectureId, input, callAIJSON, now, log }); }
    catch (error) { lastError = error; stopReason = "spend-cap"; }
    // Every concept needs at least QUESTIONS_PER_CONCEPT reviewed questions,
    // including concepts no objective names.
    if (conceptInfo.source === "lecture") target = Math.min(BANK_MAX, Math.max(target, conceptInfo.concepts.length * QUESTIONS_PER_CONCEPT));
    const starterTarget = Math.min(target, RESERVE_FIRST);
    let round = 0, applicationAttempts = 0;
    // Try a different objective if a particular lecture rule cannot support a chain.
    // Bound the work even if the reviewer keeps rejecting every candidate.
    const integrationTargets = reserveTargets(input.objectives, [], input.objectives.length)
      .sort((a,b) => Number(b._targetOrder === "third-order") - Number(a._targetOrder === "third-order"));
    while (!stopReason) {
      const stock = objectiveStock();
      const third = stock.filter(q => q.orderLevel === "third-order").length;
      const second = stock.length - third;
      // After a failed integration round, keep useful application slots
      // available without counting them towards the integration target.
      const applicationRecovery = input.reserveOnly && emptyRounds === 1 && stock.length < starterTarget && third > 0;
      const integrationOnly = !applicationRecovery && integrationAttempts < 3 && integrationTargets.length > 0 &&
        (input.reserveOnly ? second >= SECOND_GOAL && third < THIRD_GOAL : stock.length >= 5 && !third);
      // A mixed reserve already has verified integration. A narrow lecture
      // can run out of independent chains before it runs out of applications.
      // Give each remaining objective a distinct application task after a stall.
      const fillApplications = applicationRecovery;
      const applicationOnly = applicationAttempts < 3 && stock.length >= starterTarget && second < (input.reserveOnly ? SECOND_GOAL : 1);
      if (!integrationOnly && !applicationOnly && stock.length >= starterTarget && readyNow() >= target && !uncoveredConcepts().length) {
        if (input.reserveOnly ? !hasPracticeMix(second,third) : !second || !third) stopReason = "missing-order";
        break;
      }
      const remaining = deadline - now() - ROUND_RESERVE_MS;
      if (remaining < 60_000) { stopReason = "time"; break; }
      const history = generatedQuestions.questionsForAllLectures(userId);
      let roundAdded = 0, roundNotes = [];
      const shortage = integrationOnly ? THIRD_GOAL-third : SECOND_GOAL-second;
      const orderBatch = input.reserveOnly ? Math.min(3, integrationTargets.length, shortage) : 1;
      const missing = integrationOnly || applicationOnly ? orderBatch : Math.max(0, starterTarget - stock.length);
      const focus = missing ? [] : uncoveredConcepts().slice(0, CONCEPTS_PER_ROUND);
      // A concept round targets the uncovered concepts themselves. Passing every
      // objective (with its first-pass parts gate) let that gate reject each
      // concept-focused draft as "missed open part"; parts-first rounds resume
      // once every concept has its questions.
      const conceptRound = focus.length > 0;
      const order = integrationOnly ? "third-order" : "second-order";
      let roundObjectives = integrationOnly || applicationOnly
        ? Array.from({length: missing}, (_, i) => ({
          ...integrationTargets[((input.rotation || 0) + (integrationOnly ? integrationAttempts : applicationAttempts) + i) % integrationTargets.length],
          _targetOrder: order, _transferOrder: order }))
        : conceptRound ? focus.map((concept) => conceptAsObjective(concept, lectureId))
          : reserveTargets(input.objectives, stock, Math.min(ROUND_SIZE, missing || target - readyNow()), round++ * 3);
      if (integrationOnly) integrationAttempts++;
      if (applicationOnly) applicationAttempts++;
      if (fillApplications || (input.reserveOnly && third >= THIRD_GOAL)) {
        roundObjectives = roundObjectives.map(o => ({ ...o, _targetOrder: "second-order", _transferOrder: "second-order" }));
      }
      // One draft per linked objective per reserve round avoids asking the
      // writer for many variants of a single narrow chain at once.
      const batchSize = input.reserveOnly ? Math.min(ROUND_SIZE, roundObjectives.length) : ROUND_SIZE;
      const difficulty = nextBankDifficulty({ lectureDifficulty: input.difficulty, byDifficulty, coldLevel });
      roundsByDifficulty[difficulty] = (roundsByDifficulty[difficulty] || 0) + 1;
      const applications = [];
      try {
        await prepareObjectiveQuiz({
          objectives: roundObjectives, evidenceModel: evidence || undefined,
          focusNotes: input.reserveOnly ? [
            "Choose a different source relationship for each item. Withhold the inference. Do not give the crossing, route, mechanism or localization away in the stem.",
            "A lookup of two features in one table row is recognition. Use a change in conditions to test a consequence, or work backwards from a specific deficit.",
            "For integration, combine two distinct lecture rules. Ask for one downstream outcome. Vary only one distinction between close alternatives.",
            ...(fillApplications ? ["Use a fresh application of one taught relationship per case. Vary the endpoint across objectives. Do not ask for a named syndrome or repeat earlier scenarios."] : []),
            ...rejectionNotes.slice(-3).map(n => "Avoid this previous draft error (feedback only, never source evidence): " + String(n.rationale || "").slice(0,240)),
          ].join("\n") : conceptFocusNote(focus),
          lectureTitle: input.lectureTitle || "Lecture", lectureText: input.reserveOnly && input.lectureText?.length > 120000 ? integrationSource(input, roundObjectives, 120000) : input.lectureText, lectureIdHint: lectureId,
          blockId: input.blockId, atoms: input.atoms || [], userId,
          difficulty, generationVersion: "v2", allowBoardFacts: true,
          questionCount: Math.min(batchSize, missing || Math.max(target - readyNow(), focus.length * QUESTIONS_PER_CONCEPT)),
          exemplars: exemplars || [], clinicalCorrelateLibrary,
          avoidStems: history.map((question) => question.stem).filter(Boolean), avoidQuestions: history,
        }, {
          ...QUESTION_PREPARATION_POLICY,
          onSpareApplication: integrationOnly && input.reserveOnly && stock.length < starterTarget - 1
            ? question => applications.push(question) : undefined,
          callAIJSON, reviewAIJSON, preserveTargetOrder: integrationOnly || applicationOnly,
          repairAIJSON: (...params) => {
            const options = params[6] || {};
            params[6] = { ...options, preferredQuestionTier: options.preferredQuestionTier === "escalation" ? "quality" : "escalation" };
            return callAIJSON(...params);
          },
          ensureObjectiveParts: input.reserveOnly || conceptRound || integrationOnly || fillApplications ? undefined : ensureObjectiveParts, maxPrepareAttempts: 2, prepareConcurrency: 2,
          maxPreparationMs: Math.min(300_000, remaining),
          onAccepted: (batch) => {
            const tagged = batch.map((question) => {
              const synthetic = (question.objectiveIds || []).map(String).find((id) => id.startsWith("concept:"));
              const conceptId = synthetic ? synthetic.slice("concept:".length) : conceptForQuestion(question, focus) || conceptForQuestion(question, conceptInfo.concepts);
              // File the question under the concept's real objectives so objective
              // progress still counts it; keep it untagged to objectives if the concept has none.
              const linked = conceptInfo.concepts.find((concept) => concept.id === conceptId)?.objectiveIds || [];
              const objectiveIds = synthetic ? linked.map(String) : question.objectiveIds;
              return { ...question, objectiveIds, preparedBy: "cloud-bank", ...(conceptId ? { conceptId } : {}) };
            });
            const candidates = conceptRound ? tagged : advancedReserve(locallyValidClinicalQuestions(tagged), roundObjectives)
              .filter(q => !(integrationOnly || applicationOnly) || q.orderLevel === order);
            const usable = conceptRound ? candidates :
              advancedReserve([...objectiveStock(), ...candidates], input.objectives).filter(q => candidates.includes(q));
            const before = readyNow();
            generatedQuestions.addQuestions(userId, lectureId, usable);
            roundAdded += Math.max(0, readyNow() - before);
          },
        }, (progress) => {
          for (const [issue, count] of Object.entries(progress?.diagnostics?.rejections || {})) rejections[issue] = Math.max(rejections[issue] || 0, count);
          roundNotes = progress?.diagnostics?.rejectionNotes || roundNotes;
        });
      } catch (error) {
        lastError = error;
        if (error instanceof SpendCapReached || error?.code === "SPEND_CAP") { stopReason = "spend-cap"; }
        else if (error?.questionRouteExhausted) { stopReason = "providers"; }
        else log("question bank round failed", error?.message || String(error));
      }
      if (applications.length) {
        const current = objectiveStock();
        const spare = advancedReserve(locallyValidClinicalQuestions(applications), roundObjectives)
          .filter(q => q.orderLevel === "second-order" && q.reasoningAudit?.orderLevel === "second-order");
        const usable = advancedReserve([...current, ...spare], input.objectives)
          .filter(q => spare.includes(q)).slice(0, Math.max(0, starterTarget - current.length - 1));
        const before = readyNow();
        if (usable.length) generatedQuestions.addQuestions(userId, lectureId, usable.map(q=>({...q,preparedBy:"cloud-bank"})));
        roundAdded += Math.max(0, readyNow() - before);
      }
      await generatedQuestions.flushPendingWrites();
      await backend.flush();
      added += roundAdded;
      for (const note of roundNotes) if (rejectionNotes.length < 60) rejectionNotes.push({ difficulty, ...note });
      byDifficulty[difficulty] = (byDifficulty[difficulty] || 0) + roundAdded;
      coldLevel = roundAdded ? null : difficulty;
      if (stopReason) break;
      if (!roundAdded) emptyRounds += 1; else emptyRounds = 0;
      // Mixed levels: allow one empty round per level before giving up.
      if (emptyRounds >= 3) { stopReason = "no-progress"; break; }
    }
  } finally {
    await generatedQuestions.flushPendingWrites().catch(() => {});
    await backend.flush();
    try {
      const coverage = conceptCoverage(conceptInfo.concepts, lectureQuestions());
      conceptSummary = { source: conceptInfo.source, built: conceptInfo.built, total: coverage.total, covered: coverage.covered };
    } catch { conceptSummary = null; }
    __setCloudBackendForTests(null);
    resetCloudStores();
  }

  const saved = questionsFromDocs(docs, userId, lectureId);
  const ready = readyCount(saved);
  const advanced = advancedReserve(locallyValidClinicalQuestions(saved), input.objectives);
  const thirdOrder = advanced.filter(q => q.orderLevel === "third-order").length;
  return {
    status: (input.reserveOnly ? hasPracticeMix(advanced.length-thirdOrder,thirdOrder) : thirdOrder > 0 && advanced.length > thirdOrder) && advanced.length >= Math.min(target, RESERVE_FIRST) && ready >= target && !(conceptSummary?.source === "lecture" && conceptSummary.covered < conceptSummary.total) ? "ready" : stopReason === "spend-cap" ? "capped" : stopReason === "time" ? "partial" : "short",
    ready, integrationAttempts, secondOrder: advanced.length - thirdOrder, thirdOrder, target, added, stopReason, byDifficulty, roundsByDifficulty, concepts: conceptSummary,
    spentUsd: Number(state.spentUsd.toFixed(4)), calls: state.calls, providerFailures: state.failures,
    rejections, rejectionNotes, error: lastError ? String(lastError.message || lastError).slice(0, 400) : null,
  };
}

/** Ready count straight from the saved shards, after the run's backend is removed. */
function questionsFromDocs(docs, userId, lectureId) {
  const encode = encodeDocId;
  const index = docs.get(`users/${userId}/kv/${encode("rxt-gen-questions-index-v2")}`) || {};
  const parts = Number(index[lectureId]?.parts) || 0;
  const questions = [];
  for (let part = 0; part < parts; part += 1) {
    const chunk = docs.get(`users/${userId}/kv/${encode(`rxt-gen-questions-v2:${lectureId}:${part}`)}`);
    if (Array.isArray(chunk)) questions.push(...chunk);
  }
  return questions;
}

export { selectBlockObjectives, selectLectureObjectives } from "../shell/logic/objectives.js";
export { lectureTextFrom } from "../shell/features/lectures/lectureStudy.js";
