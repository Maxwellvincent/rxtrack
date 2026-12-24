import {answerRouteIssue} from './questionAnswerRoute.js';
import {QUESTION_REVIEW_POLICY,questionAdmissionIssues} from './questionContract.js';
import { verifiedDiscrimination } from "./questionDiscrimination.js";
import { hasCurrentReasoningAudit, normalizeQuestionOrder, REASONING_REVIEW_POLICY, THIRD_ORDER_REVIEW_POLICY } from "./questionOrder.js";

export const QUESTION_REUSE_REVIEW_POLICY = QUESTION_REVIEW_POLICY;

/**
 * A cloud-bank question written and reviewed against a lecture concept. Its
 * review names the concept ("concept:<id>"), while the question is filed under
 * every objective that concept serves, so the one-objective rules do not apply.
 */
const reviewedForConcept = (question) => !!question.conceptId
  && question.qualityAudit?.semanticObjectiveAlignment === true
  && question.qualityAudit.objectiveId === `concept:${question.conceptId}`;

/** Eligibility for a NEW generated set, never a rewrite of historical evidence. */
export function hasReusableQuestionReview(question = {}) {
  const forConcept = reviewedForConcept(question);
  if(questionAdmissionIssues(question).some(issue=>!(forConcept && issue==="multiple_primary_objectives")))return false;
  const quality = question.qualityAudit;
  // Re-review older third-order candidates for hidden, dependent links before
  // offering them in new sets. Their historical answers remain untouched.
  if(normalizeQuestionOrder(question.orderLevel)==="third-order" && question.reasoningAudit?.integrationPolicy!==THIRD_ORDER_REVIEW_POLICY)return false;
  if (question.generationVersion !== "v2" || question.generationMode === "grounded-fallback") return false;
  if (!hasCurrentReasoningAudit(question) || question.reasoningAudit.reviewPolicy !== REASONING_REVIEW_POLICY) return false;
  if (!normalizeQuestionOrder(question.orderLevel) || normalizeQuestionOrder(question.orderLevel) !== normalizeQuestionOrder(question.reasoningAudit.orderLevel)) return false;
  if (!quality || quality.reviewPolicy !== QUESTION_REUSE_REVIEW_POLICY
    || !["approved", "approved-with-notes"].includes(quality.status) || !Number.isFinite(Date.parse(quality.reviewedAt))) return false;
  if (!verifiedDiscrimination(quality.discrimination, question)) return false;
  if (quality.blindSolve?.status !== "matched" || quality.blindSolve.answer !== question.correct || !quality.blindSolve.sourceQuotes?.some(q=>typeof q==="string" && q.trim().length>=16)) return false;
  if(answerRouteIssue(quality.blindSolve.answerRoute,question,{requireReasoningAudit:true}))return false;
  const ids = question.objectiveIds || [];
  return ids.length === 0 || forConcept || (ids.length === 1 && quality.semanticObjectiveAlignment === true && quality.objectiveId === ids[0]);
}

export function isReusableForObjective(question, objective) {
  if(objective?._connectionTargetIds?.length&&!objective._connectionTargetIds.some(id=>question.sourceRelationshipIds?.includes(id)&&question.qualityAudit?.relationshipIds?.includes(id)))return false;
  if (!hasReusableQuestionReview(question) || !question.objectiveIds?.includes(objective?.id || objective?.code)) return false;
  const target = normalizeQuestionOrder(objective._targetOrder);
  const order = normalizeQuestionOrder(question.orderLevel);
  return !!order && (!target || ["first-order", "second-order", "third-order"].indexOf(order) >= ["first-order", "second-order", "third-order"].indexOf(target));
}
