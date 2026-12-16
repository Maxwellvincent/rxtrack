// BSCE blueprint map: each of the 180 high-yield BSCE topics, filed by system
// and discipline, with the evidence RxTrack already holds on it — school
// questions (ESoft, IMCQ, homework) whose text names the topic, how the learner
// did on them, and score-report categories that cover it. Rolled up per system
// and per system × discipline so weak and untested areas stand out.

import { BSCE_SUBTOPICS, BSCE_SYSTEMS, BSCE_SYSTEM_ALIASES, BSCE_SYSTEM_TERMS, BSCE_TOPICS } from "./bsceBlueprint.js";
import { questionFormat, reportEntries, targetPracticeSince } from "../../logic/reportTargets.js";

export const WEAK_ACCURACY = 0.7;
export const STRONG_ACCURACY = 0.8;
export const MIN_ANSWERED = 2;
export const STRONG_MIN_ANSWERED = 3;

const norm = value => ` ${String(value || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim()} `;
const keywordCache = new Map();
const keywordNorm = keyword => {
  let value = keywordCache.get(keyword);
  if (value === undefined) { value = norm(keyword).trim(); keywordCache.set(keyword, value); }
  return value;
};
// A text already passed through norm(), so a map over thousands of questions
// normalizes each one once rather than once per topic.
const normed = text => { const value = norm(text); return { normed: true, value, words: new Set(value.trim().split(" ")) }; };

/** Topic keywords found in a text (a string, or one prepared by normed()). */
export function topicHits(text, keywords = []) {
  const prepared = text?.normed ? text : normed(text);
  return keywords.map(keywordNorm).filter(keyword => keyword && (keyword.includes(" ") ? prepared.value.includes(` ${keyword} `) : prepared.words.has(keyword)));
}

// Keywords too common in vignettes to place a question on their own; they
// still count toward the two-keyword rule.
const GENERIC = new Set(["splanchnic", "depolarization", "obstructive", "restrictive", "collateral", "cerebellum", "hemorrhage",
  "bicarbonate", "testosterone", "vestibular", "contractility", "hypothalamus", "thalamus", "lymphocyte", "neutrophil", "eosinophil",
  "superior mesenteric artery", "lymphatic drainage", "lymph node", "referred pain", "aortic arch", "glycogen storage", "stroke volume",
  "smooth muscle", "connective tissue", "vitamin d", "fed state", "venous return", "preload", "exercise", "insulin", "cortisol",
  "visceral afferent", "skeletal muscle blood flow", "oxygen consumption", "autosomal recessive", "allele frequency", "giant cells",
  // Shared by several topics (MS vs Guillain-Barre, Dubin-Johnson vs obstruction, spermatogenesis vs rete testis).
  "demyelinating", "conjugated bilirubin", "seminiferous"]);

/**
 * A text is about a topic when it names one specific multi-word keyword, one
 * long specific single-word keyword (9+ letters, e.g. "hypospadias"), or any
 * two keywords.
 */
export function textMatchesTopic(text, topic) {
  return topicMatcher(topic)(text);
}

const matcherCache = new WeakMap();
// One topic's prepared keywords; the returned test stops at the first proof.
const preparedKeywords = topic => [...new Set(topic.keywords.map(keywordNorm).filter(Boolean))]
  .map(keyword => ({ keyword, first: keyword.split(" ")[0], phrase: keyword.includes(" "), specific: !GENERIC.has(keyword) && (keyword.includes(" ") || keyword.length >= 9) }));
function topicMatcher(topic) {
  let test = matcherCache.get(topic);
  if (test) return test;
  const keywords = preparedKeywords(topic);
  test = text => {
    const prepared = text?.normed ? text : normed(text);
    let hits = 0;
    for (const { keyword, phrase, specific } of keywords) {
      if (!(phrase ? prepared.value.includes(` ${keyword} `) : prepared.words.has(keyword))) continue;
      if (specific || ++hits >= 2) return true;
    }
    return false;
  };
  matcherCache.set(topic, test);
  return test;
}

// What a question tests: its stem and the keyed answer (explanations and
// distractors name too many neighbouring topics).
// Last resort for filing: let the explanation name the system.
const withExplanation = question => ({ ...question, stem: [question?.stem, question?.explanation, question?.rationale].filter(Boolean).join(" ") });
const questionText = question => [question?.stem, question?.topic, question?.concept, question?.choices?.[question?.correct]].filter(Boolean).join(" ");

/** The system whose broad vocabulary a question's stem and keyed answer use most, or null. */
export function systemForQuestion(question, terms = BSCE_SYSTEM_TERMS) {
  // A saved label (AI-assigned for questions no keyword files) wins.
  if (question?.bsceSystem && terms[question.bsceSystem]) return question.bsceSystem;
  const words = norm(questionText(question)).trim().split(" ");
  const haystack = ` ${words.join(" ")} `;
  let best = null, bestHits = 0;
  for (const [system, stems] of Object.entries(terms)) {
    const hits = stems.filter(stem => haystack.includes(` ${keywordNorm(stem)}`)).length;
    if (hits > bestHits) { best = system; bestHits = hits; }
  }
  return best;
}

const stemHits = (haystack, stems) => stems.filter(stem => haystack.includes(` ${keywordNorm(stem)}`)).length;

/**
 * Board-review subtopic (system -> discipline -> subtopic) for a question.
 * The keyed answer counts twice: it names what the item tests. Pass `system`
 * to stay inside one system (a question already filed under a 180 topic).
 */
export function subtopicForQuestion(question, { system = null, subtopics = BSCE_SUBTOPICS } = {}) {
  const text = norm(questionText(question)), key = norm(question?.choices?.[question?.correct]);
  let best = null, bestScore = 0;
  for (const entry of subtopics) {
    if (system && entry.system !== system) continue;
    const score = stemHits(text, entry.keywords) + stemHits(key, entry.keywords);
    if (score > bestScore) { best = entry; bestScore = score; }
  }
  if (best) return { system: best.system, discipline: best.discipline, subtopic: best.subtopic };
  const fallback = system || systemForQuestion(question);
  return fallback ? { system: fallback, discipline: "Mixed", subtopic: "Other" } : null;
}

/** Saved BSCE label for a pooled school question, keyed by its content key. */
export function bsceLabelFor(question, labels = {}) {
  const key = String(question?.questionKey || question?.questionId || "").replace(/^cbse:/, "");
  const label = key ? labels?.[key] : null;
  return label?.s ? label : null;
}

/** Topic status from practice accuracy and report evidence. */
export function topicStatus({ answered = 0, accuracy = null, reportWeak = false, questions = 0 } = {}) {
  if (answered >= MIN_ANSWERED && accuracy < WEAK_ACCURACY) return "weak";
  if (reportWeak) return "weak";
  if (answered >= STRONG_MIN_ANSWERED && accuracy >= STRONG_ACCURACY) return "strong";
  if (answered > 0) return "mixed";
  return questions ? "untested" : "no-questions";
}

export const STATUS_LABELS = {
  weak: { symbol: "✕", label: "Weak" },
  mixed: { symbol: "~", label: "Mixed" },
  strong: { symbol: "✓", label: "Strong" },
  untested: { symbol: "?", label: "Not practiced" },
  "no-questions": { symbol: "○", label: "No school questions" },
};

/** Report entries (weak categories) that cover a topic, unless practiced back up. */
function reportHitsFor(topic, reports) {
  return reports.filter(report => {
    if (report.broad) return false;
    const topicKeywords = new Set(topic.keywords.map(keywordNorm));
    const shared = (report.entry.reportTarget?.keywords || []).map(keywordNorm).filter(keyword => topicKeywords.has(keyword));
    // Same rule as questions: two shared keywords, or one specific one.
    if (shared.length >= 2 || shared.some(keyword => !GENERIC.has(keyword) && (keyword.includes(" ") || keyword.length >= 9))) return true;
    return textMatchesTopic(report.entry.concept, topic);
  });
}

/** Which system a broad report category ("Cardiovascular System") names. */
export function systemForCategory(category) {
  const text = norm(category);
  const found = Object.entries(BSCE_SYSTEM_ALIASES).find(([, aliases]) => aliases.some(alias => text.includes(` ${alias} `)));
  return found?.[0] || null;
}

/**
 * Map every blueprint topic to school questions and report categories.
 * `pool` = CBSE school pool, `itemHistory` = Map(cbse key -> {correct, at}),
 * `keyOf` = the key function used for itemHistory.
 */
export function buildBsceMap({ pool = [], itemHistory = new Map(), keyOf = question => question.questionId, weakConcepts = {}, sessions = [], calibration = {}, topics = BSCE_TOPICS, labels = {} } = {}) {
  // A saved AI label (system, discipline, subtopic, 180-topic number) replaces
  // keyword filing for that question; unlabeled questions still use keywords.
  const school = pool.filter(question => questionFormat(question) !== "generated").map(question => ({ question, text: normed(questionText(question)), label: bsceLabelFor(question, labels) }));
  const reports = reportEntries(weakConcepts).map(entry => {
    const practice = targetPracticeSince(entry, { sessions, calibration });
    return { entry, broad: !!entry.reportTarget?.broad || !!systemForCategory(entry.concept) && !(entry.reportTarget?.keywords || []).length, improved: practice.improved };
  }).filter(report => !report.improved);

  const wordIndex = new Map();
  school.forEach((item, index) => { for (const word of item.text.words) { if (!wordIndex.has(word)) wordIndex.set(word, []); wordIndex.get(word).push(index); } });
  const topicRows = topics.map(topic => {
    // Same rule as textMatchesTopic, run only on questions holding a keyword's first word.
    const hits = new Map(), matched = new Set();
    school.forEach((item, index) => { if (item.label?.n === topic.n) matched.add(index); });
    for (const { keyword, first, phrase, specific } of preparedKeywords(topic)) {
      for (const index of wordIndex.get(first) || []) {
        if (school[index].label || matched.has(index) || phrase && !school[index].text.value.includes(` ${keyword} `)) continue;
        const count = (hits.get(index) || 0) + 1;
        if (specific || count >= 2) matched.add(index); else hits.set(index, count);
      }
    }
    const questions = [...matched].sort((a, b) => a - b).map(index => school[index].question);
    const formats = { esoft: 0, imcq: 0, homework: 0, other: 0 };
    let answered = 0, correct = 0, missed = 0;
    const misses = [];
    for (const question of questions) {
      const format = questionFormat(question);
      formats[format in formats ? format : "other"]++;
      const history = itemHistory.get(keyOf(question));
      if (!history) continue;
      answered++; correct += Number(history.correct === true); missed += Number(history.correct === false);
      if (history.correct === false) misses.push({ question, picked: history.value || null });
    }
    const reportHits = reportHitsFor(topic, reports).map(report => report.entry);
    const accuracy = answered ? correct / answered : null;
    return { ...topic, questions, formats, answered, correct, missed, misses, accuracy, reportHits,
      status: topicStatus({ answered, accuracy, reportWeak: reportHits.length > 0, questions: questions.length }) };
  });

  // Every answered school question is filed system -> discipline -> subtopic,
  // so a system's accuracy, answered and missed counts describe the same set.
  // One named by a 180 topic stays in that topic's system and links back to it.
  const topicOf = new Map();
  for (const row of topicRows) for (const question of row.questions) if (!topicOf.has(keyOf(question))) topicOf.set(keyOf(question), row);
  const filed = school.filter(item => itemHistory.has(keyOf(item.question))).map(item => {
    const history = itemHistory.get(keyOf(item.question));
    const topic = topicOf.get(keyOf(item.question)) || null;
    const saved = item.question.bsceSystem || null;
    const label = item.label;
    let place = label ? { system: label.s, discipline: label.d || "Mixed", subtopic: label.sub || "Other" } : subtopicForQuestion(item.question, { system: topic?.system || saved })
      || subtopicForQuestion(withExplanation(item.question))
      || (saved ? { system: saved, discipline: "Mixed", subtopic: "Other" } : null)
      || { system: null, discipline: "Mixed", subtopic: "Other" };
    // No board subtopic fits, but a 180 topic does: file it under that topic.
    if (topic && place.subtopic === "Other") place = { system: topic.system, discipline: topic.discipline, subtopic: topic.topic };
    return { question: item.question, correct: history.correct === true, missed: history.correct === false, picked: history.value || null,
      topic: topic ? { n: topic.n, topic: topic.topic } : null, ...place };
  });
  const allMisses = filed.filter(item => item.missed);

  const broadBySystem = new Map();
  for (const report of reports.filter(report => report.broad)) {
    const system = systemForCategory(report.entry.concept);
    if (system) broadBySystem.set(system, [...(broadBySystem.get(system) || []), report.entry]);
  }

  const summarize = rows => {
    const answered = rows.reduce((sum, row) => sum + row.answered, 0), correct = rows.reduce((sum, row) => sum + row.correct, 0);
    const counts = Object.fromEntries(Object.keys(STATUS_LABELS).map(status => [status, rows.filter(row => row.status === status).length]));
    return { topics: rows.length, answered, correct, accuracy: answered ? correct / answered : null, counts,
      questions: new Set(rows.flatMap(row => row.questions.map(keyOf))).size };
  };

  const systems = BSCE_SYSTEMS.map(system => {
    const rows = topicRows.filter(row => row.system === system.id);
    const disciplines = [...new Set(rows.map(row => row.discipline))].map(discipline => {
      const items = rows.filter(row => row.discipline === discipline);
      return { discipline, ...summarize(items), rows: items };
    }).sort((a, b) => b.counts.weak - a.counts.weak || b.topics - a.topics);
    const summary = summarize(rows);
    const reportsForSystem = broadBySystem.get(system.id) || [];
    const misses = allMisses.filter(miss => miss.system === system.id);
    const mine = filed.filter(item => item.system === system.id);
    const answered = mine.length, correct = mine.filter(item => item.correct).length;
    const subtopics = [...new Set(misses.map(miss => `${miss.discipline}\u0000${miss.subtopic}`))].map(id => {
      const [discipline, subtopic] = id.split("\u0000");
      return { discipline, subtopic, misses: misses.filter(miss => miss.discipline === discipline && miss.subtopic === subtopic) };
    }).sort((a, b) => (a.subtopic === "Other") - (b.subtopic === "Other") || b.misses.length - a.misses.length || a.discipline.localeCompare(b.discipline));
    // Weak topics weigh most, then report flags, recent misses and topics never practiced.
    const priority = summary.counts.weak * 3 + summary.counts.mixed + summary.counts.untested * 0.5 + reportsForSystem.length * 2 + misses.length * 1.5;
    return { ...system, ...summary, answered, correct, accuracy: answered ? correct / answered : null,
      reports: reportsForSystem, priority, disciplines, rows, missed: misses.length, subtopics };
  }).sort((a, b) => b.priority - a.priority);

  return { ...summarize(topicRows), topics: topicRows, systems, unfiledMisses: allMisses.filter(miss => !miss.system) };
}

const clip = (text, max) => { const value = String(text || "").replace(/\s+/g, " ").trim(); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };

/** Prompt for a quick AI consolidation of one topic, grounded in the learner's misses. */
export function topicReviewPrompt(topic, misses = []) {
  const system = "You are a concise USMLE Step 1 / BSCE tutor. Write plain text, no markdown headings, at most 180 words.";
  const missed = misses.slice(0, 4).map(({ question, picked }, index) => {
    const key = question.correct, choices = question.choices || {};
    return `${index + 1}. ${clip(question.stem, 400)}\n   Keyed answer: ${key}. ${clip(choices[key], 120)}${picked && picked !== key ? `\n   I chose: ${picked}. ${clip(choices[picked], 120)}` : ""}`;
  }).join("\n");
  const user = `Give me a 60-second review of this BSCE topic: "${topic}".
1) The core concept in 3-5 bullets ("- ").
2) The one clue that separates it from its usual distractors.
${missed ? `3) For each question I missed below, one line on why my choice was wrong.\n\n${missed}` : "3) One classic exam vignette in one line."}`;
  return { system, user };
}

/** External review links: Google, and Bootcamp through a Google site search. */
export function reviewLinks(topic) {
  const query = String(topic || "").replace(/\s+/g, " ").trim();
  const google = q => `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  return { google: google(`${query} USMLE step 1`), bootcamp: google(`site:bootcamp.com ${query}`) };
}

/** School questions for a set of topics, missed first, then unseen, then the rest. */
export function bsceQuestionsFor(rows = [], { count = 20, itemHistory = new Map(), keyOf = question => question.questionId, random = Math.random } = {}) {
  const unique = new Map();
  for (const row of rows) for (const question of row.questions) if (!unique.has(keyOf(question))) unique.set(keyOf(question), question);
  const rank = question => { const history = itemHistory.get(keyOf(question)); return history?.correct === false ? 0 : history ? 2 : 1; };
  return [...unique.values()].map(question => ({ question, rank: rank(question), tie: random() }))
    .sort((a, b) => a.rank - b.rank || a.tie - b.tie).slice(0, count).map(item => item.question);
}
