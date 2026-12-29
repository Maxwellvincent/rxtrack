import { describe, expect, it, vi } from "vitest";

vi.mock("../../engine/questionReuse.js", () => ({ hasReusableQuestionReview: question => Boolean(question?.reviewed) }));
import { advancedReserve, reserveTargets, takePreparedQuiz, dueLectureReviews, instantFallbackQuestions, instantQuestionCount, nextReserveLecture, readyLectureCount, readyReserve, reserveLectures, RESERVE_CEILING, RESERVE_FIRST, RESERVE_QUIZ } from "./questionReserve.js";

const now = Date.parse("2026-12-05T12:00:00");
const lecture = (id, extra) => ({ id, blockId: "b", ...extra });

describe("question reserve planning", () => {
  it("picks this week's lectures and recent uploads in the block, uploads first then nearest", () => {
    const picked = reserveLectures([
      lecture("far", { lectureDate: "2026-11-01" }),
      lecture("tomorrow", { lectureDate: "2026-12-06" }),
      lecture("lastweek", { lectureDate: "2026-11-30" }),
      lecture("uploaded", { lectureDate: "2026-10-01", createdAt: now - 3600000 }),
      lecture("other", { blockId: "x", lectureDate: "2026-12-05" }),
    ], { blockId: "b", now });
    expect(picked.map(item => item.id)).toEqual(["uploaded", "tomorrow", "lastweek"]);
  });

  it("does not build for a freshly loaded earlier-term lecture until it is confirmed", () => {
    const createdAt = now - 3600000;
    const picked = reserveLectures([
      lecture("unconfirmed", { createdAt, confirmation: "unconfirmed" }),
      lecture("scheduled", { createdAt, confirmation: "unconfirmed", lectureDate: "2027-01-20" }),
      lecture("soon", { createdAt, confirmation: "unconfirmed", lectureDate: "2026-12-06" }),
      lecture("confirmed", { createdAt: now - 40 * 86400000, confirmation: "confirmed", confirmedAt: new Date(createdAt).toISOString() }),
      lecture("removed", { createdAt, confirmation: "removed", lectureDate: "2026-12-06" }),
    ], { blockId: "b", now });
    expect(picked.map(item => item.id).sort()).toEqual(["confirmed", "soon"]);
  });

  it("fills every lecture to the first target before growing any to the ceiling", () => {
    const ready = { a: 25, b: 10 };
    const lectures = [lecture("a"), lecture("b")];
    expect(nextReserveLecture(lectures, item => ready[item.id])).toMatchObject({ lecture: { id: "b" }, target: RESERVE_FIRST });
    ready.b = 20;
    expect(nextReserveLecture(lectures, item => ready[item.id])).toMatchObject({ lecture: { id: "a" }, target: RESERVE_CEILING });
    expect(nextReserveLecture(lectures, item => ready[item.id], new Set(["a"]))).toMatchObject({ lecture: { id: "b" } });
    ready.a = ready.b = RESERVE_CEILING;
    expect(nextReserveLecture(lectures, item => ready[item.id])).toBeNull();
  });

  it("counts only reviewed, unseen, non-fallback questions as ready", () => {
    expect(readyReserve([
      { stem: "fallback", generationMode: "grounded-fallback" },
      { stem: "old", generationVersion: "v1" },
    ])).toEqual([]);
  });

  it("puts Today's plan order first, then this week's lectures, then later upcoming ones", () => {
    const picked = reserveLectures([
      lecture("next-month", { lectureDate: "2027-01-05" }),
      lecture("planned-review", { lectureDate: "2026-11-01" }),
      lecture("tomorrow", { lectureDate: "2026-12-06" }),
      lecture("in-two-weeks", { lectureDate: "2026-12-19" }),
      lecture("past", { lectureDate: "2026-10-01" }),
    ], { blockId: "b", now, priorityIds: ["planned-review", "missing", "tomorrow"] });
    expect(picked.map(item => item.id)).toEqual(["planned-review", "tomorrow", "in-two-weeks", "next-month"]);
  });

  it("gives every lecture one full quiz before topping any up", () => {
    const ready = { a: 12, b: 4 };
    expect(nextReserveLecture([lecture("a"), lecture("b")], item => ready[item.id])).toMatchObject({ lecture: { id: "b" }, target: RESERVE_QUIZ });
  });

  it("counts saved questions due for review as instantly available", () => {
    const questions = [
      { stem: "unseen", generationVersion: "v2", reviewed: true },
      { stem: "missed", generationVersion: "v2", reviewed: true, timesAnswered: 1, timesCorrect: 0, lastCorrect: false },
      { stem: "just-right", generationVersion: "v2", reviewed: true, timesAnswered: 1, timesCorrect: 1, lastCorrect: true, lastAnsweredAt: new Date(now).toISOString() },
      { stem: "unreviewed-miss", generationVersion: "v2", timesAnswered: 1, lastCorrect: false },
    ];
    expect(instantQuestionCount(questions, now)).toBe(2);
    expect(readyLectureCount(["a", "b", "a"], id => ({ a: RESERVE_QUIZ, b: 3 })[id])).toBe(1);
  });

  it("opens with unseen questions at any difficulty, then saved reviews due, never waiting", () => {
    const pool = [
      { stem: "old-right", reviewed: true, timesAnswered: 2, timesCorrect: 2, lastCorrect: true, lastAnsweredAt: "2026-10-01T00:00:00Z" },
      { stem: "hard-unseen", reviewed: true, difficulty: "hard" },
      { stem: "missed", reviewed: true, timesAnswered: 1, lastCorrect: false, lastAnsweredAt: "2026-12-04T00:00:00Z" },
      { stem: "shown", reviewed: true },
      { stem: "unreviewed" },
    ];
    const picked = instantFallbackQuestions(pool, { count: 5, now, exclude: question => question.stem === "shown" });
    expect(picked.map(question => question.stem)).toEqual(["hard-unseen", "missed", "old-right"]);
    expect(instantFallbackQuestions(pool, { count: 1, now })).toHaveLength(1);
  });
});


it("fills only missing slots with distinct eligible due reviews after provider failure", () => {
  const miss = { reviewed: true, timesAnswered: 1, lastCorrect: false };
  const pool = ["current", "wrong objective", "repair", " REPAIR ", "due", "extra"].map(stem => ({...miss, stem}));
  pool.unshift({stem: "unseen", reviewed: true}, {stem: "unverified", timesAnswered: 1, lastCorrect: false});
  const selected = dueLectureReviews(pool, {now, count: 3, current: [{stem: "Current"}],
    eligible: q => q.stem !== "wrong objective"});
  expect(selected.map(q => q.stem)).toEqual(["repair", "due"]);
});

it("fills a 20-question quiz from reviewed application and integration stock only", () => {
  const objectives = Array.from({ length: 5 }, (_, i) => ({ id: "o" + i }));
  const targets = reserveTargets(objectives, [], 5);
  expect(targets.filter(o => o._targetOrder === "third-order")).toHaveLength(2);
  const bank = Array.from({ length: 20 }, (_, i) => ({
    stem: "item " + i, reviewed: true, objectiveIds: [targets[i % 5].id], orderLevel: targets[i % 5]._targetOrder,
  }));
  const unusable = [{ reviewed: false }, { orderLevel: "first-order" }, { objectiveIds: ["outside"] },
    { firstPresentedAt: now }, { generationMode: "grounded-fallback" }].map((q,i) => ({ ...bank[0], stem: "omit " + i, ...q }));
  const stock = advancedReserve([...unusable, ...bank, ...bank], objectives);
  expect(stock).toEqual(bank);
  const quiz = takePreparedQuiz(stock, 20, [bank[0]]);
  expect(new Set(quiz).size).toBe(20);
  expect(new Set(quiz.slice(0,5).map(q => q.objectiveIds[0])).size).toBe(5);
  expect(reserveTargets(objectives, stock.slice(1), 1)[0].id).toBe(targets[0].id);
});

it("queues older lectures beyond the recent window within this block only", () => {
  const all = Array.from({ length: 30 }, (_, i) => lecture(String(i), { lectureDate: "2025-01-01" }));
  expect(reserveLectures([...all, lecture("elsewhere",{blockId:"x"})], { blockId:"b", now, includeOlder:true })).toEqual(all);
});

it("balances a full adaptive selection while preserving in-progress questions", () => {
  const stock = ["second-order", "second-order", "third-order"].map((orderLevel,i) =>
    ({stem:String(i), objectiveIds:["o"], orderLevel}));
  const preferred = stock.slice(0,2);
  expect(takePreparedQuiz(stock,2,preferred,1)).toEqual([stock[0],stock[2]]);
  expect(takePreparedQuiz(stock,2,preferred)).toEqual(preferred);
});

it("counts two long drafts sharing the same case opening only once", () => {
  const opening = "A rural hospital pharmacy reports a near miss after two nurses identify an unexpected dosage discrepancy before medication administration.";
  const item = ending => ({ reviewed:true, orderLevel:"third-order", objectiveIds:["o"], stem:opening+" "+ending });
  const first = item("The director reprimands the pharmacist. What effect would this have on reporting?");
  const duplicate = item("The director threatens dismissal. What is the most likely outcome for incident reporting?");
  const fresh = { ...first,stem:first.stem.replace("hospital pharmacy","emergency department") };
  expect(advancedReserve([first,duplicate,fresh])).toEqual([first,fresh]);
  expect(advancedReserve([first,duplicate],undefined,q=>q===first)).toEqual([duplicate]);
});

it("selects eight integrations while keeping all answered questions and surplus stock",()=>{
 const stock=Array.from({length:32},(_,i)=>({stem:String(i),objectiveIds:['obj'],orderLevel:i<24?'second-order':'third-order'}));
 const picked=takePreparedQuiz(stock,20,stock.slice(0,20),5);
 expect(picked.slice(0,5)).toEqual(stock.slice(0,5));
 expect(picked.filter(q=>q.orderLevel==='third-order')).toHaveLength(8);
 expect(new Set(picked).size).toBe(20);
 expect(stock).toHaveLength(32);
});
