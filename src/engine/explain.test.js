import { describe, expect, it } from "vitest";
import { addAttempt, applyGrade, conceptsForRange, emptyExplain, explainIndexEntry, explanationScores, latestAttempt, normalizeGrade, normalizePacks, packStillValid, selfGrade, weakExplanations, conceptIdFromUnit, explainUnitId, blankGrade } from "./explain.js";
import { dueBeforeExam, explainChecksToday, recordExplanation, reopenCard } from "./explainSchedule.js";
import { lectureConceptBarFromConcepts } from "./lectureConcepts.js";
import { weaknessRetest } from "./lectureMastery.js";

const DAY = 86400000, T0 = new Date(2026, 11, 24, 12).getTime();
const day = (n) => T0 + n * DAY;
const run = (scores) => { let card = null, at = T0; const days = []; for (const score of scores) { card = recordExplanation(card, { score, at }); if (!card.dueAt) break; days.push(Math.round((card.dueAt - T0) / DAY)); at = card.dueAt; } return { card, days }; };

describe("schedule", () => {
  it("tapers and leaves the queue once learned, on the days the design promised", () => {
    expect(run([90, 90, 90])).toMatchObject({ days: [3, 17], card: { dueAt: null, learnedAt: day(17) } });
    expect(run([75, 90, 90, 90])).toMatchObject({ days: [2, 9, 32], card: { learnedAt: day(32) } });
    expect(run([40, 90, 90, 90, 90])).toMatchObject({ days: [1, 4, 12, 34], card: { learnedAt: day(34) } });
  });
  it("a miss brings the concept back sooner and restarts the passes it needs", () => {
    const { card } = run([90, 90, 30]);
    expect(card.passes).toBe(0);
    expect((card.dueAt - day(17)) / DAY).toBeLessThan(5);
  });
  it("an early pass moves nothing; an early miss counts", () => {
    const card = recordExplanation(null, { score: 90, at: T0 });
    expect(recordExplanation(card, { score: 100, at: T0 + 3600000 })).toBe(card);
    expect(recordExplanation(card, { score: 20, at: T0 + 3600000 }).dueAt).toBeLessThan(card.dueAt);
  });
  it("moves a check that would land after the exam into the week before it", () => {
    expect(dueBeforeExam(day(30), T0, day(20))).toBe(day(13));
    expect(dueBeforeExam(day(10), T0, day(20))).toBe(day(10));
    expect(dueBeforeExam(day(10), T0, day(5))).toBe(day(10)); // already in exam week
    expect(dueBeforeExam(day(10), T0, day(-5))).toBe(day(10));
  });
  it("a missed question reopens a learned concept for one more check", () => {
    const { card } = run([90, 90, 90]);
    const open = reopenCard(card, day(60));
    expect(open).toMatchObject({ learnedAt: null, dueAt: day(61) });
    expect(recordExplanation(open, { score: 90, at: day(61) }).learnedAt).toBe(day(61));
    expect(reopenCard({ dueAt: 5 }, 9)).toEqual({ dueAt: 5 });
  });
  it("offers five checks a day, likeliest forgotten first, counting those done today", () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ id: i, dueAt: T0 - DAY, stability: 1 + i, lastReviewAt: T0 - 5 * DAY }));
    expect(explainChecksToday(rows, T0).map((row) => row.id)).toEqual([0, 1, 2, 3, 4]);
    expect(explainChecksToday([...rows, { lastCheckAt: T0 }, { lastCheckAt: T0 - DAY }], T0)).toHaveLength(4);
    expect(explainChecksToday([{ dueAt: T0 + 3 * 3600000 }, { dueAt: day(1) }], T0)).toHaveLength(1);
  });
});

const lectureText = "Title\fAcute intermittent porphyria is caused by a deficiency of PBG deaminase.\fDrugs that induce CYP enzymes raise the demand for heme, so ALA synthase goes up.";
const concepts = [{ id: "c-aip", name: "AIP", pages: [2, 3], objectiveIds: ["o1"] }];
const raw = { concepts: [{ id: "c-aip", literal: { q: "What goes wrong?", a: "PBG deaminase is deficient." }, mechanism: { q: "Why do drugs trigger it?", a: "They raise heme demand." }, connection: "More demand meets a blocked step.",
  ideas: [
    { text: "PBG deaminase is deficient", kind: "main", big: true, ask: "Which step fails?", quote: "caused by a deficiency of PBG deaminase" },
    { text: "CYP induction raises heme demand", kind: "cause", big: true, ask: "What do some drugs change?", quote: "induce CYP enzymes raise the demand for heme" },
    { text: "ALA synthase goes up", kind: "fact", big: false, ask: "", quote: "so ALA synthase goes up" },
    { text: "Invented", kind: "fact", big: true, ask: "?", quote: "this sentence is not on any slide" }] }] };
const pack = () => normalizePacks(raw, { concepts, lectureText })["c-aip"];

describe("prompts", () => {
  it("keeps only ideas whose quote is on the concept's slides", () => {
    expect(pack().ideas.map((idea) => [idea.id, idea.big, idea.slide])).toEqual([["i1", true, 2], ["i2", true, 3], ["i3", false, 3]]);
  });
  it("rejects a pack without two supported big ideas, and unknown concepts", () => {
    const one = structuredClone(raw); one.concepts[0].ideas[1].quote = "made up words that are absent";
    expect(normalizePacks(one, { concepts, lectureText })).toEqual({});
    expect(normalizePacks({ concepts: [{ ...raw.concepts[0], id: "nope" }] }, { concepts, lectureText })).toEqual({});
    expect(normalizePacks(null, { concepts, lectureText })).toEqual({});
  });
  it("turns down answers about the slides, yes/no asks, and one sentence counted as two big ideas", () => {
    const attempt = (change) => { const copy = structuredClone(raw), problems = {}; change(copy.concepts[0]); return { packs: normalizePacks(copy, { concepts, lectureText, problems }), problem: problems["c-aip"] }; };
    expect(attempt((c) => { c.mechanism.a = "The slide states it is asymmetric, but does not explain why."; }).problem).toMatch(/talks about the slides/);
    expect(attempt((c) => { c.ideas[0].ask = "Is the step reversible?"; }).packs).toEqual({});
    const doubled = attempt((c) => { c.ideas[1] = { ...c.ideas[1], quote: "a deficiency of PBG deaminase" }; });
    expect(doubled.packs).toEqual({}); expect(doubled.problem).toMatch(/fewer than two/);
  });
  it("stays valid after a re-upload only while its quotes are still there", () => {
    expect(packStillValid(pack(), `New slide\f${lectureText}`)).toBe(true);
    expect(packStillValid(pack(), "Different lecture")).toBe(false);
  });
  it("picks the concepts that finish on the slides just studied", () => {
    const list = [{ id: "a", pages: [1, 3] }, { id: "b", pages: [3, 6] }, { id: "c", pages: [7, 8] }, { id: "d", pages: null }];
    expect(conceptsForRange(list, 1, 5).map((c) => c.id)).toEqual(["a"]);
    expect(conceptsForRange(list, 4, 5).map((c) => c.id)).toEqual(["b"]);
  });
  it("round-trips the recall unit id", () => {
    expect(conceptIdFromUnit(explainUnitId("c-aip"))).toBe("c-aip");
    expect(conceptIdFromUnit("u123")).toBeNull();
  });
});

const attempt = { id: "a1", kind: "answers", at: T0, answers: { literal: "PBG deaminase is overactive in this disease", mechanism: "drugs need heme", ideas: {}, connection: "" } };
const reply = (marks, extra = {}) => ({ ideas: Object.entries(marks).map(([id, mark]) => ({ id, mark })), ...extra });

describe("grading", () => {
  it("scores big ideas and their connection only, in code", () => {
    const grade = normalizeGrade(reply({ i1: "got", i2: "partly", connection: "missed", i3: "got" }, { score: 99, reasons: ["M", "Z"], feedback: "ok" }), { pack: pack(), attempt });
    expect(grade.score).toBe(50);
    expect(grade.reasons).toEqual(["mechanism-gap"]);
  });
  it("retries rather than counting an unmarked idea as a miss", () => {
    expect(() => normalizeGrade(reply({ i1: "got", i2: "got" }), { pack: pack(), attempt })).toThrow(/left out/);
    expect(() => normalizeGrade({}, { pack: pack(), attempt })).toThrow();
    expect(() => normalizeGrade(reply({ i1: "toString", i2: "got", connection: "got" }), { pack: pack(), attempt })).toThrow();
  });
  it("shows a mix-up only for words the learner wrote", () => {
    const marks = { i1: "mixed", i2: "got", connection: "got" };
    const real = normalizeGrade(reply(marks, { mixups: [{ said: "PBG deaminase is overactive", fix: "It is deficient." }] }), { pack: pack(), attempt });
    expect(real.items[0].mark).toBe("mixed"); expect(real.mixups).toHaveLength(1);
    const invented = normalizeGrade(reply(marks, { mixups: [{ said: "ferrochelatase causes photosensitivity", fix: "No." }] }), { pack: pack(), attempt });
    expect(invented.items[0].mark).toBe("missed"); expect(invented.mixups).toEqual([]);
  });
  it("applies a grade once, starts the schedule, and fills the recall index", () => {
    let state = addAttempt(emptyExplain(), "c-aip", attempt);
    expect(addAttempt(state, "c-aip", { ...attempt, id: "a2" })).toBe(state); // one ungraded answer at a time
    expect(explainIndexEntry(state, "c-aip", { unitTitle: "AIP" })).toMatchObject({ unitTitle: "AIP", dueAt: null, pendingAttemptId: "a1", done: false });
    state = applyGrade(state, "c-aip", "a1", selfGrade(pack(), { i1: "got", i2: "got", connection: "got" }), T0);
    expect(latestAttempt(state, "c-aip")).toMatchObject({ status: "graded", score: 100, by: "self", rule: 1 });
    expect(applyGrade(state, "c-aip", "a1", blankGrade(pack()), T0)).toBe(state);
    expect(explainIndexEntry(state, "c-aip")).toMatchObject({ dueAt: state.cards["c-aip"].dueAt, pendingAttemptId: null, step: 0 });
    expect(explanationScores(state)).toEqual({ "c-aip": { score: 100, at: T0 } });
    expect(weakExplanations(state, concepts)).toEqual([]);
  });
});

describe("where a grade shows up", () => {
  const list = [{ id: "a", name: "A", teaches: "", objectiveIds: ["o1"], keyTerms: [], pages: [2, 3] }];
  const answered = [{ stem: "q", conceptId: "a", timesAnswered: 2, timesCorrect: 2, lastCorrect: true }, { stem: "r", conceptId: "a", timesAnswered: 2, timesCorrect: 2, lastCorrect: true }];
  const status = (questions, score) => lectureConceptBarFromConcepts(list, questions, { explanations: score == null ? {} : { a: { score } } }).concepts[0].status;
  it("moves the concept bar, but solid is only earned on questions", () => {
    expect([status([], null), status([], 90), status([], 40)]).toEqual(["unseen", "shaky", "weak"]);
    expect([status(answered, null), status(answered, 95), status(answered, 40)]).toEqual(["solid", "solid", "shaky"]);
  });
  it("adds a weak explanation to Retest weaknesses with what was wrong", () => {
    const explained = [{ concept: list[0], missed: ["heme demand"], mixups: [{ said: "ALA falls", fix: "it rises" }] }];
    const retest = weaknessRetest([{ id: "o1" }, { id: "o2" }], [], [], [], explained);
    expect(retest.objectives).toEqual([{ id: "o1", _pageRanges: [[2, 3]] }]);
    expect(retest.note).toContain('could not explain "heme demand"; wrote "ALA falls" (correct: it rises)');
    expect(weaknessRetest([{ id: "o1" }], [], [])).toBeNull();
  });
});
