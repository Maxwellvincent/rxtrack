import { describe, expect, it, vi } from "vitest";
import {
  missedOpenPart, unfilledFirstPassPart, buildObjectivePartsPrompt, normalizeObjectiveParts, inventoryIsCurrent, partCoverage, withPartTargets,
  objectivePartsPrompt, validatedPartId, answeredForParts, nextParts, quoteSupported,
  combineInventories, sourceMatches, legacyPartsSourceVersion, partStatus, partsSummary, partsEarnedBetween,
  validatedPartIds, withValidatedParts, partsOfEvent,
  firstPassQuestionsRemaining, partTargetsFor,
} from "./objectiveParts.js";
import { generateExamQuestions } from "../shell/features/exam/generation.js";
import { cbseProgress } from "../shell/features/cbse/cbsePrep.js";
import { ladderForObjective } from "./masteryLadder.js";
import { objectivePracticePlan } from "./objectivePractice.js";
import { lectureCompletion } from "./lectureCompletion.js";
import { mergeInventory } from "../stores/objectiveParts.js";
import { prepareObjectiveQuiz } from "../shell/features/objectives/quizLaunch.js";

const pages = [
  { page: 3, text: "Brief psychotic disorder lasts at least 1 day but less than 1 month. Schizophreniform disorder lasts 1 to 6 months." },
  { page: 5, text: "In schizoaffective disorder, psychosis persists for 2 weeks without a mood episode. Catatonia presents with stupor, mutism and posturing." },
];
const objective = { id: "o115", objective: "Clinically differentiate the psychotic disorders from other conditions" };
const raw = {
  objectives: [{ objectiveId: "o115", parts: [
    { label: "Brief psychotic vs schizophreniform: duration", quote: "Brief psychotic disorder lasts at least 1 day but less than 1 month", page: 3 },
    { label: "Schizoaffective vs mood disorder", quote: "psychosis persists for 2 weeks without a mood episode", page: 5 },
    { label: "Catatonia", quote: "Catatonia presents with stupor, mutism and posturing", page: 4 }, // wrong page, quote exists
    { label: "Invented part", quote: "Delusional disorder requires one month of delusions", page: 3 }, // not in lecture
  ] }, { objectiveId: "unknown", parts: [{ label: "x", quote: "Brief psychotic disorder lasts", page: 3 }] }],
  history: [{ questionKey: "q-old", objectiveId: "o115", partIndex: 0 }, { questionKey: "q-stranger", objectiveId: "o115", partIndex: 1 }],
};
const answered = [{ questionKey: "q-old", objectiveId: "o115", stem: "A man has hallucinations for 10 days.", keyed: "Brief psychotic disorder" }];
const inventory = normalizeObjectiveParts(raw, { lectureId: "L67", objectives: [objective], pages, answered, now: 1 });
const [duration, schizoaffective, catatonia] = inventory.objectives.o115.parts;

describe("objective parts inventory", () => {
  it("keeps only parts whose quotation occurs in the lecture, for known objectives", () => {
    expect(inventory.objectives.o115.parts.map(part => part.label)).toEqual(["Brief psychotic vs schizophreniform: duration", "Schizoaffective vs mood disorder", "Catatonia"]);
    expect(inventory.objectives.unknown).toBeUndefined();
    expect(new Set(inventory.objectives.o115.parts.map(part => part.id)).size).toBe(3);
  });

  it("credits a past question only when it was really answered on that objective", () => {
    expect(Object.values(inventory.questionParts)).toEqual([duration.id]);
  });

  it("is current for the same lecture text and stale once the text changes", () => {
    expect(inventoryIsCurrent(inventory, { pages, objectives: [objective] })).toBe(true);
    expect(inventoryIsCurrent(inventory, { pages: [{ page: 3, text: "changed" }], objectives: [objective] })).toBe(false);
    expect(inventoryIsCurrent(inventory, { pages, objectives: [objective, { id: "new" }] })).toBe(false);
  });

  it("asks the model to split groups into the lecture's members and to map old questions", () => {
    const prompt = buildObjectivePartsPrompt({ objectives: [objective], pages, answered });
    expect(prompt).toMatch(/covers each member or contrast THIS lecture teaches/);
    expect(prompt).toContain("q-old");
    expect(prompt).toContain("[page 5]");
  });

  it("keeps stored part ids when the same lecture is extended, replaces them when it changes", () => {
    const later = normalizeObjectiveParts({ objectives: [{ objectiveId: "o115", parts: [{ label: "Renamed duration", quote: "Schizophreniform disorder lasts 1 to 6 months", page: 3 }] }] }, { lectureId: "L67", objectives: [objective], pages });
    expect(mergeInventory(inventory, later).objectives.o115.parts[0].id).toBe(duration.id);
    expect(mergeInventory(inventory, { ...later, sourceVersion: "other" }).objectives.o115.parts[0].label).toBe("Renamed duration");
  });
});

describe("quote support", () => {
  it("accepts a real quote split by an interleaved slide column, rejects an invented one", () => {
    const source = "If schizoaffective disorder, there are distinct If a mood disorder, psychosis occurs only periods of psychosis outside of a mood episode during mood episodes";
    expect(quoteSupported("If schizoaffective disorder, there are distinct periods of psychosis outside of a mood episode", source)).toBe(true);
    expect(quoteSupported("Excessive movements due to \"inner restlessness\"", "excessive movements due to \u201cinner restlessness\u201d typically")).toBe(true);
    expect(quoteSupported("Delusional disorder requires one month of fixed delusions", source)).toBe(false);
  });
});

describe("part coverage", () => {
  const journal = [
    { objectiveIds: ["o115"], questionKey: "q-old", correct: true, at: 10 },                       // mapped from history
    { objectiveIds: ["o115"], objectivePartId: schizoaffective.id, correct: false, at: 20 },         // tagged miss
    { objectiveIds: ["o115"], objectivePartId: catatonia.id, correct: true, at: 30, assisted: true }, // assisted: ignored
  ];
  const coverage = partCoverage(inventory, "o115", journal);

  it("counts independent answers per part, from tags or the history mapping", () => {
    expect(coverage.map(row => [row.label, row.attempts, row.correct, row.covered])).toEqual([
      ["Brief psychotic vs schizophreniform: duration", 1, 1, true],
      ["Schizoaffective vs mood disorder", 1, 0, false],
      ["Catatonia", 0, 0, false],
    ]);
  });

  it("targets the missed part first (repair), then untested ones", () => {
    expect(nextParts(coverage, 2).map(row => row.label)).toEqual(["Schizoaffective vs mood disorder", "Catatonia"]);
    const [targeted] = withPartTargets([objective], inventory, journal);
    expect(targeted._targetPartIds[0]).toBe(schizoaffective.id);
    expect(objectivePartsPrompt([targeted])).toContain(`"testNext":["${schizoaffective.id}"`);
    expect(coverage.map(partStatus)).toEqual(["tested", "struggling", "untested"]);
  });

  it("limits parts and targets to a unit's slides when a page range is set, else keeps all", () => {
    const [scoped] = withPartTargets([{ ...objective, _pageRange: [3, 3] }], inventory, journal);
    expect(scoped._parts.length).toBeGreaterThan(0);
    expect(scoped._parts.every((part) => part.page === 3)).toBe(true);
    expect(scoped._targetPartIds.every((id) => scoped._parts.some((part) => part.id === id))).toBe(true);
    const [none] = withPartTargets([{ ...objective, _pageRange: [40, 41] }], inventory, journal);
    expect(none._parts.length).toBe(withPartTargets([objective], inventory, journal)[0]._parts.length);
  });

  it("hands the writer the lecture quote for each part to test", () => {
    const parts = [{ id: "p1", label: "FTD: management", quote: "Management: behavioral interventions and medications for behavioral symptoms (e.g., SSRIs).", page: 9 }, { id: "p2", label: "PD: management", quote: "Rivastigmine" }];
    const prompt = objectivePartsPrompt([{ id: "o", _parts: parts, _targetPartIds: ["p1"] }]);
    expect(prompt).toContain('"taughtAs":[{"partId":"p1","page":9,"lectureQuote":"Management: behavioral interventions');
    expect(prompt).not.toContain("Rivastigmine");
    const [targeted] = withPartTargets([objective], inventory, journal);
    expect(targeted._parts.every((part) => part.quote === undefined || typeof part.quote === "string")).toBe(true);
  });

  it("earns a part after two independent correct answers with the latest correct", () => {
    const at = (n, correct, partId = catatonia.id) => ({ objectiveIds: ["o115"], objectivePartId: partId, correct, at: n });
    const row = (events) => partCoverage(inventory, "o115", events).find(part => part.id === catatonia.id);
    expect(row([at(1, true)])).toMatchObject({ earned: false, covered: true, struggling: false });
    expect(row([at(1, true), at(2, true)])).toMatchObject({ earned: true, earnedAt: 2 });
    expect(row([at(1, true), at(2, true), at(3, false)])).toMatchObject({ earned: false, struggling: true, earnedAt: null });
    expect(row([at(3, true), at(1, true), at(2, false)])).toMatchObject({ earned: true, earnedAt: 3 });
    const summary = partsSummary(partCoverage(inventory, "o115", [at(1, true), at(2, true), at(3, false, duration.id)]));
    expect(summary).toMatchObject({ total: 3, earned: 1, struggling: 1, attempted: 2, allAttempted: false, mostlyStruggling: false });
    expect(summary.credit).toBeCloseTo(1 / 3);
    expect(partsEarnedBetween([partCoverage(inventory, "o115", [at(1, true), at(2, true)])], 2, 3)).toBe(1);
    expect(partsEarnedBetween([partCoverage(inventory, "o115", [at(1, true), at(2, true)])], 3, 9)).toBe(0);
  });

  it("accepts a returned part id only for the question's own objective, else matches the facet", () => {
    expect(validatedPartId({ objectiveIds: ["o115"], objectivePartId: catatonia.id }, inventory)).toBe(catatonia.id);
    expect(validatedPartId({ objectiveIds: ["other"], objectivePartId: catatonia.id }, inventory)).toBeNull();
    expect(validatedPartId({ objectiveIds: ["o115"], objectiveFacet: "schizoaffective versus mood disorder timing" }, inventory)).toBe(schizoaffective.id);
    expect(validatedPartId({ objectiveIds: ["o115"], objectiveFacet: "psychosis" }, inventory)).toBeNull();
  });

  it("lists only answered questions on these objectives for the history mapping", () => {
    const rows = answeredForParts([{ id: "q1", objectiveIds: ["o115"], stem: "s", timesAnswered: 1, choices: { A: "x" }, correct: "A" }, { id: "q2", objectiveIds: ["o115"], stem: "s" }, { id: "q3", objectiveIds: ["zz"], stem: "s", timesAnswered: 2 }], [objective]);
    expect(rows).toEqual([{ questionKey: "q1", objectiveId: "o115", stem: "s", keyed: "x", facet: null }]);
  });
});

describe("comparison items", () => {
  const cmp = (n, correct, ids) => ({ objectiveIds: ["o115"], objectivePartId: ids[0], objectivePartIds: ids, correct, at: n });
  const one = (n, correct, id) => ({ objectiveIds: ["o115"], objectivePartId: id, correct, at: n });
  const row = (events, id) => partCoverage(inventory, "o115", events).find(part => part.id === id);

  it("credits every part a comparison item tests", () => {
    const coverage = partCoverage(inventory, "o115", [cmp(1, true, [duration.id, schizoaffective.id])]);
    expect(coverage.map(part => [part.attempts, part.covered])).toEqual([[1, true], [1, true], [0, false]]);
    expect(partsSummary(coverage).attempted).toBe(2);
    const missed = partCoverage(inventory, "o115", [cmp(1, false, [duration.id, schizoaffective.id])]);
    expect(missed.map(part => part.struggling)).toEqual([true, true, false]);
  });

  it("earns a part only once one of its correct answers tested it alone", () => {
    expect(row([cmp(1, true, [duration.id, catatonia.id]), cmp(2, true, [duration.id, catatonia.id])], catatonia.id)).toMatchObject({ correct: 2, earned: false });
    expect(row([cmp(1, true, [duration.id, catatonia.id]), one(2, true, catatonia.id)], catatonia.id)).toMatchObject({ earned: true, earnedAt: 2 });
    expect(row([one(1, true, catatonia.id), cmp(2, true, [duration.id, catatonia.id])], catatonia.id)).toMatchObject({ earned: true, earnedAt: 2 });
  });

  it("keeps only the question's own parts, at most three, primary first", () => {
    const q = { objectiveIds: ["o115"], objectivePartIds: [schizoaffective.id, "foreign", catatonia.id] };
    expect(validatedPartIds(q, inventory)).toEqual([schizoaffective.id, catatonia.id]);
    expect(withValidatedParts(q, inventory)).toMatchObject({ objectivePartId: schizoaffective.id, objectivePartIds: [schizoaffective.id, catatonia.id] });
    expect(validatedPartIds({ objectiveIds: ["o115"], objectivePartId: duration.id }, inventory)).toEqual([duration.id]);
    expect(validatedPartIds({ objectiveIds: ["other"], objectivePartIds: [duration.id] }, inventory)).toEqual([]);
  });

  it("reads every tested part from an event, from its tags or the history mapping", () => {
    expect(partsOfEvent(cmp(1, true, [duration.id, schizoaffective.id]), inventory)).toEqual([duration.id, schizoaffective.id]);
    expect(partsOfEvent({ questionKey: "q-old" }, inventory)).toEqual([duration.id]);
  });

  it("plans one question per open part and lists every open part", () => {
    const parts = [{ id: "p1", attempts: 1, covered: true }, { id: "p2" }, { id: "p3" }, { id: "p4" }].map(part => ({ attempts: 0, covered: false, ...part }));
    expect(firstPassQuestionsRemaining([{ _parts: parts }, { id: "single" }], () => false)).toEqual({ questions: 4, maxQuestions: 4, parts: 3, partsTotal: 4 });
    expect(partTargetsFor({ _parts: parts }, 2)).toEqual(["p2", "p3", "p4"]);
    expect(objectivePartsPrompt([{ id: "o", _parts: parts, _targetPartIds: ["p2", "p3", "p4"] }])).toContain("comparison item");
  });

});

describe("mastery needs every part", () => {
  const DAY = 86_400_000;
  const answers = [
    { correct: true, orderLevel: "first-order", at: 1 * DAY },
    { correct: true, orderLevel: "second-order", at: 2 * DAY }, { correct: true, orderLevel: "second-order", at: 3 * DAY },
    { correct: true, orderLevel: "second-order", taskType: "discrimination", confidence: 5, at: 4 * DAY }, { correct: true, orderLevel: "second-order", taskType: "discrimination", confidence: 5, at: 5 * DAY },
    { correct: true, orderLevel: "third-order", at: 6 * DAY },
    { correct: true, orderLevel: "second-order", taskType: "fresh-retest", at: 9 * DAY },
  ].map((answer, index) => ({ ...answer, questionKey: `k${index}`, reasoningVerified: true }));
  const entry = { recentFreshAnswers: answers };

  it("holds an otherwise-mastered objective at Integration until each part is earned", () => {
    expect(ladderForObjective(entry, { now: 10 * DAY }).rung).toBe(5);
    const held = ladderForObjective(entry, { now: 10 * DAY, parts: [{ id: "p1", label: "Duration", covered: true, earned: true }, { id: "p2", label: "Catatonia", covered: true, earned: false }] });
    expect(held).toMatchObject({ rung: 4, next: { step: "parts", partIds: ["p2"] }, parts: { total: 2, earned: 1, covered: 2 }, retestDue: false });
    expect(ladderForObjective(entry, { now: 10 * DAY, parts: [{ id: "p1", covered: true, earned: true }] }).rung).toBe(5);
  });

  it("keeps practice readiness open while parts are untested", () => {
    const evidence = { objectives: { o115: { attempts: 6, correct: 6, sessions: ["a", "b"], taskTypes: { recall: 2, application: 4 }, recentFreshAnswers: answers, recent: [true, true, true] } } };
    const open = objectivePracticePlan([{ ...objective, _parts: [{ id: "p2", label: "Catatonia", covered: true, earned: false }] }], evidence).rows[0];
    expect(open.ready).toBe(false);
    expect(objectivePracticePlan([{ ...objective, _parts: [{ id: "p2", label: "Catatonia", covered: true, earned: true }] }], evidence).rows[0].ready).toBe(true);
    expect(open.missingRequirements.join(" ")).toMatch(/parts to earn: Catatonia/);
  });

  it("gives fractional credit, gates first pass on every part, and marks struggling only when most parts are", () => {
    const part = (id, extra) => ({ id, label: id, attempts: 1, covered: true, earned: false, struggling: false, ...extra });
    const evidence = { objectives: { o115: { attempts: 3, correct: 2, recent: [true, true, false], latestMiss: true } } };
    const row = (parts) => objectivePracticePlan([{ ...objective, _parts: parts }], evidence).rows[0];
    const oneMiss = row([part("a", { earned: true }), part("b", { earned: true }), part("c", { struggling: true }), part("d", { attempts: 0, covered: false })]);
    expect(oneMiss.credit).toBe(0.5);
    expect(oneMiss.state).not.toBe("struggling");
    expect(oneMiss.firstPassDone).toBe(false);
    expect(lectureCompletion([{ ...objective, _parts: [part("a"), part("b", { attempts: 0, covered: false })] }], evidence).complete).toBe(false);
    expect(lectureCompletion([{ ...objective, _parts: [part("a"), part("b")] }], evidence).complete).toBe(true);
    expect(row([part("a", { struggling: true }), part("b", { struggling: true }), part("c")]).state).toBe("struggling");
  });
});

describe("quiz preparation with parts", () => {
  it("builds parts once, steers the writer to untested parts and tags accepted questions", async () => {
    const question = { stem: "A 24-year-old has had hallucinations and disorganized speech for six weeks after a stressor, with full return to baseline function. Which diagnosis best fits this course?", choices: { A: "Schizophreniform disorder", B: "Brief psychotic disorder" }, correct: "A", objectiveIds: ["o115"], objectivePartId: duration.id };
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [question] });
    const ensureObjectiveParts = vi.fn().mockResolvedValue(inventory);
    const result = await prepareObjectiveQuiz(
      { objectives: [objective], lectureIdHint: "L67", blockId: "b", sourcePages: pages, lectureText: pages.map(page => page.text).join("\n").repeat(4), questionCount: 1, evidenceModel: { objectives: {}, learningJournal: [] } },
      { callAIJSON, ensureObjectiveParts, prepareBatchSize: 1, reviewBatchSize: 1, maxPrepareAttempts: 1, skipQuestionAudit: true }
    );
    expect(ensureObjectiveParts).toHaveBeenCalledWith(expect.objectContaining({ lectureId: "L67", pages }), expect.objectContaining({ callAIJSON }));
    expect(callAIJSON.mock.calls[0][1]).toContain("OBJECTIVE PARTS (required)");
    expect(result.questions[0]?.objectivePartId).toBe(duration.id);
  });

  it("does not let an item on an answered part fill a slot owed to a part never answered", async () => {
    // LEC 74: "Finish first pass · 1 question" kept producing items on an
    // already-answered part, so the last open part was never asked.
    const answeredEvent = (part, at) => ({ at, correct: true, source: "quiz", objectiveIds: ["o115"], objectivePartId: part.id, objectivePartIds: [part.id], questionKey: `k${at}` });
    const journal = [answeredEvent(duration, 1), answeredEvent(schizoaffective, 2)];
    const onAnswered = { stem: "A 30-year-old has psychosis for 2 weeks with no mood episode during an illness that otherwise includes major depression. Which diagnosis fits best?", choices: { A: "Schizoaffective disorder", B: "Major depression with psychotic features" }, correct: "A", objectiveIds: ["o115"], objectivePartId: schizoaffective.id };
    const onOpen = { stem: "A 40-year-old is mute, holds rigid postures for hours and does not respond to the examiner. Which feature cluster is present?", choices: { A: "Catatonia", B: "Delirium" }, correct: "A", objectiveIds: ["o115"], objectivePartId: catatonia.id };
    const callAIJSON = vi.fn().mockResolvedValueOnce({ questions: [onAnswered] }).mockResolvedValue({ questions: [onOpen] });
    const result = await prepareObjectiveQuiz(
      { objectives: [objective], lectureIdHint: "L67", blockId: "b", sourcePages: pages, lectureText: pages.map(page => page.text).join("\n").repeat(4), questionCount: 1, evidenceModel: { objectives: {}, learningJournal: journal } },
      { callAIJSON, ensureObjectiveParts: vi.fn().mockResolvedValue(inventory), prepareBatchSize: 1, reviewBatchSize: 1, maxPrepareAttempts: 3, skipQuestionAudit: true }
    );
    expect(result.questions.map(question => question.objectivePartId)).toEqual([catatonia.id]);
    expect(callAIJSON.mock.calls[1][1]).toContain("Catatonia");
  });
});

describe("parts across lectures (exam and CBSE dashboards)", () => {
  it("recognises the same lecture text whether it arrives as chunk pages or joined text, and the first-release version", () => {
    const joined = [{ page: 1, text: pages.map(page => page.text).join("\n\f\n") }];
    expect(sourceMatches(inventory, joined)).toBe(true);
    expect(sourceMatches({ ...inventory, sourceVersion: legacyPartsSourceVersion(pages) }, pages)).toBe(true);
    expect(sourceMatches(inventory, [{ page: 1, text: "different lecture" }])).toBe(false);
    const stale = { ...inventory, sourceVersion: legacyPartsSourceVersion(pages) };
    expect(mergeInventory(stale, normalizeObjectiveParts(raw, { lectureId: "L67", objectives: [objective], pages })).objectives.o115.parts[0].id).toBe(duration.id);
  });

  it("combines lecture inventories so block objectives each carry their own parts", () => {
    const other = { ...inventory, lectureId: "L2", objectives: { o2: { parts: [{ id: "p-x", label: "Other part" }] } }, questionParts: { e_x: "p-x" } };
    const combined = combineInventories([inventory, other, null]);
    expect(Object.keys(combined.objectives).sort()).toEqual(["o115", "o2"]);
    const [a, b] = withPartTargets([objective, { id: "o2", objective: "Other" }], combined, []);
    expect(a._parts).toHaveLength(3);
    expect(b._parts.map(part => part.label)).toEqual(["Other part"]);
  });

  it("CBSE progress rows show parts and stay not-ready while parts are untested", () => {
    const progress = cbseProgress({ objectives: { b: [objective] }, evidence: { learningJournal: [] }, parts: inventory });
    expect(progress.objectives[0].parts.map(part => part.covered)).toEqual([false, false, false]);
    expect(progress.objectives[0].missingRequirements.join(" ")).toMatch(/parts to earn/);
  });

  it("exam generation builds the lecture inventory, prompts with parts and tags accepted questions", async () => {
    const lecture = { id: "L67", blockId: "b", lectureTitle: "Psychotic disorders", chunks: pages.map(page => ({ markdown: page.text.repeat(3), pageNumber: page.page })) };
    const question = { stem: "A 24-year-old has had hallucinations for six weeks with full recovery. Which diagnosis best fits?", choices: { A: "Schizophreniform disorder", B: "Brief psychotic disorder", C: "Schizophrenia", D: "Delusional disorder" }, correct: "A", explanation: "Duration 1 to 6 months.", objectiveIds: ["o115"], objectivePartId: duration.id };
    const callAIJSON = vi.fn().mockResolvedValue({ questions: [question] });
    const ensureObjectiveParts = vi.fn().mockResolvedValue(inventory);
    const result = await generateExamQuestions({ allocation: { L67: 1 }, lecturesById: { L67: lecture }, lectures: [lecture], objectivesByLecture: { L67: [objective] }, atomsByLecture: {}, blockId: "b", userId: null }, { callAIJSON, ensureObjectiveParts, skipQuestionAudit: true });
    expect(ensureObjectiveParts).toHaveBeenCalledWith(expect.objectContaining({ lectureId: "L67" }), expect.anything());
    expect(callAIJSON.mock.calls[0][1]).toContain("OBJECTIVE PARTS (required)");
    expect(result.questions[0]?.objectivePartId).toBe(duration.id);
  });
});

describe("Today's schedule context", () => {
  it("attaches parts so the planner sees an objective with untested parts as not ready", async () => {
    const { buildScheduleContext } = await import("../shell/features/today/scheduleContext.js");
    const lecture = { id: "L67", blockId: "b", lectureTitle: "Psychotic disorders" };
    const context = buildScheduleContext({ blockId: "b", terms: [{ id: "t", blocks: [{ id: "b", name: "B" }] }], lectures: [lecture], objectives: { b: [{ ...objective, linkedLecId: "L67" }] }, learnerEvidence: { learningJournal: [] }, parts: inventory });
    expect(context.objectives[0]._parts).toHaveLength(3);
    expect(objectivePracticePlan(context.objectives, {}).rows[0].missingRequirements.join(" ")).toMatch(/parts to earn/);
  });
});

describe("missedOpenPart", () => {
  const objective = { id: "o", _targetPartIds: ["ftd", "lewy"], _parts: [
    { id: "lewy", label: "Lewy body: antipsychotic sensitivity", attempts: 4, covered: true },
    { id: "ftd", label: "Frontotemporal dementia: management", attempts: 0, covered: false },
  ] };
  it("flags an item that tests an answered part while a targeted part is still open", () => {
    expect(missedOpenPart({ objectiveIds: ["o"], objectivePartIds: ["lewy"] }, [objective])?.id).toBe("ftd");
    expect(missedOpenPart({ objectiveIds: ["o"] }, [objective])?.id).toBe("ftd");
  });
  it("accepts an item covering the open part, and stops owing it once this quiz covers it", () => {
    expect(missedOpenPart({ objectiveIds: ["o"], objectivePartIds: ["ftd"] }, [objective])).toBeNull();
    expect(missedOpenPart({ objectiveIds: ["o"], objectivePartIds: ["lewy"] }, [objective], [{ objectivePartIds: ["ftd"] }])).toBeNull();
  });
  it("owes nothing for an objective without open targeted parts", () => {
    expect(missedOpenPart({ objectiveIds: ["o"], objectivePartIds: ["lewy"] }, [{ ...objective, _targetPartIds: ["lewy"] }])).toBeNull();
    expect(missedOpenPart({ objectiveIds: ["x"] }, [objective])).toBeNull();
  });
});

describe("unfilledFirstPassPart", () => {
  const part = (id, attempts = 0) => ({ id, label: id, attempts });
  const objectives = [
    { id: "vascular", _parts: [part("v1", 2), part("v2", 1)] },
    { id: "management", _parts: [part("lewy", 4), part("ftd", 0)], _targetPartIds: ["ftd"] },
  ];
  it("rejects an item on another objective while every remaining slot is owed to a part never answered", () => {
    const off = { objectiveIds: ["vascular"], objectivePartIds: ["v1"] };
    expect(unfilledFirstPassPart(off, objectives, [], 1)).toMatchObject({ part: { id: "ftd" }, objectiveId: "management" });
    expect(unfilledFirstPassPart({ objectiveIds: ["management"], objectivePartIds: ["ftd"] }, objectives, [], 1)).toBeNull();
  });
  it("still owes a never-answered part the targets skipped (a missed part was targeted instead)", () => {
    // LEC 74: BEHS.0143 targeted its missed Parkinson's part, so the untouched FTD
    // part was not protected and BEHS.0142 items took the last first-pass slot.
    const untargeted = [
      { id: "vascular", _parts: [part("v1", 2), part("v2", 1)] },
      { id: "management", _parts: [{ ...part("pd", 1), struggling: true }, part("ftd", 0)], _targetPartIds: ["pd"] },
    ];
    const off = { objectiveIds: ["vascular"], objectivePartIds: ["v2"] };
    expect(unfilledFirstPassPart(off, untargeted, [], 1)).toMatchObject({ part: { id: "ftd" }, objectiveId: "management" });
  });
  it("allows other items once the open parts are covered or there are spare slots", () => {
    const off = { objectiveIds: ["vascular"], objectivePartIds: ["v1"] };
    expect(unfilledFirstPassPart(off, objectives, [{ objectivePartIds: ["ftd"] }], 1)).toBeNull();
    expect(unfilledFirstPassPart(off, objectives, [], 3)).toBeNull();
  });
});
