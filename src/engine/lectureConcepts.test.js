import { describe, expect, it } from "vitest";
import {
  conceptAsObjective, conceptCoverage, conceptCoverageLabel, conceptForQuestion, conceptPrompt, conceptSourceVersion,
  conceptStatusFromQuestions, conceptsForLecture, CONCEPT_VERSION, lectureConceptBarFromConcepts, normalizeConcepts, objectiveConcepts,
} from "./lectureConcepts.js";

const lectureText = "Heme synthesis starts with ALA synthase and PLP.\fLead inhibits ALA dehydratase and ferrochelatase.\fPorphyria cutanea tarda: uroporphyrinogen decarboxylase, photosensitivity.";
const objectives = [{ id: "o1", objective: "Describe ALA synthase regulation" }, { id: "o2", objective: "Discuss lead poisoning" }];
const reply = { concepts: [
  { name: "ALA synthase and PLP", teaches: "ALA synthase is the rate-limiting step and needs PLP.", pages: [1, 1], objectiveIds: ["o1", "bogus"], keyTerms: ["ALA synthase", "PLP", "not in lecture"] },
  { name: "Lead poisoning", teaches: "Lead inhibits ALA dehydratase and ferrochelatase.", pages: [2, 2], objectiveIds: ["o2"], keyTerms: ["ALA dehydratase", "ferrochelatase"] },
  { name: "Porphyria cutanea tarda", teaches: "UROD deficiency causes photosensitive blistering.", pages: [3, 9], objectiveIds: [], keyTerms: ["uroporphyrinogen decarboxylase", "photosensitivity"] },
  { name: "x" },
] };
const concepts = normalizeConcepts(reply, { objectives, pageCount: 3, lectureText });
const q = (stem, extra = {}) => ({ stem, choices: { A: "x", B: "y" }, correct: "A", explanation: "", objectiveIds: [], ...extra });

describe("lecture concepts", () => {
  it("cleans the model reply: stable ids, valid objective ids, terms that are in the lecture, clamped pages", () => {
    expect(concepts.map((concept) => concept.id)).toEqual(["c-ala-synthase-and-plp", "c-lead-poisoning", "c-porphyria-cutanea-tarda"]);
    expect(concepts[0].objectiveIds).toEqual(["o1"]);
    expect(concepts[0].keyTerms).toEqual(["ALA synthase", "PLP"]);
    expect(concepts[2].pages).toEqual([3, 3]);
  });

  it("asks for concepts spanning several slides and includes objective ids", () => {
    const prompt = conceptPrompt({ title: "Heme", lectureText, objectives });
    expect(prompt).toContain("two to three slides");
    expect(prompt).toContain("id=o2");
    expect(prompt).toContain("[Page 3]");
    expect(conceptPrompt({ title: "Heme", lectureText, objectives, units: [{ title: "Lead and enzymes", start: 2, end: 2 }] })).toContain("Lead and enzymes (pages 2-2)");
  });

  it("uses stored concepts only for the same lecture text, else falls back to objectives", () => {
    const stored = { version: CONCEPT_VERSION, sourceVersion: conceptSourceVersion(lectureText), concepts };
    expect(conceptsForLecture(stored, { lectureText, objectives }).source).toBe("lecture");
    expect(conceptsForLecture(stored, { lectureText: `${lectureText} changed`, objectives }).source).toBe("objectives");
    expect(conceptsForLecture(null, { objectives }).concepts).toEqual(objectiveConcepts(objectives));
  });

  it("tags a question to the concept it tests, preferring a stored conceptId", () => {
    expect(conceptForQuestion(q("A child with high blood lead has inhibited ALA dehydratase; which enzyme else is blocked?", { choices: { A: "ferrochelatase" } }), concepts)).toBe("c-lead-poisoning");
    expect(conceptForQuestion(q("Blistering photosensitivity from uroporphyrinogen decarboxylase deficiency"), concepts)).toBe("c-porphyria-cutanea-tarda");
    expect(conceptForQuestion(q("Unrelated renal question"), concepts)).toBeNull();
    expect(conceptForQuestion(q("anything", { conceptId: "c-lead-poisoning" }), concepts)).toBe("c-lead-poisoning");
  });

  it("counts a concept covered at two questions and lists the rest", () => {
    const questions = [q("1", { conceptId: "c-lead-poisoning" }), q("2", { conceptId: "c-lead-poisoning" }), q("3", { conceptId: "c-porphyria-cutanea-tarda" })];
    const coverage = conceptCoverage(concepts, questions);
    expect(coverageLabel(coverage)).toBe("Concepts covered: 1/3");
    expect(coverage.uncovered.map((concept) => concept.id)).toEqual(["c-ala-synthase-and-plp", "c-porphyria-cutanea-tarda"]);
  });

  it("gives each concept a status from answered questions, falling back to linked objectives", () => {
    expect(conceptStatusFromQuestions([]).status).toBe("unseen");
    expect(conceptStatusFromQuestions([{ timesAnswered: 2, timesCorrect: 2, lastCorrect: true }, { timesAnswered: 1, timesCorrect: 1, lastCorrect: true }]).status).toBe("solid");
    expect(conceptStatusFromQuestions([{ timesAnswered: 3, timesCorrect: 1, lastCorrect: true }]).status).toBe("weak");
    expect(conceptStatusFromQuestions([{ timesAnswered: 1, timesCorrect: 1, lastCorrect: true }]).status).toBe("shaky");
    const bar = lectureConceptBarFromConcepts(concepts, [q("1", { conceptId: "c-lead-poisoning", timesAnswered: 1, timesCorrect: 0, lastCorrect: false })], { objectiveStatus: new Map([["o1", "solid"]]) });
    expect(bar.concepts.map((concept) => concept.status)).toEqual(["solid", "weak", "unseen"]);
    expect(bar.counts).toEqual({ solid: 1, shaky: 0, weak: 1, unseen: 1 });
    expect(bar.toWork.map((concept) => concept.id)).toEqual(["c-lead-poisoning", "c-porphyria-cutanea-tarda"]);
  });

  it("turns a concept no objective covers into an objective-shaped target", () => {
    expect(conceptAsObjective(concepts[2], "lec1")).toEqual(expect.objectContaining({ id: "concept:c-porphyria-cutanea-tarda", linkedLecId: "lec1", conceptId: "c-porphyria-cutanea-tarda" }));
  });
});

function coverageLabel(coverage) { return conceptCoverageLabel(coverage); }
