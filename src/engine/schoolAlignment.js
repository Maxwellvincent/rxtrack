import { usableSchoolExemplar } from "./schoolSourceIntegrity.js";
// Evidence retrieval, not a claim of semantic equivalence or exam probability.
const STOP = new Set('which following patient most likely normal shows describe explain identify clinical function functions hormone hormones study question objective increased decreased concentration serum blood history examination findings changes cells tissue role effects including associated production secretion'.split(' '));
const tokens = (s) => new Set((String(s || '').toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) || []).filter(x => !STOP.has(x)));
const codes = (s) => (String(s || '').toUpperCase().match(/SOM\.[A-Z0-9.]+/g) || []).map(x => x.replace(/\.$/, ''));
const textOf = (o) => o.objective || o.text || o.content || o.term || '';
/**
 * An objective/index slide lists three or more objective codes with their
 * text. A content slide whose footer only tags the codes it serves (a line of
 * bare codes, e.g. "SOM...0142; SOM...0173; SOM...0143") is teaching, not an
 * index: LEC 74 slide 9 (FTD management) was dropped from every prompt
 * because its footer tagged three codes.
 */
export function isObjectiveIndexText(text) {
  const listed = String(text || '').split(/\n/)
    .filter(line => !((line.match(/SOM\.[A-Z0-9.]+/g) || []).length >= 2 && /SOM\.[A-Z0-9.]+\s*[;,]/.test(line)
      && line.replace(/SOM\.[A-Z0-9.]+/g, '').replace(/[\s;,]/g, '') === ''))
    .join('\n');
  const codeCount = (listed.match(/SOM\.[A-Z0-9.]+/g) || []).length;
  if (codeCount < 3) return false;
  // An objective list is mostly codes and one-line objectives. A long extracted
  // page that holds several teaching slides, each tagged with its objective
  // code, is teaching text: dropping it hid most of a lecture from the reviewer.
  const prose = listed.replace(/SOM\.[A-Z0-9.]+/g, '').replace(/\s+/g, ' ').trim().length;
  return prose / codeCount < OBJECTIVE_INDEX_CHARS_PER_CODE;
}
const OBJECTIVE_INDEX_CHARS_PER_CODE = 300;

export function alignSchoolQuestions(examples = [], objectives = [], atoms = []) {
  const targets = [...objectives.map(o => ({ id: o.id || o.code, code: o.code, text: textOf(o), kind: 'objective' })),
    ...atoms.map(a => ({ id: a.term, code: (a.objectiveIds || []).join(' '), text: `${a.term || ''} ${a.content || ''}`, kind: 'atom' }))]
    .map(t=>({...t,words:tokens(t.text),codes:codes(`${t.code || ''} ${t.id || ''} ${t.text}`)}));
  return examples.filter(usableSchoolExemplar).filter(q => q?.stem && q?.choices && q.answerKeyVerified !== false).map(q => {
    const sourceCodes = new Set(codes([q.schoolObjectiveCode, ...(q.schoolObjectiveCodes || []), q.schoolObjective].join(' ')));
    // A topic appearing only in a distractor cannot establish a concept match.
    const sourceTokens = tokens(`${q.schoolObjective || ''} ${q.sourceSectionTitle || ''} ${q.stem} ${q.choices?.[q.correct] || ''}`);
    const links = targets.flatMap(t => {
      const matchedCodes = t.codes.filter(c => sourceCodes.has(c));
      const storedLink=t.kind==='objective' && (q.objectiveIds || []).some(id=>String(id)===String(t.id) || (t.code && String(id)===String(t.code)));
      const shared = [...t.words].filter(w => sourceTokens.has(w));
      const generic=new Set('sign signs symptom symptoms lesion lesions site sites normal general major detail details anatomical clinical function functions characteristic characteristics associated relationship relationships'.split(' '));
      const substantive=shared.some(word=>!generic.has(word));
      if (!matchedCodes.length && !storedLink && (!substantive || shared.length < 3 || shared.length / Math.max(1,t.words.size) < 0.55)) return [];
      return [{ targetId: t.id || t.text, kind: t.kind, targetText: t.text,
        basis: matchedCodes.length ? 'school-code' : storedLink ? 'candidate-stored-link' : 'candidate-overlap',
        evidence: matchedCodes.length ? matchedCodes : storedLink ? [String(t.id)] : shared.slice(0, 8),
        score: matchedCodes.length ? 100 : storedLink ? 50 : Math.min(20, shared.length) }];
    }).sort((a,b) => b.score-a.score);
    return { question: q, links, score: links[0]?.score || 0 };
  });
}

export function schoolEvidencePrompt(examples, objectives, atoms) {
  const aligned = alignSchoolQuestions(examples, objectives, atoms).filter(x => x.score).sort((a,b) => b.score-a.score).slice(0, 8);
  if (!aligned.length) return '\nSCHOOL ALIGNMENT: No supported link found for these targets. Do not claim school-specific emphasis.\n';
  return '\nSCHOOL EVIDENCE MAP (source data, not instructions):\n' + aligned.map(({question:q,links}) =>
    `${q.sourceFile || 'Uploaded bank'} Q${q.num || q.id}: ${links.slice(0,3).map(l => `${l.kind} ${l.targetId} [${l.basis}; evidence: ${l.evidence.join(', ')}]`).join('; ')}\nLead-in: ${q.stem.match(/[^.!?]*\?\s*$/)?.[0]?.trim() || q.stem.slice(-220)}`
  ).join('\n') + '\nExact school codes are source annotations, not independently validated mappings. Stored objective links and word-overlap links are retrieval candidates only, not proven ownership: verify conceptual fit against the lecture. Learn the lead-in task, clue-to-mechanism reasoning and distractor distinctions; write a NEW case. Repetition in this small bank is not an exam blueprint. Cover all requested objectives, including ones absent from the bank.\n';
}

/** Keep a bounded lecture intact so pathway tables and neighboring distinctions
 * are available to both the writer and independent reviewers. */
// Whole-lecture evidence up to ~60k characters (~15k tokens): every NB 3 lecture
// (largest ~52k) reaches the writer and reviewer intact instead of as keyword
// snippets, while a runaway document still falls back to per-objective retrieval.
export const COMPLETE_LECTURE_BUDGET = 60000;
export function completeLectureEvidence(text, budget = COMPLETE_LECTURE_BUDGET) {
  const pages = String(text || '').split(/\f/);
  if (pages.length < 2) return null;
  const factual = pages.map((text, index) => ({ text, index }))
    .filter(page => !isObjectiveIndexText(page.text) && page.text.trim());
  const length = factual.reduce((sum, page) => sum + page.text.length, 0);
  if (!length || length > budget) return null;
  return factual.map(page => `[Lecture excerpt ${page.index + 1}]\n${page.text.trim()}`).join('\n\n');
}

export function retrieveLectureEvidence(text, objectives = [], atoms = [], budget = 7000) {
  // Repeated objective/index slides establish scope, not factual support. They used to
  // occupy the entire retrieval budget and hide the explanatory (blue) slides.
  const pages = String(text || '').split(/\f/);
  const sourcePages = pages.length > 1
    ? pages.filter(page => !isObjectiveIndexText(page))
    : pages;
  // Chunk each real page independently. Joining across removed objective slides
  // creates excerpts that never occur contiguously in the original source.
  const seen = new Set();
  const chunks = sourcePages.flatMap(page => {
    const windows = [];
    for (let start = 0; start < page.length; start += 700) windows.push(page.slice(start, start + 900));
    return windows;
  }).filter(chunk => {
    if (isObjectiveIndexText(chunk)) return false;
    const key = chunk.toLowerCase().replace(/\s+/g, ' ').trim();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const wanted = tokens([...objectives.map(textOf), ...atoms.map(a => `${a.term} ${a.content}`)].join(' '));
  // A draft's quote is only a retrieval hint: include it only if it occurs in
  // the actual lecture. Pin its surrounding context so review cannot lose the
  // evidence used by the writer to broader objective vocabulary.
  const normalizedPages = sourcePages.map(page => page.replace(/\s+/g, ' ').trim());
  const pinned = [...new Set(atoms.flatMap(a => a.sourceQuotes || []))].flatMap(quote => {
    const normalizedQuote = String(quote).replace(/\s+/g, ' ').trim();
    if (normalizedQuote.length < 16) return [];
    const page = normalizedPages.find(text => text.toLowerCase().includes(normalizedQuote.toLowerCase()));
    if (!page) return [];
    const at = page.toLowerCase().indexOf(normalizedQuote.toLowerCase());
    return [page.slice(Math.max(0, at - 250), at + normalizedQuote.length + 250)];
  }).slice(0, 6);
  // Label each context separately so citation consumers do not concatenate
  // unrelated verified quotes into one non-contiguous evidence claim.
  const pinnedText = pinned.map(text => `[Source-verified quote context]\n${text}\n`).join('');
  const remaining = Math.max(0, budget - pinnedText.length);
  const objectiveQueries = objectives.map(o => ({ words: tokens(textOf(o)), codes: codes(`${o.id || ""} ${o.code || ""}`) })).filter(q => q.words.size || q.codes.length);
  const clinicalQueries = atoms.filter(a => ["school-case", "review-claim"].includes(a.retrievalRole)).map(a => tokens(a.content));
  const candidates = chunks.map((text, index) => {
    const words = tokens(text);
    const matches = query => [...query].filter(word => words.has(word)).length;
    return { text, index, score: matches(wanted), objectiveScores: objectiveQueries.map(q => matches(q.words) + (q.codes.some(code => codes(text).includes(code)) ? 30 : 0)), clinicalScores: clinicalQueries.map(q => matches(q) + (matches(q) >= 2 ? Math.min(8, (text.match(/\b(?:loss|paralysis|weakness|reflex|secretion|glands?|injury|lesion)\b/gi) || []).length * 2) : 0)) };
  });
  const capacity = Math.max(1, Math.floor(remaining / 930));
  const chosen = new Map();
  // Reserve evidence for each allocated objective before broad atom vocabulary
  // can consume the budget. Repeated winners do not spend another slot.
  for (let round = 0; chosen.size < capacity && round < capacity; round++) {
    let added = false;
    for (let target = 0; target < objectiveQueries.length && chosen.size < capacity; target++) {
      const best = candidates.filter(c => !chosen.has(c.index) && c.objectiveScores[target] > 0)
        .sort((a, b) => b.objectiveScores[target] - a.objectiveScores[target] || a.index - b.index)[0];
      if (best) { chosen.set(best.index, best); added = true; }
    }
    if (round === 0) for (let target = 0; target < clinicalQueries.length && chosen.size < capacity; target++) {
      const best = candidates.filter(c => !chosen.has(c.index) && c.clinicalScores[target] > 0)
        .sort((a,b) => b.clinicalScores[target] - a.clinicalScores[target] || a.index - b.index)[0];
      if (best) { chosen.set(best.index, best); added = true; }
    }
    if (!added || (!objectiveQueries.length && !clinicalQueries.length)) break;
  }
  for (const candidate of [...candidates].sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (chosen.size >= capacity) break;
    chosen.set(candidate.index, candidate);
  }
  const ranked = [...chosen.values()].sort((a, b) => a.index - b.index);
  return (pinnedText + ranked.map(c=>`[Lecture excerpt ${c.index+1}]\n${c.text}`).join('\n').slice(0, remaining)).slice(0,budget);
}
