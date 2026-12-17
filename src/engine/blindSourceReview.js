import {thirdOrderReviewPrompt} from './thirdOrderConstruction.js';
import {connectionReviewPrompt} from './connectionReview.js';
import {preparedLectureCatalog} from './lectureQuestionContext.js';
import {numberedAuditEvidence} from './auditEvidence.js';
import {retrieveLectureEvidence} from './schoolAlignment.js';
import {lectureSourceObjectives} from './sourceObjectiveScope.js';
import {GENERATED_QUESTION_CONTRACT} from './questionContract.js';
import {boardFactReviewPrompt} from './boardFacts.js';

export function buildBlindSourceReviewPrompt(questions,cfg) {
 return baseBlindSourceReviewPrompt(questions,cfg)+boardFactReviewPrompt(cfg);
}

function baseBlindSourceReviewPrompt(questions,cfg) {
 const visible=questions.map((q,index)=>({index,stem:q.stem,choices:q.choices,rationaleLetters:Object.keys(q.choices || {}),objectiveIds:q.objectiveIds}));
 const hasTrustedSchool=(cfg.examples || []).some(q=>q?.factualAuthority===true && q.correct && q.choices?.[q.correct]);
 const catalog=(!hasTrustedSchool && preparedLectureCatalog(cfg)) || numberedAuditEvidence(cfg,retrieveLectureEvidence(cfg.lectureText || '',cfg.objectives || [],visible.map(q=>({content:q.stem})),14000));
 const objectives=(cfg.objectives || []).map(o=>({id:o.id || o.code,text:o.objective || o.text,targetOrder:o._targetOrder}));
 const scope=(preparedLectureCatalog(cfg) && cfg.lectureQuestionContext.scope) || lectureSourceObjectives(cfg.lectureText || '',{id:'source-scope'},null).map(o=>({code:o.code,text:o.objective || o.text}));
 return `${catalog}\nIndependently solve and review every item using only the supplied authoritative lecture and trusted school-question evidence. The writer's keys, explanations and plans are withheld. Never infer them. Select your own single best answer. Reject ambiguous, unsupported, off-objective or insufficient-depth items. Independently author the explanation and a positive source-supported contradiction for every wrong option; these replace the unseen draft rationales. Do not repair or rewrite stems or choices. A missing verdict never counts as approval.\n${GENERATED_QUESTION_CONTRACT}${connectionReviewPrompt(cfg.relationshipTargets)}\nOBJECTIVES:\n${JSON.stringify(objectives)}\nSOURCE OBJECTIVE SCOPE (not factual evidence):\n${JSON.stringify(scope)}\nQUESTIONS:\n${JSON.stringify(visible)}\nReturn one row per index. i=index; k=your independent answer or null; a=approved; al=objectiveAligned; x=issues; n=brief rejection reason. o=[your selected objectiveId, strongest source objective code, why this task belongs there rather than its neighbor]. Reference the given objective by its exact ID instead of repeating its full text. rule=the actual taught relationship; link=how the supplied clue applies that relationship to select your answer. These two concise sentences become the final explanation; do not repeat the case. d is the named closest-alternative check. Its stemClue must be the SHORTEST useful exact contiguous quote (8-100 characters) copied from the final stem. whyAlternativeFails must state the actual competing prediction contradicted by the supplied observation. r=[actual orderLevel,specific inference steps,evidenceIds,allStepsRequired,connectedChain,singleEndpoint,choiceShortcut]. route=the actual answer-route kind; restated=whether the answer is merely a restated finding. Your specific inference steps establish why an inference is required. w must contain EVERY letter listed in that item's rationaleLetters, exactly once. Set the independently chosen correct letter to null; provide a concise, positive source-grounded contradiction for every other letter. Do not omit A or the final letter. Any missing wrong-option entry rejects the item. Keep notes to one clause; use enough words for the actual distinction. Every boolean must be explicit. CONCISE REVIEW: o ownership contrast 6-10 words without "this question aligns" filler; rule at most about 12 words; link at most about 12 words; each reasoning step 4-8 words; each wrong-option rationale 6-12 words; the closest-alternative contrast about 12-18 words. State the actual distinction once. Do not repeat demographics, full symptoms, diagnosis descriptions or the question. Preserve necessary qualifiers and causal meaning; never replace a reason with a label. The source catalog remains available for detailed study. No schema placeholders, invented facts or construction plans.
Return ONLY JSON: {"reviews":[{"i":0,"k":"A","a":true,"al":true,"x":[],"n":"","o":["selected objective id","strongest source code","specific ownership contrast"],"rule":"specific taught relationship","link":"specific clue-to-answer inference","d":{"closestAlternative":"B","stemClue":"short exact quote from this stem","whyAlternativeFails":"specific competing prediction contradicted here","keyUniquelySupported":true,"alternativeAlsoCorrect":false},"r":["second-order",["specific clue interpretation","specific rule application"],["E1"],true,true,true,false],"route":"relationship-application","restated":false,"w":{"A":null,"B":"specific contradiction","C":"specific contradiction","D":"specific contradiction","E":"specific contradiction"}}]}${thirdOrderReviewPrompt({...cfg,requestedThirdOrder:questions.some(q=>q.orderLevel==='third-order')})}`;
}

export function decodeBlindSourceReviews(result,cfg={}) {
 return {...result,reviews:(result?.reviews || []).map(v=>{
  if(v.index !== undefined)return v;
  const o=Array.isArray(v.o)?v.o:[],r=Array.isArray(v.r)?v.r:[],b=Array.isArray(v.b)?v.b:[];
  const compact=v.rule!==undefined;
  const d=Array.isArray(v.d)?{closestAlternative:v.d[0],stemClue:v.d[1],whyAlternativeFails:v.d[2],keyUniquelySupported:v.d[3],alternativeAlsoCorrect:v.d[4]}:v.d;
  const objective=(cfg.objectives || []).find(row=>String(row.id || row.code)===o[0]);
  return {...(v.cr||v.sourceRelationshipIds?{sourceRelationshipIds:v.cr||v.sourceRelationshipIds}:{}),...(Array.isArray(v.bf||v.boardFacts)?{boardFacts:v.bf||v.boardFacts}:{}),index:v.i,answer:v.k,unique:d?.keyUniquelySupported,approved:v.a,objectiveAligned:v.al,issues:v.x,rationale:v.n,
   objectiveAlignment:{objectiveId:o[0],objectiveClause:compact ? objective?.objective || objective?.text : o[1],testedRelationship:compact?v.rule:o[2],bestSourceObjectiveCode:compact?o[1]:o[3],whyAssignedOverNeighbor:compact?o[2]:o[4]},
   discrimination:d,reasoning:{orderLevel:r[0],steps:r[1],evidenceIds:r[2],allStepsRequired:r[3],connectedChain:r[4],singleEndpoint:r[5],choiceShortcut:r[6]},
   answerRoute:{kind:compact?v.route:b[0],stemClue:d?.stemClue,requiredRelationship:compact?v.rule:b[1],whyNotRestatement:compact?(Array.isArray(r[1])?r[1].join(' → '):undefined):b[2],outcomeRestatement:compact?v.restated:b[3],choiceShortcut:r[6]},
   explanation:compact && typeof v.rule==='string' && typeof v.link==='string' ? `${v.rule} ${v.link}` : v.e,whyWrong:v.w};
 })};
}
