import { describe, it, expect } from "vitest";
import { parseSlideQuestion, findLectureSlideQuestions, explicitSlideKey, applyLectureQuestionKeys, keyLectureQuestionsPrompt, lectureQuestionForPractice, lectureQuestionBankName } from "./lectureSlideQuestions.js";

const question = `Practice Questions

A 22-year-old woman is brought to the emergency department after collapsing at a party. Respirations are 6/min.
Which of the following substances is the most likely cause of these findings?

A. Barbiturate
B. Cocaine
C. Amphetamine
D. Bath salts
E. Ecstasy`;
const answer = `Practice Questions

A 22-year-old woman is brought to the emergency department after collapsing at a party. Respirations are 6/min.
Which of the following substances is the most likely cause of these findings?

A. Barbiturate        Depressant           Key features: respiratory depression
B. Cocaine            Stimulant
C. Amphetamine        Stimulant
D. Bath salts         Stimulant
E. Ecstasy            Stimulant`;

describe("in-lecture slide questions", () => {
  it("reads a slide question without headers or the lecturer's column notes", () => {
    const parsed = parseSlideQuestion(answer);
    expect(parsed.stem).toMatch(/^A 22-year-old woman/);
    expect(parsed.choices).toEqual({ A: "Barbiturate", B: "Cocaine", C: "Amphetamine", D: "Bath salts", E: "Ecstasy" });
  });

  it("ignores ordinary lettered content slides and drops live-poll percentages", () => {
    expect(parseSlideQuestion("Autonomics of the Lacrimal Gland\nA. Lateral horn T1\nB. Preganglionic fibers\nC. Superior cervical ganglion")).toBeNull();
    const poll = parseSlideQuestion("What is the anion gap?\nA. 6 20%\nB. 10 20%\nC. 16 20%");
    expect(poll.choices).toEqual({ A: "6", B: "10", C: "16" });
  });

  it("pairs a question with its answer slides and keeps them out of the question list", () => {
    const pages = [{ page: 38, text: "Barbiturates depress respiration." }, { page: 39, text: question }, { page: 40, text: answer }];
    const found = findLectureSlideQuestions(pages, { lectureId: "L75", blockId: "B", title: "LEC 75 Depressants" });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ sourcePage: 39, sourceAnswerPages: [40], correct: null, sourceKind: "lecture", lectureId: "L75", blockId: "B", sourceFile: lectureQuestionBankName("LEC 75 Depressants") });
    expect(found[0].debriefText).toMatch(/respiratory depression/);
  });

  it("keeps distinct questions that share a stem but not choices", () => {
    const a = "Identify the imaging modality.\nA. CT\nB. MRI\nC. PET";
    const b = "Identify the imaging modality.\nA. Conventional angiograph\nB. Digital subtraction angiograph\nC. Magnetic resonance angiograph";
    const found = findLectureSlideQuestions([{ page: 1, text: a }, { page: 2, text: b }]);
    expect(found).toHaveLength(2);
    expect(found.every(q => q.imageDependent)).toBe(true);
  });

  it("uses only explicit printed keys", () => {
    expect(explicitSlideKey("Correct answer: C", { A: 1, B: 1, C: 1 })).toBe("C");
    expect(explicitSlideKey("A. Barbiturate ✓\nB. Cocaine", { A: 1, B: 1 })).toBe("A");
    expect(explicitSlideKey("A 25-year-old answer", { A: 1 })).toBeNull();
  });

  it("applies AI keys, trusts answer-slide keys, flags lecture-text keys and filters objective ids", () => {
    const [q] = findLectureSlideQuestions([{ page: 39, text: question }, { page: 40, text: answer }], { lectureId: "L" });
    const [noSlide] = findLectureSlideQuestions([{ page: 5, text: question.replace("Barbiturate", "Ethanol") }], { lectureId: "L" });
    expect(keyLectureQuestionsPrompt([q, noSlide], { objectives: [{ id: "o1", objective: "Depressant intoxication" }], lectureExcerpt: "x" })).toMatch(/LECTURER'S ANSWER SLIDE[\s\S]*NO ANSWER SLIDE/);
    const [keyed, inferred] = applyLectureQuestionKeys([q, noSlide], { items: [
      { id: q.id, correct: "a", basis: "answer-slide", explanation: "Respiratory depression = depressant.", objectiveIds: ["o1", "bogus"] },
      { id: noSlide.id, correct: "A", basis: "answer-slide", explanation: "e" },
    ] }, [{ id: "o1" }]);
    expect(keyed).toMatchObject({ correct: "A", answerKeyVerified: true, answerKeySource: "answer-slide-ai", objectiveIds: ["o1"], curriculumLinkStatus: "evidence-verified" });
    expect(inferred).toMatchObject({ correct: "A", answerKeyVerified: false, answerKeySource: "lecture-text-ai" });
    expect(lectureQuestionForPractice(inferred).explanation).toMatch(/check it against your slides/);
  });

  it("a printed key is never overwritten by the AI", () => {
    const [q] = findLectureSlideQuestions([{ page: 1, text: `${question}\nAnswer: E` }]);
    const [keyed] = applyLectureQuestionKeys([q], { items: [{ id: q.id, correct: "A", basis: "answer-slide" }] });
    expect(keyed).toMatchObject({ correct: "E", answerKeySource: "slide-text", answerKeyVerified: true });
  });

  it("points image questions at the slide", () => {
    const [q] = findLectureSlideQuestions([{ page: 11, text: "Identify the imaging modality.\nA. CT\nB. MRI\nC. PET" }]);
    expect(lectureQuestionForPractice({ ...q, correct: "B" }).stem).toMatch(/^\(Look at slide 11 in your lecture\.\)/);
  });
});
