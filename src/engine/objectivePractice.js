import { objectiveRecovery, minimumRecoveryQuestions } from './objectiveRecovery.js';
import { partsSummary } from "./objectiveParts.js";
import { objectiveOrderProfile } from "./questionOrder.js";

export const OBJECTIVE_MIN_ATTEMPTS = 3;
export const OBJECTIVE_MIN_ACCURACY = 0.8;
export const OBJECTIVE_MIN_SESSIONS = 2;
export const OBJECTIVE_MIN_TASK_TYPES = 2;

const countKeys = (value) => Object.keys(value || {}).filter((key) => (value[key] || 0) > 0).length;

function normalizedEvidence(objective, entry) {
  const evidenceAttempts = Math.max(0, Number(entry?.attempts) || 0);
  const useEvidence = entry != null;
  const attempts = useEvidence
    ? evidenceAttempts
    : Math.max(0, Number(objective?.attempts ?? objective?.totalAttempts) || 0);
  const correct = Math.min(
    attempts,
    Math.max(0, useEvidence ? Number(entry?.correct) || 0 : Number(objective?.correctCount) || 0)
  );
  const recent = Array.isArray(entry?.recent) ? entry.recent : [];
  const latestCorrect = recent.length
    ? recent[recent.length - 1] === true
    : (Number(objective?.consecutiveCorrect) || 0) > 0;

  return {
    attempts,
    correct,
    latestCorrect,
    latestMiss: recent.at(-1) === false,
    recentAccuracy: recent.length >= 3 ? recent.filter(Boolean).length / recent.length : null,
    sessionCount: useEvidence ? (entry?.sessions || []).length : 0,
    taskTypeCount: useEvidence ? countKeys(entry?.taskTypes) : 0,
    sources: useEvidence ? entry?.sources || {} : {},
    taskTypes: useEvidence ? entry?.taskTypes || {} : {},
    lastFreshAnswer: useEvidence ? entry?.lastFreshAnswer || null : null,
    recentFreshAnswers: useEvidence ? entry?.recentFreshAnswers || [] : [],
    orderLevels: useEvidence ? entry?.orderLevels || {} : {},
  };
}

/**
 * Smallest number of additional correct, varied questions that could satisfy
 * the readiness floor. It is deliberately a minimum: wrong answers, repeating
 * one task type, or doing everything in one sitting can increase the real work.
 */
export function minimumQuestionsToObjectiveReadiness(progress = {}) {
  const recoveryMinimum=minimumRecoveryQuestions(progress.recentFreshAnswers || [],progress.latestCorrect);
  const attempts = Math.max(0, Number(progress.attempts) || 0);
  const correct = Math.min(attempts, Math.max(0, Number(progress.correct) || 0));
  const needsSession = (Number(progress.sessionCount) || 0) < OBJECTIVE_MIN_SESSIONS;
  const needsTaskType = (Number(progress.taskTypeCount) || 0) < OBJECTIVE_MIN_TASK_TYPES;
  const needsLatestCorrect = attempts > 0 && !progress.latestCorrect;

  const lifetimeMinimum=Math.max(0, OBJECTIVE_MIN_ATTEMPTS-attempts,
    Math.ceil((OBJECTIVE_MIN_ACCURACY*attempts-correct-1e-9)/(1-OBJECTIVE_MIN_ACCURACY)),
    needsSession || needsTaskType || needsLatestCorrect ? 1 : 0);
  return Math.min(lifetimeMinimum,recoveryMinimum);
}

export function objectivePracticePlan(objectives = [], evidenceModel = {}) {
  const rows = (objectives || []).filter((objective) => objective?.id).map((objective, index) => {
    const progress = normalizedEvidence(objective, evidenceModel?.objectives?.[objective.id]);
    const remaining = minimumQuestionsToObjectiveReadiness(progress);
    const accuracy = progress.attempts ? progress.correct / progress.attempts : null;
    const recovery=objectiveRecovery(progress.recentFreshAnswers,progress.latestCorrect);
    // When the objective's lecture parts are known (objective._parts), every
    // part must be earned (2 independent correct, latest correct) before the
    // objective is ready, and every part must be attempted before the
    // objective's first pass counts (engine/objectiveParts.js).
    const parts = objective._parts || [];
    const multiPart = parts.length > 1;
    const partTotals = partsSummary(parts);
    const partsMissing = parts.filter(part => !part.earned);
    const ready = remaining === 0 && !partsMissing.length;
    const worked = progress.attempts > 0;
    const firstPassDone = multiPart ? partTotals.allAttempted : worked;
    const profile = objectiveOrderProfile(objective);
    const demonstrated = Object.entries(progress.orderLevels).filter(([, stats]) => stats.correct > 0).map(([order]) => order);
    const secondOrder = progress.orderLevels["second-order"];
    const freshApplications=[...new Map(progress.recentFreshAnswers.filter(a=>a.questionKey&&a.reasoningVerified&&a.orderLevel==='second-order').map(a=>[a.questionKey,a])).values()].slice(-5);
    const freshCorrect=freshApplications.filter(a=>a.correct).length;
    const applicationSecure = (secondOrder?.correct >= 3 && secondOrder.correct / Math.max(1, secondOrder.attempts || 0) >= OBJECTIVE_MIN_ACCURACY)
      || (freshCorrect>=3 && freshCorrect/freshApplications.length>=OBJECTIVE_MIN_ACCURACY);
    const targetOrder = profile.allowed.includes("third-order") && applicationSecure && progress.latestCorrect
      ? "third-order" : "second-order";
    const missingRequirements = [
      ...(progress.attempts < OBJECTIVE_MIN_ATTEMPTS ? ["more distinct questions"] : []),
      ...(!recovery.recovered && accuracy != null && accuracy < OBJECTIVE_MIN_ACCURACY ? ["repair missed connections"] : []),
      ...(!progress.latestCorrect && progress.attempts ? ["a correct fresh retest"] : []),
      ...(progress.sessionCount < OBJECTIVE_MIN_SESSIONS ? ["another session"] : []),
      ...(progress.taskTypeCount < OBJECTIVE_MIN_TASK_TYPES ? ["a different question type"] : []),
      ...(partsMissing.length ? [`parts to earn: ${partsMissing.map(part => part.label).join("; ")}`] : []),
    ];
    const objectiveStruggling = progress.attempts > 0 && (progress.latestMiss || (progress.attempts >= 2 && accuracy < 0.6 && !(progress.recentAccuracy >= OBJECTIVE_MIN_ACCURACY)));
    // A multi-part objective is struggling only when most of its parts are; one
    // missed part marks that part, and repair targets it (nextParts).
    const struggling = multiPart && partTotals.attempted > 0 ? partTotals.mostlyStruggling : objectiveStruggling;
    return {
      ...progress,
      id: objective.id,
      code: objective.code || objective.objectiveCode || `Objective ${index + 1}`,
      text: objective.objective || objective.text || objective.title || "",
      accuracy,
      demonstrated,
      targetOrder,
      applicationSecure,
      progressionReason:targetOrder==='third-order'?'Repeated independent application supports an integration attempt; this is not mastery.':!profile.allowed.includes('third-order')?'Practice application; the current source map does not yet establish supported integration.':'Build at least three correct independent applications at 80% or higher; confidence alone cannot advance the target.',
      missingRequirements,
      parts: parts.map(({ id, label, covered, earned, struggling: partStruggling, attempts, earnedAt }) => ({ id, label, covered, earned: Boolean(earned), struggling: Boolean(partStruggling), attempts: attempts || 0, earnedAt: earnedAt || null })),
      partTotals: multiPart ? partTotals : null,
      // Fractional readiness credit: a multi-part objective earns its share of earned parts.
      credit: ready ? 1 : multiPart ? partTotals.credit : 0,
      firstPassDone,
      remaining,
      recovery,
      readinessBasis:recovery.recovered ? "recent-fresh-recovery" : ready ? "lifetime-practice" : "insufficient",
      ready,
      worked,
      state: ready ? "ready" : struggling ? "struggling" : worked ? "developing" : "untested",
    };
  });

  return {
    rows,
    worked: rows.filter((row) => row.worked).length,
    ready: rows.filter((row) => row.ready).length,
    credit: rows.reduce((sum, row) => sum + row.credit, 0),
    developing: rows.filter((row) => row.state === "developing").length,
    struggling: rows.filter((row) => row.state === "struggling").length,
    untested: rows.filter((row) => row.state === "untested").length,
    minimumRemaining: rows.reduce((sum, row) => sum + row.remaining, 0),
  };
}

/** The display and quiz allocator share this projection; persisted legacy labels are not authority. */
export function objectivesWithPracticeEvidence(objectives = [], evidenceModel = {}) {
  const rows = new Map(objectivePracticePlan(objectives, evidenceModel).rows.map(row => [row.id, row]));
  return objectives.map(objective => {
    const row = rows.get(objective.id);
    if (!row) return objective;
    return { ...objective, status: row.ready ? "mastered" : row.state,
      attempts: row.attempts, correctCount: row.correct,
      _practiceRemaining: row.remaining, _targetOrder: ["second-order","third-order"].includes(objective._transferOrder)?objective._transferOrder:row.targetOrder,
      _demonstratedOrders: row.demonstrated,
      _neededTaskTypes: row.taskTypeCount < 2 ? Object.keys(row.taskTypes) : [],
      _practiceRequirements: row.missingRequirements };
  });
}
