import { describe, it, expect } from "vitest";
import { schoolMissVariantPlan, schoolVariantTargets, schoolVariantId, variantIdOf } from "./schoolMissVariants.js";
import { buildSchoolTemplatePlan, normalizeQuestions, selectStyleExemplars, challengeTemplates } from "./mcq.js";

const DAY = 86400000;
const miss = { source: "school-practice", questionKey: "school:abc", correct: false, at: 1000, blockId: "B", lectureId: "L", objectiveIds: ["o1"], sessionKey: "s0",
  learningContext: { stem: "A 30-year-old man with dilated pupils… most likely diagnosis?", choices: { A: "Cocaine", B: "Heroin" }, correctLetter: "A", selectedLetter: "B", sourceFile: "BPM2 IMCQ 3" } };
const variant = (correct, at, sessionKey) => ({ source: "quiz", questionKey: `q${at}`, correct, at, sessionKey, blockId: "B", lectureId: "L", objectiveIds: ["o1"], schoolVariantOf: schoolVariantId("school:abc") });

describe("missed school question variants", () => {
  it("a school miss needs a variant, then a delayed one, then drops", () => {
    expect(schoolMissVariantPlan({ learningJournal: [miss] }, { blockId: "B", lectureId: "L", now: 2000 })[0]).toMatchObject({ state: "variant", correct: "A", selected: "B", objectiveIds: ["o1"], sourceFile: "BPM2 IMCQ 3" });
    const one = { learningJournal: [miss, variant(true, 5000, "s1")] };
    expect(schoolMissVariantPlan(one, { lectureId: "L", now: 6000 })[0].state).toBe("waiting");
    expect(schoolMissVariantPlan(one, { lectureId: "L", now: 5000 + DAY })[0].state).toBe("due");
    expect(schoolVariantTargets(schoolMissVariantPlan(one, { lectureId: "L", now: 6000 }))).toHaveLength(0);
    const done = { learningJournal: [...one.learningJournal, variant(true, 5000 + DAY, "s2")] };
    expect(schoolMissVariantPlan(done, { lectureId: "L", now: 6000 + DAY })).toHaveLength(0);
  });

  it("a wrong variant after a right one restarts the repair; other lectures and generated misses are ignored", () => {
    const relapse = { learningJournal: [miss, variant(true, 5000, "s1"), variant(false, 6000, "s1")] };
    expect(schoolMissVariantPlan(relapse, { lectureId: "L", now: 7000 })[0].state).toBe("variant");
    expect(schoolMissVariantPlan({ learningJournal: [miss] }, { lectureId: "other", objectiveIds: [], now: 2000 })).toHaveLength(0);
    expect(schoolMissVariantPlan({ learningJournal: [{ ...miss, source: "quiz" }] }, { lectureId: "L", now: 2000 })).toHaveLength(0);
  });

  it("the missed question becomes that objective's assigned template and answers carry its id", () => {
    const [target] = schoolVariantTargets(schoolMissVariantPlan({ learningJournal: [miss] }, { lectureId: "L", now: 2000 }));
    const esoft = { sourceKind: "examsoft", sourceFile: "ESoft 1", stem: "Which drug causes mydriasis and hypertension in intoxication?", choices: { A: "Cocaine", B: "Heroin" }, correct: "A", objectiveIds: ["o1"] };
    const plan = buildSchoolTemplatePlan({ objectives: [{ id: "o1", objective: "Stimulant intoxication" }], examples: [esoft], schoolVariantTargets: [target] });
    expect(plan[0]).toMatchObject({ templateId: target.id, example: { sourceKind: "missed-school-question", learnerChose: "B", keyed: "A" } });
    const [q] = normalizeQuestions({ questions: [{ stem: "s", choices: { A: "a", B: "b" }, correct: "A", questionPlan: { templateId: target.id } }] });
    expect(q.schoolVariantOf).toBe(target.id);
    expect(variantIdOf(q)).toBe(target.id);
  });
});

describe("IMCQ-first templates for hard quizzes and checkpoints", () => {
  const base = { stem: "A patient has pinpoint pupils and respiratory depression after heroin use. Most likely cause?", choices: { A: "Opioid", B: "Cocaine", C: "Ethanol" }, correct: "A", objectiveIds: ["o1"], answerKeyVerified: true };
  const esoft = { ...base, id: "e1", sourceKind: "examsoft", sourceFile: "ESoft 2" };
  const imcq = { ...base, id: "i1", sourceKind: "imcq", sourceFile: "IMCQ 4", stem: base.stem.replace("A patient", "A 40-year-old patient") };
  it("medium keeps ExamSoft first; hard and checkpoint put IMCQ first", () => {
    const objectives = [{ id: "o1", objective: "Opioid intoxication" }];
    expect(challengeTemplates({ difficulty: "medium" })).toBe(false);
    expect(buildSchoolTemplatePlan({ objectives, examples: [imcq, esoft], difficulty: "medium" })[0].example.sourceKind).toBe("examsoft");
    expect(buildSchoolTemplatePlan({ objectives, examples: [esoft, imcq], difficulty: "hard" })[0].example.sourceKind).toBe("imcq");
    expect(buildSchoolTemplatePlan({ objectives, examples: [esoft, imcq], templatePriority: "imcq" })[0].example.sourceKind).toBe("imcq");
    expect(selectStyleExemplars([esoft, imcq], 1, "hard", { objectives })[0].sourceKind).toBe("imcq");
    expect(selectStyleExemplars([imcq, esoft], 1, "medium", { objectives })[0].sourceKind).toBe("examsoft");
  });
});

describe("unlinked school misses", () => {
  it("are matched to an objective by content", () => {
    const target = { id: "V-x", questionKey: "k", stem: "A man has respiratory depression and pinpoint pupils after heroin. Which receptor mediates this opioid toxicity?", choices: { A: "Mu opioid receptor", B: "Dopamine D2" }, correct: "A", objectiveIds: [] };
    const plan = buildSchoolTemplatePlan({ objectives: [{ id: "o9", objective: "Describe opioid toxicity and the mu opioid receptor" }, { id: "o8", objective: "Describe schizophrenia symptoms" }], examples: [], schoolVariantTargets: [target] });
    expect(plan.find(row => row.objectiveId === "o9").templateId).toBe("V-x");
  });
});

describe("quiz plan makes room for missed-question objectives", async () => {
  const { withVariantObjectives } = await import("../shell/features/objectives/quizLaunch.js");
  it("adds the objective by taking a slot from the fullest one", () => {
    const plan = [{ id: "a", _targetQuestionCount: 3 }];
    const next = withVariantObjectives(plan, [{ id: "a" }, { id: "b" }], [{ id: "V-1", objectiveIds: ["b"] }], 3);
    expect(next.map(o => [o.id, o._targetQuestionCount])).toEqual([["a", 2], ["b", 1]]);
    expect(plan[0]._targetQuestionCount).toBe(3);
    expect(withVariantObjectives(plan, [{ id: "a" }], [{ id: "V-1", objectiveIds: ["a"] }], 3)).toEqual(plan);
  });
});
