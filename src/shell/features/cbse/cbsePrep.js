import { cleanSchoolQuestion } from "../../../engine/schoolSourceText.js";
import { questionEvidenceKey } from "../../../stores/learnerEvidence.js";
import { prepareQuestionBankQuestions, validBankQuestion } from "../exam/launchQuestionBank.js";
import { flattenObjectiveEntry } from "../../data.js";
import { objectivePracticePlan } from "../../../engine/objectivePractice.js";
import { withPartTargets } from "../../../engine/objectiveParts.js";
export const CBSE_BLOCK_ID = "cbse-prep";
export const CBSE_OWNER = "KX9K9IK4DgU0dBoAD6pj6Q4CEgr1";
export function ensureCbseTerms(terms = [], userId) {
  if (userId !== CBSE_OWNER || terms.some(term => term.blocks?.some(block => block.id === CBSE_BLOCK_ID))) return terms;
  return [...terms, { id: "comprehensive-prep", name: "Comprehensive", blocks: [{ id: CBSE_BLOCK_ID, name: "CBSE Prep", kind: "cbse", status: "active", examDate: "2026-12-09", examWindowEnd: "2026-12-10" }] }];
}
const normalize = value => String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
export function cbseQuestionKey(question) {
  question = cleanSchoolQuestion(question);
  return questionEvidenceKey(JSON.stringify([normalize(question.stem), Object.values(question.choices || {}).map(normalize).sort(), normalize(question.choices?.[question.correct])]));
}
const time = value => typeof value === "number" ? value : new Date(value || 0).getTime() || 0;
export function buildCbsePool(banks = {}, metadata = {}, lectures = [], terms = []) {
  const blockNames = new Map(terms.flatMap(term => (term.blocks || []).map(block => [block.id, { name: block.name, term: term.name }])));
  const meta = new Map(Object.values(metadata).map(entry => [entry.filename, entry]));
  const pool = new Map(); let excluded = 0, duplicates = 0;
  for (const [filename, questions] of Object.entries(banks)) {
    const sourceBlockId = meta.get(filename)?.blockId || null;
    const sourceLectures = lectures.filter(lecture => !sourceBlockId || lecture.blockId === sourceBlockId);
    // Exact deduplication below is linear across the entire library. Preparing
    // one original item at a time avoids the bank runner's quadratic near-duplicate pass.
    for (const [index, original] of (Array.isArray(questions) ? questions : []).entries()) {
      const [question] = prepareQuestionBankQuestions([{ ...original, sourceQuestionNumber: original?.sourceQuestionNumber ?? original?.num ?? index+1 }], { filename, blockId: sourceBlockId, lectures: sourceLectures });
      if (!validBankQuestion(question)) { excluded++; continue; }
      const key = cbseQuestionKey(question);
      if (pool.has(key)) { duplicates++; continue; }
      const block = blockNames.get(sourceBlockId);
      pool.set(key, { ...question, questionId: `cbse:${key}`, questionKey: `cbse:${key}`, sourceBlockId,
        blockId: sourceBlockId, sourceBlockName: block?.name || "Unassigned source", sourceTermName: block?.term || "Unassigned term", sourceKind: meta.get(filename)?.sourceKind || "school" });
    }
  }
  return { questions: [...pool.values()], excluded, duplicates, sources: Object.keys(banks).length };
}
export function uniqueSessions(sessions = []) {
  return [...new Map(sessions.filter(s => s?.sessionId || s?.id).map(s => [s.sessionId || s.id, s])).values()];
}
export function cbseProgress({ sessions = [], calibration = {}, weakConcepts = {}, objectives = {}, evidence = {}, lectures = [], parts = null, pool = [] } = {}) {
  const lectureMap = new Map(lectures.map(lecture => [lecture.id, lecture]));
  const rows = new Map(), history = [], itemHistory = new Map();
  let answered = 0, correct = 0, unlinked = 0;
  const record = (rowId, label, blockId, lectureId, isCorrect, at, questionKey, objectiveIds = [], value = null) => {
    answered++; correct += Number(isCorrect); if (!objectiveIds.length) unlinked++;
    const row = rows.get(rowId) || { id: rowId, label, blockId, lectureId, answered: 0, correct: 0 };
    row.answered++; row.correct += Number(isCorrect); rows.set(rowId, row);
    const prior = itemHistory.get(questionKey);
    if (!prior || at >= prior.at) itemHistory.set(questionKey, { correct: isCorrect, at, ...(value ? { value } : {}) });
  };
  for (const session of uniqueSessions(sessions).filter(s => s.status === "submitted")) {
    const answers = new Map((session.answers || []).map(answer => [answer.questionId, answer]));
    let total = 0, right = 0;
    for (const question of session.questions || []) {
      const answer = answers.get(question.questionId);
      if (!answer || !Object.hasOwn(question.choices || {}, answer.value)) continue;
      const lecture = lectureMap.get(question.lectureId), blockId = question.sourceBlockId || question.blockId || lecture?.blockId || session.blockId;
      const label = question.topic || question.concept || question.sourceSectionTitle || lecture?.lectureTitle || question.sourceFile || "Unlinked school question";
      const isCorrect = answer.value === question.correct;
      record(`${blockId}:${normalize(label)}`, label, blockId, question.lectureId, isCorrect, time(answer.answeredAt || session.submittedAt), cbseQuestionKey(question), question.objectiveIds, answer.value);
      total++; right += Number(isCorrect);
    }
    if (total) history.push({ id: session.sessionId, label: session.title || session.sourceFile || "Practice exam", at: time(session.submittedAt), answered: total, correct: right, cbse: session.blockId === CBSE_BLOCK_ID });
  }
  const seen = new Set();
  for (const [blockId, answers] of Object.entries(calibration)) for (const answer of Array.isArray(answers) ? answers : []) {
    const key = `${blockId}:${answer.ts}:${answer.concept}`;
    if (seen.has(key) || typeof answer.correct !== "boolean" || !answer.concept) continue;
    seen.add(key);
    record(`${blockId}:${normalize(answer.concept)}`, answer.concept, blockId, answer.lectureId || null, answer.correct, time(answer.ts), answer.questionKey || key, answer.objectiveIds);
  }
  // A school review export can carry the learner's own pick ("Currently
  // Selected: F"). It counts as one early attempt, so any later practice in the
  // app replaces it.
  for (const question of pool) {
    const picked = question?.learnerAnswer;
    if (!picked || !question.correct || !Object.hasOwn(question.choices || {}, picked)) continue;
    const key = cbseQuestionKey(question);
    if (itemHistory.has(key)) continue;
    const label = question.sourceFile || "School quiz";
    record(`${question.sourceBlockId}:${normalize(label)}`, label, question.sourceBlockId, question.lectureId, picked === question.correct, 1, key, question.objectiveIds, picked);
  }
  const concepts = [...rows.values()].map(row => ({ ...row, accuracy: row.correct / row.answered })).sort((a,b) => a.accuracy - b.accuracy || b.answered - a.answered);
  const reports = Object.entries(weakConcepts).flatMap(([blockId, entries]) => (Array.isArray(entries) ? entries : []).map(entry => ({ ...entry, blockId }))).filter(entry => entry.masteryLevel !== "mastered").sort((a,b) => (b.reportGap || b.missCount || 0) - (a.reportGap || a.missCount || 0));
  const objectiveList = [...new Map(Object.values(objectives).flatMap(flattenObjectiveEntry).filter(o => o?.id).map(o => [o.id, o])).values()];
  return { answered, correct, accuracy: answered ? correct / answered : null, unlinked, concepts, reports, itemHistory,
    history: history.sort((a,b) => b.at - a.at), objectives: objectivePracticePlan(parts ? withPartTargets(objectiveList, parts, evidence?.learningJournal || []) : objectiveList, evidence).rows };
}
/** Which kind of source a pooled question came from, for CBSE practice filters. */
export function cbseSourceGroup(question = {}) {
  const text = `${question.sourceKind || ""} ${question.sourceFile || ""}`;
  if (/examsoft|e-?soft/i.test(text)) return "examsoft";
  if (/imcq/i.test(text)) return "imcq";
  if (question.sourceBlockId === CBSE_BLOCK_ID || /nbme|usmle|step\s*1/i.test(text)) return "nbme";
  if (/clicker|in-class/i.test(text)) return "clicker";
  if (/supplemental|homework|practice/i.test(text)) return "practice";
  return "other";
}
export const CBSE_SOURCE_OPTIONS = [
  { id: "all", label: "All banks" },
  { id: "school-exams", label: "ESoft + IMCQ", groups: ["examsoft", "imcq"] },
  { id: "examsoft", label: "ESoft quizzes", groups: ["examsoft"] },
  { id: "imcq", label: "IMCQs", groups: ["imcq"] },
  { id: "practice", label: "Weekly practice / homework", groups: ["practice"] },
  { id: "nbme", label: "NBME / USMLE samples", groups: ["nbme"] },
];
const sourceMatches = (question, source) => {
  const option = CBSE_SOURCE_OPTIONS.find(entry => entry.id === source);
  return !option?.groups || option.groups.includes(cbseSourceGroup(question));
};
export function cbseSourceCounts(pool = [], term = "all") {
  const scoped = pool.filter(question => term === "all" || question.sourceTermName === term);
  return Object.fromEntries(CBSE_SOURCE_OPTIONS.map(option => [option.id, scoped.filter(question => sourceMatches(question, option.id)).length]));
}
export function selectCbseQuestions(pool, progress, { count = 15, mode = "balanced", source = "all", term = "all", random = Math.random, todayStart = null } = {}) {
  // "repair-first" (the BSCE daily set): misses from earlier days come back
  // first (spaced re-ask until answered right), then the weak-first mix; a
  // question missed today waits for tomorrow. A short pool yields a short set.
  if (mode === "repair-first") {
    const start = todayStart ?? new Date().setHours(0, 0, 0, 0);
    const eligible = pool.filter(q => sourceMatches(q, source) && (term === "all" || q.sourceTermName === term));
    const historyOf = q => progress.itemHistory.get(cbseQuestionKey(q));
    const dueMisses = eligible.filter(q => { const h = historyOf(q); return h?.correct === false && h.at < start; })
      .sort((a, b) => historyOf(a).at - historyOf(b).at);
    const touchedToday = q => (historyOf(q)?.at || 0) >= start;
    const rest = eligible.filter(q => !dueMisses.includes(q) && !touchedToday(q));
    const take = Math.min(count, dueMisses.length + rest.length);
    const fill = take - Math.min(take, dueMisses.length);
    const mixed = fill ? selectCbseQuestions(rest, progress, { count: fill, mode: "weak-first", random }).questions || [] : [];
    return { questions: [...dueMisses.slice(0, take), ...mixed] };
  }
  const weakLectures = new Set(progress.reports.flatMap(row => row.linkedLecIds || []));
  const weakObjectives = new Set(progress.objectives.filter(row => row.state === "struggling").map(row => row.id));
  const eligible = pool.filter(q => sourceMatches(q, source) && (term === "all" || q.sourceTermName === term));
  const ranked = eligible.map(q => {
    const history = progress.itemHistory.get(cbseQuestionKey(q));
    // Boolean: an unlinked question (no objectiveIds) must score 0, not NaN, or the sort breaks.
    const weak = Boolean(history?.correct === false || weakLectures.has(q.lectureId) || q.objectiveIds?.some(id => weakObjectives.has(id)));
    // "weak-first" ranks like "weak" but backfills from the rest of the pool.
    return { q, score: mode === "weak" || mode === "weak-first" ? Number(weak) * 10 + Number(!history) : mode === "unseen" ? Number(!history) * 10 : Number(weak) * 2 + Number(!history) * 2, tie: random() };
  }).filter(item => mode !== "unseen" || !progress.itemHistory.has(cbseQuestionKey(item.q)))
    .filter(item => mode !== "weak" || item.score >= 10).sort((a,b) => b.score-a.score || a.tie-b.tie);
  if (ranked.length < count) return { error: `Only ${ranked.length} eligible questions match these settings. Choose a smaller count or widen the practice focus.`, questions: [] };
  // Round-robin across original blocks within the ranked groups for a mixed exam.
  const selected = [], queues = new Map();
  for (const { q } of ranked) { const key=q.sourceBlockId || "unassigned"; if (!queues.has(key)) queues.set(key,[]); queues.get(key).push(q); }
  while (selected.length < count) for (const queue of queues.values()) { if (queue.length && selected.length < count) selected.push(queue.shift()); }
  return { questions: selected };
}

/**
 * BSCE date and every other block's exam date, for the BSCE daily set
 * (`engine/bsceDaily.js`). Exam dates saved per block (rxt-exam-dates) win
 * over the date on the block.
 */
export function bsceScheduleInputs(terms = [], examDates = {}) {
  const blocks = terms.flatMap(term => term.blocks || []);
  const dateOf = block => String(examDates?.[block.id] || block.examDate || "").slice(0, 10) || null;
  const cbse = blocks.find(block => block.id === CBSE_BLOCK_ID);
  // Saved dates also count for blocks not in the loaded terms; "__…" keys
  // (e.g. "__comprehensive") are not blocks.
  const savedOthers = Object.entries(examDates || {}).filter(([id]) => id !== CBSE_BLOCK_ID && !id.startsWith("__")).map(([, date]) => String(date || "").slice(0, 10));
  return {
    bsceExamDate: cbse ? dateOf(cbse) : String(examDates?.__comprehensive || "").slice(0, 10) || null,
    otherExamDates: [...new Set([...blocks.filter(block => block.id !== CBSE_BLOCK_ID).map(dateOf), ...savedOthers].filter(Boolean))],
  };
}

const naturalName = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
/**
 * One row per ESoft quiz in the pool, grouped by term then quiz name, with
 * answered/right from the item history (any session, any tab). `status`:
 * "done" every question answered, "started", or "new".
 */
export function esoftChecklist(pool = [], itemHistory = new Map()) {
  const files = new Map();
  for (const question of pool) {
    if (cbseSourceGroup(question) !== "examsoft") continue;
    const id = question.sourceFile || "ESoft quiz";
    const row = files.get(id) || { id, term: question.sourceTermName || "Unassigned term", block: question.sourceBlockName || "", blockId: question.sourceBlockId || null, questions: [], answered: 0, correct: 0, missed: 0 };
    row.questions.push(question);
    const history = itemHistory.get(cbseQuestionKey(question));
    if (history) { row.answered++; row.correct += Number(history.correct === true); row.missed += Number(history.correct === false); }
    files.set(id, row);
  }
  return [...files.values()]
    .map(row => ({ ...row, total: row.questions.length, accuracy: row.answered ? row.correct / row.answered : null,
      status: row.answered >= row.questions.length ? "done" : row.answered ? "started" : "new" }))
    .sort((a, b) => naturalName(a.term, b.term) || naturalName(a.block, b.block) || naturalName(a.id, b.id));
}
