import { describe, expect, it } from "vitest";
import { nextLectureQuiz } from "./nextLectureQuiz.js";

const passes = (over = {}) => ({ done: 1, target: 3, weak: false, today: { started: false, complete: false, remaining: ["a", "b", "c"] }, ...over });

describe("nextLectureQuiz", () => {
  it("finishes the first pass first: one question per unanswered part, at most 20 a sitting", () => {
    expect(nextLectureQuiz({ firstPassLeft: { questions: 7 }, passes: passes({ done: 0 }) })).toMatchObject({ kind: "first", count: 7 });
    expect(nextLectureQuiz({ firstPassLeft: { questions: 31 } })).toMatchObject({ kind: "first", count: 20 });
  });

  it("then runs today's pass on the objectives not yet right today, weakest first, at most 10", () => {
    const plan = nextLectureQuiz({ firstPassLeft: { questions: 0 }, passes: passes(), focusFor: (ids) => [...ids].reverse() });
    expect(plan).toMatchObject({ kind: "pass", count: 3, focusIds: ["c", "b", "a"], pass: 2 });
    const many = Array.from({ length: 14 }, (_, i) => `o${i}`);
    expect(nextLectureQuiz({ firstPassLeft: { questions: 0 }, passes: passes({ today: { started: true, complete: false, remaining: many } }) }).count).toBe(10);
  });

  it("once today's pass is done or the target is met, offers saved items due, then a short set on weak objectives", () => {
    const doneToday = passes({ done: 2, today: { started: true, complete: true, remaining: [] } });
    expect(nextLectureQuiz({ firstPassLeft: { questions: 0 }, passes: doneToday, dueSaved: 4 })).toMatchObject({ kind: "due", count: 4 });
    expect(nextLectureQuiz({ firstPassLeft: { questions: 0 }, passes: doneToday, dueSaved: 30 })).toMatchObject({ kind: "due", count: 10 });
    expect(nextLectureQuiz({ firstPassLeft: { questions: 0 }, passes: doneToday, weakIds: ["a", "b"] })).toMatchObject({ kind: "extra", count: 4, focusIds: ["a", "b"] });
    expect(nextLectureQuiz({ firstPassLeft: { questions: 0 }, passes: passes({ done: 3 }) })).toMatchObject({ kind: "rest" });
  });

  it("falls back to 5 weakest-first questions for a lecture with no pass record", () => {
    expect(nextLectureQuiz({ firstPassLeft: { questions: 0 }, passes: null })).toMatchObject({ kind: "extra", count: 5 });
  });
});
