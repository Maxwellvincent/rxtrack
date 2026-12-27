import { beforeEach, describe, expect, it, vi } from "vitest";
import { installDomStorage } from "../../../stores/testEnv.js";
import {
  objectiveReasoningScaffolds,
  sortWeakestFirst,
  buildAdaptiveObjectivePlan,
  remainingObjectiveAllocation,
  resolveQuestionCount,
  findLectureForQuiz,
  readExemplars,
  readExemplarsForBlock,
  buildQuizConfig,
  objectivesAsAtoms,
  buildGroundedRecallQuestions,
  startObjectiveQuiz,
  prepareObjectiveQuiz,
  resolveDefaultDifficulty,
  selectAtomsByObjectiveCoverage,
  selectClinicalExamplesForBlock,
  selectExemplarsForBlock,
} from "./quizLaunch.js";

import { applyEvidence } from "../../../stores/learnerEvidence.js";
import { schoolCalibratedConfig } from "../../../engine/schoolDifficulty.js";

const LECTURE_BODY = "Brachial plexus anatomy. ".repeat(20); // well over the 150-char floor

const lectures = [
  { id: "lec1", blockId: "b1", lectureTitle: "Brachial Plexus and Upper Limb", chunks: [{ markdown: LECTURE_BODY }] },
  { id: "lec9", blockId: "b2", lectureTitle: "Brachial Plexus and Upper Limb" },
];

describe("quiz launch decisions", () => {
  it("adds the matching NB1 clinical inventory to lecture quiz configuration", () => {
    const lecture = { id: "nb1-l04", blockId: "nb1", lectureTitle: "Lecture 04 - Meninges and Arteries", chunks: [{ markdown: "Intracranial hemorrhage patterns. ".repeat(10) }] };
    const built = buildQuizConfig({
      objectives: [{ id: "o1", linkedLecId: lecture.id, objective: "Differentiate intracranial hemorrhages" }],
      lectureTitle: lecture.lectureTitle,
      lectureIdHint: lecture.id,
      blockId: "nb1",
      lectures: [lecture],
      questionCount: 5,
    });
    expect(built.config.clinicalCorrelateLibrary.map((entry) => entry.label)).toEqual(expect.arrayContaining([
      "Epidural hemorrhage",
      "Subdural hemorrhage",
      "Subarachnoid hemorrhage",
    ]));
  });

  it("orders the weakest objectives first", () => {
    expect(
      sortWeakestFirst([
        { id: "a", consecutiveCorrect: 3 },
        { id: "b" },
        { id: "c", consecutiveCorrect: 1 },
      ]).map((o) => o.id)
    ).toEqual(["b", "c", "a"]);
  });

  it("prioritizes struggling and developing objectives before untested or mastered ones", () => {
    expect(sortWeakestFirst([
      { id: "mastered", status: "mastered", consecutiveCorrect: 0 },
      { id: "developing", status: "developing", consecutiveCorrect: 0 },
      { id: "untested", status: "untested", consecutiveCorrect: 0 },
      { id: "struggling", status: "struggling", consecutiveCorrect: 4 },
    ]).map((objective) => objective.id)).toEqual(["struggling", "developing", "untested", "mastered"]);
  });

  it("concentrates a 15-question adaptive plan on struggling, then developing objectives", () => {
    const plan = buildAdaptiveObjectivePlan([
      ...Array.from({ length: 5 }, (_, index) => ({ id: `s${index + 1}`, status: "struggling" })),
      ...Array.from({ length: 3 }, (_, index) => ({ id: `d${index + 1}`, status: "developing" })),
      ...Array.from({ length: 4 }, (_, index) => ({ id: `u${index + 1}`, status: "untested" })),
    ], 15);
    const totals = plan.reduce((result, objective) => ({
      ...result,
      [objective._adaptiveStatus]: (result[objective._adaptiveStatus] || 0) + objective._targetQuestionCount,
    }), {});
    expect(totals).toEqual({ struggling: 8, developing: 3, untested: 4 });
    expect(plan.reduce((sum, objective) => sum + objective._targetQuestionCount, 0)).toBe(15);
  });

  it("caps one struggling objective before adding developing work", () => {
    const plan = buildAdaptiveObjectivePlan([
      { id: "repair", status: "struggling" },
      { id: "develop", status: "developing" },
      { id: "new", status: "untested" },
    ], 5);
    expect(plan.map((objective) => [objective.id, objective._targetQuestionCount])).toEqual([
      ["repair", 3], ["develop", 1], ["new", 1],
    ]);
  });

  it("keeps an explicit exam-coverage focus ahead of the general weakness order", () => {
    expect(sortWeakestFirst([
      { id: "repair", status: "struggling", _focusPriority: 1 },
      { id: "coverage", status: "untested", _focusPriority: 0 },
    ]).map((objective) => objective.id)).toEqual(["coverage", "repair"]);
  });

  it("resolves the question count the way App did", () => {
    expect(resolveQuestionCount("all", 27)).toBe(27);
    expect(resolveQuestionCount(null, 27)).toBe(10);
    expect(resolveQuestionCount(null, 4)).toBe(4);
    expect(resolveQuestionCount(3, 27)).toBe(3);
    expect(resolveQuestionCount(0, 27)).toBe(1);
  });

  it("matches a lecture by title fragment within the block only", () => {
    expect(findLectureForQuiz(lectures, "b1", "Brachial Plexus and Upper Limb")?.id).toBe("lec1");
    expect(findLectureForQuiz(lectures, "b3", "Brachial Plexus and Upper Limb")).toBeNull();
    expect(findLectureForQuiz(lectures, "b1", "")).toBeNull();
  });

  it("builds a config with the lecture text and the weakest objectives", () => {
    const { config, lectureId } = buildQuizConfig({
      objectives: [
        { id: "a", objective: "Strong one.", consecutiveCorrect: 5 },
        { id: "b", objective: "Weak one." },
      ],
      lectureTitle: "Brachial Plexus and Upper Limb",
      blockId: "b1",
      lectures,
      questionCount: 1,
    });

    expect(config.objectives.map((o) => o.id)).toEqual(["b"]);
    expect(config.lectureText).toContain("Brachial plexus anatomy");
    expect(config.count).toBe(1);
    expect(config.objectives[0]._targetQuestionCount).toBe(1);
    expect(lectureId).toBe("lec1");
  });

  it("uses an exact lecture id hint instead of an ambiguous matching title", () => {
    const target = { id: "lec-target", blockId: "b1", lectureTitle: "Brachial Plexus and Upper Limb II", chunks: [{ markdown: "TARGET SOURCE " + LECTURE_BODY }] };
    const { config, lectureId } = buildQuizConfig({
      objectives: [{ id: "o-target", linkedLecId: "lec-target", objective: "Target objective." }],
      lectureTitle: "Brachial Plexus and Upper Limb",
      lectureIdHint: "lec-target",
      blockId: "b1",
      lectures: [lectures[0], target],
      questionCount: 1,
    });
    expect(lectureId).toBe("lec-target");
    expect(config.lectureText).toContain("TARGET SOURCE");
  });

  it("refuses to launch with no objectives", () => {
    expect(buildQuizConfig({ objectives: [], blockId: "b1" }).error).toBeTruthy();
  });
});

describe("exemplars", () => {
  beforeEach(() => installDomStorage());

  it("reads uploaded exam-bank questions and ignores malformed ones", () => {
    localStorage.setItem(
      "rxt-question-banks",
      JSON.stringify({ exam1: [{ stem: "Q?", choices: { A: "a" } }, { stem: "no choices" }] })
    );
    expect(readExemplars()).toHaveLength(1);
    localStorage.setItem("rxt-question-banks", "not json");
    expect(readExemplars()).toEqual([]);
  });
});

describe("curriculum-wide exemplars", () => {
  beforeEach(() => installDomStorage());

  it("returns ExamSoft and IMCQ exemplars from every uploaded block", () => {
    localStorage.setItem(
      "rxt-question-banks",
      JSON.stringify({
        "b1-exam.pdf": [{ stem: "B1 Q?", choices: { A: "a" } }],
        "b2-exam.pdf": [{ stem: "B2 Q?", choices: { A: "a" } }],
      })
    );
    localStorage.setItem(
      "rxt-question-bank-meta",
      JSON.stringify({
        m1: { filename: "b1-exam.pdf", blockId: "b1", uploadedAt: 1 },
        m2: { filename: "b2-exam.pdf", blockId: "b2", uploadedAt: 2 },
      })
    );

    const result = readExemplarsForBlock(null, "b1");
    expect(result.map((question) => question.stem)).toEqual(["B1 Q?", "B2 Q?"]);
  });

  it("still uses an earlier block when the active block has no upload", () => {
    localStorage.setItem(
      "rxt-question-banks",
      JSON.stringify({
        "b2-exam.pdf": [{ stem: "B2 Q?", choices: { A: "a" } }],
      })
    );
    localStorage.setItem(
      "rxt-question-bank-meta",
      JSON.stringify({
        m2: { filename: "b2-exam.pdf", blockId: "b2", uploadedAt: 2 },
      })
    );

    const result = readExemplarsForBlock(null, "b1");
    expect(result.map((question) => question.stem)).toEqual(["B2 Q?"]);
  });

  it("joins reviewed source-depth measurements back onto style exemplars",()=>{
    localStorage.setItem("rxt-question-banks",JSON.stringify({"school.pdf":[{id:"q1",stem:"A reviewed case?",choices:{A:"a",B:"b"},correct:"A"}]}));
    localStorage.setItem("rxt-question-bank-meta",JSON.stringify({m:{filename:"school.pdf",blockId:"b1",sourceKind:"examsoft"}}));
    localStorage.setItem("rxt-question-bank-analysis-v1:school.pdf",JSON.stringify({items:[{id:"q1",orderLevel:"second-order",
      reasoningSteps:["Interpret clue","Apply relationship"],reasoningBasis:"Exact decisive clinical clue",reasoningDepthStatus:"ai-reviewed"}]}));
    expect(readExemplarsForBlock(null,"b1")[0]).toMatchObject({sourceOrderLevel:"second-order",
      sourceReasoningSteps:["Interpret clue","Apply relationship"],sourceDepthReviewStatus:"ai-reviewed"});
  });

  it("scopes clinical prior-question evidence to the active block", () => {
    const examples = [
      { stem: "DM question", choices: { A: "a" }, blockId: "dm" },
      { stem: "ER question", choices: { A: "a" }, blockId: "er" },
    ];
    expect(selectClinicalExamplesForBlock(examples, "dm").map((q) => q.stem)).toEqual(["DM question"]);
  });

  it("includes banks filed elsewhere that linking found were taught in the block", () => {
    const [row] = selectExemplarsForBlock({ "IMCQ 7": [{ stem: "IMCQ?", choices: { A: "a" }, blockId: "cbse-prep" }] }, {
      m: { filename: "IMCQ 7", blockId: "cbse-prep", mappingProgress: { scope: { homeBlockId: "nb3" } } },
    });
    expect(row).toMatchObject({ blockId: "cbse-prep", linkedBlockId: "nb3" });
    expect(selectClinicalExamplesForBlock([row], "nb3")).toHaveLength(1);
    expect(selectClinicalExamplesForBlock([row], "nb2")).toHaveLength(0);
  });

  it("includes banks marked as the block's exam material though taught in another block", () => {
    const [row] = selectExemplarsForBlock({ "IMCQ 8": [{ stem: "MLF?", choices: { A: "a" } }] }, {
      m: { filename: "IMCQ 8", blockId: "cbse-prep", examBlockIds: ["nb3"], mappingProgress: { scope: { homeBlockId: "nb2" } } },
    });
    expect(row).toMatchObject({ linkedBlockId: "nb2", examBlockIds: ["nb3"] });
    expect(selectClinicalExamplesForBlock([row], "nb3")).toHaveLength(1);
    expect(selectClinicalExamplesForBlock([row], "nb2")).toHaveLength(1);
    expect(selectClinicalExamplesForBlock([row], "nb1")).toHaveLength(0);
  });
});

describe("startObjectiveQuiz", () => {
  const question = {
    stem: "A 24-year-old presents with weakness. Which nerve?",
    choices: { A: "Axillary", B: "Radial", C: "Ulnar", D: "Median" },
    correct: "A",
    explanation: "Axillary nerve.",
  };

  it("generates from the lecture when there is lecture text", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [question] });

    const result = await startObjectiveQuiz(
      {
        objectives: [{ id: "a", objective: "Describe the brachial plexus." }],
        lectureTitle: "Brachial Plexus and Upper Limb",
        blockId: "b1",
        lectures,
      },
      { callAIJSON, skipQuestionAudit: true }
    );

    expect(result.questions).toHaveLength(1);
    expect(result.lectureId).toBe("lec1");
    const prompt = callAIJSON.mock.calls[0][1];
    expect(prompt).toContain("Brachial plexus anatomy");
    expect(prompt).toContain("Describe the brachial plexus.");
  });

  it("does not promote objective wording to factual source when lecture evidence is missing", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [question] });

    const result = await startObjectiveQuiz(
      {
        objectives: [{ id: "a", code: "SOM-1", objective: "Describe the brachial plexus." }],
        lectureTitle: "Imported objectives",
        blockId: "b1",
        lectures: [],
      },
      { callAIJSON, skipQuestionAudit: true }
    );

    expect(result.questions).toEqual([]);
    expect(result.error).toContain("Not enough lecture text");
    expect(callAIJSON).not.toHaveBeenCalled();
  });

  it("maps objectives to atoms and drops text-less ones", () => {
    expect(objectivesAsAtoms([{ id: "a", text: "One." }, { id: "b" }])).toEqual([
      { type: "objective", term: "a", content: "One.", objectiveIds: ["a"] },
    ]);
  });

  it("reports the generator's error instead of throwing", async () => {
    const callAIJSON = vi.fn().mockRejectedValue(new Error("model down"));
    const result = await startObjectiveQuiz(
      { objectives: [{ id: "a", objective: "One." }], blockId: "b1", lectures: [], lectureText: "Actual explanatory lecture source. ".repeat(12) },
      { callAIJSON, skipQuestionAudit: true }
    );
    expect(result.error).toBe("model down");
    expect(result.questions).toEqual([]);
  });
});

describe("prepareObjectiveQuiz", () => {
  it("reports targeted objectives that got no question so thin lecture text can be flagged", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    const recordSourceGaps = vi.fn();
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "a", objective: "Describe caloric testing in coma." }, { id: "b", objective: "Predict the doll's head response." }],
        lectureText: "Pupils and posture in the comatose patient. ".repeat(20), generationVersion: "v2", questionCount: 2 },
      { callAIJSON, prepareBatchSize: 2, prepareConcurrency: 1, maxPrepareAttempts: 2, skipQuestionAudit: true, recordSourceGaps }
    );
    expect(result.questions).toEqual([]);
    expect(result.sourceGaps.missed.map(row => row.id).sort()).toEqual(["a", "b"]);
    expect(recordSourceGaps).toHaveBeenCalledWith(result.sourceGaps);
  });
  it("retries an empty spare-candidate response at the exact three-slot target", async () => {
    const questions = [
      { stem: "A patient develops reduced gastric acid secretion after receiving a histamine receptor antagonist. Which intracellular change accounts for this response?", choices: { A: "Reduced cyclic AMP", B: "Increased calcium" }, correct: "A" },
      { stem: "A fasting patient receives stimulation of the vagus nerve. Pancreatic fluid secretion rises markedly. Which autonomic pathway accounts for this observation?", choices: { A: "Parasympathetic stimulation", B: "Sympathetic stimulation" }, correct: "A" },
      { stem: "A patient with renal artery narrowing develops hypertension and elevated aldosterone concentrations. Which circulating signal links reduced perfusion to adrenal secretion?", choices: { A: "Angiotensin II", B: "Insulin" }, correct: "A" },
    ];
    const callAIJSON = vi.fn().mockResolvedValueOnce({ questions: [] }).mockResolvedValueOnce({ questions: [] }).mockResolvedValue({ questions });
    const onAccepted = vi.fn();
    const result = await prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Source", content: "Histamine, vagal signaling and angiotensin regulate physiological responses." }], questionCount: 3 },
      { callAIJSON, prepareBatchSize: 3, reviewBatchSize: 3, prepareSpareCandidates: 2, prepareConcurrency: 1, maxPrepareAttempts: 2, skipQuestionAudit: true, onAccepted }
    );
    expect(callAIJSON).toHaveBeenCalledTimes(3);
    expect(callAIJSON.mock.calls[1][1]).toContain("5 distinct candidate routes for 3 missing slots");
    expect(callAIJSON.mock.calls[2][1]).not.toContain("5 distinct candidate routes");
    expect(callAIJSON.mock.calls[2][1]).toContain("Aim to write exactly 3 NEW");
    expect(result.questions).toHaveLength(3);
    expect(result.incomplete).toBe(false);
    expect(onAccepted.mock.calls.flatMap(call => call[0])).toHaveLength(3);
  });
  it("writes a share of a lecture quiz with an earlier partner lecture and counts only grounded cross items", async () => {
    const findings = ["ataxia of the left arm", "loss of vibration in the right leg", "tongue deviation to the left", "weakness of the right hand", "absent jaw jerk", "diplopia on lateral gaze", "hoarseness and dysphagia", "facial droop sparing the forehead"];
    const answers = ["Dorsal column", "Medial lemniscus", "Hypoglossal nucleus", "Corticospinal tract", "Trigeminal motor nucleus", "Abducens nucleus", "Nucleus ambiguus", "Corticobulbar fibers"];
    let n = 0;
    const callAIJSON = vi.fn(async () => { const i = n++ % findings.length; return { questions: [{ stem: `A patient develops ${findings[i]} after a small vascular lesion in an unfamiliar location. Which structure accounts for this presentation?`, choices: { A: answers[i], B: answers[(i + 1) % answers.length] }, correct: "A" }] }; });
    const partner = { id: "nb44", title: "NB 44 Spinal cord", text: "The anterior spinal artery supplies the ventral two-thirds of the cord. ".repeat(4), objectives: [{ id: "o44", objective: "Describe cord blood supply" }] };
    const result = await prepareObjectiveQuiz(
      { objectives: [], lectureTitle: "NB 45 Brainstem", lectureText: "The medial lemniscus carries vibration from the contralateral body. ".repeat(6), atoms: [{ term: "Source", content: "The medial lemniscus carries vibration." }], questionCount: 5, crossLecturePartner: partner, crossLectureShare: 0.2 },
      { callAIJSON, prepareBatchSize: 1, maxPrepareAttempts: 8, skipQuestionAudit: true }
    );
    const crossPrompts = callAIJSON.mock.calls.map(call => call[1]).filter(prompt => /CROSS-LECTURE INTEGRATION/.test(prompt));
    expect(crossPrompts.length).toBeGreaterThan(0);
    expect(crossPrompts.length).toBeLessThanOrEqual(2);
    expect(crossPrompts[0]).toContain("PARTNER LECTURE — NB 44 Spinal cord");
    expect(crossPrompts[0]).toContain('"id":"o44"');
    // No independent review ran, so no item can prove quotes from both lectures.
    expect(result.questions.some(q => q.crossLecture)).toBe(false);
    expect(result.questions).toHaveLength(5);
  });
  it("reallocates slots after the writer reports an unsupported objective", async () => {
    const question = { stem: "A patient has a new finding after a selective physiologic change. Which downstream response follows from the supplied lecture relationship?", choices: { A: "Supported response", B: "Alternative response" }, correct: "A" };
    const callAIJSON = vi.fn()
      .mockResolvedValueOnce({ questions: [], shortfall: "No supplied lecture evidence supports objective unsupported." })
      .mockResolvedValue({ questions: [question] });
    await prepareObjectiveQuiz(
      { objectives: [{ id: "unsupported", objective: "Explain a source-missing relationship" }, { id: "supported", objective: "Explain a supported relationship" }, { id: "other", objective: "Explain another supported relationship" }], atoms: [{ term: "Source", content: "A supported relationship produces a measurable downstream response." }], questionCount: 2, plannedCount: 2, generationVersion: "v1" },
      { callAIJSON, prepareBatchSize: 2, reviewBatchSize: 1, maxPrepareAttempts: 2, skipQuestionAudit: true }
    );
    expect(callAIJSON.mock.calls).toHaveLength(2);
    expect(callAIJSON.mock.calls[1][1]).not.toContain('"id":"unsupported"');
    expect(callAIJSON.mock.calls[1][1]).toContain('"id":"supported"');
  });
  it("refills only missing slots by default without extra draft candidates", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    await prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Source", content: "Actual explanatory lecture evidence." }], questionCount: 2 },
      { callAIJSON, prepareBatchSize: 5, reviewBatchSize: 5, maxPrepareAttempts: 2, skipQuestionAudit: true }
    );
    expect(callAIJSON).toHaveBeenCalledTimes(2);
    expect(callAIJSON.mock.calls[1][1]).not.toContain("distinct candidate routes");
    expect(callAIJSON.mock.calls[1][1]).toContain("2");
  });
  it("does not spend a retry while the remaining slots are reserved by an in-flight review", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    const result = await prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Source", content: "Actual explanatory lecture evidence." }], questionCount: 5 },
      { callAIJSON, prepareBatchSize: 5, prepareConcurrency: 2, maxPrepareAttempts: 2, skipQuestionAudit: true }
    );
    expect(callAIJSON).toHaveBeenCalledTimes(2);
    expect(result.incomplete).toBe(true);
  });
  it("refills after malformed bridge JSON instead of treating it as an outage", async () => {
    const callAIJSON = vi.fn().mockRejectedValueOnce(new Error("bridge reply was not valid or repairable JSON")).mockResolvedValue({ questions: [] });
    await prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Source", content: "Actual explanatory lecture evidence." }], questionCount: 5 },
      { callAIJSON, maxPrepareAttempts: 2, skipQuestionAudit: true }
    );
    expect(callAIJSON).toHaveBeenCalledTimes(2);
  });

  it("persists a completed batch and refills its slot while another batch is pending", async () => {
    const pending = [];
    const callAIJSON = vi.fn().mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    const onAccepted = vi.fn();
    const preparation = prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Histamine", content: "Histamine stimulates cyclic AMP in parietal cells." }], questionCount: 10 },
      { callAIJSON, prepareConcurrency: 2, maxPrepareAttempts: 3, skipQuestionAudit: true, onAccepted }
    );
    await Promise.resolve();
    pending[0]({ questions: [{ stem: "A patient develops reduced gastric acid secretion after a histamine receptor antagonist. Which signaling mechanism accounts for this finding?", choices: { A: "Reduced cyclic AMP", B: "Increased calcium", C: "Nuclear transcription", D: "Increased chloride transport" }, correct: "A" }] });
    await vi.waitFor(() => expect(callAIJSON).toHaveBeenCalledTimes(3));
    expect(onAccepted).toHaveBeenCalledOnce();
    pending[1]({ questions: [] });
    pending[2]({ questions: [] });
    expect((await preparation).questions).toHaveLength(1);
  });

  it("merges overlapping parallel outputs once without exceeding the requested count", async () => {
    const question = { stem: "A patient develops reduced gastric acid secretion after a histamine receptor antagonist. Which signaling mechanism accounts for this finding?",
      choices: { A: "Reduced cyclic AMP", B: "Increased calcium", C: "Nuclear transcription", D: "Increased chloride transport" }, correct: "A" };
    const onAccepted = vi.fn();
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [question] });
    const result = await prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Histamine", content: "Histamine stimulates cyclic AMP in parietal cells." }], questionCount: 10 },
      { callAIJSON, prepareConcurrency: 2, maxPrepareAttempts: 2, skipQuestionAudit: true, onAccepted }
    );
    expect(result.questions).toHaveLength(1);
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(callAIJSON).toHaveBeenCalledTimes(2);
  });

  it("starts two independent batches before awaiting either and preserves provider errors", async () => {
    const pending = [];
    const callAIJSON = vi.fn().mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    const preparation = prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Source", content: "Lecture evidence." }], questionCount: 10 },
      { callAIJSON, prepareConcurrency: 2, maxPrepareAttempts: 2, skipQuestionAudit: true }
    );
    await Promise.resolve();
    expect(callAIJSON).toHaveBeenCalledTimes(2);
    for (const resolve of pending) resolve({ error: "provider unavailable" });
    const result = await preparation;
    expect(result.questions).toEqual([]);
    expect(result.error).toMatch(/provider unavailable/);
    expect(result.incomplete).toBe(true);
  });

  it("dispatches all three five-question batches before waiting on a cloud-capable route", async () => {
    const pending = [];
    const callAIJSON = vi.fn().mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    const preparation = prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Source", content: "Lecture evidence." }], questionCount: 15 },
      { callAIJSON, prepareConcurrency: 3, prepareBatchSize: 5, maxPrepareAttempts: 3, skipQuestionAudit: true }
    );
    await Promise.resolve();
    expect(callAIJSON).toHaveBeenCalledTimes(3);
    for (const resolve of pending) resolve({ error: "provider unavailable" });
    const result = await preparation;
    expect(result.incomplete).toBe(true);
    expect(callAIJSON).toHaveBeenCalledTimes(3);
  });

  it("tries later objectives when the first group produces no usable questions", async () => {
    const objectives = Array.from({ length: 15 }, (_, index) => ({
      id: `rotation-${index + 1}`, objective: `Explain source relationship ${index + 1}.`,
    }));
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    const result = await prepareObjectiveQuiz(
      { objectives, atoms: [{ term: "Source", content: "Lecture evidence." }], questionCount: 15, generationVersion: "v2" },
      { callAIJSON, skipQuestionAudit: true }
    );
    expect(result.incomplete).toBe(true);
    const prompts = callAIJSON.mock.calls.map(call => call[1]);
    expect(prompts[0]).toContain("[rotation-1]");
    expect(prompts[1]).toContain("[rotation-4]");
    expect(prompts[2]).toContain("[rotation-7]");
    expect(callAIJSON).toHaveBeenCalledTimes(5);
  });

  it.each([[4, 1], [2, 1], [4, 2]])("fills 15 slots with %i candidates per round and concurrency %i", async (yieldPerRound, prepareConcurrency) => {
    const contexts = [
      "postprandial intestinal motility after vagal stimulation",
      "sphincter contraction after sympathetic discharge",
      "pancreatic secretion following cholecystokinin release",
      "gastric accommodation after a meal",
      "colonic mass movement after waking",
      "salivary secretion during parasympathetic activation",
      "biliary emptying after a fatty meal",
      "small-bowel peristalsis after luminal distention",
      "gastric acid secretion after histamine exposure",
      "ileocecal valve tone during sympathetic activation",
      "rectal relaxation during the defecation reflex",
      "intestinal blood flow after local metabolite accumulation",
      "submucosal secretion after mucosal stimulation",
      "myenteric contraction after stretch",
      "lower esophageal sphincter relaxation during swallowing",
    ];
    const objectives = contexts.map((context, index) => ({
      id: `o${index + 1}`,
      objective: `Explain ${context}.`,
    }));
    const made = (index) => ({
      stem: `An investigator measures ${contexts[index]} while intrinsic enteric circuits remain intact. Which neural mechanism most directly accounts for this observation?`,
      choices: { A: `Supported route ${index}A`, B: `Alternative route ${index}B`, C: `Adjacent route ${index}C`, D: `Unrelated route ${index}D` },
      correct: "A",
      explanation: `Supported route ${index}A directly explains ${contexts[index]} using the supplied autonomic mechanism.`,
      objectiveIds: [`o${index + 1}`],
    });
    let round = 0;
    const callAIJSON = vi.fn().mockImplementation(() => {
      const start = round * yieldPerRound;
      round += 1;
      return { questions: contexts.slice(start, start + yieldPerRound).map((_, offset) => made(start + offset)) };
    });
    const result = await prepareObjectiveQuiz(
      { objectives, atoms: [{ term: "Mechanism", content: "A supported mechanism." }], questionCount: 15 },
      { callAIJSON, skipQuestionAudit: true, prepareConcurrency }
    );
    expect(callAIJSON).toHaveBeenCalledTimes(Math.ceil(15 / yieldPerRound));
    expect(result.questions).toHaveLength(15);
    expect(result.incomplete).toBe(false);
  });

  it("allows repeated questions for the same objective when the stems and concepts differ", async () => {
    const questions = [
      { stem: "A receptor mutation changes the first messenger response. Which mechanism explains the finding?", choices: { A: "Gs activation", B: "Gi inhibition", C: "Ion channel opening", D: "Nuclear binding" }, correct: "A", objectiveIds: ["o1"], topic: "receptor signaling" },
      { stem: "After a meal, a patient has delayed enzyme secretion despite normal hormone levels. Which pathway is impaired?", choices: { A: "Vagal reflex", B: "Bile storage", C: "Pancreatic duct response", D: "Gastric accommodation" }, correct: "C", objectiveIds: ["o1"], topic: "postprandial secretion" },
      { stem: "A transporter is blocked at the apical membrane, reducing nutrient uptake. Which consequence follows?", choices: { A: "Lower portal delivery", B: "Increased filtration", C: "Reduced ventilation", D: "Higher muscle uptake" }, correct: "A", objectiveIds: ["o1"], topic: "apical transport" },
    ];
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Explain one." }], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 3 },
      { callAIJSON: vi.fn().mockResolvedValue({ questions }), skipQuestionAudit: true }
    );
    expect(result.incomplete).toBe(false);
    expect(result.questions).toHaveLength(3);
  });

  it("keeps distinct answer concepts within a shared topic", async () => {
    const questions = [
      "A patient with the first clinical presentation is evaluated. Which mechanism best explains the finding?",
      "A patient with a second clinical presentation is evaluated. Which mechanism best explains the finding?",
      "A patient with a third clinical presentation is evaluated. Which mechanism best explains the finding?",
    ].map((stem, index) => ({
      stem,
      choices: { A: ["Receptor activation", "Second messenger degradation", "Downstream protein phosphorylation"][index], B: "Mechanism B", C: "Mechanism C", D: "Mechanism D" },
      correct: "A",
      objectiveIds: ["o1"],
      topic: "shared metabolic pathway",
      explanation: `Application ${index + 1}.`,
    }));
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Apply one pathway." }], atoms: [{ term: "Pathway", content: "One fact." }], questionCount: 3 },
      { callAIJSON: vi.fn().mockResolvedValue({ questions }), skipQuestionAudit: true }
    );
    expect(result.incomplete).toBe(false);
    expect(result.questions).toHaveLength(3);
  });

  it("reports a shortfall instead of launching generic substitutes", async () => {
    const made = (label) => ({ stem: `${label}?`, choices: { A: "One", B: "Two", C: "Three", D: "Four" }, correct: "A" });
    const callAIJSON = vi.fn()
      .mockResolvedValueOnce({ questions: [made("Q1"), made("Q2"), made("Q3")] })
      .mockResolvedValueOnce({ reviews: [
        { index: 0, approved: true, issues: [] },
        { index: 1, approved: false, issues: ["weak_explanation"] },
        { index: 2, approved: true, issues: [] },
      ] })
      .mockResolvedValueOnce({ questions: [made("Q4")] })
      .mockResolvedValueOnce({ reviews: [{ index: 0, approved: true, issues: [] }] });
    const progress = [];
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Explain one." }], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 3 },
      { callAIJSON, skipQuestionAudit: true },
      (entry) => progress.push(entry)
    );
    expect(result.questions).toHaveLength(1);
    expect(result.incomplete).toBe(true);
    expect(progress.at(-1)).toMatchObject({ ready: 1, requested: 3 });
  });

  it("says what the writer reported when preparation pauses", async () => {
    const callAIJSON = vi.fn()
      .mockResolvedValueOnce({ questions: [], shortfall: "The supplied lecture evidence does not state o1 management." })
      .mockResolvedValue({ questions: [] });
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Describe management." }, { id: "o2", objective: "Explain two." }], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 1, generationVersion: "v2" },
      { callAIJSON, skipQuestionAudit: true, maxEmptyRounds: 2 }
    );
    expect(result.questions).toEqual([]);
    expect(result.error).toMatch(/Writer said: .*does not state o1 management/);
  });

  it("reports a provider failure without grounded recall substitution", async () => {
    const callAIJSON = vi.fn().mockRejectedValue(new Error("provider unavailable"));
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Explain one." }], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 10 },
      { callAIJSON, maxPrepareAttempts: 1, skipQuestionAudit: true }
    );
    expect(result.incomplete).toBe(true);
    expect(result.questions).toEqual([]);
    expect(result.error).toMatch(/Only 0\/10.*provider unavailable/);
  });

  it("reports V2 provider failure without publishing recall substitutes", async () => {
    const onAccepted = vi.fn();
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Explain one." }], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 10, generationVersion: "v2" },
      { callAIJSON: vi.fn().mockRejectedValue(new Error("provider unavailable")), onAccepted }
    );
    expect(result.incomplete).toBe(true);
    expect(result.questions).toEqual([]);
    expect(result.error).toMatch(/Only 0\/10.*provider unavailable/);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("keeps accepted V2 questions when retries run short without filling with recall", async () => {
    const onAccepted = vi.fn();
    const callAIJSON = vi.fn()
      .mockResolvedValueOnce({ questions: [{ stem: "Which pathway accounts for the supplied findings?", choices: { A: "One", B: "Two", C: "Three", D: "Four" }, correct: "A" }] })
      .mockRejectedValue(new Error("provider unavailable"));
    const result = await prepareObjectiveQuiz(
      { objectives: [], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 2, generationVersion: "v2" },
      { callAIJSON, onAccepted, skipQuestionAudit: true }
    );
    expect(result.incomplete).toBe(true);
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0].generationVersion).toBe("v2");
    expect(result.questions[0].generationMode).not.toBe("grounded-fallback");
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(callAIJSON).toHaveBeenCalledTimes(2);
  });

  it("shares a preparation deadline across calls and stops refill after it expires", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const callAIJSON = vi.fn().mockImplementation(async (...params) => {
      expect(params[6].timeoutMs).toBe(100);
      now.mockReturnValue(1101);
      return { questions: [] };
    });
    try {
      const result = await prepareObjectiveQuiz(
        { objectives: [], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 2, generationVersion: "v2" },
        { callAIJSON, maxPreparationMs: 100, skipQuestionAudit: true }
      );
      expect(callAIJSON).toHaveBeenCalledOnce();
      expect(result.incomplete).toBe(true);
      expect(result.reason).toMatch(/time budget/);
    } finally {
      now.mockRestore();
    }
  });

  it("builds credit-independent questions only from uploaded facts", () => {
    const questions = buildGroundedRecallQuestions({
      atoms: [
        { term: "Insulin", content: "Promotes GLUT4 translocation in skeletal muscle.", objectiveIds: ["o1"] },
        { term: "Glucagon", content: "Promotes hepatic glycogenolysis.", objectiveIds: ["o2"] },
      ],
      count: 4,
    });
    expect(questions).toHaveLength(4);
    expect(questions.every((question) => question.generationMode === "grounded-fallback")).toBe(true);
    expect(questions.every((question) => question.qualityAudit.status === "source-grounded")).toBe(true);
    expect(questions.every((question) => question.explanation.includes(":"))).toBe(true);
    expect(questions.every((question) => !question.stem.includes(".?"))).toBe(true);
    expect(questions[0].stem).not.toContain("finding: Insulin promotes");
    expect(questions.every((question) => !/\b(?:a|the) lecture\b/i.test(question.stem))).toBe(true);
  });

  it("spreads fallback questions across distinct concepts before revisiting one", () => {
    const questions = buildGroundedRecallQuestions({
      atoms: [
        { term: "Insulin", content: "Increases GLUT4 translocation." },
        { term: "Insulin", content: "Inhibits hormone-sensitive lipase." },
        { term: "Glucagon", content: "Promotes hepatic glycogenolysis." },
      ],
      count: 3,
    });
    expect(questions.map((question) => question.topic)).toEqual(["Insulin", "Glucagon", "Insulin"]);
  });

  it("keeps searching grounded variants after early stems were already used", () => {
    const atoms = Array.from({ length: 7 }, (_, index) => ({
      term: `Fact ${index + 1}`,
      content: `Uploaded lecture statement ${index + 1}.`,
    }));
    const first = buildGroundedRecallQuestions({ atoms, count: 2 });
    const questions = buildGroundedRecallQuestions({
      atoms,
      count: 10,
      avoidStems: first.map((question) => question.stem),
    });
    expect(questions).toHaveLength(10);
    expect(questions.every((question) => !first.some((old) => old.stem === question.stem))).toBe(true);
  });

  it("returns a usable verified partial rather than blocking launch", async () => {
    const made = (label) => ({ stem: `A patient with ${label} syndrome presents after a distinct exposure causing ${label} laboratory abnormalities and ${label} physical findings. Additional testing confirms ${label} pathway dysfunction. Which mechanism best explains this ${label} presentation?`, choices: { A: `${label} mechanism`, B: `${label} receptor defect` }, correct: "A", explanation: "Because." });
    const routes = [
      "thyroid iodine organification", "adrenal cortisol synthesis", "pancreatic insulin secretion",
      "hepatic glycogen breakdown", "muscle glucose transport", "renal bicarbonate handling",
      "intestinal lipid absorption", "mitochondrial electron transfer", "pituitary prolactin inhibition",
    ];
    const atoms = [{ term: "Only fact", content: "Only uploaded statement." }];
    const exhaustedFallbackStems = buildGroundedRecallQuestions({ atoms, count: 10 }).map((question) => question.stem);
    const callAIJSON = vi.fn()
      .mockResolvedValueOnce({ questions: routes.map(made) })
      .mockResolvedValueOnce({ reviews: Array.from({ length: 9 }, (_, index) => ({ index, approved: true, issues: [] })) });
    const result = await prepareObjectiveQuiz(
      { objectives: [], atoms, questionCount: 10, avoidStems: exhaustedFallbackStems },
      { callAIJSON, maxPrepareAttempts: 1, skipQuestionAudit: true }
    );
    expect(result.error).toBeUndefined();
    expect(result.incomplete).toBe(true);
    expect(result.questions).toHaveLength(9);
    expect(result.warning).toMatch(/Starting with 9 prepared questions/);
  });

  it("continues after a fully rejected replacement batch", async () => {
    const made = (label) => ({ stem: `A patient with ${label} syndrome presents after a distinct exposure causing ${label} laboratory abnormalities and ${label} physical findings. Additional testing confirms ${label} pathway dysfunction. Which mechanism best explains this ${label} presentation?`, choices: { A: `${label} mechanism`, B: `${label} receptor defect` }, correct: "A", explanation: "Because." });
    const callAIJSON = vi.fn()
      .mockResolvedValueOnce({ questions: [made("alpharoute")] })
      .mockResolvedValueOnce({ questions: [] })
      .mockResolvedValueOnce({ questions: [made("betaroute")] })
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Explain one." }], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 2 },
      { callAIJSON, maxPrepareAttempts: 3, skipQuestionAudit: true }
    );
    expect(result.incomplete).toBe(true);
    expect(result.questions.length).toBeGreaterThan(0);
  });

  it("repairs wholly rejected batches with precise feedback before fresh refills", async () => {
    const prompts = [];
    const q = { stem: "A patient's aqueduct is narrowed while cerebrospinal fluid production continues. Imaging demonstrates upstream pressure. Which ventricular change is expected?", choices: { A: "Upstream expansion", B: "Upstream collapse", C: "No change", D: "Isolated fourth ventricle expansion" }, correct: "A", objectiveIds: ["o1"] };
    const callAIJSON = vi.fn(async (_system, prompt) => {
      prompts.push(prompt);
      if (prompt.startsWith("Independently audit")) return { reviews: [{ index: 0, approved: false, issues: ["answer_choice_shortcut"], rationale: "The named intermediate gives away the key; ask for its downstream prediction instead." }] };
      return { questions: [q] };
    });
    await prepareObjectiveQuiz({ objectives: [{ id: "o1", objective: "Analyze CSF obstruction" }], atoms: [{ term: "Aqueduct", content: "Aqueduct obstruction prevents passage into the fourth ventricle." }], questionCount: 3, generationVersion: "v2" }, { callAIJSON, maxPrepareAttempts: 2 });
    const drafts = prompts.filter(p => !p.startsWith("Independently audit") && !p.startsWith("Repair every"));
    const repairs = prompts.filter(p => p.startsWith("Repair every"));
    expect(drafts).toHaveLength(2);
    expect(drafts[1]).toContain("The named intermediate gives away the key");
    expect(repairs).toHaveLength(2);
    expect(repairs[0]).toContain("The named intermediate gives away the key");
  });

  it("treats unverifiable claimed approvals as retryable quality failures", async () => {
    const q = { stem: "A patient's aqueduct is narrowed while cerebrospinal fluid production continues. Imaging demonstrates upstream pressure. Which ventricular change is expected?", choices: { A: "Upstream expansion", B: "Upstream collapse", C: "No change", D: "Isolated fourth ventricle expansion" }, correct: "A", objectiveIds: ["o1"] };
    const callAIJSON = vi.fn(async (_system, prompt) => prompt.startsWith("Independently audit")
      ? { reviews: [{ index: 0, approved: true, objectiveAligned: true, issues: [], reasoning: { orderLevel: "second-order", connectedChain: true, singleEndpoint: true, choiceShortcut: false, allStepsRequired: true, steps: ["Locate obstruction", "Predict upstream enlargement"], sourceQuotes: ["A fabricated quotation absent from the lecture"] } }] }
      : { questions: [q] });
    const result = await prepareObjectiveQuiz({ objectives: [{ id: "o1", objective: "Analyze CSF obstruction" }], atoms: [{ term: "Aqueduct", content: "Aqueduct obstruction prevents passage into the fourth ventricle." }], questionCount: 3, generationVersion: "v2" }, { callAIJSON, maxPrepareAttempts: 2 });
    const drafts = callAIJSON.mock.calls.map(c => c[1]).filter(p => !p.startsWith("Independently audit"));
    expect(drafts).toHaveLength(2);
    expect(drafts[1]).toContain("exact contiguous lecture excerpts");
    expect(result.questions).toHaveLength(0);
  });

  it("treats a review reply missing an item as retryable, not a provider outage", async () => {
    const q = { stem: "A patient's aqueduct is narrowed while cerebrospinal fluid production continues. Imaging demonstrates upstream pressure. Which ventricular change is expected?", choices: { A: "Upstream expansion", B: "Upstream collapse", C: "No change", D: "Isolated fourth ventricle expansion" }, correct: "A", objectiveIds: ["o1"] };
    const callAIJSON = vi.fn(async (_system, prompt) => prompt.startsWith("Independently audit") ? { reviews: [] } : { questions: [q] });
    await prepareObjectiveQuiz({ objectives: [{ id: "o1", objective: "Analyze CSF obstruction" }], atoms: [{ term: "Aqueduct", content: "Aqueduct obstruction prevents passage into the fourth ventricle." }], questionCount: 3, generationVersion: "v2" }, { callAIJSON, maxPrepareAttempts: 2 });
    const drafts = callAIJSON.mock.calls.map(c => c[1]).filter(p => !p.startsWith("Independently audit") && !p.startsWith("Repair every"));
    expect(drafts.length).toBeGreaterThanOrEqual(2);
  });

  it("stops after three empty replacement rounds instead of grinding through every retry", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    const result = await prepareObjectiveQuiz(
      { objectives: [{ id: "o1", objective: "Explain one." }], atoms: [{ term: "Fact", content: "One fact." }], questionCount: 10 },
      { callAIJSON, skipQuestionAudit: true }
    );
    expect(result.incomplete).toBe(true);
    expect(callAIJSON).toHaveBeenCalledTimes(3);
  });

  it("builds large reserves in three-question batches instead of one oversized response", async () => {
    let batch = 0;
    const callAIJSON = vi.fn().mockImplementation(async () => {
      const current = batch++;
      return {
        questions: Array.from({ length: current < 2 ? 10 : 5 }, (_, index) => ({
          stem: `A ${30 + index}-year-old patient presents with fatigue, weight change, and abnormal laboratory findings in generated batch ${current + 1}. Which mechanism best explains this presentation ${index + 1}?`,
          choices: { A: "Mechanism one", B: "Mechanism two", C: "Mechanism three", D: "Mechanism four", E: "Mechanism five" },
          correct: "A",
          explanation: "Mechanism one accounts for the findings.",
        })),
      };
    });
    const atoms = Array.from({ length: 25 }, (_, index) => ({ term: `Fact ${index + 1}`, content: `Grounded fact ${index + 1}.` }));
    const result = await prepareObjectiveQuiz(
      { objectives: [], atoms, questionCount: 25 },
      { callAIJSON, skipQuestionAudit: true }
    );
    expect(result.questions.length).toBeGreaterThan(0);
    expect(callAIJSON).toHaveBeenCalled();
    expect(callAIJSON.mock.calls.every((call) => (call[1].match(/^\d+\. \[/gm) || []).length <= 3)).toBe(true);
  });
});

describe("startObjectiveQuiz — objective-driven with atom evidence", () => {
  beforeEach(() => installDomStorage());

  const atoms = [
    { type: "definition", term: "Thyroglobulin", content: "Scaffold protein for T3/T4 synthesis." },
    { type: "relationship", term: "Pendrin", content: "Apical iodide/chloride exchanger." },
  ];

  it("uses the objective generator when atoms are available", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({
      questions: [
        { stem: "A slide shows a thyroid follicle...?", choices: { A: "Thyroglobulin", B: "x", C: "y", D: "z" }, correct: "A" },
      ],
    });
    const result = await startObjectiveQuiz(
      { objectives: [], lectureTitle: "Thyroid", blockId: "b1", lectures: [], atoms, questionCount: 1, userId: "u1", lectureIdHint: "lec1" },
      { callAIJSON, skipQuestionAudit: true }
    );
    expect(callAIJSON.mock.calls[0][1]).toMatch(/KEY FACTS EXTRACTED FROM THE LECTURE/i);
    expect(callAIJSON.mock.calls[0][1]).toMatch(/Thyroglobulin/);
    expect(result.questions[0].atomKey).toBeNull();
  });

  it("keeps the evidence window bounded without atom mastery ordering", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    await startObjectiveQuiz(
      {
        objectives: [],
        lectureTitle: "Brachial Plexus and Upper Limb",
        blockId: "b1",
        lectures,
        atoms,
        questionCount: 1,
        userId: "u1",
      },
      { callAIJSON }
    );
    const prompt = callAIJSON.mock.calls[0][1];
    expect(prompt).toContain("Thyroglobulin");
    expect(prompt).not.toContain("Pendrin");
  });

  it("falls back to the free-form generator when there are no atoms at all", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    await startObjectiveQuiz(
      {
        objectives: [{ id: "a", objective: "Describe the brachial plexus." }],
        lectureTitle: "Brachial Plexus and Upper Limb",
        blockId: "b1",
        lectures,
        atoms: [],
        userId: "u1",
      },
      { callAIJSON }
    );
    expect(callAIJSON.mock.calls[0][1]).not.toMatch(/one question per fact/i);
  });

  it("keeps the requested block when objectives are the only available source", async () => {
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
    await expect(startObjectiveQuiz(
      {
        objectives: [{ id: "only-objective", objective: "Explain the supplied relationship." }],
        lectureTitle: "Objective-only source",
        blockId: "b1",
        lectures: [],
        atoms: [],
        lectureText: "",
        userId: "u1",
      },
      { callAIJSON, skipQuestionAudit: true }
    )).resolves.toBeTruthy();
  });
});

describe("objective-first atom coverage", () => {
  it("fills a requested 10-question quiz from objectives when extraction has only 3 atoms", async () => {
    installDomStorage();
    const objectives = Array.from({ length: 12 }, (_, index) => ({
      id: `o${index + 1}`,
      code: `SOM-${index + 1}`,
      objective: `Explain objective ${index + 1}.`,
    }));
    const sparseAtoms = Array.from({ length: 3 }, (_, index) => ({
      type: "definition",
      term: `Atom ${index + 1}`,
      content: `Supporting fact ${index + 1}.`,
      objectiveIds: [`o${index + 1}`],
    }));
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });

    await startObjectiveQuiz(
      { objectives, lectureTitle: "Sparse lecture", blockId: "dm", atoms: sparseAtoms, questionCount: 10 },
      { callAIJSON }
    );

    const prompt = callAIJSON.mock.calls[0][1];
    expect(prompt).toContain("SOM-10");
    expect(prompt).toContain("Explain objective 10.");
    expect(prompt).not.toContain("SOM-11");
  });

  it("distributes a 10-question lecture quiz evenly across two objectives", () => {
    const objectives = [{ id: "o1" }, { id: "o2" }];
    const atoms = Array.from({ length: 10 }, (_, index) => ({
      term: `fact-${index}`,
      content: `Fact ${index}`,
      objectiveIds: [index < 5 ? "o1" : "o2"],
    }));
    const selected = selectAtomsByObjectiveCoverage(atoms, objectives, {}, 10);
    expect(selected).toHaveLength(10);
    expect(selected.filter((atom) => atom.objectiveIds.includes("o1"))).toHaveLength(5);
    expect(selected.filter((atom) => atom.objectiveIds.includes("o2"))).toHaveLength(5);
  });

  it("restores source identity from upload metadata for older bank rows", () => {
    const result = selectExemplarsForBlock({ "old-bank": [{ stem: "Case?", choices: { A: "Yes" } }] }, {
      upload: { filename: "old-bank", sourceKind: "supplemental", blockId: "nb" },
    }, "nb");
    expect(result[0]).toMatchObject({ sourceFile: "old-bank", sourceKind: "supplemental", blockId: "nb" });
  });

  it("keeps supplemental student material available for task-pattern evidence", () => {
    const banks = {
      official: [{ stem: "Official?", choices: { A: "Yes" }, sourceKind: "school" }],
      natalie: [{ stem: "Student note?", choices: { A: "Yes" }, sourceKind: "supplemental" }],
    };
    const meta = {
      a: { filename: "official", blockId: "dm", sourceKind: "school" },
      b: { filename: "natalie", blockId: "dm", sourceKind: "supplemental" },
    };
    expect(selectExemplarsForBlock(banks, meta, "dm").map((q) => q.stem)).toEqual(["Official?", "Student note?"]);
  });
});

describe("resolveDefaultDifficulty", () => {
  it("starts at medium with no prior accuracy", () => {
    expect(resolveDefaultDifficulty(null)).toBe("medium");
    expect(resolveDefaultDifficulty(undefined)).toBe("medium");
  });

  it("stays medium below the 80% mastery threshold", () => {
    expect(resolveDefaultDifficulty(0)).toBe("medium");
    expect(resolveDefaultDifficulty(0.79)).toBe("medium");
  });

  it("bumps to hard at 80% cumulative accuracy", () => {
    expect(resolveDefaultDifficulty(0.8)).toBe("hard");
    expect(resolveDefaultDifficulty(0.85)).toBe("hard");
  });

  it("bumps to expert at 90% cumulative accuracy", () => {
    expect(resolveDefaultDifficulty(0.9)).toBe("expert");
    expect(resolveDefaultDifficulty(1)).toBe("expert");
  });
});

describe("live evidence allocation", () => {
  it("does not spend intensive slots on ready objectives while gaps remain", () => {
    expect(buildAdaptiveObjectivePlan([{ id: "easy", status: "ready" }, { id: "gap", status: "developing" }], 5).map(row => row.id)).toEqual(["gap"]);
  });
  it("preserves per-objective quotas across generation and reserve batches", () => {
    const plan = [{ id: "gap", _targetQuestionCount: 3 }, { id: "new", _targetQuestionCount: 2 }];
    const batch = remainingObjectiveAllocation(plan, [{ objectiveIds: ["gap"] }, { objectiveIds: ["gap"] }], 3);
    expect(batch.map(row => [row.id, row._targetQuestionCount])).toEqual([["gap", 1], ["new", 2]]);
  });
  it("builds the same plan as the evidence panel instead of trusting stale status", () => {
    const result = buildQuizConfig({ objectives: [{ id: "easy", status: "struggling" }, { id: "gap", status: "mastered" }], questionCount: 5,
      atoms: [{ term: "Source", content: "Source-supported relationship" }], evidenceModel: { objectives: {
        easy: { attempts: 3, correct: 3, recent: [true], sessions: ["one", "two"], taskTypes: { mechanism: 2, recognition: 1 } },
        gap: { attempts: 3, correct: 1, recent: [false], sessions: ["one"], taskTypes: { mechanism: 3 } },
      } } });
    expect(result.config.objectives.map(objective => objective.id)).toEqual(["gap"]);
    expect(result.config.requireReasoningAudit).toBe(true);
    expect(result.config.requireDiscriminationAudit).toBe(true);
    expect(result.config.requireBlindKeyCheck).toBe(true);
    expect(result.config.orderBlueprint.targets["first-order"]).toBe(0);
  });
});


it("uses the active lecture text when its detail view does not pass a lecture collection", () => {
  const { config } = buildQuizConfig({ objectives: [{ id: "source", objective: "Explain synaptic release" }],
    lectureIdHint: "active", lectureTitle: "Active lecture", lectureText: "Calcium entry triggers vesicle fusion. " + LECTURE_BODY, questionCount: 3 });
  expect(config.lectureText).toContain("Calcium entry triggers vesicle fusion.");
  expect(config.lectureText).toContain(LECTURE_BODY);
});

describe("objective reasoning scaffolds", () => {
  const quote = "A selective intervention blocks calcium entry and vesicle fusion.";
  const question = { objectiveIds: ["o1"], reasoningAudit: { version: 2, status: "verified", connectedChain: true, singleEndpoint: true, choiceShortcut: false, orderLevel: "second-order", sourceQuotes: [quote] } };
  it("uses only reviewed relationships still present in the current lecture", () => {
    expect(objectiveReasoningScaffolds([{ id: "o1" }], [question], quote)[0]?.sourceQuotes).toEqual([quote]);
    expect(objectiveReasoningScaffolds([{ id: "o1" }], [question], "updated source")).toEqual([]);
    expect(objectiveReasoningScaffolds([{ id: "other" }], [question], quote)).toEqual([]);
  });
});

it('returns at the shared deadline even when an adapter ignores timeout options', async () => {
  vi.useFakeTimers();
  try {
    const task = prepareObjectiveQuiz({ lectureText: LECTURE_BODY, lectureTitle: 'Brachial plexus', questionCount: 3 }, {
      callAIJSON: () => new Promise(() => {}), maxPreparationMs: 100, maxPrepareAttempts: 1,
    });
    await vi.advanceTimersByTimeAsync(101);
    const result = await task;
    expect(result.questions).toHaveLength(0);
    expect(result.error || result.reason).toMatch(/timed out|time budget/);
  } finally { vi.useRealTimers(); }
});

it('cancels an unresponsive adapter without waiting for the full preparation budget', async () => {
  const controller = new AbortController();
  const callAIJSON = vi.fn(() => new Promise(() => {}));
  const task = prepareObjectiveQuiz({ lectureText: LECTURE_BODY, lectureTitle: 'Brachial plexus', questionCount: 3 }, { callAIJSON, signal: controller.signal, maxPrepareAttempts: 1 });
  await Promise.resolve();
  controller.abort(new Error('User stopped preparation'));
  const result = await task;
  expect(result.questions).toHaveLength(0);
  expect(result.error || result.reason).toMatch(/stopped/);
});

it('reports provider timings and rejection categories without retaining source or prompts', async () => {
  const call = vi.fn(async (...params) => {
    params[6].onProviderEvent({provider:'codex'});
    return { questions: [] };
  });
  const progress = vi.fn();
  const result = await prepareObjectiveQuiz({ objectives:[{id:'o1',objective:'Analyze neurotransmitter release'}], lectureText:'Private source text about neurotransmitter release. '.repeat(20), questionCount:3, generationVersion:'v2' }, {callAIJSON:call,maxPrepareAttempts:1,skipQuestionAudit:true}, progress);
  expect(progress.mock.calls.some(([snapshot]) => snapshot.diagnostics.calls.some(event => event.provider === 'codex' && event.status === 'running'))).toBe(true);
  expect(result.diagnostics.calls[0]).toMatchObject({provider:'codex',stage:'draft',status:'complete'});
  expect(result.diagnostics.elapsedMs).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(result.diagnostics)).not.toContain('Private source text');
});

it('keeps the last several saved slots batched instead of forcing single-item drafts', async()=>{
 const objectives=['a','b','c'].map(id=>({id,objective:`Explain source pathway ${id}.`}));
 const initialQuestions=objectives.flatMap(o=>Array.from({length:4},()=>({objectiveIds:[o.id]})));
 const callAIJSON=vi.fn(async()=>({questions:[]}));
 const result=await prepareObjectiveQuiz({objectives,initialQuestions,plannedCount:15,questionCount:3,generationVersion:'v2',lectureText:'Source pathway relationships. '.repeat(30),atoms:[]},
  {callAIJSON,focusedRefill:true,prepareBatchSize:3,prepareSpareCandidates:0,reviewBatchSize:3,maxPrepareAttempts:3,prepareConcurrency:1});
 expect(callAIJSON).toHaveBeenCalledTimes(3);
 for(const call of callAIJSON.mock.calls){
  expect(call[1]).not.toContain('FOCUSED FINAL-SLOT REFILL');
  expect(call[1]).toContain('"targetCount":1');
  expect(call[1]).not.toContain('distinct candidate routes for');
 }
 expect(result.questions).toEqual([]); // Empty or unaudited items never fill slots.
 expect(result.incomplete).toBe(true);
});

it("uses bounded final-slot recovery after a productive batch reaches its ordinary attempt ceiling", async () => {
  const stems = [
    "A biliary obstruction causes jaundice after impaired bile drainage. Which consequence follows this obstruction?",
    "An intracranial lesion interrupts descending motor axons near their decussation. Which deficit is expected?",
    "Renal ischemia reduces glomerular filtration and changes tubular delivery. Which physiological response follows?",
    "An intestinal mucosal injury reduces glucose absorption despite normal luminal digestion. Which transport is impaired?",
  ];
  let calls = 0;
  const callAIJSON = vi.fn(async () => {
    calls++;
    const i = calls <= 3 ? calls - 1 : calls === 15 ? 3 : -1;
    return { questions: i < 0 ? [] : [{ stem: stems[i], choices: { A: `Correct ${i}`, B: `Alternative ${i}`, C: `Other ${i}`, D: `Neither ${i}` }, correct: "A", explanation: "The supplied relationship establishes this predicted consequence." }] };
  });
  const result = await prepareObjectiveQuiz(
    { objectives: [], atoms: [{ term: "Source", content: "Actual explanatory lecture evidence for independent mechanisms." }], questionCount: 4 },
    { callAIJSON, prepareBatchSize: 1, continueAfterEmptyRounds: true, skipQuestionAudit: true }
  );
  expect(result.questions).toHaveLength(4);
  expect(callAIJSON).toHaveBeenCalledTimes(15);
});


it.each([["school", 0], ["challenge", 0]])("withholds recall below the assigned target in %s preparation policy", async (reasoningPolicy, expected) => {
  const source = "The ophthalmic division of the trigeminal nerve passes through the superior orbital fissure.";
  const question = { stem: "Through which opening does the ophthalmic division of the trigeminal nerve pass?", choices: { A: "Superior orbital fissure", B: "Foramen rotundum", C: "Foramen ovale", D: "Optic canal" }, correct: "A", explanation: source, objectiveIds: ["o1"], orderLevel: "first-order" };
  const callAIJSON = vi.fn(async (_system, prompt) => prompt.includes("Independently audit")
    ? { reviews: [{ index: 0, approved: true, objectiveAligned: true, issues: [], reasoning: { orderLevel: "first-order", steps: ["Recall the ophthalmic division exit"], sourceQuotes: [source], allStepsRequired: true, connectedChain: true, singleEndpoint: true, choiceShortcut: false } }] }
    : { questions: [question] });
  const result = await prepareObjectiveQuiz({ objectives: [{ id: "o1", objective: "Describe the foramina of the trigeminal divisions", _targetOrder: "second-order" }], atoms: [{ term: "Ophthalmic division", content: source }], questionCount: 1, generationVersion: "v2", reasoningPolicy }, { callAIJSON, maxPrepareAttempts: 1, skipRepair: true });
  expect(result.questions).toHaveLength(expected);
  if (expected) {
    expect(result.questions[0].orderLevel).toBe("first-order");
    expect(result.questions[0].reasoningAudit.status).toBe("verified");
    expect(result.diagnostics.rejections.allocation_or_reasoning_depth).toBeUndefined();
  }
});

it('keeps school policy explicit in final-slot refills instead of forcing a novel causal experiment',async()=>{
 const objectives=[{id:'a',objective:'Explain the source relationship'}];
 const callAIJSON=vi.fn(async()=>({questions:[]}));
 await prepareObjectiveQuiz({objectives,initialQuestions:[{objectiveIds:['a']}],plannedCount:2,questionCount:1,generationVersion:'v2',lectureText:'An actual source-supported relationship. '.repeat(20)},
  {callAIJSON,focusedRefill:true,maxPrepareAttempts:1});
 expect(callAIJSON).toHaveBeenCalled();
 const prompt=callAIJSON.mock.calls[0][1];
 expect(prompt).toContain('school-level recognition item or one supported clinical application');
 expect(prompt).not.toContain('without adding unsupported facts or weakening the requested order');
});

it("replaces a foreign thyroid allocation with the two explicit olfaction source objectives before drafting", async () => {
 const callAIJSON = vi.fn().mockResolvedValue({ questions: [{ stem: "Which component detects odorants?", choices: { A: "Olfactory receptor neuron", B: "Other neuron" }, correct: "A", explanation: "The supplied lecture describes olfactory receptor neurons." }] });
 await startObjectiveQuiz({ lectureIdHint: "olfaction", lectureTitle: "Chemical Senses: Olfaction", blockId: "nb", objectives: [{ id: "wrong-thyroid", linkedLecId: "olfaction", objective: "Describe the thyroid gland and pyramidal lobe" }],
  lectureText: "# Objectives\nSOM.MK.I.BPM2.1.NB.1.NSCI.0266 Describe smell qualities and the functional anatomy of the olfactory system\nSOM.MK.I.BPM2.1.NB.1.NSCI.0267 Describe the olfactory pathways and cortical areas\n# Olfactory stimuli\nOlfactory receptor neurons detect odorants and transmit signals through the olfactory bulb.\n".repeat(1), questionCount: 2 }, { callAIJSON, skipQuestionAudit: true });
 const prompt = callAIJSON.mock.calls.map(call => String(call[1])).join("\n");
 expect(prompt).toContain("0266"); expect(prompt).toContain("0267");
 expect(prompt).not.toContain("wrong-thyroid"); expect(prompt).not.toContain("pyramidal lobe");
});
it("does not accept a reused source code when the objective wording describes unrelated embryology", async () => {
 const callAIJSON=vi.fn().mockResolvedValue({questions:[{stem:"Which skull bones form the viscerocranium?",choices:{A:"Facial bones",B:"Other bones"},correct:"A",explanation:"The lecture describes facial bones."}]});
 const code="SOM.MKII.BPM2.1.NB.1.ANAT.0002";
 await startObjectiveQuiz({lectureIdHint:"skull",blockId:"nb",objectives:[{id:"wrong-fertilization",code,linkedLecId:"skull",objective:"Briefly describe the process from fertilization to formation of the blastocyst and timeframe of events"}],lectureText:`# Objectives\n${code} Identify the bones that constitute the viscerocranium of the skull and the foramina found in this part of the skull\n# Lecture\nThe viscerocranium consists of facial bones and contains the described foramina.`,questionCount:1},{callAIJSON,skipQuestionAudit:true});
 const prompt=callAIJSON.mock.calls.map(call=>String(call[1])).join("\n");
 expect(prompt).toContain("viscerocranium");
 expect(prompt).not.toContain("wrong-fertilization");
 expect(prompt).not.toContain("blastocyst");
});
it("carries objective-specific contrasts and feedback into generation configuration",()=>{
 const {config}=buildQuizConfig({userId:null,objectives:[{id:"o",linkedLecId:"l",objective:"Describe nerve exits"}],blockId:"NB",lectureIdHint:"l",feedback:{sampleSize:1,issueCounts:{"missing-clue":1}},evidenceModel:{objectives:{o:{attempts:1,correct:0}},learningJournal:[{objectiveIds:["o"],blockId:"NB",questionKey:"q",correct:false,learningContext:{selected:"Ovale",keyed:"Rotundum",topic:"Trigeminal exits"}}]},questionCount:4});
 expect(config.focusNotes).toContain("Ovale");expect(config.focusNotes).toContain("Rotundum");
 expect(config.feedback.issueCounts).toMatchObject({"missing-clue":1});
});
it("covers four selected untested objectives in a 15-question first pass",()=>{
 const plan=buildAdaptiveObjectivePlan(Array.from({length:4},(_,i)=>({id:`new${i}`,status:"untested"})),15);
 expect(plan.map(o=>o._targetQuestionCount)).toEqual([4,4,4,3]);
});
it("keeps a practiced source objective in the quiz when only its Bloom-level code differs",async()=>{
 const callAIJSON=vi.fn().mockResolvedValue({questions:[]}),objective="Explain the effects of select substances on release of transmitters";
 await startObjectiveQuiz({lectureIdHint:"synapse",blockId:"nb",objectives:[{id:"practiced-identity",code:"SOM.MK.IV.BPM2.1.NB.1.NSCI.0098",objective,linkedLecId:"synapse"}],lectureText:`# Objectives\nSOM.MK.I.BPM2.1.NB.1.NSCI.0098 ${objective}\n# Lecture\nCalcium influx into the terminal triggers synaptic vesicle fusion and transmitter release.`,questionCount:1},{callAIJSON,skipQuestionAudit:true});
 expect(callAIJSON.mock.calls.map(call=>String(call[1])).join("\n")).toContain("practiced-identity");
});

it("reserves nine distinct untested objectives in a 15-question lecture retake rather than starving coverage",()=>{
 const objectives=[{id:'weak',status:'struggling'},...Array.from({length:7},(_,i)=>({id:`seen${i}`,status:'developing'})),...Array.from({length:15},(_,i)=>({id:`unseen${i}`,status:'untested'}))];
 const plan=buildAdaptiveObjectivePlan(objectives,15);
 const unseen=plan.filter(o=>o.status==='untested');
 expect(unseen).toHaveLength(9);expect(unseen.every(o=>o._targetQuestionCount===1)).toBe(true);
 expect(plan.slice(0,9).every(o=>o.status==='untested')).toBe(true);
 expect(plan.reduce((n,o)=>n+o._targetQuestionCount,0)).toBe(15);
 const next=buildAdaptiveObjectivePlan(objectives.map(o=>unseen.some(n=>n.id===o.id)?{...o,status:'developing'}:o),15);
 expect(next.filter(o=>o.status==='untested')).toHaveLength(6);
});
it("does not refill a third-order slot with a school-calibrated second-order item",async()=>{
 const question={stem:'After an intervention a supplied downstream response occurs. Which mechanism explains this clinical finding?',choices:{A:'Supported outcome',B:'Other outcome',C:'Third outcome',D:'Fourth outcome'},correct:'A',objectiveIds:['o'],orderLevel:'second-order',difficultyCalibration:'school',reasoningAudit:{status:'verified',version:2,connectedChain:true,singleEndpoint:true,choiceShortcut:false,orderLevel:'second-order'}};
 const result=await prepareObjectiveQuiz({objectives:[{id:'o',objective:'Apply a source relationship',bloom_level:3}],evidenceModel:{objectives:{o:{attempts:3,correct:3,recent:[true,true,true],orderLevels:{'second-order':{attempts:3,correct:3}}}}},atoms:[{term:'Source',content:'A supported source relationship.'}],generationVersion:'v2',questionCount:1},{callAIJSON:vi.fn().mockResolvedValue({questions:[question]}),skipQuestionAudit:true,maxPrepareAttempts:1});
 expect(result.questions).toHaveLength(0);
 expect(result.diagnostics.rejections.allocation_or_reasoning_depth).toBeGreaterThan(0);
});


describe("answer history through the next school quiz", () => {
  const objective = { id: "integration", objective: "Apply motor pathway relationships", bloom_level: 3 };
  const answer = { source: "quiz", objectiveIds: [objective.id], questionKey: "fresh-application", sessionKey: "session-1", correct: true, confidence: 5, orderLevel: "second-order", reasoningVerified: true, at: 1 };
  const nextConfig = (evidenceModel, objectives = [objective], questionCount = 1) => schoolCalibratedConfig(buildQuizConfig({ objectives, evidenceModel, questionCount }).config);

  it("requires repeated independent application before requesting integration, without granting mastery", () => {
    const first=applyEvidence(null,answer);
    expect(nextConfig(first).objectives[0]._targetOrder).toBe('second-order');
    const model = [2,3].reduce((model,n)=>applyEvidence(model,{...answer,questionKey:`fresh-application-${n}`,at:n}),first);
    const config = nextConfig(model);
    expect(config.objectives[0]).toMatchObject({ id: objective.id, status: "developing", _targetOrder: "third-order" });
    expect(config.orderBlueprint.targets["third-order"]).toBe(1);
    const ordinary = applyEvidence(null, { ...answer, confidence: 4 });
    expect(nextConfig(ordinary).objectives[0]._targetOrder).toBe("second-order");
    const repeated = applyEvidence(ordinary, { ...answer, at: 2 });
    expect(nextConfig(repeated).objectives[0]._targetOrder).toBe("second-order");
    const missed = applyEvidence(model, { ...answer, questionKey: "fresh-miss", correct: false, at: 3 });
    expect(nextConfig(missed).objectives[0]._targetOrder).toBe("second-order");
    const unverified = applyEvidence(null, { ...answer, reasoningVerified: false });
    expect(nextConfig(unverified).objectives[0]._targetOrder).toBe("second-order");
  });

  it("moves through unseen objectives across retakes using actual saved-answer evidence", () => {
    const objectives = Array.from({ length: 23 }, (_, i) => ({ id: `coverage-${i}`, objective: `Apply source relationship ${i}`, bloom_level: 2 }));
    let model = null;
    const first = nextConfig(model, objectives, 15);
    expect(first.objectives).toHaveLength(15);
    for (const item of first.objectives) model = applyEvidence(model, { ...answer, objectiveIds: [item.id], questionKey: `first-${item.id}` });
    const second = nextConfig(model, objectives, 15);
    const remaining = second.objectives.filter(item => item.status === "untested");
    expect(remaining).toHaveLength(8);
    expect(remaining.every(item => !first.objectives.some(previous => previous.id === item.id))).toBe(true);
    for (const item of remaining) model = applyEvidence(model, { ...answer, objectiveIds: [item.id], questionKey: `second-${item.id}` });
    expect(Object.values(model.objectives).filter(item => item.attempts > 0)).toHaveLength(23);
    expect(nextConfig(model, objectives, 15).objectives.some(item => item.status === "untested")).toBe(false);
  });
});

it('keeps a mastered parent in allocation when its linked source concepts remain uncovered', () => {
 const planned=buildAdaptiveObjectivePlan([{id:'known',status:'mastered',_conceptCoverageGap:true},{id:'weak',status:'struggling'}],5);
 expect(planned.some(o=>o.id==='known')).toBe(true);
 expect(planned.reduce((n,o)=>n+o._targetQuestionCount,0)).toBe(5);
});

it("pauses unproductive refills even when recovery waves are enabled and publishes live calls", async () => {
  const callAIJSON = vi.fn().mockResolvedValue({ questions: [] });
  const progress = [];
  const result = await prepareObjectiveQuiz(
    { objectives: [], atoms: [{ term: "Source", content: "Lecture evidence." }], questionCount: 20 },
    { callAIJSON, skipQuestionAudit: true, continueAfterEmptyRounds: true, maxEmptyRounds: 3 },
    update => progress.push(update)
  );
  expect(callAIJSON).toHaveBeenCalledTimes(3);
  expect(result.reason).toContain("3 replacement rounds added no accepted questions");
  expect(progress.some(update => update.diagnostics.calls.some(call => call.status === "running"))).toBe(true);
  expect(result.diagnostics.calls.every(call => call.status !== "running")).toBe(true);
  expect(result.questions).toEqual([]);
});

it('requests a one-item starter while other batches continue at the normal size',async()=>{
 const pending=[];
 const callAIJSON=vi.fn((_system,prompt)=>new Promise(resolve=>pending.push({prompt,resolve})));
 const work=prepareObjectiveQuiz({questionCount:20,lectureText:'Lecture evidence about sensory pathways. '.repeat(30),objectives:[],atoms:[]},
  {callAIJSON,starterBatchSize:1,prepareBatchSize:3,prepareConcurrency:3,maxPrepareAttempts:3,skipQuestionAudit:true,prepareSpareCandidates:2,reviewBatchSize:3});
 await Promise.resolve();expect(pending).toHaveLength(3);
 expect(pending[0].prompt).toContain('exactly 1 NEW');
 expect(pending[1].prompt).toContain('exactly 3 NEW');expect(pending[2].prompt).toContain('exactly 3 NEW');
 pending.forEach(row=>row.resolve({error:'provider unavailable'}));await work;
});
it('keeps a selected delayed-transfer objective even when another objective is unready',()=>{
 const plan=buildAdaptiveObjectivePlan([{id:'retained',status:'mastered',_transferOrder:'third-order',_targetOrder:'third-order'},{id:'new',status:'untested'}],2);
 expect(plan.find(o=>o.id==='retained')._targetOrder).toBe('third-order');
});

describe("first pass over objective parts", () => {
  const part = (id, attempts = 0) => ({ id, label: id, attempts, covered: attempts > 0, earned: false, struggling: false });
  it("gives one slot per unanswered part and lists every open part as a target", () => {
    const objectives = [
      { id: "a", status: "developing", _parts: [part("a1", 1), part("a2"), part("a3"), part("a4")] },
      { id: "b", status: "developing", _parts: [part("b1", 2), part("b2")] },
      { id: "c", status: "untested" },
    ];
    const plan = buildAdaptiveObjectivePlan(objectives, 5);
    const byId = Object.fromEntries(plan.map(row => [row.id, row]));
    expect(byId.a._targetQuestionCount).toBe(3);
    expect(byId.b._targetQuestionCount).toBe(1);
    expect(byId.a._targetPartIds).toEqual(["a2", "a3", "a4"]);
    expect(byId.b._targetPartIds).toEqual(["b2"]);
    expect(byId.c._targetQuestionCount).toBe(1);
  });
  it("does not retarget a part already written in this quiz", () => {
    const plan = [{ id: "a", _targetQuestionCount: 3, _parts: [part("a1"), part("a2"), part("a3")] }];
    const batch = remainingObjectiveAllocation(plan, [{ objectiveIds: ["a"], objectivePartId: "a1" }], 2);
    expect(batch[0]._targetPartIds).toEqual(["a2", "a3"]);
  });
  it("treats every part of a comparison item as written", () => {
    const plan = [{ id: "a", _targetQuestionCount: 2, _parts: [part("a1"), part("a2"), part("a3")] }];
    const batch = remainingObjectiveAllocation(plan, [{ objectiveIds: ["a"], objectivePartId: "a1", objectivePartIds: ["a1", "a2"] }], 1);
    expect(batch[0]._targetPartIds).toEqual(["a3"]);
  });
});

it("spends first-pass slots on objectives the school tests most when they cannot all fit", () => {
  const part = (id) => ({ id, label: id, attempts: 0, covered: false });
  const plan = buildAdaptiveObjectivePlan([
    { id: "low", status: "untested", _parts: [part("l1"), part("l2")] },
    { id: "high", status: "untested", _schoolEmphasis: 4, _parts: [part("h1"), part("h2")] },
  ], 1);
  expect(plan.map(row => row.id)).toEqual(["high"]);
});

describe("first pass on an objective already at mastery", () => {
  it("still gives a part never answered its slot, even when the objective counts as mastered", () => {
    const part = (id, attempts) => ({ id, label: id, attempts });
    const plan = buildAdaptiveObjectivePlan([
      { id: "vascular", status: "struggling", _parts: [part("v1", 2), part("v2", 1)] },
      { id: "other-dementias", status: "mastered", _parts: [part("lewy", 4), part("ftd-mgmt", 0), part("pd-mgmt", 1)] },
    ], 1);
    expect(plan.map((o) => [o.id, o._targetQuestionCount, o._targetPartIds])).toEqual([["other-dementias", 1, ["ftd-mgmt"]]]);
  });
});

describe("rejectionNote", () => {
  it("keeps the reviewer's one-line reason but masks answer letters", async () => {
    const { rejectionNote } = await import("./quizLaunch.js");
    expect(rejectionNote({ issues: ["incorrect_key"], rationale: "Keyed answer C is wrong;  option (B) is the best answer." }))
      .toEqual({ issues: ["incorrect_key"], rationale: "Keyed answer [x] is wrong; option [x] is the best answer." });
    expect(rejectionNote({ issues: [], rationale: "" })).toBeNull();
    expect(rejectionNote({ issues: ["missed_open_part"], rationale: "x".repeat(400) }).rationale).toHaveLength(240);
  });
});

it("drafts applications while the separate integration plan is pending",async()=>{
  let finish;
  const planning = new Promise(resolve => { finish = resolve; });
  const callAIJSON = vi.fn().mockImplementationOnce(()=>planning).mockResolvedValue({questions:[]});
  const job = prepareObjectiveQuiz({
    lectureText:"A lesion of the cord impairs sensory pathways. The affected tract determines the sensory deficit.".repeat(3),
    objectives:[{id:"a",objective:"Describe sensory deficits",_transferOrder:"second-order"},
      {id:"b",objective:"Analyze sensory pathway lesions",_transferOrder:"third-order"}],
    questionCount:2, generationVersion:"v2",
  },{callAIJSON, prepareConcurrency:2, maxPrepareAttempts:2});
  try {
    await vi.waitFor(()=>expect(callAIJSON.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(callAIJSON.mock.calls[0][0]).toContain("construct source-supported");
    expect(callAIJSON.mock.calls[1][1]).toContain("Describe sensory deficits");
  } finally {
    finish({plans:[]});
    await job;
  }
});

it("keeps an explicitly requested application in the last slot", async () => {
  const objectives = [{ id: "a", objective: "Explain the source relationship", _targetOrder: "second-order" }];
  const callAIJSON = vi.fn(async () => ({ questions: [] }));
  await prepareObjectiveQuiz({ objectives, initialQuestions: [{ objectiveIds: ["a"] }], plannedCount: 2, questionCount: 1,
    generationVersion: "v2", lectureText: "An actual source-supported relationship. ".repeat(20) },
    { callAIJSON, focusedRefill: true, maxPrepareAttempts: 1 });
  expect(callAIJSON.mock.calls[0][1]).toContain("without adding unsupported facts or weakening the requested order");
  expect(callAIJSON.mock.calls[0][1]).not.toContain("school-level recognition item or one supported clinical application");
});
