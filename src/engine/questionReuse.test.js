import {answerRoute} from './testFixtures/answerRoute.js';
import { expect, it } from "vitest";
import { hasCurrentReasoningAudit, REASONING_REVIEW_POLICY, THIRD_ORDER_REVIEW_POLICY } from "./questionOrder.js";
import { hasReusableQuestionReview, isReusableForObjective, QUESTION_REUSE_REVIEW_POLICY } from "./questionReuse.js";

const current = () => ({ stem: "The response persists after upstream input is blocked.", choices: { A: "Local response", B: "Upstream response" }, correct: "A", generationVersion: "v2", objectiveIds: ["o"], orderLevel: "second-order",
  reasoningAudit: { status: "verified", version: 2, reviewPolicy: REASONING_REVIEW_POLICY, orderLevel: "second-order", connectedChain: true, singleEndpoint: true, choiceShortcut: false },
  qualityAudit: { blindSolve: {answerRoute:answerRoute("The response persists after upstream input is blocked."),status:"matched",answer:"A",sourceQuotes:["Source-supported local response relationship."]}, discrimination: { closestAlternative: "B", stemClue: "persists after upstream input is blocked", whyAlternativeFails: "The response does not depend on the blocked input.", keyUniquelySupported: true, alternativeAlsoCorrect: false }, status: "approved", reviewPolicy: QUESTION_REUSE_REVIEW_POLICY, reviewedAt: "2026-10-31T12:00:00Z", semanticObjectiveAlignment: true, objectiveId: "o" },
});

it("separates new-set eligibility from historical reasoning evidence without mutating a record", () => {
  const old = current(); delete old.qualityAudit.reviewPolicy;
  const snapshot = JSON.stringify(old);
  expect(hasCurrentReasoningAudit(old)).toBe(true);
  expect(hasReusableQuestionReview(old)).toBe(false);
  expect(JSON.stringify(old)).toBe(snapshot);
  expect(hasReusableQuestionReview(current())).toBe(true);
});

it("requires the current review, explicit ownership and matching reasoning level for reuse", () => {
  for (const patch of [
    { qualityAudit: { ...current().qualityAudit, blindSolve: undefined } },
    { qualityAudit: { ...current().qualityAudit, blindSolve: { ...current().qualityAudit.blindSolve, answer: "B" } } },
    { generationVersion: "v1" }, { generationMode: "grounded-fallback" }, { orderLevel: "third-order" },
    { qualityAudit: { ...current().qualityAudit, status: "local-validated" } },
    { qualityAudit: { ...current().qualityAudit, semanticObjectiveAlignment: false } },
    { qualityAudit: { ...current().qualityAudit, objectiveId: "other" } },
    { qualityAudit: { ...current().qualityAudit, reviewedAt: null } },
    { reasoningAudit: { ...current().reasoningAudit, reviewPolicy: "older" } },
  ]) expect(hasReusableQuestionReview({ ...current(), ...patch })).toBe(false);
});

it("does not let school calibration bypass an assigned depth floor or a different objective", () => {
  const question = { ...current(), difficultyCalibration: "school" };
  expect(isReusableForObjective(question, { id: "o", _targetOrder: "second-order" })).toBe(true);
  expect(isReusableForObjective(question, { id: "o", _targetOrder: "third-order" })).toBe(false);
  expect(isReusableForObjective(question, { id: "other" })).toBe(false);
});

it('requires re-review under the blind-first policy without deleting older evidence',()=>{
 const old=current();old.qualityAudit.reviewPolicy='2026-11-01-blind-solve';
 expect(hasReusableQuestionReview(old)).toBe(false);
 expect(hasCurrentReasoningAudit(old)).toBe(true);
 expect(old.qualityAudit.blindSolve.status).toBe('matched');
});

it('withholds recent cached questions without the new independent answer-route review',()=>{
 const prior=current();prior.qualityAudit.reviewPolicy='2026-11-02-blind-first';
 expect(hasReusableQuestionReview(prior)).toBe(false);
 const missing=current();delete missing.qualityAudit.blindSolve.answerRoute;
 expect(hasReusableQuestionReview(missing)).toBe(false);
 expect(hasCurrentReasoningAudit(missing)).toBe(true);
});
it('requires independently reviewed connection ownership for a focused reuse slot',()=>{
 const objective={id:'o',_targetOrder:'second-order',_connectionTargetIds:['connection']};
 expect(isReusableForObjective(current(),objective)).toBe(false);
 const withWriterClaim={...current(),sourceRelationshipIds:['connection']};
 expect(isReusableForObjective(withWriterClaim,objective)).toBe(false);
 expect(isReusableForObjective({...withWriterClaim,qualityAudit:{...withWriterClaim.qualityAudit,relationshipIds:['connection']}},objective)).toBe(true);
});

it('requires hidden-link re-review only for new third-order reuse, preserving historical evidence',()=>{
 const q=current();q.orderLevel=q.reasoningAudit.orderLevel='third-order';q.qualityAudit.blindSolve.answerRoute.kind='connected-integration';
 const prior=JSON.stringify(q);
 expect(hasReusableQuestionReview(q)).toBe(false);expect(hasCurrentReasoningAudit(q)).toBe(true);expect(JSON.stringify(q)).toBe(prior);
 q.reasoningAudit.integrationPolicy=THIRD_ORDER_REVIEW_POLICY;
 expect(hasReusableQuestionReview(q)).toBe(true);expect(hasReusableQuestionReview(current())).toBe(true);
});

it('reuses a question reviewed against its lecture concept, whichever objectives the concept serves',()=>{
 const q=current();q.conceptId='c-heme';q.objectiveIds=['o1','o2'];q.qualityAudit.objectiveId='concept:c-heme';
 expect(hasReusableQuestionReview(q)).toBe(true);
 expect(hasReusableQuestionReview({...q,objectiveIds:['o1']})).toBe(true);
 expect(isReusableForObjective(q,{id:'o2'})).toBe(true);
 expect(isReusableForObjective(q,{id:'o3'})).toBe(false);
 // Another concept's review, a failed alignment, or no concept at all still counts for nothing.
 expect(hasReusableQuestionReview({...q,conceptId:'c-other'})).toBe(false);
 expect(hasReusableQuestionReview({...q,qualityAudit:{...q.qualityAudit,semanticObjectiveAlignment:false}})).toBe(false);
 expect(hasReusableQuestionReview({...q,conceptId:undefined})).toBe(false);
 expect(hasReusableQuestionReview({...q,choices:{A:'Same',B:'Same'}})).toBe(false);
});
