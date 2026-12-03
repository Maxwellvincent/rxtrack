import { describe, expect, it } from "vitest";
import { missedSitting } from "./missedQuestions.js";
import { weakConceptQuizCount } from "./nextLectureQuiz.js";

describe("missedSitting", () => {
  it("takes at most 10, biggest concept first, round-robin across concepts", () => {
    const group = (name, n) => ({ concept: name, questions: Array.from({ length: n }, (_, i) => `${name}${i}`) });
    expect(missedSitting([group("a", 1), group("b", 3), group("c", 2)])).toEqual(["b0", "c0", "a0", "b1", "c1", "b2"]);
    expect(missedSitting([group("a", 30), group("b", 30)])).toHaveLength(10);
  });
});

describe("weakConceptQuizCount", () => {
  it("asks the correct answers in a row a concept is still short of", () => {
    expect(weakConceptQuizCount(0)).toBe(4);
    expect(weakConceptQuizCount(3)).toBe(1);
    expect(weakConceptQuizCount(9)).toBe(1);
  });
});
