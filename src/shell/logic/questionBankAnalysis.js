import { teachingMapForMatching } from "./lectureMetaCache.js";
import { rankLectureContent } from "./lectureContentMatch.js";
import { alignSchoolQuestions } from "../../engine/schoolAlignment.js";
import { normalizeQuestionOrder } from "../../engine/questionOrder.js";

const FOCUS_RULES = [
  ["genetics / inheritance", /inherit|autosomal|x-linked|dominant|recessive|pedigree|family history|consanguin|mutation|chromosome|allele/i],
  ["pharmacology / treatment", /drug|medication|inhibitor|agonist|antagonist|therapy|treat|dose|receptor|toxic/i],
  ["laboratory / data interpretation", /laboratory|lab\b|serum|plasma|urine|concentration|level|blood gas|value|graph|table|increase|decrease/i],
  ["anatomy / structure", /anatom|histolog|micrograph|tissue|nerve|artery|vein|muscle|bone|epithel|organ/i],
  ["mechanism / physiology", /mechanism|pathway|regulat|signal|transport|gradient|pressure|flow|why does|how does|result of/i],
  ["pathology / diagnosis", /diagnos|disease|syndrome|patholog|lesion|tumor|infection|inflammation|defect/i],
];

const CUE_RULES = [
  ["clinical presentation", /\b(?:year-old|month-old|patient|presents|chief complaint|history of|symptoms?)\b/i],
  ["family / inheritance clue", /family history|parent|sibling|offspring|pedigree|consanguin/i],
  ["laboratory clue", /serum|plasma|urine|blood gas|laboratory|concentration|level|value/i],
  ["anatomic or image clue", /figure|image|micrograph|histolog|biopsy|cross-section|lesion/i],
  ["mechanism lead-in", /mechanism|how does|why does|which process|regulate|transport/i],
  ["decision lead-in", /most likely|best explains|would be expected|which finding|next step/i],
];

const GENERIC_WORDS = new Set("patient physician comes history month months year years following likely shown show shows studies study collected specimen attached performed upper lower presents symptoms explain describe identify correlate understanding function findings results question which what most best with from that this these those into both more than within between affect affecting".split(" "));
const words = (value) => new Set((String(value || "").toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) || []).filter(word => !GENERIC_WORDS.has(word)));
const textOfObjective = (objective) => objective?.objective || objective?.text || objective?.content || "";

export function sourceLabel(sourceKind = "school", filename = "") {
  if (sourceKind === "imcq" || /\bimcq\b/i.test(filename)) return "IMCQ challenge source";
  if (sourceKind === "clicker" || /clicker|in-class/i.test(filename)) return "In-class clicker examples";
  if (sourceKind === "homework" || sourceKind === "supplemental" || /homework|worksheet|practice question/i.test(filename)) return "Homework / supplemental";
  return "Official school / ExamSoft";
}

export function classifyQuestionFocus(question = {}) {
  const text = `${question.topic || ""} ${question.stem || ""} ${question.explanation || ""}`;
  const focus = FOCUS_RULES.find(([, pattern]) => pattern.test(text))?.[0] || (question.type === "clinicalVignette" ? "clinical application" : "foundational recognition");
  const cues = CUE_RULES.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
  const clinical = cues.includes("clinical presentation") || cues.includes("decision lead-in") || cues.includes("laboratory clue") || cues.includes("anatomic or image clue");
  return { focus, cues, clinical, recognitionSignal: /buzzword|classic|characteristic|associated with|most likely/i.test(text) };
}

function candidateObjectiveLinks(question, objectives) {
  const qWords = words(`${question.stem || ""} ${question.topic || ""} ${question.explanation || ""}`);
  return objectives.map((objective) => {
    const objectiveWords = words(textOfObjective(objective));
    const shared = [...objectiveWords].filter((word) => qWords.has(word));
    return { objective, shared, score: shared.length };
  }).filter((item) => item.score >= 2).sort((a, b) => b.score - a.score).slice(0, 2);
}

function lectureSupport(question, lectures = [], linkedObjectives = []) {
  const target = words(`${question.stem || ""} ${question.topic || ""} ${question.explanation || ""}`);
  const explicitLectureTitle = normalizeLectureTitle(
    `${question.stem || ""} ${question.explanation || ""}`.match(/\b(?:lecture|lec)\s*\d+\s*[:.\-–—]\s*([^.!?\n]{3,120})/i)?.[1]
  );
  const contentRanks = new Map(rankLectureContent(question, lectures).map(row => [row.lecture.id, row]));
  return lectures.map((lecture) => {
    const map = teachingMapForMatching(lecture);
    const atoms = Array.isArray(lecture?.atoms) ? lecture.atoms : [];
    const sourceChunks = Array.isArray(lecture?.chunks) ? lecture.chunks.flatMap((chunk) => [chunk?.markdown, chunk?.content, chunk?.text]) : [];
    const body = [lecture.lectureTitle, map.summary, map.clinicalHook, ...sourceChunks, ...(map.sections || []).flatMap((section) => [section.title, section.clinicalRelevance]), ...atoms.flatMap((atom) => [atom.term, atom.content, ...(atom.buzzwords || []), ...(atom.clinicalCues || [])])].join(" ");
    const shared = [...words(body)].filter((word) => target.has(word));
    const objectiveHit = linkedObjectives.some(({ objective }) => objective.linkedLecId === lecture.id || objective.lectureId === lecture.id);
    const title = normalizeLectureTitle(lecture?.lectureTitle || lecture?.title || lecture?.fileName);
    const explicitTitleHit = !!explicitLectureTitle && !!title && (title.includes(explicitLectureTitle) || explicitLectureTitle.includes(title));
    return { lecture, shared, score: (contentRanks.get(lecture.id)?.score || 0) + (objectiveHit ? 4 : 0) + (explicitTitleHit ? 200 : 0), map, explicitTitleHit };
  }).filter((item) => item.score >= 3).sort((a, b) => b.score - a.score).slice(0, 2);
}

function normalizeLectureTitle(value) {
  return String(value || "").toLowerCase().replace(/\b(?:lecture|lec)\s*\d+\s*[:.\-–—]?/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
}

export function buildQuestionBankAnalysis({ questions = [], objectives = [], lectures = [], sourceKind = "school", filename = "", expectedQuestions = null, extractionMethod = null } = {}) {
  const list = Array.isArray(questions) ? questions : [];
  const keyed = list.filter((question) => question?.sourceKeyStatus === "present" || (question?.correct && question?.choices?.[question.correct])).length;
  const analysisQuestions = list.map((question) => ({
    ...question,
    topic: [question.topic, question.schoolQuestionTopic, question.schoolLearningOutcomes].filter(Boolean).join(" "),
  }));
  const alignments = alignSchoolQuestions(analysisQuestions, objectives, lectures.flatMap((lecture) => lecture?.atoms || []));
  const byQuestion = new Map(alignments.map((entry) => [entry.question.id || entry.question.num, entry]));
  const items = list.map((question, index) => {
    const evidenceQuestion = analysisQuestions[index] || question;
    const focus = classifyQuestionFocus(evidenceQuestion);
    const direct = byQuestion.get(question.id || question.num);
    const directObjectiveLinks = direct?.links?.filter((link) => link.kind === "objective").slice(0, 2) || [];
    const candidateObjectives = directObjectiveLinks.length ? directObjectiveLinks : candidateObjectiveLinks(evidenceQuestion, objectives).map(({ objective, shared }) => ({ targetId: objective.id || objective.code, targetText: textOfObjective(objective), basis: "candidate-overlap", evidence: shared.slice(0, 6), score: shared.length }));
    const objectiveIds = candidateObjectives.map((link) => link.targetId).filter(Boolean).slice(0, 2);
    const supports = lectureSupport(question, lectures, candidateObjectives.map((link) => ({ objective: objectives.find((item) => (item.id || item.code) === link.targetId) })).filter((item) => item.objective));
    const critique = [];
    if (!question?.sourceKeyStatus || question.sourceKeyStatus === "missing") critique.push("The uploaded source did not provide a verifiable answer key for this item.");
    if (!question?.explanation) critique.push("No source rationale was imported; use the lecture evidence before trusting the keyed answer.");
    if (!focus.clinical) critique.push("The stem has no clear patient, data, image, or decision cue; classify it as foundational recognition before comparing it with ExamSoft style.");
    if (!objectiveIds.length) critique.push("No supported lecture objective match was found yet.");
    return {
      id: question.id || `q${index + 1}`,
      num: question.num || index + 1,
      focus: focus.focus,
      clinical: focus.clinical,
      clinicalCues: focus.cues,
      objectiveIds,
      objectiveLinkReviewStatus: "candidate",
      objectiveLinks: candidateObjectives.map((link) => ({
        id: link.targetId || link.objective?.id || link.objective?.code || null,
        label: link.targetText || textOfObjective(link.objective) || link.targetId || null,
        basis: link.basis || "direct-evidence",
      })),
      objectiveBasis: candidateObjectives[0]?.basis || "unmapped",
      lectureIds: supports.map(({ lecture }) => lecture.id).filter(Boolean),
      lectureLinks: supports.map(({ lecture }) => ({ id: lecture.id, label: lecture.lectureTitle || lecture.fileName || lecture.filename || lecture.id })),
      clinicalCorrelates: supports.flatMap(({ map }) => [map.clinicalHook, ...(map.sections || []).map((section) => section.clinicalRelevance)]).filter(Boolean).slice(0, 3),
      sourcePage: question.sourcePage || null,
      sourceScore: question.sourceScore || null,
      sourceAttemptCorrect: typeof question.sourceAttemptCorrect === "boolean" ? question.sourceAttemptCorrect : null,
      schoolLearningOutcomes: question.schoolLearningOutcomes || null,
      sourceKeyStatus: question.sourceKeyStatus || (question.correct && question.choices?.[question.correct] ? "present" : "missing"),
      correctnessStatus: question.correct && question.choices?.[question.correct] ? "source-key-present-not-medically-audited" : "needs-review",
      orderLevel: null,
      reasoningSteps: [],
      reasoningBasis: null,
      reasoningDepthStatus: "not-assessed",
      critique: critique.length ? critique : ["Source key is present. Compare the rationale and lecture support before treating this as medically confirmed."],
    };
  });
  const focusCounts = {};
  const cueCounts = {};
  const sourcePerformanceQuestions = list.filter((question) => typeof question?.sourceAttemptCorrect === "boolean");
  for (const item of items) {
    focusCounts[item.focus] = (focusCounts[item.focus] || 0) + 1;
    for (const cue of item.clinicalCues) cueCounts[cue] = (cueCounts[cue] || 0) + 1;
  }
  return {
    version: 1,
    status: "ready",
    sourceLabel: sourceLabel(sourceKind, filename),
    sourceKind,
    filename,
    questionCount: list.length,
    keyedCount: keyed,
    expectedQuestions: expectedQuestions ?? null,
    complete: expectedQuestions == null || (list.length >= expectedQuestions && keyed >= expectedQuestions),
    extractionMethod: extractionMethod || null,
    focusCounts,
    cueCounts,
    objectiveCount: items.filter((item) => item.objectiveIds.length).length,
    clinicalQuestionCount: items.filter((item) => item.clinical).length,
    sourcePerformance: sourcePerformanceQuestions.length ? {
      count: sourcePerformanceQuestions.length,
      correct: sourcePerformanceQuestions.filter((question) => question.sourceAttemptCorrect).length,
      incorrect: sourcePerformanceQuestions.filter((question) => !question.sourceAttemptCorrect).length,
      accuracy: Math.round(sourcePerformanceQuestions.filter((question) => question.sourceAttemptCorrect).length / sourcePerformanceQuestions.length * 100),
    } : null,
    items,
    updatedAt: Date.now(),
  };
}

export function buildQuestionBankCritiquePrompt(analysis, questions, objectives = [], lectures = []) {
  const source = (questions || []).slice(0, 60).map((question, index) => `Source context: ${[question.sourceFile, question.sourceTitle, question.sourceSection, question.sourceSectionTitle].filter(Boolean).join(" / ")}\n${index + 1}. [${question.id || `q${index + 1}`}] ${question.stem}\nChoices: ${Object.entries(question.choices || {}).map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : value}`).join(" | ")}\nKey: ${question.correct || "missing"}\nSource explanation: ${question.explanation || "missing"}`).join("\n\n");
  const curriculum = (objectives || []).slice(0, 80).map((objective) => `[${objective.id || objective.code || "objective"}] ${textOfObjective(objective)}`).join("\n");
  const lectureText = (lectures || []).slice(0, 30).map((lecture) => `${lecture.id}: ${lecture.lectureTitle}\n${teachingMapForMatching(lecture).summary || ""}\nClinical hook: ${teachingMapForMatching(lecture).clinicalHook || ""}`).join("\n\n");
  return `Review uploaded school or homework questions against the supplied curriculum. Never change the source answer key. Mark correctness as source-key-present-not-medically-audited unless the lecture evidence supports a concern, then use needs-review. Separate direct lecture support from candidate word overlap. Use homework section/subheading, source week and lecture sequence with clinical findings to select the primary teaching lecture when topics overlap; prefer the specific lecture teaching the relationship over a general lecture merely listing the keyed structure. Context alone is not objective evidence. Identify what each item is testing, its clinical cues/buzzwords, the matching objective and lecture, and one actionable critique. Do not import outside facts as if taught.

Measure the ACTUAL shortest reasoning route to the source key, ignoring stem length and labels. first-order recognizes one supplied fact. second-order interprets a clue and applies one taught relationship. third-order integrates at least two dependent taught relationships to reach a downstream result. Return orderLevel only when the source item and supplied lecture/objective evidence establish the route. Return reasoningSteps as the shortest dependent chain and reasoningBasis as the exact decisive clue or source-supported relationship. If depth cannot be established, use null and an empty steps array; never guess from words such as patient, mechanism, or most likely.

CURRENT DETERMINISTIC ANALYSIS:
${JSON.stringify(analysis)}

OBJECTIVES:
${curriculum || "none"}

LECTURE MAPS:
${lectureText || "none"}

QUESTIONS:
${source}

Return JSON only: {"items":[{"id":"q1","focus":"...","clinicalCues":["..."],"buzzwords":["..."],"objectiveIds":["exact supplied id"],"lectureIds":["exact supplied id"],"clinicalCorrelates":["..."],"orderLevel":"first-order|second-order|third-order|null","reasoningSteps":["shortest required step"],"reasoningBasis":"exact decisive clue or supported relationship|null","correctnessStatus":"source-key-confirmed|source-key-present-not-medically-audited|needs-review|unsupported-by-lecture","critique":"..."}]}`;
}

export function mergeQuestionBankCritique(analysis, reviewed, curriculum = {}) {
  if (!analysis || !Array.isArray(reviewed?.items)) return analysis;
  const byId = new Map(reviewed.items.map((item) => [String(item.id), item]));
  const validObjectiveIds = curriculum.objectiveIds ? new Set(curriculum.objectiveIds.map(String)) : null;
  const validLectureIds = curriculum.lectureIds ? new Set(curriculum.lectureIds.map(String)) : null;
  return {
    ...analysis,
    status: "reviewed",
    items: analysis.items.map((item) => {
      const review = byId.get(String(item.id));
      if (!review) return item;
      const reviewedObjectives = Array.isArray(review.objectiveIds)
        ? [...new Set(review.objectiveIds.map(String).filter((id) => !validObjectiveIds || validObjectiveIds.has(id)))]
        : item.objectiveIds;
      const reviewedLectures = Array.isArray(review.lectureIds)
        ? [...new Set(review.lectureIds.map(String).filter((id) => !validLectureIds || validLectureIds.has(id)))]
        : item.lectureIds;
      const reviewedOrder = normalizeQuestionOrder(review.orderLevel);
      const reasoningSteps = Array.isArray(review.reasoningSteps) ? review.reasoningSteps.map(String).map(step => step.trim()).filter(Boolean).slice(0, 5) : [];
      const minimumSteps = { "first-order": 1, "second-order": 2, "third-order": 3 }[reviewedOrder] || Infinity;
      const reasoningBasis = String(review.reasoningBasis || "").trim();
      const depthAssessed = !!reviewedOrder && reasoningSteps.length >= minimumSteps && reasoningBasis.length >= 8;
      return {
        ...item,
        ...review,
        objectiveIds: reviewedObjectives,
        lectureIds: reviewedLectures,
        objectiveLinkReviewStatus: Array.isArray(review.objectiveIds) ? (reviewedObjectives.length ? "ai-reviewed" : "no-supported-match") : item.objectiveLinkReviewStatus || "candidate",
        clinicalCues: Array.isArray(review.clinicalCues) ? review.clinicalCues : item.clinicalCues,
        buzzwords: Array.isArray(review.buzzwords) ? review.buzzwords : [],
        orderLevel: depthAssessed ? reviewedOrder : null,
        reasoningSteps: depthAssessed ? reasoningSteps : [],
        reasoningBasis: depthAssessed ? reasoningBasis : null,
        reasoningDepthStatus: depthAssessed ? "ai-reviewed" : "not-assessed",
      };
    }),
    updatedAt: Date.now(),
  };
}
