import { describe, expect, it } from "vitest";
import { BSCE_SYSTEMS, BSCE_TOPICS, BSCE_DISCIPLINES } from "./bsceBlueprint.js";
import { buildBsceMap, bsceQuestionsFor, reviewLinks, subtopicForQuestion, systemForCategory, systemForQuestion, textMatchesTopic, topicReviewPrompt, topicStatus } from "./bsceMap.js";

const q = (id, stem, sourceFile = "NB 2 ESoft Quiz 1.pdf") => ({ questionId: id, stem, choices: { A: "x", B: "y" }, correct: "A", sourceFile, sourceKind: "school" });

describe("BSCE blueprint", () => {
  it("has 180 numbered topics filed under known systems and disciplines", () => {
    expect(BSCE_TOPICS).toHaveLength(180);
    expect(BSCE_TOPICS.map(topic => topic.n)).toEqual(Array.from({ length: 180 }, (_, i) => i + 1));
    const systems = new Set(BSCE_SYSTEMS.map(system => system.id));
    for (const topic of BSCE_TOPICS) {
      expect(systems.has(topic.system)).toBe(true);
      expect(BSCE_DISCIPLINES).toContain(topic.discipline);
      expect(topic.keywords.length).toBeGreaterThan(0);
    }
  });
});

describe("textMatchesTopic", () => {
  const topic = { keywords: ["hypospadias", "epispadias", "urethral folds"] };
  it("matches a long distinctive keyword or a multi-word keyword alone", () => {
    expect(textMatchesTopic("A newborn has hypospadias.", topic)).toBe(true);
    expect(textMatchesTopic("Failure of the urethral folds to fuse", topic)).toBe(true);
  });
  it("needs two short keywords", () => {
    const vagus = { keywords: ["vagus", "hilum", "phrenic"] };
    expect(textMatchesTopic("The vagus nerve", vagus)).toBe(false);
    expect(textMatchesTopic("Posterior to the hilum runs the vagus", vagus)).toBe(true);
  });
});

describe("topicStatus", () => {
  it("labels weak, strong, mixed, untested", () => {
    expect(topicStatus({ answered: 3, accuracy: 0.33, questions: 3 })).toBe("weak");
    expect(topicStatus({ answered: 4, accuracy: 1, questions: 4 })).toBe("strong");
    expect(topicStatus({ answered: 1, accuracy: 1, questions: 2 })).toBe("mixed");
    expect(topicStatus({ answered: 0, questions: 2 })).toBe("untested");
    expect(topicStatus({ answered: 0, questions: 0 })).toBe("no-questions");
    expect(topicStatus({ answered: 0, questions: 0, reportWeak: true })).toBe("weak");
  });
});

describe("systemForCategory", () => {
  it("maps outline system labels", () => {
    expect(systemForCategory("Cardiovascular System")).toBe("cvs");
    expect(systemForCategory("Nervous System & Special Senses")).toBe("neu");
    expect(systemForCategory("Renal/Urinary System")).toBe("ren");
    expect(systemForCategory("Communication skills")).toBe(null);
    expect(systemForCategory("Early detection")).toBe(null);
  });
});

describe("buildBsceMap", () => {
  const topics = [
    { n: 1, topic: "Hypospadias", system: "rpr", discipline: "Embryology", keywords: ["hypospadias", "epispadias"] },
    { n: 2, topic: "Mitral stenosis", system: "cvs", discipline: "Pathology", keywords: ["mitral stenosis", "opening snap"] },
    { n: 3, topic: "Tetralogy", system: "cvs", discipline: "Embryology", keywords: ["tetralogy of fallot"] },
  ];
  const pool = [
    q("a", "Urethral opening on the ventral penis: hypospadias"),
    q("b", "Opening snap after S2 suggests mitral stenosis", "NB IMCQ 3.pptx"),
    q("c", "Diastolic rumble of mitral stenosis", "Week 4 homework.pdf"),
  ];
  const history = new Map([["b", { correct: false, at: 1 }], ["c", { correct: false, at: 2 }], ["a", { correct: true, at: 3 }]]);

  it("files questions under topics with format counts and accuracy", () => {
    const map = buildBsceMap({ pool, itemHistory: history, topics });
    const mitral = map.topics.find(row => row.n === 2);
    expect(mitral.questions.map(question => question.questionId)).toEqual(["b", "c"]);
    expect(mitral.formats).toMatchObject({ imcq: 1, homework: 1 });
    expect(mitral.status).toBe("weak");
    expect(map.topics.find(row => row.n === 3).status).toBe("no-questions");
    expect(map.topics.find(row => row.n === 1).status).toBe("mixed");
  });

  it("ranks the system with weak topics first and splits by discipline", () => {
    const map = buildBsceMap({ pool, itemHistory: history, topics });
    expect(map.systems[0].id).toBe("cvs");
    expect(map.systems[0].disciplines.map(row => row.discipline)).toEqual(["Pathology", "Embryology"]);
  });

  it("does not flag a topic from one shared generic report keyword", () => {
    const shock = { n: 4, topic: "Hypovolemic shock", system: "cvs", discipline: "Physiology", keywords: ["hypovolemic shock", "hemorrhage", "baroreceptor"] };
    const weakConcepts = { nb3: [{ id: "r3", concept: "Cerebrovascular disease", tags: ["exam-report"], reportScore: 50, reportTarget: { version: 1, broad: false, keywords: ["stroke", "hemorrhage", "aneurysm"], lectureIds: [], objectiveIds: [] } }] };
    expect(buildBsceMap({ topics: [shock], weakConcepts }).topics[0].status).toBe("no-questions");
  });

  it("flags topics and systems from unimproved report categories", () => {
    const weakConcepts = { nb2: [
      { id: "r1", concept: "Congenital heart disease", tags: ["exam-report"], reportScore: 40, reportTarget: { version: 1, broad: false, keywords: ["tetralogy of fallot", "ventricular septal defect"], lectureIds: [], objectiveIds: [] } },
      { id: "r2", concept: "Cardiovascular System", tags: ["exam-report"], reportScore: 55, reportTarget: { version: 1, broad: true, keywords: [], lectureIds: [], objectiveIds: [] } },
    ] };
    const map = buildBsceMap({ pool, itemHistory: history, topics, weakConcepts });
    const tet = map.topics.find(row => row.n === 3);
    expect(tet.status).toBe("weak");
    expect(tet.reportHits.map(entry => entry.id)).toEqual(["r1"]);
    expect(map.systems.find(row => row.id === "cvs").reports.map(entry => entry.id)).toEqual(["r2"]);
  });
});

describe("bsceQuestionsFor", () => {
  it("orders missed, then unseen, then answered right, without duplicates", () => {
    const a = q("a", "x"), b = q("b", "y"), c = q("c", "z");
    const history = new Map([["a", { correct: true }], ["b", { correct: false }]]);
    const out = bsceQuestionsFor([{ questions: [a, b] }, { questions: [b, c] }], { itemHistory: history, random: () => 0 });
    expect(out.map(question => question.questionId)).toEqual(["b", "c", "a"]);
  });
});

describe("misses outside the blueprint topics", () => {
  it("files a missed question by its system vocabulary", () => {
    expect(systemForQuestion({ stem: "Weber lateralizes right and Rinne shows AC > BC. Which structure is lesioned?", choices: { A: "Left CN VIII" }, correct: "A" })).toBe("neu");
    expect(systemForQuestion({ stem: "Diffuse goiter and increased radioiodine uptake in Graves disease", choices: { A: "Upregulation of the Na/I symporter" }, correct: "A" })).toBe("end");
    expect(systemForQuestion({ stem: "Which of the following is true?", choices: { A: "x" }, correct: "A" })).toBe(null);
  });
  it("files misses by discipline and board-review subtopic", () => {
    expect(subtopicForQuestion({ stem: "Painful eyes and an inflammatory demyelinating lesion of the optic nerve", choices: { A: "Oligodendrocytes" }, correct: "A" }))
      .toEqual({ system: "neu", discipline: "Pathology", subtopic: "Demyelinating & degenerative diseases" });
    expect(subtopicForQuestion({ stem: "Ascending weakness after diarrhea: Guillain-Barre syndrome", choices: { A: "Schwann cell myelin" }, correct: "A" }).subtopic).toBe("Demyelinating & degenerative diseases");
    expect(subtopicForQuestion({ stem: "Which of the following is true?", choices: { A: "x" }, correct: "A" })).toBe(null);
  });
  it("groups each system's misses by subtopic and keeps a 180-topic link", () => {
    const topics = [{ n: 7, topic: "Wilson disease", system: "gi", discipline: "Pathology", keywords: ["kayser fleischer", "wilson"] }];
    const pool = [q("w", "Kayser-Fleischer rings, cirrhosis and behavioral change"), q("d", "Increased conjugated bilirubin with normal ALT: Dubin-Johnson")];
    const history = new Map([["w", { correct: false, at: 1, value: "B" }], ["d", { correct: false, at: 1 }]]);
    const map = buildBsceMap({ pool, itemHistory: history, topics });
    const gi = map.systems.find(row => row.id === "gi");
    expect(gi.missed).toBe(2);
    expect(gi.subtopics.map(group => [group.discipline, group.subtopic, group.misses.map(miss => miss.topic?.n ?? null)])).toEqual(expect.arrayContaining([
      ["Pathology", "Liver disease & metal metabolism", [7]], ["Pathology", "Bilirubin & jaundice", [null]]]));
    expect(map.systems[0].id).toBe("gi");
    expect(map.unfiledMisses).toEqual([]);
  });
  it("does not file multiple sclerosis under Guillain-Barre from 'demyelinating' alone", () => {
    const gbs = { n: 161, topic: "Guillain-Barre", system: "neu", discipline: "Immunology", keywords: ["guillain barre", "campylobacter", "ascending paralysis", "demyelinating"] };
    expect(textMatchesTopic("An inflammatory demyelinating lesion of the optic nerve", gbs)).toBe(false);
  });
});

describe("review helpers", () => {
  it("builds search links and an AI prompt grounded in the misses", () => {
    expect(reviewLinks("Wilson disease").bootcamp).toBe("https://www.google.com/search?q=site%3Abootcamp.com%20Wilson%20disease");
    const { user } = topicReviewPrompt("Wilson disease", [{ question: { stem: "KF rings", choices: { A: "Biliary copper excretion defect", F: "More ceruloplasmin copper" }, correct: "A" }, picked: "F" }]);
    expect(user).toContain("I chose: F. More ceruloplasmin copper");
  });
});

describe("system totals", () => {
  it("count every answered question filed to a system, so accuracy, answered and missed agree", () => {
    const pool = [
      { questionId: "topic", stem: "Opening snap and diastolic rumble: mitral stenosis", choices: { A: "Mitral stenosis", B: "Other" }, correct: "A", sourceKind: "school" },
      { questionId: "loose", stem: "A patient with chest pain has ST elevation on the ECG. Which coronary artery is occluded?", choices: { A: "Left anterior descending artery", B: "Other" }, correct: "A", sourceKind: "school" },
      { questionId: "note", stem: "Which finding is expected?", choices: { A: "Option one", B: "Option two" }, correct: "A", explanation: "Mitral valve murmur heard at the cardiac apex", sourceKind: "school" },
    ];
    const itemHistory = new Map([["topic", { correct: true, at: 1 }], ["loose", { correct: false, at: 1 }], ["note", { correct: false, at: 1 }]]);
    const map = buildBsceMap({ pool, itemHistory });
    const cvs = map.systems.find(system => system.id === "cvs");
    expect(cvs).toMatchObject({ answered: 3, correct: 1, missed: 2 });
    expect(map.unfiledMisses).toHaveLength(0);
  });
});

describe("saved system labels", () => {
  it("files a question no keyword matches under its saved bsceSystem", () => {
    const question = { questionId: "q1", stem: "Which stage of change is this?", choices: { A: "Preparation", B: "Action" }, correct: "A" };
    expect(systemForQuestion(question)).toBe(null);
    const labelled = { ...question, bsceSystem: "beh" };
    expect(systemForQuestion(labelled)).toBe("beh");
    const map = buildBsceMap({ pool: [labelled], itemHistory: new Map([["q1", { correct: false, at: 1 }]]) });
    expect(map.systems.find(system => system.id === "beh").answered).toBe(1);
    expect(map.unfiledMisses?.length || 0).toBe(0);
  });
});

describe("AI blueprint labels", () => {
  it("file a labeled question by its label, not by its keywords", () => {
    // Keywords alone would file this collagen question under neurology ("forearms", "demyelinating" neighbours).
    const question = { questionId: "cbse:k1", questionKey: "cbse:k1", stem: "Easy bruising and poor wound healing on the forearms. Which function is defective?", choices: { A: "Activity of prolyl hydroxylase", B: "Myelin synthesis" }, correct: "A" };
    const labels = { k1: { s: "bio", d: "Biochemistry", sub: "Collagen, elastin & connective tissue biochem", n: null } };
    const map = buildBsceMap({ pool: [question], labels, itemHistory: new Map([["cbse:k1", { correct: false, at: 1 }]]) });
    const bio = map.systems.find(system => system.id === "bio");
    expect(bio.missed).toBe(1);
    expect(bio.subtopics[0].subtopic).toBe("Collagen, elastin & connective tissue biochem");
    expect(map.systems.filter(system => system.id !== "bio").every(system => system.missed === 0)).toBe(true);
  });
  it("attach a labeled question only to its labeled 180 topic", () => {
    const urea = BSCE_TOPICS.find(topic => topic.n === 156);
    const question = { questionId: "cbse:k2", questionKey: "cbse:k2", stem: "Hyperammonemia after a protein meal; orotic acid is high.", choices: { A: "Ornithine transcarbamylase", B: "Carbamoyl phosphate synthetase I" }, correct: "A" };
    const labels = { k2: { s: "bio", d: "Biochemistry", sub: "Amino acids & urea cycle", n: 43 } };
    const map = buildBsceMap({ pool: [question], labels, itemHistory: new Map() });
    expect(map.topics.find(topic => topic.n === 43).questions).toHaveLength(1);
    expect(map.topics.find(topic => topic.n === urea.n).questions).toHaveLength(0);
  });
});
