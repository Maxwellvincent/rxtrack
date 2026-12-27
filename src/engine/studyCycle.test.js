import { expect, it } from 'vitest';
import { applyEvidence } from '../stores/learnerEvidence.js';
import { objectivePracticePlan } from './objectivePractice.js';
import { lectureConceptBar } from './conceptBar.js';
import { pickNextTask } from './doThisNext.js';
import { repairTransferPlan, repairTransferRequest } from './repairTransfer.js';
import { lectureTrends } from './lectureTrend.js';
import { sessionEvidenceEvent } from '../shell/features/exam/sessionEvidence.js';

it('routes a miss to Today, excludes coaching and replays from repair, and requires delayed transfer', () => {
  const scope = {blockId:'b',lectureId:'l'};
  const objectives = [{...scope,id:'o',bloom_level:4,objective:'Localize a lesion and predict additional findings'}];
  const start = Date.UTC(2026,11,1,12), day = 86400000;
  const journal = [];
  let model;
  function answer(questionId, value, offset, assisted=false, orderLevel='second-order') {
    const question = {...scope,questionId,questionKey:questionId,objectiveIds:['o'],sourceRelationshipIds:['r'],
      relationshipSourceVersion:'v1', topic:'Crossing',stem:'A patient has asymmetric sensory loss. Which finding is most likely?',
      choices:{A:'Left',B:'Right'},correct:'A',orderLevel,
      reasoningAudit:{status:'verified',version:2,orderLevel,connectedChain:true,singleEndpoint:true,choiceShortcut:false}};
    const session = {sessionId:'s'+offset,questions:[question],...scope};
    const event = sessionEvidenceEvent(session,question,{value,answeredAt:start+offset,assisted});
    journal.push(event);
    model = {...applyEvidence(model,event),evidenceJournal:journal};
  }
  function task() {
    const {rows}=objectivePracticePlan(objectives,model);
    const bar=lectureConceptBar(rows,{objectives,evidence:model});
    return pickNextTask({instantOf:()=>10,weakLectures:[{id:'l',weakIds:bar.toWork.filter(c=>c.status==='weak').map(c=>c.id)}]});
  }
  const plan = ms => repairTransferPlan(objectives,model,[],start+ms);
  answer('q1','B',1);
  expect(task()).toMatchObject({kind:'weak',focusIds:['o']});
  answer('q2','A',2,true);
  answer('q2','A',3);
  expect(repairTransferRequest(plan(3)).objectives[0]).toMatchObject({_connectionTargetIds:['r'],_targetOrder:'second-order'});
  answer('q3','A',4);
  expect(plan(5)[0].state).toBe('waiting');
  expect(task()).toMatchObject({kind:"weak"}); // Only one of two fresh attempts is correct.
  expect(repairTransferRequest(plan(day+5)).objectives[0]._targetOrder).toBe('third-order');
  answer('q4','A',day+6,false,'third-order');
  expect(plan(day+7)).toEqual([]);
  expect(task()).toBeNull();
  const trends=lectureTrends(model,{...scope,timeZone:'UTC',rollover:0});
  expect(trends.first.at(-1).cumulative).toBe(3);
  expect(trends.coached[0].answered).toBe(1);
  expect(trends.repeat[0].answered).toBe(1);
  expect(trends.independent.at(-1).runningAccuracy).toBe(75);
});
