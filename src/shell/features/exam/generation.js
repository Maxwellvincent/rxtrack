import { exceedsAnswerConcentration, repeatedSuccessfulAnswerGuidance, objectiveFacetHistoryGuidance } from "../../../engine/questionSimilarity.js";
import { read as readLearnerEvidence } from "../../../stores/learnerEvidence.js";
import { remainingObjectiveAllocation, fitsObjectiveAllocation } from "./objectiveAllocation.js";
import { readSlot, questionSlot, objectiveSubject, bpmObjective } from "./bpmBlueprint.js";
import { waitForConnection } from "./preparationRecovery.js";
import { hasReusableQuestionReview } from "../../../engine/questionReuse.js";
import { readClinicalAnalysesForBlock, readExemplarsForBlock, resolveDefaultDifficulty, selectClinicalExamplesForBlock, startObjectiveQuiz, buildQuizConfig } from "../objectives/quizLaunch.js";
import { isSemanticDuplicate, questionFingerprint, schoolStyleSimilarity, questionQualityIssues } from "./questionQuality.js";
import { questionPoolKey, isValidPoolQuestion } from "../../../questionPool.js";
import { withDeadline, boundedAIAdapter } from "../../../asyncDeadline.js";
import { repairTaskForIndex } from "./focusedRepair.js";
import { canonicalObjectiveIds } from "../../../engine/objectiveLinks.js";
import { buildClinicalCorrelateLibrary } from "../../../engine/clinicalCorrelates.js";
import { questionMatchesObjectiveDomain } from "../../../engine/mcq.js";
import { fetchLectureContent } from "../../../firebaseData.js";
import { getLecText } from "../../../lectureText.js";
import { loadExamLectureEvidence } from "./lectureEvidence.js";
import { objectiveOrderProfile } from "../../../engine/questionOrder.js";
import { buildStyleProfile } from "../../../engine/styleProfile.js";
import { relationshipPages } from "../../../engine/sourceRelationships.js";
import { withPartTargets, validatedPartIds } from "../../../engine/objectiveParts.js";
import { read as readObjectiveParts } from "../../../stores/objectiveParts.js";
import { crossLecturePartners, crossLectureCount, combinedLectureText, crossLectureFocusNotes, verifiedCrossLectureQuotes, validatedPartnerObjectiveId, CROSS_LECTURE_SHARE } from "./crossLecture.js";

const MAX_ATTEMPTS = 3;
// Local Ollama completions for large, school-style prompts routinely take a little over
// two minutes on this Mac. Keep the outer deadline beyond the bridge deadline so a healthy
// local generation is not aborted and silently sent to paid cloud providers.
const REQUEST_TIMEOUT_MS = 360_000;
const LOCAL_BRIDGE_TIMEOUT_MS = 300_000;
export function alreadyUsed(q, history) {
  const stem = q.stem.toLowerCase().replace(/\s+/g, " ").trim();
  return history.some(h => {
    const previous = String(h.stem || "").toLowerCase().replace(/\s+/g, " ").trim();
    // Older calibration entries retain only the first 100 characters.
    return previous && (stem === previous || (previous.length >= 80 && stem.startsWith(previous)));
  }) || isSemanticDuplicate(q, history);
}

/** Keep provenance honest: a question may claim only supplied objective IDs.
 * If a lecture has one objective, an older generator response without tags can
 * be safely attributed to that sole target. With multiple objectives, leaving
 * it untagged is safer than claiming broad coverage. */
export function resolveQuestionObjectiveIds(question, objectives = []) {
  const ids = canonicalObjectiveIds(question?.objectiveIds || [], objectives);
  if (ids.length) return ids.slice(0, 1);
  return objectives.length === 1 && objectives[0]?.id ? [objectives[0].id] : [];
}

export function buildObjectiveCoverage(questions = [], objectives = []) {
  const counts = Object.fromEntries(objectives.map(o => [o.id, 0]));
  for (const question of questions) {
    for (const id of resolveQuestionObjectiveIds(question, objectives)) {
      if (id in counts) counts[id] += 1;
    }
  }
  const total = questions.length;
  return {
    counts,
    covered: objectives.filter(o => counts[o.id] > 0).map(o => o.id),
    untested: objectives.filter(o => counts[o.id] === 0).map(o => o.id),
    untagged: questions.filter(q => !resolveQuestionObjectiveIds(q, objectives).length).length,
    questionCount: total,
    coverageRate: objectives.length ? objectives.filter(o => counts[o.id] > 0).length / objectives.length : null,
  };
}

/** Two bounded workers, incremental cloud persistence, then atomic assignment
 * at launch. A prepared pool is not an answer history or a mastery claim. */
export async function generateExamQuestions({ allocation, lecturesById, objectivesByLecture, atomsByLecture,
  blockId, lectures, weakConceptAccuracyByLecture, userId, generationId, existingQuestions = [], targetObjectiveIds = null, targetObjectiveOrders = {}, focusNotes = "", difficultyOverride = null, preparedGenerationId = null, preparedQuestionIds = [] }, deps = {}) {
  const questions = [], errors = [], accepted = [];
  const evidenceModel = deps.evidenceModel || readLearnerEvidence(userId);
  const baseExemplars = readExemplarsForBlock(userId, blockId);
  const baseClinicalAnalyses = readClinicalAnalysesForBlock(userId, blockId);
  const lectureIds = Object.keys(allocation || {}).filter(id => allocation[id] > 0);
  const total = lectureIds.reduce((n, id) => n + allocation[id], 0);
  const history = [...(deps.pool ? await deps.pool.history() : []),...existingQuestions];
  let nextIndex = 0, cacheHits = 0, stopError = null;
  // Cross-lecture integration (IMCQ/ESoft style): each lecture borrows a second
  // taught rule from a partner for a share of its slots. The assessment format
  // sets the share and the partner window (same week, or the whole span).
  const crossShare = Number.isFinite(Number(deps.crossLectureShare)) ? Number(deps.crossLectureShare) : CROSS_LECTURE_SHARE;
  const partners = deps.crossLecture === false || deps.savedOnly || crossShare <= 0
    ? new Map() : crossLecturePartners(lectureIds.map(id => readSlot(id).lectureId), lecturesById || {}, {
      candidateIds: deps.crossLecturePartnerIds || null, window: deps.crossLectureWindow || "same-week", signals: deps.crossLectureSignals || null });
  const partnerEvidence = new Map();
  const loadPartner = partnerId => {
    if (!partnerEvidence.has(partnerId)) partnerEvidence.set(partnerId, (async () => {
      const partnerLecture = lecturesById?.[partnerId];
      if (!partnerLecture) return null;
      try {
        const loaded = await withDeadline(() => loadExamLectureEvidence(partnerLecture, atomsByLecture?.[partnerId] || [], {
          userId, fetchContent: deps.fetchLectureContent || fetchLectureContent,
        }), deps.contentTimeoutMs || 30000, deps.signal, "Loading partner lecture content");
        return loaded?.lectureText ? { id: partnerId, title: partnerLecture.lectureTitle || partnerLecture.fileName || partnerId, text: loaded.lectureText } : null;
      } catch { return null; }
    })());
    return partnerEvidence.get(partnerId);
  };
  let completedLectures = 0;
  const activities = new Map();
  const coverageByLecture = {};
  const progress = (message, lectureId = null) => {
    if (lectureId) activities.set(lectureId, message);
    deps.onProgress?.({ message, completed: questions.length, total, cacheHits,
      completedLectures, totalLectures: lectureIds.length, failedLectures: errors.length,
      activeLectures: [...activities.values()] });
  };

  async function generateLecture(allocationId) {
    const { lectureId, subject } = readSlot(allocationId);
    await waitForConnection();
    const requested = allocation[allocationId];
    let objectives = (objectivesByLecture?.[lectureId] || []).filter(o => (!targetObjectiveIds?.length||targetObjectiveIds.includes(o.id))&&(!subject || (bpmObjective(o) && objectiveSubject(o) === subject))).map(o=>targetObjectiveOrders[o.id]?{...o,_transferOrder:targetObjectiveOrders[o.id],_targetOrder:targetObjectiveOrders[o.id]}:o);
    let atoms = atomsByLecture?.[lectureId] || [];
    let lecture = lecturesById?.[lectureId];
    const lectureTitle = lecture?.lectureTitle || lecture?.fileName || lectureId;
    let lectureText = getLecText(lecture);
    let sourceError = null;
    if (!deps.savedOnly) {
      progress(`Loading saved lecture content: ${lectureTitle}`, lectureId);
      try {
        const loaded = await withDeadline(() => loadExamLectureEvidence(lecture, atoms, {
          userId, fetchContent: deps.fetchLectureContent || fetchLectureContent,
        }), deps.contentTimeoutMs || 30000, deps.signal, "Loading saved lecture content");
        ({ lecture, lectureText, atoms } = loaded);
      } catch (error) {
        sourceError = error.message;
      }
    }
    // Objective parts: build the lecture's inventory once (opt-in through deps),
    // then steer the writer to untested parts and tag accepted questions.
    let partsInventory = null;
    if (!sourceError && objectives.length) {
      try {
        partsInventory = typeof deps.ensureObjectiveParts === "function" && !deps.savedOnly
          ? await deps.ensureObjectiveParts({ userId, lectureId, objectives: objectivesByLecture?.[lectureId] || objectives,
              pages: relationshipPages(lecture || {}, lectureText), history }, { callAIJSON: deps.callAIJSON, signal: deps.signal, timeoutMs: 60000 })
          : readObjectiveParts(userId, lectureId);
      } catch { partsInventory = null; }
      if (partsInventory) objectives = withPartTargets(objectives, partsInventory, evidenceModel?.learningJournal || []);
    }
    const sourceBlockId = subject ? lecture?.blockId || blockId : blockId;
    const exemplars = sourceBlockId === blockId ? baseExemplars : readExemplarsForBlock(userId, sourceBlockId);
    const generationExemplars = selectClinicalExamplesForBlock(exemplars, sourceBlockId);
    // Aggregate structure can safely calibrate SGU style across blocks. Actual
    // stems, explanations and clinical metadata remain in the active block so
    // they cannot become foreign factual evidence or template content.
    const styleProfile = buildStyleProfile(exemplars);
    const clinicalAnalyses = sourceBlockId === blockId ? baseClinicalAnalyses : readClinicalAnalysesForBlock(userId, sourceBlockId);
    const clinicalCorrelateLibrary = buildClinicalCorrelateLibrary({
      atoms,
      // The exemplar library is intentionally curriculum-wide for writing
      // style. Clinical targets are factual content and must remain block-safe.
      examples: generationExemplars,
      analyses: clinicalAnalyses,
      lecture,
      lectureTitle,
      lectureText,
      blockId: sourceBlockId,
    });
    const difficulty = ["medium", "hard", "expert"].includes(difficultyOverride)
      ? difficultyOverride
      : resolveDefaultDifficulty(weakConceptAccuracyByLecture?.[lectureId]);
    if (difficulty === "hard" || difficulty === "expert") {
      objectives = objectives.map(objective => {
        if (objective._targetOrder || objective._transferOrder) return objective;
        const allowed = objectiveOrderProfile(objective).allowed;
        const targetOrder = difficulty === "expert" && allowed.includes("third-order") ? "third-order"
          : allowed.includes("second-order") ? "second-order" : "first-order";
        return { ...objective, _targetOrder: targetOrder };
      });
    }
    const studyMode = objectives.some((objective) => objective.repairPriority > 0) ? "repair" : "balanced";
    const adaptiveFocusNotes = [focusNotes, repeatedSuccessfulAnswerGuidance(history), objectiveFacetHistoryGuidance(history, objectives)].filter(Boolean).join("\n\n");
    const { config: adaptiveConfig } = buildQuizConfig({ objectives, lectureTitle, lectureIdHint: lectureId,
      blockId, lectures, lectureText, atoms, exemplars:generationExemplars, styleProfile, difficulty, questionCount: requested, userId, studyMode, focusNotes:adaptiveFocusNotes, evidenceModel });
    const objectivePlan = adaptiveConfig?.objectives || [];
    const lectureQuestions = () => questions.filter(question => questionSlot(question) === allocationId);
    const remainingPlan = limit => remainingObjectiveAllocation(objectivePlan, lectureQuestions(), limit);
    const bucket = deps.pool ? await questionPoolKey({ blockId, lectureId, difficulty, lecture, objectives, atoms, exemplars, studyMode, clinicalCorrelateLibrary }) : null;
    let obtained = 0, attempt = 0, errorMessage = null;
    const enforceQuality = deps.skipQuestionAudit !== true;
    if (deps.pool) {
      progress(`Checking saved questions: ${lectureTitle}`);
      const savedQuestions = preparedGenerationId && deps.pool.readyForGeneration
        ? await deps.pool.readyForGeneration(preparedGenerationId, lectureId, preparedQuestionIds)
        : deps.savedOnly && !difficultyOverride && deps.pool.readyForLectures
        ? await deps.pool.readyForLectures([lectureId])
        : await deps.pool.ready(bucket);
      for (const q of savedQuestions) {
        if (q.lectureId && q.lectureId !== lectureId) continue;
        if (obtained >= requested) break;
        const objectiveIds = resolveQuestionObjectiveIds(q, objectives);
        if (subject && !(q.objectiveIds || []).some(id=>objectives.some(o=>o.id===id || o.code===id))) continue;
        const cached = { ...q, lectureId, blockId, objectiveIds, ...(subject ? { blueprintSlot: allocationId, blueprintSubject: subject, sourceBlockId } : {}) };
        // An explicitly named prepared set is a frozen, already-reviewed exam.
        // Re-running adaptive allocation and reuse checks at Start made valid
        // saved questions disappear and triggered a second generation wave.
        const frozenPreparedQuestion = Boolean(preparedGenerationId && preparedQuestionIds?.includes(q.poolId));
        if (!frozenPreparedQuestion && enforceQuality && (exceedsAnswerConcentration(cached, lectureQuestions(), requested) || (objectivePlan.length && !fitsObjectiveAllocation(cached, remainingPlan())) || !hasReusableQuestionReview(cached) || alreadyUsed(q, [...history, ...accepted]) || questionQualityIssues(q, objectives).length || !questionMatchesObjectiveDomain(cached, { objectives, atoms }))) continue;
        accepted.push(cached); questions.push(cached); obtained++; cacheHits++;
        await deps.onQuestionReady?.(cached);
      }
      progress(`Loaded saved questions: ${lectureTitle}`);
    }
    if (sourceError) errorMessage = sourceError;
    const partner = partners.has(lectureId) && !sourceError ? await loadPartner(partners.get(lectureId)) : null;
    const crossNeeded = partner ? crossLectureCount(requested, crossShare) : 0;
    const partnerObjectives = partner ? (objectivesByLecture?.[partner.id] || []) : [];
    let crossObtained = lectureQuestions().filter(q => q.crossLecture).length, crossAttempts = 0;
    while (obtained < requested && attempt < Math.max(MAX_ATTEMPTS, Math.ceil(requested / 3) + 2) + crossAttempts && !stopError && !sourceError) {
      if (deps.savedOnly) break;
      await waitForConnection();
      attempt++;
      const crossTurn = Boolean(partner) && crossObtained < crossNeeded && crossAttempts < 2;
      if (crossTurn) crossAttempts++;
      const batchSize = crossTurn ? Math.min(3, crossNeeded - crossObtained, requested - obtained) : Math.min(3, requested - obtained);
      const batchLectureText = crossTurn ? combinedLectureText(lectureText, partner) : lectureText;
      const batchFocusNotes = crossTurn ? [adaptiveFocusNotes, crossLectureFocusNotes(lectureTitle, partner.title, partnerObjectives)].filter(Boolean).join("\n\n") : adaptiveFocusNotes;
      progress(`Writing ${crossTurn ? `cross-lecture questions (${lectureTitle} + ${partner.title})` : `questions: ${lectureTitle}`}${attempt > 1 ? ` · retry ${attempt - 1}` : ""}`, lectureId);
      let result;
      try {
        const requestTimeout=deps.requestTimeoutMs || REQUEST_TIMEOUT_MS;
        const deadline=Date.now()+requestTimeout;
        result = await withDeadline(signal => {
          const boundedAdapter=adapter=>boundedAIAdapter(adapter,{signal,deadline,bridgeTimeoutMs:LOCAL_BRIDGE_TIMEOUT_MS,label:"Exam question preparation",onRequest:args=>progress(`${/independent|audit|solve/i.test(String(args[0])) ? "Reviewing accuracy" : "Writing questions"}: ${lectureTitle}`,lectureId)});
          const batchAllocation = remainingPlan(batchSize);
          return startObjectiveQuiz({objectives,lectureTitle,lectureIdHint:lectureId,blockId,lectures,exemplars:generationExemplars,styleProfile,atoms,
            lectureText:batchLectureText,studyMode,focusNotes:batchFocusNotes,difficulty,userId,clinicalCorrelateLibrary,
            generationVersion:"v2", evidenceModel, objectiveAllocation:batchAllocation.length ? batchAllocation : null,
            conceptCoverageQuestions:lectureQuestions(),
            avoidStems:[...history,...accepted].map(q=>q.stem).filter(Boolean).slice(-100),questionCount:batchSize}, {
            ...deps,maxTokens:Math.min(8000,Math.max(2000,batchSize*1100)),
            callAIJSON:boundedAdapter(deps.callAIJSON),reviewAIJSON:boundedAdapter(deps.reviewAIJSON),repairAIJSON:boundedAdapter(deps.repairAIJSON),
          });
        },requestTimeout,deps.signal,"Exam question preparation");
      } catch (error) { result = { error: error.message, questions: [] }; }
      if (result?.error) {
        errorMessage = result.error;
        if (/timed out|deadline|quota|usage.limit|credit|exhaust|429|rate.limit|unavailable|network|403|401|permission/i.test(errorMessage)) stopError = errorMessage;
        break; // Transport failures are not question shortfalls: don't repeat them three times.
      }
      for (const q of result?.questions || []) {
        if (obtained >= requested) break;
        const objectiveIds = resolveQuestionObjectiveIds(q, objectives);
        if (subject && (!objectiveIds.length || (q.objectiveIds?.length && !q.objectiveIds.some(id=>objectives.some(o=>o.id===id || o.code===id))))) continue;
        const reviewedCandidate = { ...q, objectiveIds };
        if (enforceQuality && (objectivePlan.length && !fitsObjectiveAllocation(reviewedCandidate, remainingPlan()) || !hasReusableQuestionReview(reviewedCandidate))) {
          errorMessage = "Generated questions did not satisfy the current review, objective allocation or reasoning-level requirements. Only eligible questions were counted.";
          continue;
        }
        if (enforceQuality && exceedsAnswerConcentration(reviewedCandidate, lectureQuestions(), requested)) {
          errorMessage = "Repeated answer concepts exceeded the set's variety limit. Only distinct eligible work was counted.";
          continue;
        }
        const qualityIssues = questionQualityIssues(q, objectives);
        if (!isValidPoolQuestion(q) || (enforceQuality && (qualityIssues.length || !questionMatchesObjectiveDomain(reviewedCandidate, { objectives, atoms }) || alreadyUsed(q, [...history, ...accepted])))) continue;
        if (crossTurn && !verifiedCrossLectureQuotes(q, lectureText, partner.text)) {
          errorMessage = "A cross-lecture draft was not grounded in reviewed quotes from both lectures and was not counted.";
          continue;
        }
        const partnerObjectiveId = crossTurn ? validatedPartnerObjectiveId(q, partnerObjectives) : null;
        const stamped = { ...q, ...(crossTurn ? { crossLecture: { partnerLectureId: partner.id, partnerTitle: partner.title, ...(partnerObjectiveId ? { partnerObjectiveId } : {}) }, ...(partnerObjectiveId ? { secondaryObjectiveIds: [partnerObjectiveId] } : {}) } : {}), ...(subject ? { blueprintSlot: allocationId, blueprintSubject: subject, sourceBlockId } : {}), difficulty, questionId: crypto.randomUUID(), blockId, lectureId,
          taskType: studyMode === "repair" ? repairTaskForIndex(obtained) : (q.taskType || null),
          objectiveIds,
          ...(() => { const ids = partsInventory ? validatedPartIds({ ...q, objectiveIds }, partsInventory) : (q.objectivePartIds || []); return { objectivePartId: partsInventory ? (ids[0] || null) : (q.objectivePartId || ids[0] || null), objectivePartIds: ids }; })(),
          fingerprint: questionFingerprint(q), schoolStyleScore: schoolStyleSimilarity(q, exemplars),
          source: exemplars.length ? "school-style generated" : "lecture generated" };
        // Reserve in this run before awaiting storage, preventing worker races.
        accepted.push(stamped);
        const saved = deps.pool ? await deps.pool.save(stamped, bucket, generationId) : stamped;
        if (!saved) continue;
        questions.push(saved); obtained++;
        if (crossTurn) crossObtained++;
        await deps.onQuestionReady?.(saved);
        progress(`Saved ${questions.length}/${total} questions · ${cacheHits} from your prepared pool`);
      }
    }
    if (obtained < requested) errors.push({ lectureId: allocationId, requested, obtained,
      message: `${lectureTitle}: ${obtained}/${requested} questions ready. ${errorMessage || stopError || `Shortfall after ${attempt} attempts.`}` });
    coverageByLecture[allocationId] = buildObjectiveCoverage(
      questions.filter(q => questionSlot(q) === allocationId), objectives
    );
  }
  async function worker() {
    while (nextIndex < lectureIds.length) {
      const lectureId = lectureIds[nextIndex++];
      try { await generateLecture(lectureId); }
      finally {
        completedLectures++;
        activities.delete(readSlot(lectureId).lectureId);
        progress(`Checked ${completedLectures}/${lectureIds.length} lectures`);
      }
    }
  }
  // Only an actively selected local route is single-flight. Merely having
  // Ollama installed must not serialize DeepSeek/Codex cloud preparation.
  const activePolicy = deps.preparationPolicy?.() || deps;
  const workerCount = deps.isLocalPreparation?.() === true
    ? 1
    : Math.max(1, Math.min(3, Number(activePolicy.prepareConcurrency) || 3));
  const results = await Promise.allSettled(Array.from({ length: Math.min(workerCount, lectureIds.length) }, worker));
  const failed = results.find(r => r.status === "rejected");
  if (failed) throw failed.reason;
  const blockObjectives = [...new Map(lectureIds.flatMap(id => { const {lectureId,subject}=readSlot(id); return (objectivesByLecture?.[lectureId] || []).filter(o=>!subject || (bpmObjective(o)&&objectiveSubject(o)===subject)); }).map(o=>[o.id,o])).values()];
  return {
    questions,
    errors,
    cacheHits,
    coverageByLecture,
    coverage: buildObjectiveCoverage(questions, blockObjectives),
  };
}
