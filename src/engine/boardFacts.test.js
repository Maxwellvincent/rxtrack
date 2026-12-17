import { describe, expect, it } from "vitest";
import { boardFactReviewPrompt, boardFactSolvePrompt, boardFactWriterPrompt, normalizeBoardFacts } from "./boardFacts.js";
import { buildMcqPrompt, buildQuestionAuditPrompt, normalizeQuestions } from "./mcq.js";
import { buildBlindSourceReviewPrompt, decodeBlindSourceReviews } from "./blindSourceReview.js";
import { buildBlindSolvePrompt } from "./blindQuestionSolve.js";

const cfg = {
  subject: "Heme Synthesis",
  lectureText: "ALA synthase is the rate-limiting enzyme of heme synthesis. Lead inhibits ALA dehydratase and ferrochelatase.",
  objectives: [{ id: "o1", objective: "Describe regulation of heme synthesis." }],
};
const question = {
  stem: "A 6-year-old boy has elevated blood lead. Which pattern of heme intermediates is expected?",
  choices: { A: "Increased ALA", B: "Decreased ALA", C: "Increased PBG", D: "Normal", E: "Decreased protoporphyrin" },
  correct: "A", explanation: "Lead inhibits ALA dehydratase.", objectiveIds: ["o1"],
  boardFacts: ["Lead exposure is classic in children living in older homes."],
};

describe("board facts", () => {
  it("cleans, dedupes and caps the list", () => {
    expect(normalizeBoardFacts([" Lead  poisoning causes basophilic stippling ", "lead poisoning causes basophilic stippling", "x", 7], ["AIP is autosomal dominant"]))
      .toEqual(["Lead poisoning causes basophilic stippling", "AIP is autosomal dominant"]);
    expect(normalizeBoardFacts(Array.from({ length: 9 }, (_, i) => `Board fact number ${i}`))).toHaveLength(5);
    expect(normalizeBoardFacts(undefined)).toEqual([]);
  });

  it("adds no prompt text unless the config allows board facts", () => {
    expect(boardFactWriterPrompt(cfg)).toBe("");
    expect(boardFactReviewPrompt(cfg)).toBe("");
    expect(boardFactSolvePrompt(cfg)).toBe("");
    expect(buildQuestionAuditPrompt([question], cfg)).not.toContain("BOARD FACT");
    expect(buildMcqPrompt(cfg)).not.toContain("BOARD FACTS");
  });

  it("tells the writer, reviewer and both blind checks about board facts when allowed", () => {
    const on = { ...cfg, allowBoardFacts: true };
    expect(buildMcqPrompt(on)).toContain('"boardFacts"');
    const audit = buildQuestionAuditPrompt([question], on);
    expect(audit).toContain("BOARD FACT POLICY");
    expect(audit).toContain("Lead exposure is classic");
    expect(buildBlindSourceReviewPrompt([question], on)).toContain("BOARD FACT POLICY");
    expect(buildBlindSolvePrompt([question], on)).toContain("only when the supplied lecture evidence names its topic");
    expect(audit).toContain("the lecture names its topic");
    expect(audit).toContain("a tested relationship whose topic no catalog excerpt names");
    // Unchanged checks are named as still in force.
    expect(audit).toMatch(/correct single best key, blind solve, ambiguity, vignette consistency/);
  });

  it("keeps the board-fact list through normalization and blind-review decoding", () => {
    expect(normalizeQuestions({ questions: [question] })[0].boardFacts).toEqual(question.boardFacts);
    expect(normalizeQuestions({ questions: [{ ...question, boardFacts: [] }] })[0]).not.toHaveProperty("boardFacts");
    const decoded = decodeBlindSourceReviews({ reviews: [{ i: 0, k: "A", a: true, bf: ["AIP is autosomal dominant"] }] }, cfg);
    expect(decoded.reviews[0].boardFacts).toEqual(["AIP is autosomal dominant"]);
  });
});
