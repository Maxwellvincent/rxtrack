import { describe, expect, it } from "vitest";
import { CBSE_OWNER, CBSE_BLOCK_ID, ensureCbseTerms, buildCbsePool, cbseProgress, selectCbseQuestions } from "./cbsePrep.js";
const terms = [{ id: "t1", name: "Term 1", blocks: [{ id: "b1", name: "Foundations" }] }, { id: "t2", name: "Term 2", blocks: [{ id: "b2", name: "Neuro" }] }];
const q = (stem, extra = {}) => ({ stem, choices: { A: "Key", B: "Distractor" }, correct: "A", ...extra });
const banks = { "ExamSoft.pdf": [q("A foundation concept")], "Homework.pdf": [q("A neural concept", { sourceSection: "NB 05", sourceSectionTitle: "Neurons and Glia" })] };
const meta = { one: { filename: "ExamSoft.pdf", blockId: "b1", sourceKind: "examsoft" }, two: { filename: "Homework.pdf", blockId: "b2", sourceKind: "homework" } };
const lectures = [{ id: "l5", blockId: "b2", lectureNumber: 5, lectureTitle: "NB 05 Neurons and Glia" }];
it("adds the personal CBSE block once without changing existing terms or another account", () => {
  const next = ensureCbseTerms(terms, CBSE_OWNER);
  expect(next.slice(0,2)).toEqual(terms);
  expect(next[2].blocks[0]).toMatchObject({ id: CBSE_BLOCK_ID, examDate: "2026-12-09", examWindowEnd: "2026-12-10" });
  expect(ensureCbseTerms(next, CBSE_OWNER)).toBe(next);
  expect(ensureCbseTerms(terms, "other-account")).toBe(terms);
});
it("consolidates exact school duplicates, excludes incomplete figures and preserves source blocks", () => {
  const pool = buildCbsePool({ ...banks, "Copy.pdf": [q("A foundation concept"), q("An image question", { hasImage: true })] }, meta, lectures, terms);
  expect(pool.questions).toHaveLength(2); expect(pool.duplicates).toBe(1); expect(pool.excluded).toBe(1);
  expect(pool.questions[1]).toMatchObject({ sourceBlockId: "b2", sourceTermName: "Term 2", lectureId: "l5", objectiveIds: [] });
});
it("counts all-term answered evidence once, keeps report scores separate and leaves unlinked objectives uncredited", () => {
  const pool = buildCbsePool(banks, meta, lectures, terms).questions;
  const session = { sessionId: "s", status: "submitted", submittedAt: 100, blockId: CBSE_BLOCK_ID, questions: pool, answers: [{ questionId: pool[1].questionId, value: "B" }] };
  const report = { id: "r", concept: "Neuro", reportScore: 30, reportSampleSize: 10, masteryLevel: "struggling", tags: ["exam-report"] };
  const progress = cbseProgress({ sessions: [session, session], lectures, weakConcepts: { b2: [report] }, objectives: { b2: [{ id: "o", objective: "Describe neurons" }] }, calibration: { b1: [{ ts: 1, concept: "ATP", correct: true }, { ts: 1, concept: "ATP", correct: true }] } });
  expect(progress.answered).toBe(2); expect(progress.correct).toBe(1); expect(progress.reports[0].reportScore).toBe(30);
  expect(progress.concepts.find(row => row.label === "Neurons and Glia").blockId).toBe("b2");
  expect(progress.objectives[0].attempts).toBe(0); expect(progress.unlinked).toBe(2);
});
it("selects mixed terms faithfully and never silently creates a shorter exam", () => {
  const pool = buildCbsePool(banks, meta, lectures, terms).questions;
  const progress = cbseProgress();
  expect(selectCbseQuestions(pool, progress, { count: 2, random: () => .5 }).questions.map(q => q.sourceBlockId)).toEqual(["b1","b2"]);
  expect(selectCbseQuestions(pool, progress, { count: 3 }).error).toMatch(/Only 2/);
  expect(selectCbseQuestions(pool, progress, { count: 2, source: "examsoft" }).error).toMatch(/Only 1/);
});
it("weak and unseen practice use previous answer outcomes across blocks", () => {
  const pool = buildCbsePool(banks, meta, lectures, terms).questions;
  const session = { sessionId: "s", status: "submitted", questions: pool, answers: [{ questionId: pool[0].questionId, value: "B" }] };
  const progress = cbseProgress({ sessions: [session] });
  expect(selectCbseQuestions(pool, progress, { count: 1, mode: "weak" }).questions[0].sourceBlockId).toBe("b1");
  expect(selectCbseQuestions(pool, progress, { count: 1, mode: "unseen" }).questions[0].sourceBlockId).toBe("b2");
});
it("weak-first puts missed questions first and backfills from the rest instead of failing", () => {
  const pool = buildCbsePool(banks, meta, lectures, terms).questions;
  const session = { sessionId: "s", status: "submitted", questions: pool, answers: [{ questionId: pool[0].questionId, value: "B" }] };
  const progress = cbseProgress({ sessions: [session] });
  expect(selectCbseQuestions(pool, progress, { count: 2, mode: "weak" }).error).toMatch(/Only 1/);
  const picked = selectCbseQuestions(pool, progress, { count: 2, mode: "weak-first" });
  expect(picked.error).toBeUndefined();
  expect(picked.questions).toHaveLength(2);
});

import { cbseSourceGroup, cbseSourceCounts, CBSE_SOURCE_OPTIONS } from "./cbsePrep.js";
describe("CBSE source groups", () => {
  const mk = (sourceKind, sourceFile, extra = {}) => ({ sourceKind, sourceFile, stem: `${sourceFile} stem`, choices: { A: "x", B: "y" }, correct: "A", ...extra });
  const pool = [
    mk("school", "BPM2 ESOFT QUIZ 4 F2026", { sourceTermName: "Term 1" }),
    mk("examsoft", "Quiz.pdf", { sourceTermName: "Term 2" }),
    mk("imcq", "NB IMCQ KEY 06", { sourceTermName: "Term 2" }),
    mk("supplemental", "Week 15 NB NSCI Practice Questions", { sourceTermName: "Term 2" }),
    mk("supplemental", "NBME sample - Physiology", { sourceBlockId: "cbse-prep", sourceTermName: "CBSE" }),
  ];
  it("classifies ESoft (including school-kind ESoft files), IMCQ, weekly practice and NBME/USMLE samples", () => {
    expect(pool.map(cbseSourceGroup)).toEqual(["examsoft", "examsoft", "imcq", "practice", "nbme"]);
    expect(CBSE_SOURCE_OPTIONS.map(o => o.id)).toEqual(expect.arrayContaining(["all", "examsoft", "imcq", "school-exams", "practice", "nbme"]));
    expect(cbseSourceCounts(pool)).toMatchObject({ all: 5, examsoft: 2, imcq: 1, "school-exams": 3, practice: 1, nbme: 1 });
  });
  it("filters practice by source group and by term", () => {
    const progress = { reports: [], objectives: [], itemHistory: new Map() };
    expect(selectCbseQuestions(pool, progress, { count: 2, source: "examsoft" }).questions.map(cbseSourceGroup)).toEqual(["examsoft", "examsoft"]);
    expect(selectCbseQuestions(pool, progress, { count: 3, source: "school-exams" }).questions).toHaveLength(3);
    expect(selectCbseQuestions(pool, progress, { count: 1, source: "imcq" }).questions[0].sourceFile).toBe("NB IMCQ KEY 06");
    expect(selectCbseQuestions(pool, progress, { count: 1, source: "examsoft", term: "Term 1" }).questions[0].sourceFile).toMatch(/ESOFT/);
    expect(selectCbseQuestions(pool, progress, { count: 2, source: "examsoft", term: "Term 1" }).error).toMatch(/Only 1/);
  });
});
it("counts a pick recorded on an uploaded quiz review as an early attempt that later practice replaces", () => {
  const pool = buildCbsePool({ "Quiz 10B.txt": [q("A reviewed quiz item", { learnerAnswer: "B" })] }, { one: { filename: "Quiz 10B.txt", blockId: "b2" } }, [], terms).questions;
  const before = cbseProgress({ pool });
  expect([...before.itemHistory.values()]).toEqual([{ correct: false, at: 1, value: "B" }]);
  expect(before.answered).toBe(1);
  const session = { sessionId: "s", status: "submitted", submittedAt: 5, questions: [pool[0]], answers: [{ questionId: pool[0].questionId, value: "A", answeredAt: 5 }] };
  const after = cbseProgress({ pool, sessions: [session] });
  expect([...after.itemHistory.values()]).toEqual([{ correct: true, at: 5, value: "A" }]);
  expect(after.answered).toBe(1);
});

describe("repair-first daily set", () => {
  const q = (id, block) => ({ questionId: id, stem: `Stem ${id} about a distinct finding`, choices: { A: `a${id}`, B: `b${id}` }, correct: "A", sourceBlockId: block });
  it("asks misses from earlier days first, then weak and unseen, never today's misses twice", async () => {
    const { cbseQuestionKey } = await import("./cbsePrep.js");
    const pool = [q("old-miss", "b1"), q("today-miss", "b1"), q("right", "b2"), q("fresh1", "b2"), q("fresh2", "b1")];
    const todayStart = 1000;
    const itemHistory = new Map([
      [cbseQuestionKey(pool[0]), { correct: false, at: 500 }],
      [cbseQuestionKey(pool[1]), { correct: false, at: 1500 }],
      [cbseQuestionKey(pool[2]), { correct: true, at: 500 }],
    ]);
    const progress = { reports: [], objectives: [], itemHistory };
    const picked = selectCbseQuestions(pool, progress, { count: 3, mode: "repair-first", todayStart, random: () => .5 }).questions.map(x => x.questionId);
    expect(picked[0]).toBe("old-miss");
    expect(picked).not.toContain("today-miss");
    expect(picked).toEqual(expect.arrayContaining(["fresh1", "fresh2"]));
    // A small pool still yields a set instead of an error.
    expect(selectCbseQuestions(pool, progress, { count: 50, mode: "repair-first", todayStart }).questions.length).toBe(4);
  });
});

describe("bsceScheduleInputs", () => {
  it("reads the BSCE date and the other blocks' exam dates, saved dates first", async () => {
    const { bsceScheduleInputs } = await import("./cbsePrep.js");
    const terms = [{ blocks: [{ id: "nb3", examDate: "2026-12-05" }, { id: "old" }] }, { blocks: [{ id: CBSE_BLOCK_ID, examDate: "2026-12-09" }] }];
    expect(bsceScheduleInputs(terms, { nb3: "2026-12-07" })).toEqual({ bsceExamDate: "2026-12-09", otherExamDates: ["2026-12-07"] });
    // A saved date for a block missing from the loaded terms still counts.
    expect(bsceScheduleInputs([], { __comprehensive: "2026-12-09", "29c4": "2026-12-07" })).toEqual({ bsceExamDate: "2026-12-09", otherExamDates: ["2026-12-07"] });
  });
});

describe("esoftChecklist", () => {
  it("lists ESoft quizzes by term in quiz order with progress", async () => {
    const { esoftChecklist, cbseQuestionKey } = await import("./cbsePrep.js");
    const q = (file, term, id) => ({ questionId: id, stem: `Stem ${id} distinct`, choices: { A: `a${id}`, B: `b${id}` }, correct: "A", sourceFile: file, sourceTermName: term, sourceBlockName: "B" });
    const pool = [q("FTM ESoft Quiz 10", "Term 1", "1"), q("FTM ESoft Quiz 2", "Term 1", "2"), q("FTM ESoft Quiz 2", "Term 1", "3"), q("BPM2 ESOFT QUIZ 1", "Term 2", "4"), { ...q("Homework 1", "Term 1", "5"), sourceFile: "Weekly practice homework" }];
    const history = new Map([[cbseQuestionKey(pool[1]), { correct: true }], [cbseQuestionKey(pool[2]), { correct: false }], [cbseQuestionKey(pool[3]), { correct: true }]]);
    const rows = esoftChecklist(pool, history);
    expect(rows.map(row => row.id)).toEqual(["FTM ESoft Quiz 2", "FTM ESoft Quiz 10", "BPM2 ESOFT QUIZ 1"]);
    expect(rows[0]).toMatchObject({ total: 2, answered: 2, correct: 1, missed: 1, status: "done", accuracy: 0.5 });
    expect(rows[1].status).toBe("new");
    expect(rows[2].status).toBe("done");
  });
});
