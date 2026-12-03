import { describe, it, expect } from "vitest";
import { assertPairedKeysRead, buildExamExtractionPrompt, normalizeParsedExamQuestion, attachImagesToExamQuestions, attachAdjacentVisualPages, detectFormat, mergePdfQuestionCandidates, parseExamPDF, parseNumberedQuestionBankText, groupPairedKeySlides, parseMadcowPages, expectedQuestionCountFromAnswerKey, pdfItemsToLayoutText, parseExamSoftReportQuestions } from "./examParser.js";

describe("adjacent source visuals", () => {
  it("attaches an isolated next-page exhibit when the question explicitly needs a visual", () => {
    expect(attachAdjacentVisualPages(
      [{ id: "q1", hasImage: true, sourcePage: 2, stem: "The attached image shows an abdominal radiograph." }],
      [{ num: 2, imgCount: 0, text: "Question stem and options" }, { num: 3, imgCount: 1, text: "" }]
    )[0].sourceVisualPage).toBe(3);
  });
  it("does not borrow an adjacent page that contains a separate question", () => {
    const [question] = attachAdjacentVisualPages(
      [{ id: "q1", hasImage: true, sourcePage: 2 }],
      [{ num: 2, imgCount: 0, text: "Question stem" }, { num: 3, imgCount: 1, text: "Question 2: another patient? A. One B. Two C. Three D. Four" }]
    );
    expect(question).not.toHaveProperty("sourceVisualPage");
  });
});

describe("Q-numbered question banks", () => {
  it("normalizes Q-numbered question headings", () => {
    const source = [1, 2, 3].map((number) => `Q${number}. Which finding ${number} is expected?\n\nA. One\nB. Two\nC. Three\nD. Four`).join("\n\n");
    const questions = parseNumberedQuestionBankText(source, "DM Clinical Correlates");
    expect(questions).toHaveLength(3);
    expect(questions[0]).toMatchObject({ num: 1, stem: "Which finding 1 is expected?" });
  });
});

describe("PDF glyph fidelity", () => {
  it("parses Mad Cow question and explanation slide sequences", () => {
    const pages = [
      { num: 1, text: "A patient has epigastric pain after meals and imaging shows a gastric bubble behind the heart. Which structure is abnormal?\nA. Esophagus\nB. Diaphragmatic hiatus\nC. Appendix", imgCount: 0 },
      { num: 2, text: "The correct answer is B. Enlargement of the diaphragmatic hiatus causes a hiatal hernia.", imgCount: 0 },
    ];
    expect(parseMadcowPages(pages, "Mad Cow")).toMatchObject([{ num: 1, correct: "B", explanation: expect.stringContaining("Enlargement") }]);
  });
  it("parses Mad Cow answer-colon slides and answer keys that omit 'is'", () => {
    const pages = [
      { num: 1, text: "A newborn has severe unconjugated hyperbilirubinemia. Which diagnosis is most likely?\nA. Gilbert syndrome\nB. Kernicterus\nC. Wilson disease", imgCount: 0 },
      { num: 2, text: "A newborn has severe unconjugated hyperbilirubinemia. Which diagnosis is most likely?\nA. Gilbert syndrome\nB. Kernicterus\nC. Wilson disease", imgCount: 0 },
      { num: 3, text: "QUESTION 1\nAnswer: B. Unconjugated bilirubin crosses the blood-brain barrier and deposits in the basal ganglia.", imgCount: 0 },
      { num: 4, text: "A patient has abdominal pain after meals and imaging shows a gastric bubble behind the heart. Which structure is abnormal?\nA. Esophagus\nB. Diaphragmatic hiatus\nC. Appendix", imgCount: 0 },
      { num: 5, text: "The correct answer C. The appendix is the abnormal structure.", imgCount: 0 },
    ];
    expect(parseMadcowPages(pages, "Mad Cow")).toMatchObject([
      { num: 1, correct: "B", explanation: expect.stringContaining("blood-brain barrier") },
      { num: 2, correct: "C", explanation: expect.stringContaining("appendix") },
    ]);
  });
  it("keeps a self-keyed Practice MCQ appendix after conventional keyed sections", () => {
    const conventional = `1. Main clinical question one asks which finding?\nA. Alpha\nB. Beta\n2. Main clinical question two asks which finding?\nA. Alpha\nB. Beta\n3. Main clinical question three asks which finding?\nA. Alpha\nB. Beta\nAnswer Key:\n1. A\n2. B\n3. A`;
    const appendix = `Practice MCQ for Digestion, explanations\n1. Appendix clinical question one asks which finding?\nA. Alpha\nB. Beta CORRECT ANSWER\n2. Appendix clinical question two asks which finding?\nA. Alpha CORRECT ANSWER\nB. Beta\n3. Appendix clinical question three asks which finding?\nA. Alpha\nB. Beta CORRECT ANSWER`;
    const questions = parseNumberedQuestionBankText(`${conventional}\n${appendix}`, "Biochemistry");
    expect(questions).toHaveLength(6);
    expect(questions.map((question) => question.correct)).toEqual(["A", "B", "A", "B", "A", "B"]);
  });

  it("recognizes prose answer-key headings used by homework appendices", () => {
    const source = `1. First patient question asks which finding?\nA. Alpha\nB. Beta\n2. Second patient question asks which finding?\nA. Alpha\nB. Beta\n3. Third patient question asks which finding?\nA. Alpha\nB. Beta\nAnswer key for the practice questions with short explanations.\n1. First patient question asks which finding?\nComment: Answer B is correct.\n2. Second patient question asks which finding?\nComment: Answer A is correct.\n3. Third patient question asks which finding?\nComment: Answer B is correct.`;
    const questions = parseNumberedQuestionBankText(source, "Biochemistry");
    expect(questions).toHaveLength(3);
    expect(questions.map((question) => question.correct)).toEqual(["B", "A", "B"]);
  });

  it("counts and parses concatenated chapter question/answer sections independently", () => {
    const bank = (label, count) => `QUESTIONS\n${Array.from({ length: count }, (_, index) => `${index + 1}. ${label} patient ${index + 1}. Which finding is expected?\nA. Alpha\nB. Beta\nC. Gamma`).join("\n")}\nANSWERS\n${Array.from({ length: count }, (_, index) => `${index + 1}. The answer is ${index % 2 ? "B" : "A"}: explanation`).join("\n")}`;
    const source = `${bank("Oral", 3)}\n${bank("GI", 4)}`;
    const questions = parseNumberedQuestionBankText(source, "Histology");
    expect(questions).toHaveLength(7);
    expect(questions.every((question) => question.correct)).toBe(true);
    expect(expectedQuestionCountFromAnswerKey(source)).toBe(7);
  });

  it("adds a final textbook chapter whose answers are interleaved", () => {
    const bank = (label) => `QUESTIONS\n1. ${label} first clinical question asks which finding?\nA. One\nB. Two\nC. Three\n2. ${label} second clinical question asks which finding?\nA. One\nB. Two\nC. Three\n3. ${label} third clinical question asks which finding?\nA. One\nB. Two\nC. Three\nANSWERS\n1. The answer is A: reason\n2. The answer is B: reason\n3. The answer is C: reason`;
    const interleaved = `1 Interleaved first clinical question asks which finding?\n(A) One\n(B) Two\n(C) Three\n1 The answer is B: reason\n2 Interleaved second clinical question asks which finding?\n(A) One\n(B) Two\n(C) Three\n2 The answer is C: reason\n3 Interleaved third clinical question asks which finding?\n(A) One\n(B) Two\n(C) Three\n3 The answer is A: reason`;
    const source = `${bank("Oral")}\n${bank("GI")}\n${interleaved}`;
    const questions = parseNumberedQuestionBankText(source, "Histology");
    expect(questions).toHaveLength(9);
    expect(questions.map((question) => question.correct)).toEqual(["A", "B", "C", "A", "B", "C", "B", "C", "A"]);
    expect(expectedQuestionCountFromAnswerKey(source)).toBe(9);
  });

  it("parses sparse textbook excerpts only where an explicit key exists", () => {
    const oral = `QUESTIONS\n1 First keyed question asks which finding? (A) Alpha\n(B) Beta\n(C) Gamma\n7 Seventh keyed question asks which finding?\n(A) Alpha\n(B) Beta (C) Gamma\n9 This unkeyed question must not be positionally assigned?\n(A) Alpha\n(B) Beta\n(C) Gamma\nANSWERS\n1 The answer is A: reason\n7 The answer is C: reason`;
    const gi = `QUESTIONS\n1 Second chapter first question asks which finding?\n(A) Alpha\n(B) Beta\n(C) Gamma\n3 Second chapter third question asks which finding?\n(A) Alpha\n(B) Beta\n(C) Gamma\nANSWERS\n1 The answer is B: reason\n3 The answer is A: reason`;
    const questions = parseNumberedQuestionBankText(`${oral}\n${gi}`, "Histology");
    expect(questions).toHaveLength(4);
    expect(questions.map((question) => question.correct)).toEqual(["A", "C", "B", "A"]);
    expect(questions[1].choices.C).toBe("Gamma");
    expect(expectedQuestionCountFromAnswerKey(`${oral}\n${gi}`)).toBe(4);
  });

  it("retains graph questions whose answer choices exist only in the PDF image", () => {
    const source = `1. Which graph best represents the normal pancreatic response shown below?
2. Which diagnosis is most likely?
A. One
B. Two
C. Three
D. Four
E. Five
3. Which mechanism is responsible?
A. Alpha
B. Beta
C. Gamma
D. Delta
E. Epsilon
Answer Key and Explanation
1. Which graph best represents the normal pancreatic response shown below?
Answer Key: A
Rationale: Bicarbonate rises with flow.
2. Which diagnosis is most likely?
Answer Key: B
3. Which mechanism is responsible?
Answer Key: C`;
    const questions = parseNumberedQuestionBankText(source, "Physiology");
    expect(questions).toHaveLength(3);
    expect(questions[0]).toMatchObject({ correct: "A", imageQuestion: true, hasImage: true });
    expect(questions[0].choices).toEqual({ A: "Visual option A", B: "Visual option B", C: "Visual option C", D: "Visual option D", E: "Visual option E" });
  });

  it("preserves F from isolated source figure labels even when the key is D", () => {
    const source = "1. Which labeled MRI site is affected?\nA\nF\nAnswer Key: 1 D";
    const questions = parseNumberedQuestionBankText(source, "Figure", {allowSingle:true,singleSet:true});
    expect(questions[0].choices.F).toBe("Visual option F");
    expect(questions[0].correct).toBe("D");
  });

  it("does not turn a numbered Word footer into a question", () => {
    const source = '1Click here to enter text.\n' + [1,2,3].map(n => `${n}. A patient has a distinct finding ${n}. Which mechanism explains it?\nA. First mechanism\nB. Second mechanism`).join('\n') + '\nAnswer Key: 1 A, 2 B, 3 A';
    const questions = parseNumberedQuestionBankText(source);
    expect(questions).toHaveLength(3);
    expect(questions[0].stem.startsWith('A patient')).toBe(true);
  });
  const run = (str, x, y, width, size = 12) => ({str, width, transform:[size,0,0,size,x,y]});
  it("joins kerning fragments but preserves real spaces and lines", () => {
    expect(pdfItemsToLayoutText([run('Wh',0,100,15),run('ich',15,100,15),run('word?',34,100,30),run('Next',0,80,25)])).toBe('Which word?\nNext');
  });
  it("decodes known Symbol glyphs and keeps superscripts with their formula", () => {
    expect(pdfItemsToLayoutText([run('Fe',0,100,12),run('3+',12,104,8,8),run('and',24,100,18),run('11\uf062-hydroxylase',46,100,90)])).toBe('Fe³⁺ and 11β-hydroxylase');
  });
  it("keeps lowered numerals on the same line", () => {
    expect(pdfItemsToLayoutText([run('T',0,100,7),run('4',7,97,5,8)])).toBe('T₄');
  });
});

describe("paired school answer-key slides", () => {
  const q = `1. A patient has a finding. Which mechanism is most likely?\nA. Alpha\nB. Beta\nC. Gamma\nD. Delta`;
  const keyed = `${q}\nSOM.MK.I.BPM2.2.ER.1.HCB.1010 Discuss hormone production and secretion.`;
  const pages = [1, 2, 3].flatMap((n) => [
    { text: q.replace(/^1/, String(n)), imgCount: 1 },
    { text: keyed.replace(/^1/, String(n)), imgCount: 1 },
  ]);

  it("detects repeated numeric question/key slide pairs before the grid heuristic", () => {
    expect(detectFormat(pages, pages.map((p) => p.text).join("\n"))).toBe("pairedkey");
  });

  it("deduplicates pairs and preserves the linked school objective", () => {
    const groups = groupPairedKeySlides(pages);
    expect(groups).toHaveLength(3);
    expect(groups[0].choices).toEqual({ A: "Alpha", B: "Beta", C: "Gamma", D: "Delta" });
    expect(groups[0].schoolObjectiveCode).toBe("SOM.MK.I.BPM2.2.ER.1.HCB.1010");
    expect(groups[0].schoolObjective).toContain("hormone production");
  });
});

describe("NB IMCQ keys with fewer than 16 questions", () => {
  // NB keys run 14–15 items; key slides add a green check image plus objective
  // text whose wrapped second line has no SOM prefix.
  const question = (n) => `${n}. A ${20 + n}-year-old patient has finding ${n}. Which structure is most likely damaged in this patient?\nA.   Alpha site\nB.   Beta site\nC.   Gamma site\nD.   Delta site`;
  const keyed = (n) => `${question(n)}\nSOM.MK.II.BPM2.4.NB.2.NSCI.0173 Characterize lesions of the cell \nbodies or axons forming part of the motor unit`;
  const pages = [{ num: 1, text: "NB IMCQ 6", imgCount: 0 },
    ...Array.from({ length: 14 }, (_, i) => [{ num: 2 + i * 2, text: question(i + 1), imgCount: 1 }, { num: 3 + i * 2, text: keyed(i + 1), imgCount: 1 }]).flat(),
    { num: 30, text: "Review. A 30-year-old patient has a recap finding. Which structure is most likely damaged?\nA. One\nB. Two", imgCount: 0 }];

  it("keeps each question paired with its keyed slide instead of falling back to unpaired recovery", () => {
    const groups = groupPairedKeySlides(pages);
    expect(groups).toHaveLength(14);
    expect(groups.every((group) => group.answerPage && group.answerPage !== group.questionPage)).toBe(true);
    expect(groups[0].answerPage.num).toBe(3);
  });

  it("does not let wrapped objective text leak into the last answer choice", () => {
    const groups = groupPairedKeySlides(pages.map((page, index) => index === 2 ? { ...page } : page));
    expect(groups[0].choices).toEqual({ A: "Alpha site", B: "Beta site", C: "Gamma site", D: "Delta site" });
    const keyedOnly = groupPairedKeySlides([{ num: 1, text: keyed(1), imgCount: 1 }, { num: 2, text: keyed(2), imgCount: 1 }, { num: 3, text: keyed(3), imgCount: 1 }]);
    expect(keyedOnly[0].choices.D).toBe("Delta site");
    const inline = groupPairedKeySlides([1, 2, 3].map((n) => ({ text: `${n}. Stem for item ${n} that is long enough to parse as a question here?\nA. Left thalamus\nB. Left subthalamus SOM.MK.I.BPM2.1.NB.1.NSCI.0202 Describe cerebellar signs\nC. Right pons` })));
    expect(inline[0].choices).toEqual({ A: "Left thalamus", B: "Left subthalamus", C: "Right pons" });
    const credit = groupPairedKeySlides([1, 2, 3].map((n) => ({ text: `${n}. Figure item ${n} with a long enough stem to be parsed as a question here?\nA. A\nB. B Images from: Haines, Neuroanatomy Atlas` })));
    expect(credit[0].choices).toEqual({ A: "A", B: "B" });
    const ownLine = groupPairedKeySlides([1, 2, 3].map((n) => ({ text: `${n}. Figure item ${n} with a long enough stem to be parsed as a question here?\nA. A\nB. B\nA B C\nCase courtesy of Radiopaedia.org, rID: 1` })));
    expect(ownLine[0].choices).toEqual({ A: "A", B: "B" });
  });
});

describe("key decks with slide headers or no question numbers", () => {
  const body = (n) => `A ${30 + n}-year-old man comes to the physician with finding ${n}. Which of the following is the most likely cause?\nA. First cause\nB. Second cause\nC. Third cause`;
  it("recognizes header-prefixed numbered pairs (MSK style)", () => {
    const pages = [{ text: "IMCQ 1 Basic Principles" }, ...[1, 2, 3, 4].flatMap((n) => [{ text: `BPM1 | MSK | IMCQ1 \n${n}. ${body(n)}` }, { text: `BPM1 | MSK | IMCQ1 \n${n}. ${body(n)}\nSOM.MK.I.BPM1.MSK.0001 Objective` }])];
    expect(detectFormat(pages, pages.map((p) => p.text).join("\n"))).toBe("pairedkey");
    const groups = groupPairedKeySlides(pages);
    expect(groups).toHaveLength(4);
    expect(groups[0].stem.startsWith("A 31-year-old")).toBe(true);
    expect(groups.every((g) => g.answerPage && g.answerPage !== g.questionPage)).toBe(true);
  });
  it("recognizes unnumbered repeated question/key slides (D&M style)", () => {
    const pages = [{ text: "BPM501 DM Module IMCQ - 3" }, ...[1, 2, 3, 4].flatMap((n) => [{ text: body(n) }, { text: `${body(n)}\nSOM.MK.I.BPM2.DM.0002 Objective` }])];
    expect(detectFormat(pages, pages.map((p) => p.text).join("\n"))).toBe("pairedkey");
    const groups = groupPairedKeySlides(pages);
    expect(groups).toHaveLength(4);
    expect(groups.map((g) => g.num)).toEqual([1, 2, 3, 4]);
  });
});

describe("assertPairedKeysRead", () => {
  it("refuses a key deck with unread answers and names the questions", () => {
    expect(() => assertPairedKeysRead([{ num: 1, correct: "B" }, { num: 2, correct: null }, { num: 3, correct: null }], "NB IMCQ 06")).toThrow(/questions 2, 3 of NB IMCQ 06.*Nothing from this file was saved/);
    expect(() => assertPairedKeysRead([{ num: 1, correct: "B" }], "NB IMCQ 06")).not.toThrow();
  });
});

describe("ExamSoft continuous question banks", () => {
  const text = `ExamSoft Practice
Question 1
A patient has a finding. Which mechanism is most likely?
A. First mechanism
B. Second mechanism
C. Third mechanism
D. Fourth mechanism

Question 2
The pathway shown in the figure is abnormal. Which enzyme is deficient?
A. Enzyme one
B. Enzyme two
C. Enzyme three
D. Enzyme four
E. Enzyme five

Question 3
Which laboratory result is expected?
A. High sodium
B. Low sodium
C. High calcium
D. Low calcium

Answer Key
Q1: B — The second mechanism explains the finding.
Q2: E — Enzyme five is required for this reaction.
Q3: A — High sodium is expected.`;

  it("does not misclassify multiple Question blocks per page as a slide deck", () => {
    expect(detectFormat([{ text, imgCount: 0 }], text)).toBe("standard");
  });

  it("extracts variable option counts and joins the separate answer key", () => {
    const questions = parseNumberedQuestionBankText(text, "ExamSoft Practice");
    expect(questions).toHaveLength(3);
    expect(questions[0]).toMatchObject({ correct: "B", topic: "ExamSoft Practice" });
    expect(Object.keys(questions[1].choices)).toEqual(["A", "B", "C", "D", "E"]);
    expect(questions[1].hasImage).toBe(true);
    expect(questions[2].explanation).toContain("High sodium");
  });

  it("tracks the original PDF page for image-bearing questions", () => {
    const paged = text.replace("Question 2", "[PAGE_BREAK:2]\nQuestion 2");
    const questions = parseNumberedQuestionBankText(paged, "School Homework");
    expect(questions[0].sourcePage).toBe(1);
    expect(questions[1]).toMatchObject({ sourcePage: 2, hasImage: true });
  });

  it("accepts cleanup output that changes Question N headings to plain N.", () => {
    const cleaned = text.replace(/Question (\d+)/g, "$1.");
    const questions = parseNumberedQuestionBankText(cleaned, "ExamSoft Practice");
    expect(questions).toHaveLength(3);
    expect(questions.map((q) => q.correct)).toEqual(["B", "E", "A"]);
  });

  it("parses multiple independently numbered homework sets in one PDF", () => {
    const makeSet = (label, keys) => `${keys.map((key, index) => `${index + 1}. ${label} patient ${index + 1} has a sufficiently detailed clinical presentation. Which finding is expected?\nA. Alpha\nB. Beta\nC. Gamma\nD. Delta`).join("\n\n")}\n\nAnswer key: ${keys.map((key, index) => `${index + 1} ${key}`).join(", ")}\n\nExplanations:\n${keys.map((_, index) => `${index + 1}. ${label} explanation for this clinical question.`).join("\n")}`;
    const questions = parseNumberedQuestionBankText(`${makeSet("Nutrition", ["B", "A", "D"])}\n\n${makeSet("Hormones", ["D", "C", "A"])}`, "Week 1 homework");
    expect(questions).toHaveLength(6);
    expect(questions.map((question) => question.correct)).toEqual(["B", "A", "D", "D", "C", "A"]);
  });

  it("keeps each compact key authoritative across repeated explanation copies and later resets", () => {
    const set = (title, keys, wrongExplanationKey = null) => `${title}\n${keys.map((_, index) => `${index + 1}. ${title} original clinical stem ${index + 1} has enough detail to parse safely. Which finding is expected?\nA. Alpha\nB. Beta\nC. Gamma\nD. Delta`).join("\n\n")}\n\nAnswer Key:\n${keys.map((key, index) => `${index + 1}. ${key}`).join("\n")}\n\nShort explanations:\n${keys.map((key, index) => `${index + 1}. ${title} original clinical stem ${index + 1} has enough detail to parse safely. Which finding is expected?\nA. Alpha${wrongExplanationKey === "A" && index === 0 ? " - CORRECT ANSWER" : ""}\nB. Beta${key === "B" ? " - CORRECT ANSWER" : ""}\nC. Gamma${key === "C" ? " - CORRECT ANSWER" : ""}\nD. Delta${key === "D" ? " - CORRECT ANSWER" : ""}`).join("\n\n")}`;
    const final = `Practice questions for final pathway\n${[1, 2, 3].map((number) => `${number}. Final pathway clinical stem ${number} has enough detail to parse safely. Which finding is expected?\nA. Alpha\nB. Beta\nC. Gamma\nD. Delta`).join("\n\n")}\n\nAnswer key for the practice questions with short explanations.\n${["D", "A", "C"].map((key, index) => `${index + 1}. Final pathway clinical stem ${index + 1} has enough detail to parse safely. Which finding is expected?\nA. Alpha${key === "A" ? " - Correct answer" : ""}\nB. Beta\nC. Gamma${key === "C" ? " - Correct answer" : ""}\nD. Delta${key === "D" ? " - Correct answer" : ""}`).join("\n\n")}`;
    const source = `${set("Carbohydrates", ["D", "B", "C"], "A")}\n\n${set("Glycolysis", ["B", "D", "A"])}\n\n${final}`;
    const questions = parseNumberedQuestionBankText(source, "Compilation");
    expect(questions).toHaveLength(9);
    expect(questions.map((question) => question.correct)).toEqual(["D", "B", "C", "B", "D", "A", "D", "A", "C"]);
    expect(expectedQuestionCountFromAnswerKey(source)).toBe(9);
  });

  it("does not misrepresent multi-answer or matching keys as single-answer questions", () => {
    const source = `${[1, 2, 3, 4].map((number) => `${number}. Clinical stem ${number} has enough detail to parse safely. Which finding is expected?\nA. Alpha\nB. Beta\nC. Gamma\nD. Delta`).join("\n\n")}\n\nAnswer Key:\n1. A\n2. B, C\n3. Answer: A – II; B – I\n4. D`;
    const questions = parseNumberedQuestionBankText(source, "Mixed formats");
    expect(questions.map((question) => question.num)).toEqual([1, 4]);
    expect(questions.map((question) => question.correct)).toEqual(["A", "D"]);
    expect(expectedQuestionCountFromAnswerKey(source)).toBe(2);
  });

  it("parses answer-keyed table choices without punctuation after each letter", () => {
    const source = `1. Investigators compare several pancreatic secretion states. Which set is expected?\nOption Volume Phase Hormones\nA Minimal Cephalic Gastrin\nB Maximal Gastric CCK\nC Moderate Intestinal Gastrin\nD Maximal Intestinal CCK and secretin\nE Moderate Gastric VIP\nAnswer Key: D\nRationale: Intestinal secretion is maximal.`;
    const questions = parseNumberedQuestionBankText(source, "Physiology", { allowSingle: true });
    expect(questions).toHaveLength(1);
    expect(questions[0].choices.D).toContain("Maximal Intestinal");
    expect(questions[0].correct).toBe("D");
  });

  it("merges complementary browser PDF text strategies by normalized stem", () => {
    const question = (stem, correct = "A", num = null) => ({ stem, correct, num, choices: { A: "One", B: "Two" } });
    const merged = mergePdfQuestionCandidates([
      [question("A 20-year-old patient has a finding.", "A", 1), question("Second source question", "A", 2)],
      [question("A 20 - year - old patient has a finding.", "A", 1), question("Recovered final question", "B", 3)],
    ]);
    expect(merged).toHaveLength(3);
    expect(merged.map((item) => item.stem)).toContain("Recovered final question");
  });

  it("deduplicates near-identical sequential/layout PDF stems", () => {
    const q = (stem) => ({ stem, correct: "A", choices: { A: "One", B: "Two" } });
    const merged = mergePdfQuestionCandidates([[q("A patient with severe abdominal pain has nausea and vomiting after meals." )], [q("A patient with severe abdominal pain has nausea and vomiting after meals and dehydration.")]]);
    expect(merged).toHaveLength(1);
  });

  it("recovers answer choices when PDF.js collapses a page into one line", () => {
    const collapsed = `1. A patient has a sufficiently detailed clinical presentation. Which finding is expected? A. Alpha B. Beta C. Gamma D. Delta\n2. A second patient has a sufficiently detailed clinical presentation. Which finding is expected? A. One B. Two C. Three D. Four\n3. A third patient has a sufficiently detailed clinical presentation. Which finding is expected? A. Red B. Blue C. Green D. Yellow\nAnswer Key: 1 B, 2 C, 3 A`;
    const questions = parseNumberedQuestionBankText(collapsed, "Collapsed PDF");
    expect(questions).toHaveLength(3);
    expect(questions[0].choices).toEqual({ A: "Alpha", B: "Beta", C: "Gamma", D: "Delta" });
    expect(questions.map((question) => question.correct)).toEqual(["B", "C", "A"]);
  });

  it("uses the numbered answer key as an authoritative expected count", () => {
    expect(expectedQuestionCountFromAnswerKey(text)).toBe(3);
    expect(expectedQuestionCountFromAnswerKey("No key here")).toBeNull();
  });

  it("parses compact comma-separated school keys without AI", () => {
    const source = [1, 2, 3].map(n => `${n}. Clinical question ${n} with enough detail to be valid?\nA. First\nB. Second\nC. Third\nD. Fourth`).join("\n\n") + "\n\nAnswer key:\n1 B, 2 C, 3 A.";
    const questions = parseNumberedQuestionBankText(source, "School practice");
    expect(questions.map(question => question.correct)).toEqual(["B", "C", "A"]);
    expect(expectedQuestionCountFromAnswerKey(source)).toBe(3);
  });

  it("keeps repeated school explanations attached to their own clean questions", () => {
    const source = `1. A newborn has a reducing sugar in urine that is not glucose. What is its chemical class?
A. A ketohexose
B. An aldohexose
C. A sugar acid
D. A sugar alcohol

2. A second clinical stem asks about an intestinal enzyme deficiency?
A. Alpha
B. Beta
C. Gamma
D. Delta

3. A third clinical stem asks about a lens metabolite?
A. Alpha
B. Beta
C. Gamma
D. Aldose reductase

Answer Key:
1. B
2. D
3. D

Short explanations:
1. A newborn has a reducing sugar in urine that is not glucose. What is its chemical class?
Explanation - Galactose is an aldohexose and a reducing sugar.
A. A ketohexose - Fructose is a ketohexose.
B. An aldohexose - CORRECT ANSWER - Galactose is an aldohexose.
C. A sugar acid
D. A sugar alcohol

2. A second clinical stem asks about an intestinal enzyme deficiency?
Comment: This explanation belongs only to question two.
A. Alpha
B. Beta
C. Gamma
D. Delta - CORRECT ANSWER - Delta rationale.

3. A third clinical stem asks about a lens metabolite?
A. Alpha
B. Beta
C. Gamma
D. Aldose reductase - CORRECT ANSWER - Forms the accumulated sugar alcohol.`;
    const questions = parseNumberedQuestionBankText(source, "DM Week 4 Biochemistry");
    expect(questions).toHaveLength(3);
    expect(questions.map((question) => question.correct)).toEqual(["B", "D", "D"]);
    expect(questions[0].stem).not.toMatch(/Explanation|Comment/i);
    expect(questions[0].choices.B).toBe("An aldohexose");
    expect(questions[0].explanation).toMatch(/Galactose.*aldohexose/i);
    expect(questions[1].explanation).toMatch(/question two/i);
    expect(questions[2].explanation).toMatch(/sugar alcohol/i);
  });

  it("ignores form-feed page numbers and recognizes expanded answer headings", () => {
    const source = [
      "1. First clinical question with enough detail to parse?\nA. One\nB. Two\nC. Three\nD. Four",
      "2. Second clinical question with enough detail to parse?\nA. One\nB. Two\nC. Three\nD. Four",
      "3. Third clinical question with enough detail to parse?\nA. One\nB. Two\nC. Three\nD. Four",
      "\f1\n4. Fourth clinical question with enough detail to parse?\nA. One\nB. Two\nC. Three\nD. Four",
      "ANSWER KEY AND EXPLANATION",
      "1. First repeated question?\nA. One\nB. Two\nC. Three\nD. Four\nAnswer Key: A.",
      "2. Second repeated question?\nA. One\nB. Two\nC. Three\nD. Four\nAnswer Key: B.",
      "3. Third repeated question?\nA. One\nB. Two\nC. Three\nD. Four\nAnswer Key: C.",
      "\f2\n4. Fourth repeated question?\nA. One\nB. Two\nC. Three\nD. Four\nAnswer Key: D.",
    ].join("\n\n");
    const questions = parseNumberedQuestionBankText(source, "Physiology");
    expect(questions).toHaveLength(4);
    expect(questions.map(question => question.correct)).toEqual(["A", "B", "C", "D"]);
    expect(expectedQuestionCountFromAnswerKey(source)).toBe(4);
  });

  it("recognizes inline school rationales as an authoritative answer key", () => {
    const inline = ["Answer: A. first", "Answer Key: Option B. second", "Answer: C. third"].join("\n");
    expect(expectedQuestionCountFromAnswerKey(inline)).toBe(3);
  });

  it("parses ExamSoft Question #: headings, inline checkmarks, and rationales", () => {
    const annotated = [1, 2, 3].map((number) => `Question #: ${number}\n\nClinical stem ${number} with enough detail to be a valid question?\n\n A. Distractor\n ✓B. Correct answer\n C. Distractor\n D. Distractor\nRationale: Explanation ${number}.`).join("\n\n____\n\n");
    const questions = parseNumberedQuestionBankText(annotated, "BPM2 Quiz");
    expect(questions).toHaveLength(3);
    expect(questions.map((question) => question.correct)).toEqual(["B", "B", "B"]);
    expect(questions[1].explanation).toBe("Explanation 2.");
    expect(expectedQuestionCountFromAnswerKey(annotated)).toBe(3);
  });

  it("blocks a standard school bank with no source answer key", async () => {
    const text = [1, 2, 3].map((number) => `${number}. Unkeyed clinical question ${number} has enough detail to parse?\nA. Alpha\nB. Beta\nC. Gamma`).join("\n\n");
    const file = new File([text], "Gray review.md", { type: "text/markdown" });
    await expect(parseExamPDF(file, null, { requireSourceKeys: true })).rejects.toThrow(/No source answer key/i);
  });

  it("blocks Markdown sidecar images and directs question-bank uploads to the PDF", async () => {
    const text = [1, 2, 3].map((number) => `${number}. Image-based clinical question ${number} has enough detail to parse?\n![](figure-${number}.jpg)\nA. Alpha\nB. Beta\nC. Gamma`).join("\n\n") + "\nAnswer Key: 1 A, 2 B, 3 C";
    const file = new File([text], "Image bank.md", { type: "text/markdown" });
    await expect(parseExamPDF(file, null, { requireSourceKeys: true })).rejects.toThrow(/Upload the original PDF/i);
  });
});

describe("ExamSoft answer report questions", () => {
  it("extracts original stems, all keyed options, rationales, outcomes, scores, and page links", () => {
    const report = `BPM2 ExamSoft Report\nQuestions: 2\n[PAGE_BREAK:4]\nANAT.1001 Midgut drainage\n1 A patient with a hepatic flexure tumor has a clinical finding. Which nodes receive metastases? 0/1\nX A: Internal iliac\n> B: Superior mesenteric\nX C: Celiac\nRationale: Midgut drainage follows the superior mesenteric vessels.\nLearning Outcomes: Gross anatomy; Gastrointestinal system\n[PAGE_BREAK:5]\nBIO.2001 Fasting metabolism\n2 A patient has fasted for 18 hours. Which enzyme is activated? 1/1\nX A: Pyruvate dehydrogenase\n> B: Pyruvate carboxylase\nX C: Acetyl-CoA carboxylase\nRationale: Acetyl-CoA activates pyruvate carboxylase.\nLearning Outcomes: Gluconeogenesis; Regulation`;
    const questions = parseExamSoftReportQuestions(report, "ESoft Quiz");
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({ num: 1, correct: "B", sourceScore: "0/1", sourceAttemptCorrect: false, sourcePage: 4, topic: "ANAT.1001 Midgut drainage", schoolLearningOutcomes: expect.stringContaining("Gastrointestinal system") });
    expect(questions[0].choices).toEqual({ A: "Internal iliac", B: "Superior mesenteric", C: "Celiac" });
    expect(questions[0].explanation).toContain("superior mesenteric vessels");
    expect(questions[1]).toMatchObject({ correct: "B", sourceScore: "1/1", sourceAttemptCorrect: true, sourcePage: 5 });
  });
});

describe("buildExamExtractionPrompt", () => {
  it("embeds the source text and asks for the questions JSON shape", () => {
    const p = buildExamExtractionPrompt("QUESTION ONE stem here");
    expect(p).toContain("QUESTION ONE stem here");
    expect(p).toMatch(/"questions"/);
    expect(p).toMatch(/choices/);
  });

  it("tells the model to extract exactly as many lettered choices as the source has, not force 4", () => {
    const p = buildExamExtractionPrompt("text");
    expect(p).not.toMatch(/"A":"\.\.\.","B":"\.\.\.","C":"\.\.\.","D":"\.\.\."\s*}/);
    expect(p).toMatch(/as many lettered choices/i);
  });

  it("asks for table-shaped choices to be flagged with choiceLayout and choiceColumns", () => {
    const p = buildExamExtractionPrompt("text");
    expect(p).toMatch(/choiceLayout/);
    expect(p).toMatch(/choiceColumns/);
    expect(p).toMatch(/table/i);
  });

  it("asks image-referencing questions to be flagged, not dropped or fabricated", () => {
    const p = buildExamExtractionPrompt("text");
    expect(p).toMatch(/hasImage/);
    expect(p).toMatch(/do not (invent|fabricate)/i);
    expect(p).toMatch(/do not drop/i);
  });
});

describe("normalizeParsedExamQuestion", () => {
  it("carries choiceLayout, choiceColumns and hasImage through when present", () => {
    const q = normalizeParsedExamQuestion(
      {
        stem: "Which pattern fits?",
        choices: { A: { PTH: "up" }, B: { PTH: "down" } },
        correct: "A",
        choiceLayout: "table",
        choiceColumns: ["PTH"],
        hasImage: true,
      },
      1
    );
    expect(q.choiceLayout).toBe("table");
    expect(q.choiceColumns).toEqual(["PTH"]);
    expect(q.hasImage).toBe(true);
  });

  it("defaults choiceLayout/choiceColumns to null and hasImage to false when absent", () => {
    const q = normalizeParsedExamQuestion({ stem: "A?", choices: { A: "a", B: "b" }, correct: "A" }, 1);
    expect(q.choiceLayout).toBeNull();
    expect(q.choiceColumns).toBeNull();
    expect(q.hasImage).toBe(false);
  });

  it("keeps a 6-option (A-F) question's choices intact, not truncated", () => {
    const q = normalizeParsedExamQuestion(
      {
        stem: "A?",
        choices: { A: "a", B: "b", C: "c", D: "d", E: "e", F: "f" },
        correct: "F",
      },
      1
    );
    expect(Object.keys(q.choices).sort()).toEqual(["A", "B", "C", "D", "E", "F"]);
  });

  it("returns null for a question with no stem", () => {
    expect(normalizeParsedExamQuestion({ choices: { A: "a", B: "b" } }, 1)).toBeNull();
  });

  it("falls back topic to examTitle then a default label", () => {
    const withExamTitle = normalizeParsedExamQuestion({ stem: "A?", choices: { A: "a", B: "b" }, correct: "A" }, 1, { examTitle: "ER IMCQ 2" });
    expect(withExamTitle.topic).toBe("ER IMCQ 2");
    const withNeither = normalizeParsedExamQuestion({ stem: "A?", choices: { A: "a", B: "b" }, correct: "A" }, 1, {});
    expect(withNeither.topic).toBe("Exam Review");
  });
});

describe("attachImagesToExamQuestions", () => {
  const thyrotropeImg = {
    url: "blob:thyrotrope.jpg",
    kind: "histology",
    shows: "thyrotropes basophils anterior pituitary",
    context: "pituitary adenoma TSH secreting cells",
  };

  it("attaches the best-scoring image to a hasImage question that mentions it", () => {
    const qs = [
      normalizeParsedExamQuestion(
        { stem: "A pituitary adenoma of thyrotropes is shown in the photomicrograph.", choices: { A: "a", B: "b" }, correct: "A", hasImage: true },
        1
      ),
    ];
    const out = attachImagesToExamQuestions(qs, [thyrotropeImg]);
    expect(out[0].image?.url).toBe("blob:thyrotrope.jpg");
  });

  it("leaves a question without hasImage untouched even if text would score", () => {
    const qs = [
      normalizeParsedExamQuestion(
        { stem: "A pituitary adenoma of thyrotropes.", choices: { A: "a", B: "b" }, correct: "A" },
        1
      ),
    ];
    const out = attachImagesToExamQuestions(qs, [thyrotropeImg]);
    expect(out[0].image).toBeUndefined();
  });

  it("leaves hasImage true but no image when nothing scores a match (no wrong picture)", () => {
    const qs = [
      normalizeParsedExamQuestion(
        { stem: "A totally unrelated pharmacology question about beta blockers.", choices: { A: "a", B: "b" }, correct: "A", hasImage: true },
        1
      ),
    ];
    const out = attachImagesToExamQuestions(qs, [thyrotropeImg]);
    expect(out[0].image).toBeUndefined();
    expect(out[0].hasImage).toBe(true);
  });

  it("is a no-op when there are no slide images", () => {
    const qs = [normalizeParsedExamQuestion({ stem: "A?", choices: { A: "a" }, correct: "A", hasImage: true }, 1)];
    expect(attachImagesToExamQuestions(qs, [])).toEqual(qs);
  });
});

it('isolates titled homework sections with repeated numbering and page-spanning stems',()=>{
 const bank=(title,key)=>`${title} (Questions)\n1. A patient is checked every\f Page 2 of 9\n2 hours. Which schedule explains this?\nA. One\nB. Two\n${title} (Answers)\n1. A patient is checked every 2 hours. Which schedule explains this?\nA. One\nB. Two\nAnswer Key: ${key}\nSource explanation.`;
 const source=bank('Learning Theory','B')+'\n'+bank('Lifespan Development','A');
 const q=parseNumberedQuestionBankText(source,'Week 14');
 expect(q).toHaveLength(2);expect(q.map(x=>x.correct)).toEqual(['B','A']);
 expect(q[0].stem).toBe('A patient is checked every 2 hours. Which schedule explains this?');
 expect(q.map(x=>x.sourceSection)).toEqual(['Learning Theory','Lifespan Development']);
 expect(q.every(x=>!x.sourceLectureNumbers)).toBe(true);
 expect(expectedQuestionCountFromAnswerKey(source)).toBe(2);
});

describe("ExamSoft answer exports with checked keys", () => {
  const item = (n, key, rationale) => `Question #: ${n}\nA ${20 + n}-year-old patient has finding number ${n}. Which mechanism explains it?\n${["A", "B", "C", "D", "E"].map(letter => `${letter === key ? "✓" : ""}${letter}. Option ${letter} for ${n}`).join("\n")}\nRationale: ${rationale}\n`;
  it("keeps the checked choice when the rationale says 'answers' or 'Answer V - is'", () => {
    const text = [
      item(1, "B", "Only A and B are plausible.\nanswers are concerned with repolarisation, so B is right."),
      item(2, "C", "Bleeding time is prolonged.\nAnswer V - is seen with combined defects."),
      item(3, "A", "Plain rationale."),
    ].join("\n");
    const questions = parseNumberedQuestionBankText(text, "ESoft");
    expect(questions.map(question => question.correct)).toEqual(["B", "C", "A"]);
  });
  it("keeps the learner's own pick from a review export", () => {
    const text = [1, 2, 3].map(n => item(n, "B", "Plain.").replace("Rationale:", `Currently Selected: ${n === 3 ? "B" : "D"}\nRationale:`)).join("\n");
    const questions = parseNumberedQuestionBankText(text, "ESoft");
    expect(questions.map(question => [question.correct, question.learnerAnswer])).toEqual([["B", "D"], ["B", "D"], ["B", "B"]]);
    expect(questions[0].stem).not.toMatch(/Currently Selected/);
  });
});
