import { resolveVariantTargets } from '../../../engine/mcq.js';
import {integrationConnectionTargets,planThirdOrderQuestions} from '../../../engine/thirdOrderConstruction.js';
import { sourceGapOutcome } from "../../../engine/objectiveSourceGaps.js";
import {objectivesWithConnectionGaps} from '../../../engine/objectiveConnections.js';
import { withSchoolEmphasis } from "../../../engine/schoolEmphasis.js";
import { withLadderTargets } from "../../../engine/masteryLadder.js";
import { withPartTargets, withValidatedParts, objectivePartsPrompt, unattemptedParts, partTargetsFor, partIdsOf, firstPassSlots, missedOpenPart, unfilledFirstPassPart } from "../../../engine/objectiveParts.js";
import { objectiveOrderProfile as ladderOrderProfile } from "../../../engine/questionOrder.js";
import {repairTransferPlan} from "../../../engine/repairTransfer.js";
import { prepareLectureQuestionContext } from '../../../engine/lectureQuestionContext.js';
import { combinedLectureText, crossLectureCount, crossLectureFocusNotes, validatedPartnerObjectiveId, verifiedCrossLectureQuotes } from '../exam/crossLecture.js';
import * as relationshipsStore from "../../../stores/sourceRelationships.js";
import {relationshipPages,relationshipTargets,relationshipPrompt,bindReviewedRelationships,validSourceRelationships} from "../../../engine/sourceRelationships.js";
import * as sourceUseStore from "../../../stores/sourceUse.js";
import { allowedGenerationExamples, isEvaluationReserved, isTrustedFactualSource } from "../../../engine/sourceUse.js";
import {normAtomKey} from '../../../engine/atomNorm.js';
import {linkedConceptPlan, linkedConceptInstruction, attributeLinkedConcept, objectivesWithConceptGaps} from '../../../engine/linkedConceptCoverage.js';
import { learningFocus } from "../../../engine/learningLoop.js";
import { getLearnerProfile } from "../../../stores/tutorSessions.js";
import { feedbackFor } from "../../../stores/questionRatings.js";
import { lectureSourceObjectives, repairSourceObjectiveLinks, sourceObjectiveMatch } from "../../../engine/sourceObjectiveScope.js";
import { cleanSchoolQuestion } from "../../../engine/schoolSourceText.js";
import { preparationErrorMessage, preparationReviewSummary } from "../../../preparationError.js";
import { withDeadline } from "../../../asyncDeadline.js";
import { hasCurrentReasoningAudit } from "../../../engine/questionOrder.js";
/**
 * SP1 T1.3 — the objective-quiz launch contract for the shell.
 *
 * ObjectiveTracker calls `onStartObjectiveQuiz(objectives, lectureTitle,
 * blockId, meta)`. In App.jsx that ran a 400-line inline generator; here the
 * decisions are a pure config builder (testable) and the effectful part is one
 * call to the shared MCQ engine.
 *
 * Ported from App's `startObjectiveQuiz`: weakest-objective-first ordering, the
 * same question-count rules, the same lecture match by title fragment, and the
 * school exam bank as few-shot style exemplars.
 */
import { ATOM_QUIZ_CAP, generateFromAtoms, generateMcqs } from "../../../engine/mcq.js";
import * as questionBanksStore from "../../../stores/questionBanks.js";
import * as questionBankMetaStore from "../../../stores/questionBankMeta.js";
import * as questionBankAnalysisStore from "../../../stores/questionBankAnalysis.js";
import { getLecText } from "../../../lectureText.js";
import { selectAtomsForQuiz } from "../lectures/lectureStudy.js";
import { areNearDuplicateQuestions, exceedsAnswerConcentration, repeatedSuccessfulAnswerGuidance, objectiveFacetHistoryGuidance, questionAnswerKey } from "../../../engine/questionSimilarity.js";
import { buildClinicalCorrelateLibrary } from "../../../engine/clinicalCorrelates.js";
import { objectivesWithPracticeEvidence } from "../../../engine/objectivePractice.js";
import { read as readLearnerEvidence } from "../../../stores/learnerEvidence.js";
import { buildOrderBlueprint } from "../../../engine/questionOrder.js";
import { buildStyleProfile, STYLE_PROFILE_VERSION } from "../../../engine/styleProfile.js";
import { listedForBlock, markedExamBlockIds } from "../../logic/bankExamBlocks.js";

// Three source-focused items keep local-model drafts small while the preparation
// loop preserves quotas, fills missing slots, and saves each verified batch.
export const PREPARE_BATCH_SIZE = 3;

/** Reuse verified relationships, never previously seen scenarios or answer routes. */
export function objectiveReasoningScaffolds(objectives = [], history = [], lectureText = "", atoms = []) {
  const source = [lectureText, ...atoms.map(atom => `${atom.term || ""} ${atom.content || ""}`)].join(" ").replace(/\s+/g, " ").toLowerCase();
  return objectives.flatMap(objective => {
    const id = String(objective.id || objective.code);
    const verified = history.filter(question => hasCurrentReasoningAudit(question)
      && question.objectiveIds?.includes(id)).slice(-2);
    const quotes = [...new Set(verified.flatMap(question => question.reasoningAudit?.sourceQuotes || []))]
      .filter(quote => String(quote).length >= 16 && source.includes(String(quote).replace(/\s+/g, " ").toLowerCase())).slice(0, 3);
    return quotes.length ? [{ objectiveId: id, targetOrder: objective._targetOrder || "second-order", sourceQuotes: quotes }] : [];
  });
}

/** Weakest first — repair, then consolidation, then first-pass coverage. */
export function sortWeakestFirst(objectives) {
  const rank = (objective) => {
    const status = String(objective?.status || "untested").toLowerCase();
    if (status === "struggling" || status === "needs_repair") return 0;
    if (status === "developing" || status === "inprogress" || status === "in_progress") return 1;
    if (status === "untested" || !status) return 2;
    if (status === "mastered" || status === "ready") return 3;
    return 1;
  };
  return [...(objectives || [])].sort((a, b) =>
    (Number(a?._focusPriority) || 0) - (Number(b?._focusPriority) || 0)
      || rank(a) - rank(b)
      // Within the same learner status, objectives the school actually tests
      // (exact code / stored link counts) come first.
      || (Number(b?._schoolEmphasis) || 0) - (Number(a?._schoolEmphasis) || 0)
      || (a?.consecutiveCorrect || 0) - (b?.consecutiveCorrect || 0)
      || (Number(a?.attempts) || 0) - (Number(b?.attempts) || 0)
  );
}

function objectiveStatus(objective) {
  const status = String(objective?.status || "untested").toLowerCase();
  if(objective?._conceptCoverageGap && (status === 'mastered' || status === 'ready')) return 'developing';
  if (status === "struggling" || status === "needs_repair") return "struggling";
  if (status === "developing" || status === "inprogress" || status === "in_progress") return "developing";
  if (status === "mastered" || status === "ready") return "mastered";
  return "untested";
}

/**
 * Reserve a first-pass share for unseen objectives before repair/consolidation.
 * Until coverage is complete, 60% of slots go to distinct untested objectives
 * when available; weaknesses use the rest. A single objective is
 * capped before the plan cycles so one label cannot consume the whole quiz.
 */
/**
 * Make room for the objectives of missed school questions so their variants
 * are written: up to a third of the quiz, taking slots from the objective
 * holding the most.
 */
export function withVariantObjectives(plan = [], objectives = [], targets = [], questionCount = 1) {
  const room = Math.max(1, Math.floor(Math.max(1, Number(questionCount) || 1) / 3));
  const idOf = objective => String(objective?.id || objective?.code);
  let next = plan.map(objective => ({ ...objective }));
  let added = 0;
  for (const target of targets) {
    if (added >= room) break;
    const wanted = (target.objectiveIds || []).map(String);
    if (next.some(objective => wanted.includes(idOf(objective)))) { added++; continue; }
    const objective = objectives.find(item => wanted.includes(idOf(item)));
    if (!objective) continue;
    const donor = [...next].sort((a, b) => (b._targetQuestionCount || 1) - (a._targetQuestionCount || 1))[0];
    if (donor && (donor._targetQuestionCount || 1) > 1) donor._targetQuestionCount -= 1;
    else if (donor && next.length >= Math.max(1, Number(questionCount) || 1)) next = next.filter(item => item !== donor);
    next.push({ ...objective, _targetQuestionCount: 1, _schoolVariant: true });
    added++;
  }
  return next;
}

export function buildAdaptiveObjectivePlan(objectives, questionCount) {
  const pool = objectives || [];
  const hasUnready = pool.some(objective => objectiveStatus(objective) !== "mastered");
  // An objective at mastery still owes its first pass any part never answered.
  const ordered = sortWeakestFirst(hasUnready ? pool.filter(objective => objectiveStatus(objective) !== "mastered" || objective._transferOrder || unattemptedParts(objective).length > 0) : pool);
  const count = Math.max(1, Number(questionCount) || 1);
  const targets = new Map();
  const addRoundRobin = (items, slots, cap) => {
    let added = 0;
    for (let pass = 0; pass < cap && added < slots; pass += 1) {
      for (const objective of items) {
        if (added >= slots) break;
        const id = objective?.id || objective?.code;
        if (!id) continue;
        targets.set(id, (targets.get(id) || 0) + 1);
        added += 1;
      }
    }
    return added;
  };

  let remaining = count;
  // First pass on multi-part objectives: one slot per part never answered,
  // spread round-robin so every objective advances. An objective with 6 open
  // parts otherwise got 1-2 slots per quiz and its first pass never finished.
  // Objectives your school's questions test most often go first, so a quiz
  // that cannot cover every open part spends its slots on the high-yield ones.
  const openParts = ordered.filter(objective => unattemptedParts(objective).length > 0)
    .map((objective, index) => ({ objective, index }))
    .sort((a, b) => (Number(b.objective._schoolEmphasis) || 0) - (Number(a.objective._schoolEmphasis) || 0) || a.index - b.index)
    .map(row => row.objective);
  if (openParts.length) {
    // One slot per open part, so a first pass finishes in one sitting.
    const openCount = new Map(openParts.map(objective => [objective.id || objective.code, firstPassSlots(unattemptedParts(objective).length)]));
    for (let pass = 0; remaining > 0; pass += 1) {
      const due = openParts.filter(objective => openCount.get(objective.id || objective.code) > pass);
      if (!due.length) break;
      remaining -= addRoundRobin(due, Math.min(remaining, due.length), 1);
    }
  }
  // A selected scope gets a first pass before extra repair questions when it fits.
  const untouched = ordered.filter(objective => !targets.has(objective.id || objective.code));
  if (remaining && count >= ordered.length) remaining -= addRoundRobin(untouched, Math.min(remaining, untouched.length), 1);
  // Weak/developing objectives used to consume every slot when the lecture
  // contained more objectives than questions, starving first-pass coverage.
  const unseen = ordered.filter(objective => (objectiveStatus(objective) === "untested" || objective._conceptCoverageGap) && !targets.has(objective.id || objective.code));
  if (remaining && unseen.length) remaining -= addRoundRobin(unseen, Math.min(remaining, Math.ceil(count * 0.6), unseen.length), 1);
  const focused = ordered.filter((objective) => Number(objective?._focusPriority) === 0);
  if (focused.length) {
    const focusSlots = Math.min(remaining, Math.max(focused.length, Math.ceil(count * 0.6)), focused.length * 3);
    remaining -= addRoundRobin(focused, focusSlots, 3);
  }

  const notAlreadyFocused = (objective) => !focused.includes(objective);
  const struggling = ordered.filter((objective) => notAlreadyFocused(objective) && objectiveStatus(objective) === "struggling");
  if (remaining && struggling.length) {
    const repairSlots = focused.length
      ? remaining
      : Math.min(remaining, Math.max(struggling.length, Math.ceil(count * 0.67)), struggling.length * 3);
    remaining -= addRoundRobin(struggling, repairSlots, 3);
  }

  for (const [status, cap] of [["developing", 2], ["untested", 1], ["mastered", 1]]) {
    if (!remaining) break;
    const group = ordered.filter((objective) => notAlreadyFocused(objective) && objectiveStatus(objective) === status)
      .sort((a,b) => (targets.get(a.id || a.code) || 0) - (targets.get(b.id || b.code) || 0));
    remaining -= addRoundRobin(group, remaining, cap);
  }

  // If the requested quiz is larger than the first deliberate pass, cycle the
  // non-mastered plan again before spending extra questions on mastered work.
  const refill = ordered.filter((objective) => objectiveStatus(objective) !== "mastered");
  while (remaining > 0 && refill.length) {
    const added = addRoundRobin(refill, remaining, 1);
    if (!added) break;
    remaining -= added;
  }
  while (remaining > 0 && ordered.length) {
    const added = addRoundRobin(ordered, remaining, 1);
    if (!added) break;
    remaining -= added;
  }

  const presentationOrder = count < ordered.length && unseen.length ? [...ordered].sort((a,b) => Number(unseen.includes(b)) - Number(unseen.includes(a))) : ordered;
  return presentationOrder
    .map((objective) => {
      const id = objective?.id || objective?.code;
      const target = targets.get(id) || 0;
      if (!target) return null;
      const open = unattemptedParts(objective).length;
      return { ...objective, _targetQuestionCount: target, _adaptiveStatus: open ? `first pass (${open} unanswered part${open === 1 ? "" : "s"})` : objectiveStatus(objective),
        ...(objective._parts?.length ? { _targetPartIds: partTargetsFor(objective, target) } : {}) };
    })
    .filter(Boolean);
}

/**
 * Ramp difficulty up as you demonstrate mastery, instead of a static default
 * you have to remember to raise yourself. Cumulative lecture-quiz accuracy
 * (lectureQuestionStats) is the signal — quieter than one quiz's score, and
 * already tracked with no new plumbing needed.
 */
export function resolveDefaultDifficulty(accuracy) {
  if (typeof accuracy !== "number" || !Number.isFinite(accuracy)) return "medium";
  if (accuracy >= 0.9) return "expert";
  if (accuracy >= 0.8) return "hard";
  return "medium";
}

/** App's rule: "all" → everything, unset → up to 10, a number → at least 1. */
export function resolveQuestionCount(requested, available) {
  if (requested === "all") return available;
  if (requested == null) return Math.min(10, available);
  return Math.max(1, Number(requested) || 1);
}

/** Lecture whose title contains the first 20 chars of the quiz title, in this block. */
export function findLectureForQuiz(lectures, blockId, lectureTitle) {
  const needle = (lectureTitle || "").slice(0, 20).toLowerCase();
  if (!needle) return null;
  return (
    (lectures || []).find(
      (l) =>
        l?.blockId === blockId &&
        (l.lectureTitle || l.fileName || l.filename || "").toLowerCase().includes(needle)
    ) || null
  );
}

/**
 * Uploaded questions available as generation evidence. The MCQ engine separates
 * official style exemplars from Homework task-pattern evidence downstream.
 *
 * Firestore-backed since the banks stopped being mirrored to localStorage —
 * 51 files was 618KB of a ~5MB budget. Signed out, the store falls back to
 * whatever local copy is left.
 */
export function readExemplars(userId = null) {
  try {
    const banks = questionBanksStore.read(userId) || {};
    return readExemplarsFromRegistry(banks, {}, userId);
  } catch {
    return [];
  }
}

function readExemplarsFromRegistry(banks,meta,userId) {
  const registry=sourceUseStore.read(userId);
  if(!sourceUseStore.isHydrated(userId) || sourceUseStore.readError(userId)) return [];
  return selectExemplarsForBlock(banks,meta).map((question,index)=>{
    const filename=question.sourceFile || question.filename;
    const analysis=filename && questionBankAnalysisStore.isHydrated(userId,filename) && !questionBankAnalysisStore.readError(userId,filename)
      ? questionBankAnalysisStore.read(userId,filename) : null;
    const id=String(question.id ?? question.num ?? question.sourceQuestionNumber ?? index+1);
    const depth=(analysis?.items || []).find((item,itemIndex)=>String(item.id ?? item.num ?? itemIndex+1)===id);
    return {...question,
      ...(depth?.reasoningDepthStatus==="ai-reviewed" ? {
        sourceOrderLevel:depth.orderLevel,
        sourceReasoningSteps:depth.reasoningSteps,
        sourceReasoningBasis:depth.reasoningBasis,
        sourceDepthReviewStatus:"ai-reviewed",
      } : {}),
      evaluationReserved:isEvaluationReserved(question,registry),
      factualAuthority:isTrustedFactualSource(question,registry), _trackSourceUse:true};
  }).filter(question=>!question.evaluationReserved);
}

/**
 * Return lifetime-wide school examples so every block benefits from the
 * uploaded ExamSoft and IMCQ writing patterns. Lecture facts and objectives
 * still control the content of the generated question.
 */
export function selectExemplarsForBlock(banks = {}, _meta = {}, _blockId = null, sourceUse = null) {
  const eligible = (q) => q && q.stem && q.choices;
  const metaByFilename = new Map(
    Object.values(_meta || {})
      .filter((entry) => entry?.filename)
      .map((entry) => [entry.filename, entry])
  );
  const rows = Object.entries(banks || {}).flatMap(([filename, questions]) =>
    (Array.isArray(questions) ? questions : [])
      .filter(eligible)
      .map((question) => {
        question = cleanSchoolQuestion(question);
        const upload = metaByFilename.get(filename);
        // Older imported rows did not carry blockId on every question. Stamp it
        // from the upload metadata so clinical evidence can be scoped safely.
        return {
          ...question,
          sourceFile: question.sourceFile || filename,
          sourceKind: question.sourceKind || upload?.sourceKind || null,
          ...(upload?.blockId && !question.blockId ? { blockId: upload.blockId } : {}),
          // Where bank linking found it was taught (a CBSE-filed IMCQ that
          // taught NB 3 is an NB 3 example too).
          ...(upload?.mappingProgress?.scope?.homeBlockId ? { linkedBlockId: upload.mappingProgress.scope.homeBlockId } : {}),
          // Exams the learner marked it for (an IMCQ given during NB 3 that
          // tests NB 2 lectures still shapes NB 3 wording).
          ...(markedExamBlockIds(upload).length ? { examBlockIds: markedExamBlockIds(upload) } : {}),
        };
      })
  );
  return sourceUse ? allowedGenerationExamples(rows,sourceUse).map(question=>({...question,factualAuthority:isTrustedFactualSource(question,sourceUse),_trackSourceUse:true})) : rows;
}

/**
 * Prior questions used as clinical-emphasis evidence must belong to the active
 * block. The full exemplar set remains curriculum-wide for style calibration.
 */
export function selectClinicalExamplesForBlock(examples = [], blockId = null) {
  if (!blockId) return examples || [];
  return (examples || []).filter((question) => question?.blockId === blockId || question?.linkedBlockId === blockId || question?.examBlockIds?.includes(blockId));
}

/**
 * Spread a lecture quiz across its objectives before filling spare slots.
 * Atoms are evidence for an objective, not the quiz's organizing principle.
 */
export function selectAtomsByObjectiveCoverage(atoms = [], objectives = [], progress = {}, count = 10) {
  const limit = Math.max(0, Number(count) || 0);
  if (!limit) return [];
  const orderedIds = (objectives || []).map((o) => o?.id).filter(Boolean);
  if (!orderedIds.length) return selectAtomsForQuiz(atoms, progress, limit);

  const used = new Set();
  const groups = orderedIds.map((objectiveId) => ({
    objectiveId,
    atoms: selectAtomsForQuiz(
      atoms.filter((atom) => atom?.objectiveIds?.includes(objectiveId)),
      progress,
      atoms.length
    ),
  }));
  const selected = [];
  let advanced = true;
  while (selected.length < limit && advanced) {
    advanced = false;
    for (const group of groups) {
      const next = group.atoms.find((atom) => !used.has(atom));
      if (!next) continue;
      used.add(next);
      selected.push(next);
      advanced = true;
      if (selected.length >= limit) break;
    }
  }
  if (selected.length < limit) {
    const remainder = selectAtomsForQuiz(atoms.filter((atom) => !used.has(atom)), progress, limit - selected.length);
    selected.push(...remainder);
  }
  return selected;
}

/**
 * Curriculum-wide exemplars, including ExamSoft and IMCQ uploads from earlier
 * blocks. The active lecture still supplies the factual scope.
 */
export function readExemplarsForBlock(userId = null, _blockId = null) {
  try {
    const meta = questionBankMetaStore.read(userId) || {};
    const banks = questionBanksStore.read(userId) || {};
    return readExemplarsFromRegistry(banks, meta, userId);
  } catch {
    return readExemplars(userId);
  }
}

/** Analyzed upload signals for the active block, including homework. */
export function readClinicalAnalysesForBlock(userId = null, blockId = null) {
  try {
    const meta = questionBankMetaStore.read(userId) || {};
    const registry=sourceUseStore.read(userId);
    if(!sourceUseStore.isHydrated(userId) || sourceUseStore.readError(userId) || Object.values(registry.items || {}).some(item=>item.reserved)) return [];
    const entries = Object.values(meta).filter((entry) => !registry.sources?.[entry?.filename]?.reserved &&
      entry && entry.filename && (!blockId || listedForBlock(entry, blockId))
    );
    return entries
      .map((entry) => {
        const analysis = questionBankAnalysisStore.read(userId, entry.filename);
        return analysis
          ? { ...analysis, sourceKind: analysis.sourceKind || entry.sourceKind, blockId: entry.blockId, filename: entry.filename }
          : null;
      })
      .filter((analysis) => analysis && Array.isArray(analysis.items));
  } catch {
    return [];
  }
}

/**
 * Everything the generator needs, decided without touching the network.
 * Returns `{ error }` instead of a config when there is nothing to quiz.
 */
function connectionAwareObjectives(objectives,args,evidence){
 const lecture=args.lectures?.find(l=>l.id===(args.lectureIdHint||objectives.find(o=>o.linkedLecId)?.linkedLecId));
 const lectureId=lecture?.id||args.lectureIdHint;
 if(!lectureId)return objectives;
 const pages=args.sourcePages||relationshipPages(lecture||{},args.lectureText||'');
 return objectivesWithConnectionGaps(objectives,relationshipsStore.read(args.userId,lectureId),evidence,{blockId:args.blockId,lectureId,pages});
}

export function buildQuizConfig({
  objectives,
  lectureTitle,
  lectureIdHint = null,
  lectureText: suppliedLectureText = "",
  lectureQuestionContext = null,
  examDate = null,
  blockId,
  lectures = [],
  exemplars = [],
  atoms = [],
  avoidStems = [],
  difficulty = "medium",
  questionCount,
  studyMode = "balanced",
  reasoningPolicy = "school",
  userId = null,
  clinicalCorrelateLibrary = null,
  styleProfile = null,
  focusNotes = "",
  evidenceModel = null,
  objectiveAllocation = null,
  feedback = null,
  writerIntegrationPlans = [],
  sourcePages: suppliedSourcePages = null,
  templatePriority = null,
  schoolVariantTargets = [],
  allowBoardFacts = false,
}) {
  const learnerModel = evidenceModel || readLearnerEvidence(userId);
  const pool = sortWeakestFirst(withLadderTargets(withSchoolEmphasis(connectionAwareObjectives(objectivesWithConceptGaps(objectivesWithPracticeEvidence(objectives, learnerModel), atoms, learnerModel),{lectures,lectureIdHint,lectureText:suppliedLectureText,sourcePages:suppliedSourcePages,blockId,userId},learnerModel), exemplars), learnerModel, { now: Date.now(), examDate }, objective => ladderOrderProfile(objective).allowed));
  const count = resolveQuestionCount(questionCount, Math.max(pool.length, 1));

  // When no objectives, fall through to atom/text-based generation
  const selected = objectiveAllocation || buildAdaptiveObjectivePlan(pool, count);
  const lecture = (lectureIdHint && (lectures || []).find((item) => item?.id === lectureIdHint))
    || (pool.map((objective) => objective?.linkedLecId).find(Boolean)
      ? (lectures || []).find((item) => item?.id === pool.map((objective) => objective?.linkedLecId).find(Boolean))
      : findLectureForQuiz(lectures, blockId, lectureTitle));
  const lectureText = String(suppliedLectureText || (lecture ? getLecText(lecture) : ""));
  const recurringClinicalCorrelates = clinicalCorrelateLibrary || buildClinicalCorrelateLibrary({
    atoms,
    examples: selectClinicalExamplesForBlock(exemplars, blockId),
    analyses: readClinicalAnalysesForBlock(userId, blockId),
    lecture,
    lectureTitle,
    lectureText,
    blockId,
  });

  if (!selected.length && !atoms.length && !lectureText.trim()) {
    return { error: "No objectives, lecture facts, or lecture text are available to quiz." };
  }

  const sourcePages=suppliedSourcePages||relationshipPages(lecture || {},lectureText);
  const relationshipScope={blockId,lectureId:lecture?.id || lectureIdHint,objectives:selected,pages:sourcePages};
  const relationshipCatalog=relationshipScope.lectureId?relationshipsStore.read(userId,relationshipScope.lectureId):{};
  const connectionIds=new Set([...selected.flatMap(o=>o._connectionTargetIds||[]),...repairTransferPlan(selected,learnerModel).filter(row=>row.state!=="waiting").flatMap(row=>row.anchor.sourceRelationshipIds||[])]);
  const requiredRelationships=validSourceRelationships(relationshipCatalog,relationshipScope).filter(row=>row.kind!=="figure"&&connectionIds.has(row.id));
  const primaryRelationships=[...new Map([...requiredRelationships,...relationshipTargets(relationshipCatalog,learnerModel,relationshipScope,count)].map(row=>[row.id,row])).values()].slice(0,count);
  const relationshipPlan=integrationConnectionTargets(primaryRelationships,validSourceRelationships(relationshipCatalog,relationshipScope),selected,count);
  const currentStyleProfile = styleProfile || buildStyleProfile(allowedGenerationExamples(exemplars));
  const generationExemplars = selectClinicalExamplesForBlock(exemplars, blockId);

  return {
    config: {
      userId, blockId, lectureId:relationshipScope.lectureId, sourcePages, relationshipTargets:relationshipPlan, writerIntegrationPlans,
      subject: lectureTitle || "these objectives",
      objectives: selected,
      atoms,
      lectureText,
      lectureQuestionContext,
      examples: generationExemplars,
      styleProfile: currentStyleProfile,
      avoidStems,
      difficulty,
      templatePriority,
      schoolVariantTargets,
      count,
      studyMode,
      reasoningPolicy,
      feedback: feedback || feedbackFor(userId, lecture?.id || lectureIdHint, "v2"),
      clinicalCorrelateLibrary: recurringClinicalCorrelates,
      orderBlueprint: buildOrderBlueprint({ objectives: selected, count }),
      requireReasoningAudit: true,
      requireDiscriminationAudit: true,
      requireBlindKeyCheck: true,
      ...(allowBoardFacts ? { allowBoardFacts: true } : {}),
      focusNotes: [
        String(focusNotes || "").trim(),
        relationshipPrompt(relationshipPlan),
        objectivePartsPrompt(selected),
        learningFocus({objectives:selected,evidence:learnerModel,blockId,lectureId:lecture?.id || lectureIdHint,tutorProfile:getLearnerProfile(userId)}),
        selected.length
          ? `ADAPTIVE OBJECTIVE ALLOCATION — follow these item counts before broad coverage:\n${selected.map((objective) => `- [${objective.id || objective.code}] ${objective._adaptiveStatus}: ${objective._targetQuestionCount} question${objective._targetQuestionCount === 1 ? "" : "s"}; required ${objective._targetOrder || "second-order"}; ${objective._neededTaskTypes?.length ? `use a different task from ${objective._neededTaskTypes.join(", ")}` : "vary the final ask"}`).join("\n")}`
          : "",
      ].filter(Boolean).join("\n\n"),
    },
    lectureId: lecture?.id ?? selected.map((o) => o?.linkedLecId).find(Boolean) ?? null,
  };
}

/** The lecture-text floor `generateMcqs` enforces before it will generate. */
const MIN_LECTURE_TEXT = 150;

/** Objectives as quizzable facts — the fallback when no lecture text exists. */
export function objectivesAsAtoms(objectives) {
  return (objectives || [])
    .map((o) => ({
      type: "objective",
      term: o?.code || o?.id || "objective",
      content: o?.objective || o?.text || "",
      objectiveIds: o?.id ? [o.id] : [],
    }))
    .filter((a) => a.content);
}

function normalizedFallbackFact(atom, index) {
  const term = String(atom?.term || "").trim();
  const content = String(atom?.content || "").trim();
  if (!content) return null;
  return {
    term: term && term !== "objective" ? term : `Lecture concept ${index + 1}`,
    content,
    atomKey: term && term !== "objective" ? term.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() : null,
    objectiveIds: Array.isArray(atom?.objectiveIds) ? atom.objectiveIds.filter(Boolean).slice(0, 1) : [],
  };
}

/**
 * Credit-independent safety net assembled only from uploaded lecture facts/objectives.
 * These are honest foundational recognition items, not claimed as ExamSoft-style questions.
 */
export function buildGroundedRecallQuestions({ atoms = [], objectives = [], count = 10, avoidStems = [] } = {}) {
  const source = [...atoms, ...objectivesAsAtoms(objectives)].map(normalizedFallbackFact).filter(Boolean);
  const exactUnique = source.filter((fact, index) => source.findIndex((candidate) =>
    candidate.term.toLowerCase() === fact.term.toLowerCase() && candidate.content.toLowerCase() === fact.content.toLowerCase()
  ) === index);
  // Use a different concept before returning to another fact with the same term.
  // Dense lecture extraction can produce several supporting facts for one concept;
  // keeping them adjacent made a 10-item fallback feel like the same question repeated.
  const firstByConcept = [];
  const remainingByConcept = [];
  const seenConcepts = new Set();
  for (const fact of exactUnique) {
    const concept = fact.atomKey || fact.term.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seenConcepts.has(concept)) remainingByConcept.push(fact);
    else {
      seenConcepts.add(concept);
      firstByConcept.push(fact);
    }
  }
  const unique = [...firstByConcept, ...remainingByConcept];
  if (!unique.length) return [];

  const avoided = new Set((avoidStems || []).map((stem) => String(stem).trim().toLowerCase().replace(/\s+/g, " ")));
  const questions = [];
  const clueFor = (fact) => {
    const escaped = fact.term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const withoutAnswer = fact.content.replace(new RegExp(`^${escaped}\\s*(?::|[-–—]|\\bis\\b|\\bare\\b)?\\s*`, "i"), "").trim();
    return (withoutAnswer || fact.content).replace(/[.?!]+$/, "");
  };
  const variants = [
    { descriptionMode: true, stem: (fact) => `The following finding is observed: ${clueFor(fact)}. Which diagnosis or concept best explains it?` },
    { descriptionMode: false, stem: (fact) => `Which statement most accurately describes ${fact.term}?` },
    { descriptionMode: true, stem: (fact) => `Which concept is most directly associated with this finding: ${clueFor(fact)}?` },
    { descriptionMode: false, stem: (fact) => `Which relationship involving ${fact.term} is most accurate?` },
    { descriptionMode: false, stem: (fact) => `Which statement about ${fact.term} is correct?` },
  ];
  // Examine every fact/wording combination. The previous calculation could inspect only five
  // candidates when a lecture had many facts, so one avoided stem was enough to leave a 10-item
  // request stuck at 9/10 even though dozens of grounded combinations remained available.
  const maxPasses = unique.length * variants.length;
  for (let pass = 0; questions.length < count && pass < maxPasses; pass += 1) {
    const fact = unique[pass % unique.length];
    const variantIndex = Math.floor(pass / unique.length) % variants.length;
    const stem = variants[variantIndex].stem(fact);
    const key = stem.toLowerCase().replace(/\s+/g, " ");
    if (avoided.has(key)) continue;
    const descriptionMode = variants[variantIndex].descriptionMode;
    const distractors = unique
      .filter((candidate) => candidate !== fact)
      .map((candidate) => descriptionMode ? candidate.term : candidate.content)
      .filter((value, index, list) => value && list.indexOf(value) === index)
      .slice(0, 4);
    if (!distractors.length) distractors.push("No supported relationship is stated in the uploaded lecture.");
    const values = [descriptionMode ? fact.term : fact.content, ...distractors];
    const letters = ["A", "B", "C", "D", "E"];
    const rotation = pass % values.length;
    const rotated = [...values.slice(rotation), ...values.slice(0, rotation)];
    questions.push({
      stem,
      choices: Object.fromEntries(rotated.map((value, index) => [letters[index], value])),
      correct: letters[(values.length - rotation) % values.length],
      explanation: `${fact.term}: ${fact.content}`,
      whyWrong: {},
      topic: fact.term,
      atomKey: fact.atomKey,
      objectiveIds: fact.objectiveIds,
      taskType: "grounded-recall",
      difficulty: "foundational",
      generationMode: "grounded-fallback",
      qualityAudit: { version: 1, status: "source-grounded", checks: ["lecture-source-only"] },
    });
    avoided.add(key);
  }
  return questions.slice(0, count);
}

/**
 * Build the config, then generate. `deps.callAIJSON` is the AI transport, so a
 * test drives the whole path without a network call.
 *
 * Objectives are the quiz contract. Linked atoms rotate supporting concepts within objective quotas, never
 * replacing those quotas or forcing one recall question per definition. This
 * keeps objective comparison/prediction tasks visible even when extraction produced many atoms.
 */
function sourceScopedQuizArgs(args) {
  const lecture = (args.lectures || []).find(row => row.id === args.lectureIdHint)
    || (args.lectureIdHint ? { id: args.lectureIdHint, blockId: args.blockId, lectureTitle: args.lectureTitle } : null);
  if (!lecture || !args.lectureText) return args;
  const source = lectureSourceObjectives(args.lectureText, lecture, args.blockId);
  if (!source.length) return args;
  const matchesSource = row => source.some(item=>sourceObjectiveMatch(row,item));
  if (args.objectives?.length && args.objectives.every(matchesSource)) return args;
  const repaired = repairSourceObjectiveLinks(args.objectives || [], lecture, source);
  return { ...args, objectives: repaired.filter(row => row.linkedLecId === lecture.id && matchesSource(row)),
    objectiveAllocation: args.objectiveAllocation?.every(matchesSource) ? args.objectiveAllocation : null };
}

export async function startObjectiveQuiz(args, deps = {}) {
  args = sourceScopedQuizArgs(args);
  const atoms = Array.isArray(args.atoms) ? args.atoms : [];
  const built = buildQuizConfig(args);
  // Only error out if no objectives AND no atoms AND no lecture text hint
  if (built.error && !atoms.length) return { error: built.error, questions: [] };

  const { config, lectureId } = built;
  if (config && !config.lectureQuestionContext) config.lectureQuestionContext = prepareLectureQuestionContext(config);

  const hasText = String(config?.lectureText || "").trim().length >= MIN_LECTURE_TEXT;
  const hasObjectives = (config?.objectives || []).length > 0;

  // The objective-first generator receives all available atoms as evidence, but chooses
  // question targets from the objective list rather than iterating atom-by-atom.
  if (hasText || atoms.length || hasObjectives) {
    // Keep each request small and fast: atoms are retrieval evidence, not one-question-per-atom
    // targets. Preparation rotates this bounded evidence window across batches.
    const selectedIds = new Set(config.objectives.map(objective => objective.id || objective.code));
    const coverageEvidence = args.evidenceModel || readLearnerEvidence(args.userId);
    const linkedTargets = linkedConceptPlan(atoms, config.objectives, {...coverageEvidence, plannedConceptEvents:
      (args.conceptCoverageQuestions || []).map(question=>({sourceConceptKeys:question.sourceConceptKeys || [],at:Date.now()}))
    }, config.count);
    const targetKeys = new Set(linkedTargets.map(atom => atom.coverageKey));
    const relevantAtoms = [...linkedTargets, ...atoms.filter(atom => !targetKeys.has(normAtomKey(atom.term)) && atom.objectiveIds?.some(id => selectedIds.has(id))), ...atoms.filter(atom => !atom.objectiveIds?.some(id => selectedIds.has(id)))];
    const evidenceAtoms = atoms.length
      ? relevantAtoms.slice(0, selectedIds.size ? Math.max(12, config.count * 4) : Math.max(1, config.count))
      : [];
    const result = await generateMcqs({ ...config, focusedLectureDraft: Boolean(args.focusedLectureDraft && hasText), atoms: evidenceAtoms, linkedConceptTargets: linkedTargets, focusNotes: [config.focusNotes, linkedConceptInstruction(linkedTargets)].filter(Boolean).join("\n\n"), generationVersion: args.generationVersion }, deps);
    result.questions = (result.questions || []).map(question => bindReviewedRelationships(attributeLinkedConcept(question, linkedTargets),config));
    result.questions=result.questions.filter(question=>{
      const objective=config.objectives.find(o=>question.objectiveIds?.includes(o.id));
      if(!objective?._connectionTargetIds?.length||objective._connectionTargetIds.some(id=>question.sourceRelationshipIds?.includes(id)&&question.qualityAudit?.relationshipIds?.includes(id)))return true;
      result.rejections=[...(result.rejections||[]),{objectiveIds:question.objectiveIds,issues:['connection_target_unverified'],rationale:'The independent review did not confirm that the question tests the requested connection.'}];return false;
    });
    const bundles=result.questions.flatMap(question=>question.relationshipEvidence?.bundles || []);
    if(bundles.length && config.lectureId) {
      try { await relationshipsStore.save(args.userId,config.lectureId,bundles); }
      catch(error){return {questions:[],error:`Source relationship records could not be saved: ${error.message}`,lectureId};}
    }
    return { ...result, lectureId };
  }

  // Objective documents are valid source material on their own. Route them through the
  // fact-targeted generator; generateMcqs enforces a lecture-text floor and used to reject this
  // supposedly-supported path before the model was ever called.
  if (!hasObjectives) return { error: "No quiz source material is available.", questions: [], lectureId };
  return {
    ...(await generateFromAtoms(
      {
        userId:args.userId,blockId:args.blockId,lectureId,
        atoms: objectivesAsAtoms(config?.objectives || []),
        objectives: config.objectives,
        difficulty: config?.difficulty,
        examples: config?.examples,
        styleProfile: config?.styleProfile,
        avoidStems: config?.avoidStems,
        subject: config?.subject,
        generationVersion: args.generationVersion,
        clinicalCorrelateLibrary: config.clinicalCorrelateLibrary,
        orderBlueprint: config.orderBlueprint,
        focusNotes: config.focusNotes,
        feedback: config.feedback,
      },
      deps
    )),
    lectureId,
  };
}

// Review issues that mean the requested depth or connection was not reachable
// for this objective from the supplied source (not that the item was unsafe).
const UNREACHABLE_TARGET_ISSUES = new Set(["order_level_mismatch", "insufficient_reasoning_depth", "unverified_integration_depth", "connection_target_unverified", "allocation_or_reasoning_depth"]);
export function countUnreachableTargetRejections(counts, rejections = []) {
  // Alternate drafts and their repair share a round. One response cannot
  // exhaust both attempts and silently change the very next writing target.
  const affected = new Set();
  for (const rejection of rejections) {
    if (!(rejection?.issues || []).some(issue => UNREACHABLE_TARGET_ISSUES.has(issue))) continue;
    for (const id of rejection.objectiveIds || []) affected.add(String(id));
  }
  for (const id of affected) counts.set(id, (counts.get(id) || 0) + 1);
  return counts;
}
/**
 * The mastery ladder asks for third-order items (or a specific source connection)
 * once application is secure, but some lectures only support one-relationship
 * items for an objective. The reviewer then correctly rejects every draft and
 * the quiz stalls short of the requested count. After repeated depth/connection
 * rejections in one run, ask for a reviewed second-order application item for
 * that objective instead. Questions keep their verified orderLevel, so a relaxed
 * slot never counts as integration practice.
 */
export function relaxUnreachableTargets(plan = [], counts = new Map(), threshold = 2) {
  const relaxed = [];
  const next = plan.map(objective => {
    const id = String(objective.id || objective.code);
    if (objective._strictTransfer || (counts.get(id) || 0) < threshold || objective._depthRelaxed) return objective;
    if (objective._targetOrder !== "third-order" && !objective._connectionTargetIds?.length) return objective;
    relaxed.push(id);
    const { _connectionTargetIds: _ignored, ...rest } = objective;
    return { ...rest, _targetOrder: "second-order", _transferOrder: objective._transferOrder === "third-order" ? "second-order" : objective._transferOrder, _depthRelaxed: true };
  });
  return { plan: relaxed.length ? next : plan, relaxed };
}

export function remainingObjectiveAllocation(plan = [], answered = [], limit = 5) {
  const used = new Map();
  for (const question of answered) {
    const id = question.objectiveIds?.[0];
    if (id) used.set(id, (used.get(id) || 0) + 1);
  }
  const allocations = new Map();
  for (let pass = 0; pass < limit; pass += 1) {
    for (const objective of plan) {
      if ([...allocations.values()].reduce((sum, n) => sum + n, 0) >= limit) break;
      const id = objective.id || objective.code;
      const assigned = allocations.get(id) || 0;
      if ((used.get(id) || 0) + assigned < objective._targetQuestionCount) allocations.set(id, assigned + 1);
    }
  }
  // Parts already written in this quiz are not targeted again while others are open.
  const usedParts = new Set(answered.flatMap(question => partIdsOf(question)));
  return plan.filter(objective => allocations.has(objective.id || objective.code))
    .map(objective => {
      const n = allocations.get(objective.id || objective.code);
      return { ...objective, _targetQuestionCount: n, ...(objective._parts?.length ? { _targetPartIds: partTargetsFor(objective, n, usedParts) } : {}) };
    });
}

/**
 * Prepare the complete question set the learner requested. Quality review is allowed to reject
 * weak items, but that must never silently turn a 10-question quiz into a one-question quiz.
 * Refill only the missing slots and carry accepted stems forward so retries stay fresh.
 */
const REJECTION_NOTE_LIMIT = 40;
// The reviewer's one-line reason for a rejection, for diagnostics. Choice
// letters are masked so a logged note never names the answer key.
export function rejectionNote(rejection) {
  const rationale = String(rejection?.rationale || "").replace(/\s+/g, " ").trim()
    .replace(/\b(choices?|options?|answers?|keys?|keyed|letters?)\s*\(?[A-H]\)?(?![a-z])/gi, "$1 [x]")
    .replace(/\(([A-H])\)/g, "([x])")
    .slice(0, 240);
  const issues = (rejection?.issues || []).map(String).slice(0, 4);
  return rationale || issues.length ? { issues, rationale } : null;
}

export async function prepareObjectiveQuiz(args, deps = {}, onProgress = () => {}) {
  args = sourceScopedQuizArgs(args);
  const contextConfig = buildQuizConfig(args)?.config;
  if (contextConfig) args = { ...args, lectureQuestionContext: prepareLectureQuestionContext(contextConfig) };

  // Draft, review and repair share one wall-clock budget. Independent per-call
  // five-minute timeouts otherwise multiply into a very long preparation run.
  const startedAt = Date.now();
  const diagnostics = { version: 1, requested: Number(args.questionCount) || 0, accepted: 0, calls: [], rejections: {}, rejectionNotes: [], source: { objectives: args.objectives?.length || 0, schoolExamples: args.exemplars?.length || 0 } };
  const diagnosticSnapshot = () => ({ ...diagnostics, elapsedMs: Date.now() - startedAt, calls: diagnostics.calls.map(call => ({ ...call })), rejections: { ...diagnostics.rejections }, rejectionNotes: diagnostics.rejectionNotes.map(note => ({ ...note })) });
  const reportProgress = progress => onProgress({ ...progress, diagnostics: diagnosticSnapshot() });
  const reject = issue => { diagnostics.rejections[issue] = (diagnostics.rejections[issue] || 0) + 1; };
  let writerShortfall = "";
  const preparationDeadline = startedAt + Math.max(1, Number(deps.maxPreparationMs) || 240000);
  const preparationTimeout = "Question preparation timed out after its time budget. Reviewed questions are saved; retry only the missing slots or start with the ready questions.";
  const boundCall = (call, stage) => typeof call === "function" ? (...params) => {
    const remaining = preparationDeadline - Date.now();
    if (remaining <= 0) return Promise.reject(new Error(preparationTimeout));
    const options = params[6] || {};
    params[6] = { ...options, timeoutMs: Math.min(Number(options.timeoutMs) || remaining, remaining) };
    const event = { stage, status: "running", startedMs: Date.now() - startedAt, provider: "unreported" };
    diagnostics.calls.push(event);
    reportProgress({ requested: diagnostics.requested, ready: diagnostics.accepted, phase: stage === "draft" ? "generating" : "reviewing" });
    return withDeadline(signal => {
      params[6] = { ...params[6], signal, onProviderEvent: ({ provider, model }) => {
        event.provider = provider;
        if (model) event.model = model;
        reportProgress({ requested: diagnostics.requested, ready: diagnostics.accepted, phase: stage === "draft" ? "generating" : "reviewing" });
      } };
      return call(...params);
    }, params[6].timeoutMs, options.signal || deps.signal, "Question preparation").then(result => {
      event.status = "complete"; return result;
    }, error => {
      event.status = /abort|stop/i.test(String(error?.message)) ? "cancelled" : /timeout|timed out|deadline/i.test(String(error?.message)) ? "timeout" : "failed";
      throw error;
    }).finally(() => {
      event.durationMs = Date.now() - startedAt - event.startedMs;
      reportProgress({ requested: diagnostics.requested, ready: diagnostics.accepted, phase: "reviewing" });
    });
  } : call;
  const boundedDeps = {
    ...deps,
    // Give rejected candidates their exact review feedback before replacing them.
    // A wholly rejected batch can still contain repairable clinical distinctions.
    skipRepair: deps.skipRepair ?? false,
    repairPartialOnly: deps.repairPartialOnly ?? false,
    callAIJSON: boundCall(deps.callAIJSON, "draft"),
    reviewAIJSON: boundCall(deps.reviewAIJSON, "review"),
    repairAIJSON: boundCall(deps.repairAIJSON, "repair"),
  };
  // Objective parts: the lecture elements each objective covers. Built once per
  // lecture (opt-in through deps), then every quiz targets untested parts first.
  let partsInventory = null;
  if (typeof deps.ensureObjectiveParts === "function" && contextConfig?.lectureId && (args.objectives || []).length) {
    partsInventory = await deps.ensureObjectiveParts({ userId: args.userId, lectureId: contextConfig.lectureId, objectives: args.objectives, pages: contextConfig.sourcePages || [], history: args.avoidQuestions || [] }, { callAIJSON: deps.callAIJSON, signal: deps.signal, timeoutMs: Math.min(120000, Math.max(30000, (Number(deps.maxPreparationMs) || 240000) / 4)) });
    const journal = (args.evidenceModel || readLearnerEvidence(args.userId))?.learningJournal || [];
    args = { ...args, objectives: withPartTargets(args.objectives, partsInventory, journal) };
  }
  const requested = resolveQuestionCount(args.questionCount, Math.max((args.objectives || []).length, 1));
  const plannedEvidence = args.evidenceModel || readLearnerEvidence(args.userId);
  const plannedObjectives = withSchoolEmphasis(connectionAwareObjectives(objectivesWithConceptGaps(objectivesWithPracticeEvidence(args.objectives || [], plannedEvidence), args.atoms || [], plannedEvidence),args,plannedEvidence), args.exemplars || []);
  let allocationPlan = buildAdaptiveObjectivePlan(plannedObjectives, args.plannedCount || requested);
  if ((args.schoolVariantTargets || []).length) {
    const resolved = resolveVariantTargets(args.schoolVariantTargets, plannedObjectives);
    args = { ...args, schoolVariantTargets: resolved };
    allocationPlan = withVariantObjectives(allocationPlan, plannedObjectives, resolved, args.plannedCount || requested);
  }
  // Kept for the source-gap report: what this run set out to cover.
  const initialPlan = allocationPlan;
  let providerStopped = false;
  // Start planning once. Only dependent integration batches wait for it.
  const integration = o => o._targetOrder === "third-order";
  const planning = contextConfig && !deps.isLocalPreparation?.() && allocationPlan.some(integration) && typeof boundedDeps.callAIJSON === "function"
    ? planThirdOrderQuestions({ ...contextConfig, objectives: allocationPlan, avoidQuestions: args.avoidQuestions }, boundedDeps.callAIJSON, { signal: deps.signal })
      .then(writerIntegrationPlans => ({
        writerIntegrationPlans,
        lectureQuestionContext: prepareLectureQuestionContext({ ...contextConfig, writerIntegrationPlans }),
      }), error => ({ error: preparationErrorMessage(error) }))
    : null;

  const unsupportedObjectiveIds = new Set();
  const enforceAllocation = allocationPlan.length > 0 && args.generationVersion === "v2";
  // Cross-lecture items (after the lecture's first pass): a share of slots is
  // written with an earlier lecture's text and must quote both lectures.
  const crossPartner = args.crossLecturePartner?.text && args.crossLecturePartner?.id ? args.crossLecturePartner : null;
  // A lecture quiz that held back slots for cross-lecture items asks for exactly that many.
  const crossNeeded = !crossPartner ? 0 : Number(args.crossLectureNeeded) > 0
    ? Math.min(Number(args.crossLectureNeeded), requested)
    : crossLectureCount(requested, Number(args.crossLectureShare) || 0.2);
  let crossObtained = 0, crossReserved = 0, crossAttempts = 0;
  const accepted = [];
  const seen = new Set();
  const normalizeStem = (stem) => String(stem || "").trim().toLowerCase().replace(/\s+/g, " ");
  const avoidedStemKeys = new Set((args.avoidStems || []).map(normalizeStem).filter(Boolean));
  const avoidedQuestions = Array.isArray(args.avoidQuestions) ? args.avoidQuestions.filter(Boolean) : [];
  // Bound generation retries. V2 reports a shortfall instead of substituting foundational recall.
  // Preparation actually requests PREPARE_BATCH_SIZE items at a time. Using the
  // larger engine cap here gave a 15-item quiz only three total attempts: just
  // enough to draft 15 candidates, with no refill capacity after review.
  // Budget for roughly one-third acceptance, plus two recovery rounds. Stop as soon
  // as the requested set is complete; this is a ceiling, not mandatory work.
  const batchSize = Math.min(5, Math.max(1, Math.floor(Number(deps.prepareBatchSize) || PREPARE_BATCH_SIZE)));
  const plannedBatches = Math.max(1, Math.ceil(requested / batchSize));
  const attempts = Math.max(1, Number(deps.maxPrepareAttempts) || (plannedBatches * 3 + 2));
  let lastError = "";
  let consecutiveEmptyRounds = 0;
  const rejectionFeedback = [];
  const unreachableTargetCounts = new Map();
  const relaxedObjectiveIds = new Set();
  const challenge = args.reasoningPolicy === "challenge";
  const isProviderFailure = (message = "") => {
    // A malformed model response is retryable; the word "bridge" in a JSON
    // parser error must not discard the remaining preparation budget.
    if (/invalid json|not valid or repairable json|malformed.*json/i.test(String(message))) return false;
    if (/claimed approvals.*unverifiable|claimed approvals could not be grounded/i.test(String(message))) return false;
    // A reply that skipped an item (or came back empty) is a model response
    // problem; the next round retries it. Only an unreachable provider stops.
    if (/no review returned for question/i.test(String(message))) return false;
    return /provider\s+(?:unavailable|failure|error)|bridge|quota|rate limit|timed out|timeout|network|unavailable|not enough lecture|no quiz source|no quiz source material/i.test(String(message));
  };

  reportProgress({ requested, ready: 0, attempt: 0, phase: "generating" });
  const concurrency = Math.min(3, Math.max(1, Math.floor(Number(deps.prepareConcurrency) || 1)));
  let stopPreparation = false;
  let terminalFailureReason = "";
  let nextAttempt = 1;
  const pendingJobs = new Map();
  // Near-complete batches get three bounded final-slot attempts, but never
  // override an explicit caller ceiling, a provider failure or the shared clock.
  // Production preparation (continueAfterEmptyRounds) keeps refilling while
  // rounds still yield reviewed questions: strict review often accepts ~1 item
  // per round, so the fixed ceiling used to stop a 10-question quiz at 7-8 with
  // most of the time budget unused. Cost stays bounded by the shared deadline,
  // the empty-round stop and this cap of two extra rounds per requested slot.
  const attemptLimit = () => attempts + (!deps.maxPrepareAttempts && deps.continueAfterEmptyRounds ? Math.max(3, requested * 2) : 0);
  while ((nextAttempt <= attemptLimit() || pendingJobs.size) && accepted.length < requested) {
    if (deps.signal?.aborted || Date.now() >= preparationDeadline) {
      lastError = deps.signal?.aborted ? "Question preparation stopped. Reviewed questions are saved." : preparationTimeout;
      break;
    }
    const reserved = [...pendingJobs.values()].flatMap(job => job.reserved);
    while (!stopPreparation && pendingJobs.size < Math.min(concurrency, deps.preparationPolicy?.().prepareConcurrency || concurrency) && nextAttempt <= attemptLimit()) {
      const attempt = nextAttempt;
      const reservationStart = reserved.length;
      const remaining = requested - accepted.length - reserved.length;
      if (remaining <= 0) break;
      const activePolicy = deps.preparationPolicy?.() || deps;
      const activeBatchSize = Math.min(batchSize, Number(activePolicy.prepareBatchSize) || batchSize);
      const focusedRefill = deps.focusedRefill === true && enforceAllocation
        && accepted.length + (args.initialQuestions || []).length > 0
        && remaining === 1;
      const starter = attempt === 1 && !(args.initialQuestions || []).length && Number(activePolicy.starterBatchSize) > 0;
      // Local writers regularly repeated the first objective across mixed batches.
      const singleLocal = deps.isLocalPreparation?.() && enforceAllocation &&
        allocationPlan.length > 1 && attemptLimit() - attempt + 1 >= remaining;
      const draftSize = focusedRefill || singleLocal ? 1 : starter ? Math.min(activeBatchSize, Math.floor(Number(activePolicy.starterBatchSize))) : activeBatchSize;
      const crossTurn = Boolean(crossPartner) && !focusedRefill && crossObtained + crossReserved < crossNeeded && crossAttempts < 2;
      const turnSize = crossTurn ? Math.max(1, Math.min(draftSize, crossNeeded - crossObtained - crossReserved)) : draftSize;
      const allocationOffset = ((attempt - 1) * batchSize) % Math.max(1, allocationPlan.length);
      const rotatedPlan = [...allocationPlan.slice(allocationOffset), ...allocationPlan.slice(0, allocationOffset)];
      // Separate mixed-depth work when another worker can pick up the
      // remaining slots. Single-flight providers keep their original batching.
      const parallelDepths = planning && enforceAllocation && !crossPartner && !focusedRefill &&
        Math.min(concurrency, activePolicy.prepareConcurrency || concurrency) > 1 && attempt < attemptLimit();
      const application = parallelDepths ? remainingObjectiveAllocation(rotatedPlan.filter(o => !integration(o)),
        [...(args.initialQuestions || []), ...accepted, ...reserved], Math.min(remaining, turnSize)) : [];
      const batchAllocation = application.length ? application : remainingObjectiveAllocation(rotatedPlan, [...(args.initialQuestions || []), ...accepted, ...reserved], Math.min(remaining, turnSize));
      const batchCount = enforceAllocation
        ? batchAllocation.reduce((sum, objective) => sum + objective._targetQuestionCount, 0)
        : Math.min(remaining, turnSize, ATOM_QUIZ_CAP);
      if (!batchCount) break;
      if (crossTurn) { crossAttempts += 1; crossReserved += batchCount; }
      // A capable batched reviewer can compare a few alternatives for the last
      // slots in one startup. Reserve only real slots, never the spare drafts.
      const spareCandidates = focusedRefill || requested - accepted.length > batchSize ? 0 : Math.min(2, Math.max(0, Math.floor(Number(deps.prepareSpareCandidates) || 0)));
      // Compare two different routes in one pass for a difficult integration slot.
      // Reserve only the real slot. The same independent checks apply to both.
      const compareRoutes = deps.integrationAlternative && !crossTurn && !deps.isLocalPreparation?.()
        && enforceAllocation && batchCount === 1 && integration(batchAllocation[0])
        && !batchAllocation[0]._targetPartIds?.length && !args.schoolVariantTargets?.length
        && !batchAllocation[0]._strictTransfer && Number(deps.reviewBatchSize) >= 2;
      const candidateCount = compareRoutes ? 2 : Number(deps.reviewBatchSize) > 1 && attempt > 1
        ? Math.min(ATOM_QUIZ_CAP, batchCount + spareCandidates) : batchCount;
      const candidateAllocation = batchAllocation.map(objective => ({ ...objective }));
      for (let extra = batchCount; enforceAllocation && extra < candidateCount; extra += 1) {
        candidateAllocation[(extra - batchCount) % candidateAllocation.length]._targetQuestionCount += 1;
      }
      // Reservations can temporarily cover every missing slot. Waiting for an
      // in-flight review must not spend a retry that never called a provider.
      nextAttempt += 1;
      if (enforceAllocation) {
        for (const objective of batchAllocation) {
          for (let n = 0; n < objective._targetQuestionCount; n += 1) reserved.push({ objectiveIds: [objective.id || objective.code], objectivePartId: objective._targetPartIds?.[n] || null });
        }
      } else {
        reserved.push(...Array.from({ length: batchCount }, () => ({})));
      }
      const currentScaffolds = objectiveReasoningScaffolds(batchAllocation, [...avoidedQuestions, ...accepted], args.lectureText || "", args.atoms || []);
      const rotate = (items = []) => {
        if (!items.length) return items;
        const offset = ((attempt - 1) * batchSize) % items.length;
        return [...items.slice(offset), ...items.slice(0, offset)];
      };
      reportProgress({ requested, ready: accepted.length, attempt, phase: attempt <= concurrency ? "generating" : "refilling" });
      const targetIds = new Set(candidateAllocation.map(objective => String(objective.id || objective.code)));
      const advancedRefill = challenge || (args.objectives || []).some(o =>
        targetIds.has(String(o.id || o.code)) && ["second-order", "third-order"].includes(o._targetOrder || o._transferOrder));
      const sourceAtoms = focusedRefill ? (args.atoms || []).filter(atom => {
        const ids = atom.objectiveIds || [];
        return !ids.length || ids.some(id => targetIds.has(String(id)));
      }) : args.atoms || [];
      const candidateInstruction = candidateCount > batchCount
        ? `Generate ${candidateCount} distinct candidate routes for ${batchCount} missing slots. Use different source-supported perturbations or discriminating observations, not paraphrases of the same problem. Only independently approved questions can fill the slots.`
        : "";
      const draftArgs = {
        ...args,
        focusedLectureDraft: Boolean(args.lectureIdHint && !crossTurn),
        conceptCoverageQuestions: [...(args.initialQuestions || []), ...accepted],
        atoms: rotate(sourceAtoms),
        objectives: enforceAllocation ? candidateAllocation : rotate((args.objectives || []).filter(o => !unsupportedObjectiveIds.has(String(o.id || o.code)))),
        objectiveAllocation: enforceAllocation ? candidateAllocation : null,
        questionCount: candidateCount,
        focusNotes: [args.focusNotes || "", focusedRefill ? (advancedRefill ? "FOCUSED FINAL-SLOT REFILL: Write one independently verifiable item for the allocated objective. Use only supplied source relationships. Build one unambiguous key and same-category distractors that require the intended inference. Address the prior rejection feedback without adding unsupported facts or weakening the requested order." : "FOCUSED FINAL-SLOT REFILL: Write one independently verifiable, school-calibrated item for the allocated objective. Use the supplied lecture evidence and school examples. A clear school-level recognition item or one supported clinical application is acceptable under the school policy; prefer application when supported, but do not invent a new experiment or obscure extra step merely to fill this slot. Keep a distinct tested fact or relationship, one unambiguous key and same-category distractors. Address rejection feedback; all factual, source and answer-key checks still apply.") : "", currentScaffolds.length ? `VERIFIED OBJECTIVE RELATIONSHIPS: ${JSON.stringify(currentScaffolds.filter(plan => batchAllocation.some(objective => String(objective.id || objective.code) === plan.objectiveId)))}. ${challenge ? "Build a fresh causal intervention and endpoint from these relationships" : "Use these relationships for a clear, distinct school-style question; do not force a new causal experiment when the lecture supports a simpler focused ask"}; never reuse an old scenario or assume that a previous approval validates this new question. All new questions require independent review.` : "", ...rejectionFeedback.filter(feedback => !enforceAllocation || !feedback.objectiveIds.length || batchAllocation.some(objective => feedback.objectiveIds.includes(objective.id || objective.code))).slice(-6).map(feedback => feedback.text),
          candidateInstruction,
          "Do not mirror a previous case by switching sides. Vary the necessary inference and keyed outcome. Use distinct short source sentences for the two rules of each integration.",
          ["Prefer predicting a deficit from a mechanism", "Prefer localizing a hidden cause from discriminating findings", "Prefer predicting the effect of a changed input or intervention"][(attempt - 1) % 3] + " only if supported by this objective and lecture. Vary tasks within the batch.",
          repeatedSuccessfulAnswerGuidance(avoidedQuestions),
          objectiveFacetHistoryGuidance(avoidedQuestions, batchAllocation),
          `CURRENT QUIZ ANSWER CONCEPTS (maximum ${Math.max(2, Math.ceil((args.plannedCount || requested)*.2))} per concept): ${JSON.stringify([...(args.initialQuestions || []), ...accepted].map(questionAnswerKey).filter(Boolean))}. Choose different source-supported keyed concepts for the missing slots.`,
          "ANSWER VARIETY: Do not repeatedly ask for the same correct structure or answer concept. Change the tested relationship and endpoint across the allocated objectives. Changing age, sex or wording is not a new task. When supported integration is required, use connected lecture relationships rather than another recognition vignette.",
          ...avoidedQuestions.filter(q => q.questionPlan && q.objectiveIds?.some(id => batchAllocation.some(objective => id === (objective.id || objective.code)))).slice(-6).map(q => `Previously presented route (use a different source-supported intervention or endpoint, not a demographic paraphrase): ${JSON.stringify({ objectiveIds: q.objectiveIds, perturbation: q.questionPlan.perturbation, endpoint: q.questionPlan.endpoint })}`),
          ...accepted.slice(-10).filter(q => q.questionPlan).map(q => `Already accepted task (do not reuse its perturbation-to-endpoint route): ${JSON.stringify({ objectiveIds: q.objectiveIds, perturbation: q.questionPlan.perturbation, endpoint: q.questionPlan.endpoint })}`),
        ].filter(Boolean).join("\n"),
        avoidStems: [...(args.avoidStems || []), ...accepted.map(question => question.stem)],
      };
      if (crossTurn) {
        draftArgs.lectureText = combinedLectureText(args.lectureText || "", crossPartner);
        draftArgs.lectureQuestionContext = null;
        draftArgs.focusNotes = [draftArgs.focusNotes, crossLectureFocusNotes(args.lectureTitle || "this lecture", crossPartner.title, crossPartner.objectives || [])].filter(Boolean).join("\n");
      }
      const draftDeps = { ...boundedDeps, ...activePolicy, callAIJSON: boundedDeps.callAIJSON, reviewAIJSON: boundedDeps.reviewAIJSON, repairAIJSON: boundedDeps.repairAIJSON, ...(focusedRefill ? { skipRepair: false, repairPartialOnly: false } : {}) };
      const draft = async () => {
        if (planning && (!enforceAllocation || candidateAllocation.some(integration))) {
          const planned = await planning;
          if (planned.error && (deps.signal?.aborted || isProviderFailure(planned.error))) return { questions: [], error: planned.error };
          draftArgs.writerIntegrationPlans = planned.writerIntegrationPlans;
          if (!crossTurn) draftArgs.lectureQuestionContext = planned.lectureQuestionContext;
        }
        return startObjectiveQuiz(draftArgs, draftDeps);
      };
      const promise = draft().then(async result => {
        // Some writers return an empty list rather than a smaller usable batch when
        // asked for spare candidates. Retry once at the exact reserved-slot count;
        // this changes no source, objective, review, or quality requirement.
        if (candidateCount > batchCount && /empty question list/i.test(String(result?.error || ""))) {
          const exactArgs = {
            ...draftArgs,
            objectives: enforceAllocation ? batchAllocation : draftArgs.objectives,
            objectiveAllocation: enforceAllocation ? batchAllocation : null,
            questionCount: batchCount,
            focusNotes: draftArgs.focusNotes.replace(candidateInstruction, "").trim(),
          };
          return { attempt, result: await startObjectiveQuiz(exactArgs, draftDeps) };
        }
        return { attempt, result };
      }, error => ({ attempt, result: { questions: [], error: error?.message || String(error) } }));
      pendingJobs.set(attempt, { promise, reserved: reserved.slice(reservationStart), crossTurn, crossCount: crossTurn ? batchCount : 0 });
    }
    if (!pendingJobs.size) break;
    // Independent drafts and reviews overlap, but allocation, duplicate checks, and
    // persistence merge sequentially so concurrent batches cannot double-credit a slot.
    // Merge the first completed batch immediately; its freed slot can draft the next
    // batch while the other reviewer is still working. Preserve allocation reservations.
    const { attempt, result } = await Promise.race([...pendingJobs.values()].map(job => job.promise));
    const finishedJob = pendingJobs.get(attempt);
    pendingJobs.delete(attempt);
    if (finishedJob?.crossTurn) crossReserved = Math.max(0, crossReserved - finishedJob.crossCount);
    {
      if(result.failureKind === "source_tracking" || result.failureKind === "review_unavailable") {
        stopPreparation=true;
        terminalFailureReason ||= preparationErrorMessage(result.error);
        reject(result.failureKind === "source_tracking" ? "source_tracking_failure" : "review_service_unavailable");
      }
      lastError = result.error ? preparationErrorMessage(result.error) : lastError;
      if (result.error && !result.questions?.length && !result.rejections?.length) {
        reject(/json|response|usable|question list/i.test(lastError) ? "draft_response_unusable" : "generation_or_review_failure");
      }
      for (const rejection of result.rejections || []) {
        for (const issue of rejection.issues || []) reject(issue);
        const note = rejectionNote(rejection);
        if (note && diagnostics.rejectionNotes.length < REJECTION_NOTE_LIMIT) diagnostics.rejectionNotes.push(note);
        // Keep the writer's own words: "evidence does not state X" names the
        // real cause (LEC 74's dropped slide) where review counts cannot.
        if (rejection.issues?.includes("writer_reported_shortfall") && rejection.rationale) writerShortfall = String(rejection.rationale).replace(/\s+/g, " ").trim().slice(0, 300);
        rejectionFeedback.push({ objectiveIds: rejection.objectiveIds || [], text: `Previous candidate rejected: ${String(rejection.rationale || "").slice(0, 600)}; issues: ${(rejection.issues || []).join(", ")}. Address this in a NEW ${challenge ? "causal problem" : "source-grounded school-style question"}; do not repeat the rejected route.` });
      }
      const roundRejections = [...(result.rejections || [])];
      if (result.failureKind === "source_shortfall") {
        const reportedIds = (result.rejections || [])
          .filter(rejection => rejection.issues?.includes("writer_reported_shortfall"))
          .flatMap(rejection => rejection.objectiveIds || [])
          .map(String);
        for (const id of reportedIds) unsupportedObjectiveIds.add(id);
        if (reportedIds.length) {
          allocationPlan = buildAdaptiveObjectivePlan(
            plannedObjectives.filter(objective => !unsupportedObjectiveIds.has(String(objective.id || objective.code))),
            args.plannedCount || requested
          );
          if (!allocationPlan.length) {
            lastError = result.error || "The supplied lecture evidence does not support any of this quiz's linked objectives.";
            stopPreparation = true;
          }
        }
      }
      const newlyAccepted = [];
      for (let question of result.questions || []) {
        if (accepted.length >= requested) break;
        const key = normalizeStem(question?.stem);
        let spareApplication = false;
        if (enforceAllocation) {
          const target = remainingObjectiveAllocation(allocationPlan, [...(args.initialQuestions || []), ...accepted], requested).find(objective => question.objectiveIds?.[0] === (objective.id || objective.code));
          if (target?._strictTransfer && !target._connectionTargetIds?.some(id =>
            question.sourceRelationshipIds?.includes(id) && question.qualityAudit?.relationshipIds?.includes(id))) {
            reject("unverified_transfer_connection");
            continue;
          }
          const levels = ["first-order", "second-order", "third-order"];
          spareApplication = typeof deps.onSpareApplication === "function" && target?._targetOrder === "third-order"
            && !target._strictTransfer && question.orderLevel === "second-order" && question.reasoningAudit?.orderLevel === "second-order";
          if (!target || !hasCurrentReasoningAudit(question) || (!spareApplication && target._targetOrder && levels.indexOf(question.orderLevel) < levels.indexOf(target._targetOrder))) {
            reject("allocation_or_reasoning_depth");
            if (target && hasCurrentReasoningAudit(question)) roundRejections.push({ objectiveIds: question.objectiveIds, issues: ["allocation_or_reasoning_depth"] });
            continue;
          }
        }
        if (enforceAllocation && question.orderLevel === "third-order" && question.reasoningAudit?.orderLevel !== "third-order") { reject("unverified_integration_depth"); continue; }
        const repeatsPriorQuestion = avoidedQuestions.some((other) => areNearDuplicateQuestions(question, other));
        // Repeated practice of one topic/objective is valid: a quiz count is a hard
        // request. Reject duplicate or near-duplicate questions, not distinct tasks
        // solely because they share an atom/topic label.
        if (!key || seen.has(key) || avoidedStemKeys.has(key) || repeatsPriorQuestion || accepted.some((other) => areNearDuplicateQuestions(question, other))) {
          reject("duplicate_or_recognizable_question");
          rejectionFeedback.push({ objectiveIds: question.objectiveIds || [], text: `Already tested: ${questionAnswerKey(question).slice(0,120)}. Choose a different endpoint and reasoning route, not a side swap or paraphrase.` });
          continue;
        }
        if (exceedsAnswerConcentration(question, [...(args.initialQuestions || []), ...accepted], args.plannedCount || requested)) { reject("repeated_answer_concept"); continue; }
        if (finishedJob?.crossTurn) {
          if (!verifiedCrossLectureQuotes(question, args.lectureText || "", crossPartner.text)) { reject("cross_lecture_ungrounded"); continue; }
          const partnerObjectiveId = validatedPartnerObjectiveId(question, crossPartner.objectives || []);
          question = { ...question, crossLecture: { partnerLectureId: crossPartner.id, partnerTitle: crossPartner.title, ...(partnerObjectiveId ? { partnerObjectiveId } : {}) }, ...(partnerObjectiveId ? { secondaryObjectiveIds: [partnerObjectiveId] } : {}) };
          crossObtained += 1;
        }
        if (partsInventory) {
          question = withValidatedParts(question, partsInventory);
          const owed = missedOpenPart(question, args.objectives || [], accepted);
          if (owed) {
            reject("missed_open_part");
            const quote = Object.values(partsInventory.objectives || {}).flatMap(row => row.parts || []).find(part => part.id === owed.id)?.quote;
            rejectionFeedback.push({ objectiveIds: question.objectiveIds || [], text: `FIRST PASS: this objective still has a part never answered: "${owed.label}" (objectivePartId ${owed.id})${quote ? `, taught as: "${String(quote).slice(0, 300)}"` : ""}. Write the item on that part and tag it with that objectivePartId; an item on an already-answered part cannot fill this slot.` });
            continue;
          }
          // Slots owed to never-answered parts cannot go to an item on another objective.
          const stolen = unfilledFirstPassPart(question, args.objectives || [], accepted, requested - accepted.length);
          if (stolen) {
            reject("missed_open_part");
            const quote = Object.values(partsInventory.objectives || {}).flatMap(row => row.parts || []).find(part => part.id === stolen.part.id)?.quote;
            rejectionFeedback.push({ objectiveIds: [stolen.objectiveId], text: `FIRST PASS: this slot is for a part never answered: "${stolen.part.label}" (objective ${stolen.objectiveId}, objectivePartId ${stolen.part.id})${quote ? `, taught as: "${String(quote).slice(0, 300)}"` : ""}. Write the item on that part, file it under that objective, and tag it with that objectivePartId.` });
            continue;
          }
        }
        seen.add(key);
        // A separately verified application can enter the reserve without
        // satisfying the integration request or changing its acceptance rate.
        if (spareApplication) {
          deps.onSpareApplication(question);
          continue;
        }
        accepted.push(question);
        newlyAccepted.push(question);
        if (accepted.length >= requested) break;
      }
      consecutiveEmptyRounds = newlyAccepted.length ? 0 : consecutiveEmptyRounds + 1;
      if (enforceAllocation && accepted.length < requested) {
        countUnreachableTargetRejections(unreachableTargetCounts, roundRejections);
        const relaxation = relaxUnreachableTargets(allocationPlan, unreachableTargetCounts, deps.preserveTargetOrder ? Infinity : 2);
        if (relaxation.relaxed.length) {
          allocationPlan = relaxation.plan;
          for (const id of relaxation.relaxed) relaxedObjectiveIds.add(id);
          // A changed request is a fresh chance, not another failed round.
          consecutiveEmptyRounds = 0;
          rejectionFeedback.push({ objectiveIds: relaxation.relaxed, text: "DEPTH ADJUSTED: Previous drafts missed the integration or connection target for these objectives. Write a clear, source-supported second-order application item instead; do not label it third-order." });
        }
      }
      diagnostics.accepted = accepted.length;
      if (newlyAccepted.length) deps.onAccepted?.(newlyAccepted);
      reportProgress({ requested, ready: accepted.length, attempt, phase: accepted.length >= requested ? "ready" : "reviewing" });
      // A fully rejected batch is a quality outcome, not a provider failure: use the remaining
      // attempts to generate fresh candidates. Transport, quota, and reviewer availability errors
      // cannot improve inside this preparation run, so stop those immediately.
      // An empty/rejected batch is recoverable: the next round rotates objective and atom evidence
      // and gives the model a fresh chance. Stop immediately only for transport/provider failures;
      // otherwise a single over-strict audit response used to strand the whole quiz at 0/N.
      if (!result.questions?.length && result.error && result.failureKind !== "source_shortfall" && isProviderFailure(result.error)) { stopPreparation = true; providerStopped = true; }
      // Allow a complete rotation through the objective plan before concluding that
      // empty batches cannot recover; one difficult group must not starve the rest.
      // Stop instead of making the learner wait through several more minute-long
      // generation and review calls.
    }
    const emptyRoundLimit = Number(deps.maxEmptyRounds) > 0
      ? Math.floor(Number(deps.maxEmptyRounds))
      : !deps.continueAfterEmptyRounds ? Math.max(3, Math.ceil(allocationPlan.length / batchSize)) : Infinity;
    if (!stopPreparation && consecutiveEmptyRounds >= emptyRoundLimit) {
      lastError = `Preparation paused after ${consecutiveEmptyRounds} replacement rounds added no accepted questions. Ready questions are saved; retry only the missing slots.`;
      stopPreparation = true;
    }
    // An empty wave may only represent a difficult group of objectives.
    // The existing attempt ceiling and shared deadline bound cost; allow fresh
    // replacements instead of stopping before the requested slots are filled.
  }

  if (terminalFailureReason) lastError = terminalFailureReason;
  // Targeted objectives that ended with no question point at thin lecture text.
  const sourceGaps = sourceGapOutcome({
    plan: initialPlan,
    questions: [...(args.initialQuestions || []), ...accepted],
    unsupportedIds: unsupportedObjectiveIds,
    providerFailed: Boolean(terminalFailureReason) || providerStopped,
    aborted: Boolean(deps.signal?.aborted),
  });
  if (sourceGaps) { try { deps.recordSourceGaps?.(sourceGaps); } catch { /* reporting must not fail the quiz */ } }
  // Explain a shortfall whether or not it was also filed as a source gap.
  if (accepted.length < requested) lastError = [lastError, preparationReviewSummary(diagnostics.rejections), writerShortfall && !String(lastError || "").includes(writerShortfall) ? `Writer said: "${writerShortfall}"` : ""].filter(Boolean).join(" ");
  if (accepted.length < requested) {
    const usablePartial = accepted.length >= Math.min(requested, Math.max(3, Math.ceil(requested * 0.6)));
    return {
      ...(usablePartial
        ? { warning: `Starting with ${accepted.length} prepared questions. ${requested - accepted.length} unavailable slots were omitted.` }
        : { error: `Only ${accepted.length}/${requested} questions could be prepared. ${lastError || "Retry to generate the remaining questions."}` }),
      questions: accepted,
      incomplete: true,
      diagnostics: diagnosticSnapshot(),
      reason: lastError || "No additional distinct questions meeting the lecture, objective, and reasoning checks were accepted within this preparation run.",
      requested,
      sourceGaps,
    };
  }
  return {
    questions: accepted.slice(0, requested),
    requested,
    incomplete: false,
    ...(relaxedObjectiveIds.size ? { warning: `${relaxedObjectiveIds.size} objective${relaxedObjectiveIds.size === 1 ? "" : "s"} needed a more flexible target after review. This set includes ${accepted.filter(q => q.orderLevel === "third-order" && hasCurrentReasoningAudit(q)).length} verified third-order questions out of ${accepted.length}.`, relaxedObjectiveIds: [...relaxedObjectiveIds] } : {}),
    diagnostics: diagnosticSnapshot(),
    fallbackCount: accepted.filter((question) => question.generationMode === "grounded-fallback").length,
    sourceGaps,
  };
}
