import { describe, expect, it } from "vitest";
import { applyEvidence, applyMissType, applyReflection, projectSelfChecks, questionEvidenceKey } from "./learnerEvidence.js";

describe("learner evidence", () => {
  it("replaces a miss reason without adding a second reflection", () => {
    const first = applyReflection(null, "knowledge-gap");
    const changed = applyReflection(first, "time-pressure", "knowledge-gap");
    expect(changed.testTaking.reasons).toEqual({ "knowledge-gap": 0, "time-pressure": 1 });
    expect(applyReflection(changed, "time-pressure", "time-pressure")).toBe(changed);
  });
  it("aggregates objective, atom, lecture, source, and landmine evidence", () => {
    const model = applyEvidence(null, {
      source: "quiz", lectureId: "l1", objectiveIds: ["o1"], atomKey: "a1",
      correct: false, misconception: "landmine", difficulty: "expert", at: 10,
      orderLevel: "third-order",
    });
    expect(model.total).toBe(1);
    expect(model.objectives.o1).toMatchObject({ attempts: 1, correct: 0, landmines: 1 });
    expect(model.atoms.a1.lastDifficulty).toBe("expert");
    expect(model.lectures.l1.attempts).toBe(1);
    expect(model.sources.quiz.attempts).toBe(1);
    expect(model.orderLevels["third-order"].attempts).toBe(1);
  });

  it("keeps integrated-exam objective evidence usable without a lecture link", () => {
    const model = applyEvidence(null, {
      source: "integrated-exam", sessionKey: "exam-1", blockId: "block-1",
      objectiveIds: ["o1"], correct: true, taskType: "mechanism", at: 10,
    });
    expect(model.objectives.o1).toMatchObject({
      attempts: 1, correct: 1, sessions: ["exam-1"],
      taskTypes: { mechanism: 1 }, sources: { "integrated-exam": 1 },
    });
    expect(Object.keys(model.lectures)).toEqual([]);
  });

  it("tracks response time, answer changes, and self-classified process errors", () => {
    const timed = applyEvidence(null, { correct: false, responseMs: 90000, answerChanges: 1, at: 10 });
    const reflected = applyReflection(timed, "misread-lead-in");
    expect(reflected.testTaking).toMatchObject({ timedAnswers: 1, totalResponseMs: 90000, answerChanges: 1 });
    expect(reflected.testTaking.reasons["misread-lead-in"]).toBe(1);
  });

  it("tracks reasoning miss types once and separates late-question performance", () => {
    const first = applyMissType(null, "depth", "session:q1", 10);
    expect(applyMissType(first, "depth", "session:q1", 20)).toBe(first);
    const later = applyEvidence(first, { questionNumber: 10, reasoningDepth: "regulation-cofactor", correct: false, responseMs: 120000, at: 30 });
    expect(later.testTaking.missTypes.depth.count).toBe(1);
    expect(later.testTaking.positionStats["after-eight"]).toMatchObject({ attempts: 1, correct: 0, timedAnswers: 1 });
    expect(later.testTaking.reasoningDepths["regulation-cofactor"]).toEqual({ attempts: 1, correct: 0 });
  });

  it("keeps a bounded recent-answer window for repair decisions", () => {
    let model = null;
    for (let index = 0; index < 10; index += 1) {
      model = applyEvidence(model, { objectiveIds: ["o1"], correct: index >= 2, at: index + 1 });
    }
    expect(model.objectives.o1.recent).toEqual([true, true, true, true, true, true, true, true]);
  });

  it("counts an exact repeated question as reinforcement instead of new readiness evidence", () => {
    const first = applyEvidence(null, {
      source: "quiz", sessionKey: "session-1", questionKey: "q-1",
      objectiveIds: ["o1"], correct: true, taskType: "mechanism", at: 10,
    });
    const repeated = applyEvidence(first, {
      source: "quiz", sessionKey: "session-2", questionKey: "q-1",
      objectiveIds: ["o1"], correct: true, taskType: "clinical-application", at: 20,
    });
    expect(repeated.total).toBe(2);
    expect(repeated.objectives.o1).toMatchObject({
      attempts: 1,
      correct: 1,
      sessions: ["session-1"],
      taskTypes: { mechanism: 1 },
      questionKeys: [questionEvidenceKey("q-1")],
      reinforcements: 1,
      reinforcementCorrect: 1,
    });
  });

  it("lets a repeated miss revoke the latest positive signal without adding an attempt", () => {
    const first = applyEvidence(null, { questionKey: "q-1", objectiveIds: ["o1"], correct: true, at: 10 });
    const repeatedMiss = applyEvidence(first, { questionKey: "q-1", objectiveIds: ["o1"], correct: false, at: 20 });
    expect(repeatedMiss.objectives.o1.attempts).toBe(1);
    expect(repeatedMiss.objectives.o1.correct).toBe(1);
    expect(repeatedMiss.objectives.o1.recent).toEqual([true, false]);
    expect(repeatedMiss.objectives.o1.reinforcements).toBe(1);
  });
});

it("records order performance only for separately verified, distinct questions", () => {
  const event = { objectiveIds: ["o1"], questionKey: "q1", correct: true, orderLevel: "second-order", reasoningVerified: true };
  const first = applyEvidence(null, event);
  const repeat = applyEvidence(first, event);
  expect(repeat.objectives.o1.orderLevels["second-order"]).toEqual({ attempts: 1, correct: 1 });
  const unverified = applyEvidence(repeat, { ...event, questionKey: "q2", reasoningVerified: false, orderLevel: "third-order" });
  expect(unverified.objectives.o1.orderLevels["third-order"]).toBeUndefined();
});

it('keeps the latest fresh confidence for progression without boosting from repeat answers',()=>{
 const first={source:'quiz',lectureId:'l',objectiveIds:['o'],questionKey:'q1',correct:true,confidence:5,orderLevel:'second-order',reasoningVerified:true,at:1};
 const model=applyEvidence(null,first);
 expect(model.objectives.o.lastFreshAnswer).toMatchObject({correct:true,confidence:5,reasoningVerified:true});
 const repeat=applyEvidence(model,{...first,confidence:1,at:2});
 expect(repeat.objectives.o.lastFreshAnswer.confidence).toBe(5);
 const wrong=applyEvidence(repeat,{...first,questionKey:'q2',correct:false,at:3});
 expect(wrong.objectives.o.lastFreshAnswer.correct).toBe(false);
});

it('retains fresh structured outcomes without letting repeat successes manufacture recovery',()=>{
 const event={objectiveIds:['o'],questionKey:'same',correct:false,sessionKey:'s1',taskType:'mechanism',orderLevel:'second-order',reasoningVerified:true,at:1000};
 const first=applyEvidence(null,event);
 const repeated=applyEvidence(first,{...event,correct:true,at:2000,sessionKey:'s2'});
 expect(repeated.objectives.o.recentFreshAnswers).toHaveLength(1);
 expect(repeated.objectives.o.recentFreshAnswers[0]).toMatchObject({correct:false,sessionKey:'s1',reasoningVerified:true});
 const fresh=applyEvidence(repeated,{...event,questionKey:'new',correct:true,at:3000});
 expect(fresh.objectives.o.recentFreshAnswers).toHaveLength(2);
 expect(first.objectives.o.attempts).toBe(1);
});

it('keeps assisted work without increasing independent objective, atom, timing or mastery evidence',()=>{
 const before=applyEvidence(null,{questionKey:'independent',objectiveIds:['o'],lectureId:'l',correct:false,at:1});
 const assisted=applyEvidence(before,{questionKey:'helped',objectiveIds:['o'],lectureId:'l',atomKey:'a',correct:true,assistance:{used:true},responseMs:1000,at:2});
 expect(assisted.total).toBe(1);expect(assisted.correct).toBe(0);expect(assisted.objectives.o).toMatchObject(before.objectives.o);expect(assisted.objectives.o.assistedQuestionKeys).toHaveLength(1);
 expect(assisted.assisted).toEqual({attempts:1,correct:1});expect(assisted.atoms.a).toBeUndefined();expect(assisted.testTaking).toEqual(before.testTaking);
});
it('does not call the coached original a fresh independent retest on a later attempt',()=>{
 const first=applyEvidence(null,{questionKey:'same',objectiveIds:['o'],correct:true,assisted:true,at:1});
 const same=applyEvidence(first,{questionKey:'same',objectiveIds:['o'],correct:true,at:2});
 expect(same.objectives.o.attempts).toBe(0);expect(same.objectives.o.reinforcements).toBe(1);
 const fresh=applyEvidence(same,{questionKey:'new-case',objectiveIds:['o'],correct:true,at:3});expect(fresh.objectives.o.attempts).toBe(1);
});

describe("cross-lecture credit and self-checks", () => {
  it("credits a verified partner objective and partner lecture without its part", () => {
    const model = applyEvidence(null, { questionKey: "q1", correct: true, objectiveIds: ["o45"], objectivePartId: "p1", crossLecture: true,
      secondaryObjectiveIds: ["o46", "o45"], lectureId: "nb45", secondaryLectureId: "nb46", at: 1 });
    expect(model.objectives.o45.attempts).toBe(1);
    expect(model.objectives.o46.attempts).toBe(1);
    expect(model.lectures.nb46.attempts).toBe(1);
    const plain = applyEvidence(null, { questionKey: "q2", correct: true, objectiveIds: ["o45"], secondaryObjectiveIds: ["o46"], at: 1 });
    expect(plain.objectives.o46).toBeUndefined();
  });

  it("projects self-checks per objective, last check per question winning", () => {
    const summary = projectSelfChecks({ selfCheckJournal: [
      { questionKey: "a", objectiveIds: ["o1"], check: "missed" },
      { questionKey: "a", objectiveIds: ["o1"], check: "matched" },
      { questionKey: "b", objectiveIds: ["o1", "o2"], check: "missed" },
      { questionKey: "c", objectiveIds: ["o2"], check: "bogus" },
    ] });
    expect(summary).toEqual({ matched: 1, missed: 1, byObjective: { o1: { matched: 1, missed: 1 }, o2: { matched: 0, missed: 1 } } });
  });
});

describe("miss reasons as several labels", () => {
  it("removes one label without adding another", () => {
    const both = applyReflection(applyReflection(null, "knowledge-gap"), "retrieval-gap");
    const removed = applyReflection(both, null, "knowledge-gap");
    expect(removed.testTaking.reasons).toMatchObject({ "knowledge-gap": 0, "retrieval-gap": 1 });
    expect(applyReflection(removed, null, null)).toBe(removed);
  });
});
