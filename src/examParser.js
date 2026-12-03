import { questionReferencesVisual } from "./engine/questionVisual.js";
import { parseAnswerExplanations } from "./ingest/answerExplanations.js";
import { markBoldChoiceItems, parsePairedSourceDocuments } from "./shell/logic/pairedSourceParser.js";
import { callAI, callAIWithImage, callAIWithImages } from "./aiClient.js";
import { bridgePdf2md } from "./llmBridge.js";
import { extractWithSmartFallback } from "./ingest/pdfText.js";
import { imageForText, isUsableImage } from "./lectureImages.js";
import { cleanLectureTitle } from "./lectureTitle.js";

function detectLectureNumber(text) {
  const m =
    (text || "").match(/lecture\s*(\d+)/i) ||
    (text || "").match(/\blec[\s_-]*(\d+)/i) ||
    (text || "").match(/\bL(\d{1,3})\b/);
  return m ? parseInt(m[1], 10) : null;
}

export async function loadPDFJS() {
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    return;
  }
  await new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
    s.onload = () => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      res();
    };
    s.onerror = () => rej(new Error("PDF.js failed"));
    document.head.appendChild(s);
  });
}

/** Drop a running header line (e.g. "BPM1 | MSK | IMCQ1") repeated atop most slides. */
export function stripRepeatedSlideHeaders(pages = []) {
  const firstLines = (pages || []).map((page) => String(page?.text || "").split("\n")[0].trim());
  const counts = new Map();
  for (const line of firstLines) if (line && line.length <= 60) counts.set(line, (counts.get(line) || 0) + 1);
  const headers = new Set([...counts].filter(([, count]) => count >= 4 && count >= (pages || []).length * 0.5).map(([line]) => line));
  if (!headers.size) return pages;
  return pages.map((page, index) => headers.has(firstLines[index])
    ? { ...page, text: String(page.text || "").split("\n").slice(1).join("\n").trim() }
    : page);
}
const slideSignature = (text) => String(text || "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 140);
const slideHasChoices = (text) => (String(text || "").match(/(?:^|\n)\s*[A-J][.)]\s+\S/g) || []).length >= 2;

export function detectFormat(pages, fullText) {
  if (/\bMy Score\b/i.test(fullText || "") && /\bAverage Score\b/i.test(fullText || "")) {
    return "report";
  }
  // ExamSoft answer exports use `Question #: 12` and mark the keyed option
  // with a check. They are continuous documents, not grid slides.
  if ((String(fullText || "").match(/(?:^|\n)\s*Question\s*#\s*:\s*\d+/gi) || []).length >= 3) {
    return "standard";
  }
  // School PowerPoint keys commonly repeat each numbered question on the next
  // slide, adding a highlighted answer and an objective code. Treat those as a
  // paired answer-key deck before the generic "grid" heuristic sees the many
  // A-F labels and misclassifies every slide as several questions.
  const numericPageLabels = (pages || []).map((p) =>
    String(p?.text || "").match(/^\s*(\d+)[.)]\s+/)?.[1] || null
  );
  const pairedNumericSlides = numericPageLabels.filter(
    (n, i) => n && numericPageLabels[i + 1] === n
  ).length;
  if (pairedNumericSlides >= 3) return "pairedkey";
  // Same deck shape behind a running header, or with unnumbered items: the
  // keyed slide repeats the question slide's opening text.
  const headerless = stripRepeatedSlideHeaders(pages || []);
  const repeatedSlides = headerless.filter((page, i) => {
    const signature = slideSignature(page?.text);
    return signature.length >= 60 && slideHasChoices(page?.text) && signature === slideSignature(headerless[i + 1]?.text);
  }).length;
  if (repeatedSlides >= 3) return "pairedkey";
  // Slide deck with numbered QUESTION labels spanning pages
  const slideLabels = fullText.match(/QUESTION\s+\d+/gi) || [];
  const uniqueNums = new Set(slideLabels.map((s) => s.match(/\d+/)[0]));
  const labelsPerPage = pages.map((p) => (p.text.match(/\bQUESTION\s+\d+/gi) || []).length);
  // A continuous ExamSoft export has multiple "Question N" blocks on a page. Treating it as
  // one-question-per-slide merges those blocks and disconnects them from the answer key.
  if (uniqueNums.size >= 3 && labelsPerPage.some((count) => count > 1)) return "standard";
  if (uniqueNums.size > 3) return "slidedeck";

  // Grid format: single page has 3+ question blocks with A. B. C. D. choices
  const gridPages = pages.filter((p) => {
    const choiceMatches = (p.text.match(/\b[A-F]\./g) || []).length;
    return choiceMatches >= 8; // at least 2 questions worth of choices per page
  });
  if (gridPages.length > 0) return "grid";

  // Standard numbered list
  const numbered = fullText.match(/^\s*\d+[.)]\s+\S/mg) || [];
  if (numbered.length > 3) return "standard";

  return "standard";
}

function parseSlideQuestionText(text) {
  const source = String(text || "").replace(/\r/g, "").trim();
  const first = source.match(/^\s*(\d+)[.)]\s+([\s\S]*)$/);
  const num = first ? Number(first[1]) : null;
  const lines = (first ? first[2] : source).split("\n");
  const stemLines = [];
  const choices = {};
  let letter = null;
  let inObjective = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // A school objective (and its wrapped continuation lines) follows the
    // choices on key slides; it is never part of the last answer choice.
    if (/^SOM\.[A-Z0-9.]+\s+/i.test(line)) { inObjective = true; letter = null; continue; }
    // Figure credits and the figure's own scattered labels are not choice text.
    if (letter && /^(?:Images? (?:from|courtesy)|Case courtesy|Image source)\b/i.test(line)) { inObjective = true; letter = null; continue; }
    if (letter && /^(?:[A-J0-9]\s+){2,}[A-J0-9]$/.test(line)) continue;
    const choice = line.match(/^([A-Z])[.)]\s*(.*)$/);
    if (inObjective) {
      // Wrapped objective text is skipped until the next choice in sequence.
      const lastLetter = Object.keys(choices).pop();
      const expected = lastLetter ? String.fromCharCode(lastLetter.charCodeAt(0) + 1) : "A";
      if (!choice || choice[1].toUpperCase() !== expected) continue;
      inObjective = false;
    }
    if (choice) {
      letter = choice[1].toUpperCase();
      // An objective printed beside a choice on the keyed slide ends the choices.
      const inlineObjective = choice[2].search(/\s+(?:SOM\.[A-Z]{2}\.|Images? (?:from|courtesy)\b|Case courtesy\b|Image source\b)/i);
      choices[letter] = (inlineObjective >= 0 ? choice[2].slice(0, inlineObjective) : choice[2]).trim();
      if (inlineObjective >= 0) { inObjective = true; letter = null; }
    } else if (letter) {
      choices[letter] = `${choices[letter]} ${line}`.trim();
    } else {
      stemLines.push(line);
    }
  }
  const stem = stemLines.join(" ").replace(/\s+/g, " ").trim();
  return stem && Object.keys(choices).length >= 2 ? { num, stem, choices } : null;
}

/**
 * Parse paired school answer-key slides such as the ER IMCQ keys. Slide one
 * presents the item; slide two repeats it with a visual answer highlight and
 * a SOM objective. Text alone cannot reliably identify the highlight, so the
 * parser deliberately returns the deduplicated structure and lets the visual
 * AI pass determine `correct` from both rendered pages.
 */
export function groupPairedKeySlides(rawPages) {
  const pages = stripRepeatedSlideHeaders(rawPages || []);
  const groups = [];
  for (let i = 0; i < (pages || []).length; i++) {
    const parsed = parseSlideQuestionText(pages[i]?.text);
    if (!parsed || Object.keys(parsed.choices).length < 2) continue;
    const next = parseSlideQuestionText(pages[i + 1]?.text);
    const sameItem = parsed.num != null
      ? next?.num === parsed.num
      : !!next && next.num == null && slideSignature(next.stem) === slideSignature(parsed.stem);
    const answerPage = sameItem ? pages[i + 1] : null;
    const objectiveMatch = String(answerPage?.text || pages[i]?.text || "").match(
      /\b(SOM\.[A-Z0-9.]+)\s+([^\n]+)/i
    );
    groups.push({
      ...parsed,
      questionPage: pages[i],
      answerPage,
      schoolObjectiveCode: objectiveMatch?.[1] || null,
      schoolObjective: objectiveMatch?.[2]?.trim() || null,
    });
    if (answerPage) i++;
  }
  // Some IMCQ exports omit numeric labels entirely and place the objective code
  // only on the final duplicate slide. Recover those by unique stem text and
  // assign stable sequential numbers; the companion breakdown supplies keys.
  // In a numbered key deck, an unnumbered slide (title, recap) is not an item.
  if (groups.filter((group) => group.num != null).length >= 3) {
    for (let index = groups.length - 1; index >= 0; index--) if (groups[index].num == null && !groups[index].answerPage) groups.splice(index, 1);
  }
  // Unnumbered items (whole D&M decks, or a few CPR slides) take their position
  // so every item keeps a unique number.
  if (groups.some((group) => group.num == null) && groups.filter((group) => group.answerPage).length >= 3) {
    const used = new Set(groups.map((group) => group.num).filter((num) => num != null));
    let next = 1;
    groups.forEach((group, index) => {
      if (group.num != null) return;
      let candidate = index + 1;
      if (used.has(candidate)) { while (used.has(next)) next++; candidate = next; }
      group.num = candidate; used.add(candidate);
    });
  }
  // NB keys run 14–15 items, so "fewer than 16" alone does not mean pairing
  // failed. Only fall back when most items lack their keyed slide.
  const pairedShare = groups.length ? groups.filter((group) => group.answerPage).length / groups.length : 0;
  if (groups.length < 16 && pairedShare < 0.8) {
    const recovered = [];
    const seen = new Set();
    for (let pageIndex = 0; pageIndex < (pages || []).length; pageIndex++) {
      const page = pages[pageIndex];
      // PDF.js can split an unnumbered stem and its choices across adjacent
      // slides/text blocks. Try a small forward window before giving up.
      let parsed = parseSlideQuestionText(page?.text);
      let parsedPage = page;
      if (!parsed) {
        for (let width = 1; width <= 2 && !parsed; width++) {
          const joined = pages.slice(pageIndex, pageIndex + width + 1).map((candidate) => candidate?.text || "").join("\n");
          parsed = parseSlideQuestionText(joined);
          if (parsed) parsedPage = { ...page, text: joined, imgCount: Math.max(...pages.slice(pageIndex, pageIndex + width + 1).map((candidate) => candidate?.imgCount || 0)) };
        }
      }
      if (!parsed || parsed.stem.length < 40 || Object.keys(parsed.choices).length < 2) continue;
      const signature = parsed.stem.toLowerCase().replace(/\s+/g, " ").slice(0, 180);
      if (seen.has(signature)) continue;
      seen.add(signature);
      const objectiveMatch = String(parsedPage?.text || "").match(/\b(SOM\.[A-Z0-9.]+)\s+([^\n]+)/i);
      recovered.push({ ...parsed, num: recovered.length + 1, questionPage: parsedPage, answerPage: parsedPage, schoolObjectiveCode: objectiveMatch?.[1] || null, schoolObjective: objectiveMatch?.[2]?.trim() || null });
    }
    if (recovered.length > groups.length) return recovered;
  }
  return groups;
}

async function parsePairedKeyFormat(pages, onProgress, examTitle = "", knownKeys = null) {
  const groups = groupPairedKeySlides(pages);
  onProgress?.(`🔑 Found ${groups.length} paired school-key questions…`);
  const questions = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const renderB64 = async (pdfPage) => {
      const vp = pdfPage.getViewport({ scale: 1.8 });
      const canvas = document.createElement("canvas");
      canvas.width = vp.width;
      canvas.height = vp.height;
      await pdfPage.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
      return canvas.toDataURL("image/png").split(",")[1];
    };
    // A paired answer-explanation handout already states this key in text.
    const known = knownKeys?.get?.(group.num);
    if (known?.correct && group.choices[known.correct]) {
      questions.push({
        id: `q${group.num}`, num: group.num, type: "clinicalVignette", imageQuestion: group.questionPage?.imgCount > 0,
        subject: "Uploaded", topic: examTitle || "School review", stem: group.stem, choices: group.choices,
        correct: known.correct, explanation: null, difficulty: "hard", hasImage: group.questionPage?.imgCount > 0,
        schoolObjectiveCode: group.schoolObjectiveCode, schoolObjective: group.schoolObjective,
      });
      onProgress?.(`🔑 Key ${i + 1} of ${groups.length} from the explanation handout`);
      continue;
    }
    const images = [];
    if (group.answerPage?.pdfPage) images.push({ base64: await renderB64(group.answerPage.pdfPage), mimeType: "image/png" });
    if (group.questionPage?.pdfPage) images.push({ base64: await renderB64(group.questionPage.pdfPage), mimeType: "image/png" });
    const prompt =
      "Extract this one medical-school multiple-choice question. The first image is the keyed answer slide; the second is the unmarked question when supplied. Identify the visibly highlighted/checked correct option. Return ONLY JSON: " +
      '{"correct":"A","explanation":"brief reason or null","topic":"specific topic","type":"clinicalVignette|mechanismBased|laboratory|anatomy"}. ' +
      "Do not infer a different key from medical knowledge when the slide visibly marks one.";
    let visual = {};
    // One retry: a transient bridge/provider failure must not leave the key blank.
    for (let attempt = 1; attempt <= 2 && !(visual.correct && group.choices[visual.correct]); attempt++) {
      try {
        const raw = (await callAIWithImages(null, prompt, images, 1200, 0.1)).trim().replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        visual = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
      } catch (e) {
        console.warn(`Paired key question ${group.num} visual parse attempt ${attempt} failed:`, e.message);
      }
    }
    questions.push({
      id: `q${group.num}`,
      num: group.num,
      type: visual.type || "clinicalVignette",
      imageQuestion: group.questionPage?.imgCount > 0,
      subject: "Uploaded",
      topic: visual.topic || examTitle || "School review",
      stem: group.stem,
      choices: group.choices,
      correct: visual.correct && group.choices[visual.correct] ? visual.correct : null,
      explanation: visual.explanation || null,
      difficulty: "hard",
      hasImage: group.questionPage?.imgCount > 0,
      schoolObjectiveCode: group.schoolObjectiveCode,
      schoolObjective: group.schoolObjective,
    });
    onProgress?.(`🔑 Reading school key ${i + 1} of ${groups.length}…`);
  }
  // With a handout, unread slides are filled from it during the merge.
  if (!knownKeys) assertPairedKeysRead(questions, examTitle);
  return questions;
}

/** A key deck saved with unread answers silently drops out of practice; refuse it instead. */
export function assertPairedKeysRead(questions = [], title = "this key") {
  const missing = questions.filter((question) => !question.correct).map((question) => question.num);
  if (!missing.length) return;
  throw new Error(`Could not read the marked answer on the key slide for question${missing.length === 1 ? "" : "s"} ${missing.join(", ")} of ${title}. Nothing from this file was saved. Answer marks are read by the AI image reader — check that the local AI bridge is running, then upload the file again.`);
}

/** Mad Cow DES decks repeat: question/choices, keyed duplicate, explanation. */
export function parseMadcowPages(pages, examTitle = "") {
  // Mad Cow decks are assembled from multiple DES sessions and do not use one
  // answer-key convention. Older sessions say `The correct answer is B`, while
  // newer biochemistry sessions use `Answer: B` (and a few omit "is"). Keep
  // this scoped to the beginning of a line so question prose mentioning an
  // answer choice cannot be mistaken for the key.
  const matchMadcowAnswer = (text) => String(text || "").match(
    /^\s*(?:(?:the\s+)?correct\s+answer\s*(?:is\s*)?|answer\s*[:-]\s*)([A-Z])\b(?:[.:)-]?\s*)([\s\S]*)/im,
  );
  const questions = [];
  const seen = new Set();
  for (let i = 0; i < (pages || []).length; i++) {
    const page = pages[i];
    const parsed = parseSlideQuestionText(page?.text);
    if (!parsed || parsed.stem.length < 80 || Object.keys(parsed.choices).length < 3) continue;
    const signature = parsed.stem.toLowerCase().replace(/\s+/g, " ").slice(0, 220);
    if (seen.has(signature)) continue;
    const window = pages.slice(i, i + 4);
    const answerPage = window.find((candidate) => matchMadcowAnswer(candidate?.text));
    const answerMatch = matchMadcowAnswer(answerPage?.text);
    if (!answerMatch) continue;
    const correct = answerMatch[1].toUpperCase();
    if (!parsed.choices[correct]) continue;
    seen.add(signature);
    const explanation = answerMatch[2].replace(/\s+/g, " ").trim().slice(0, 4000);
    questions.push({
      id: `q${questions.length + 1}`,
      num: questions.length + 1,
      type: "clinicalVignette",
      imageQuestion: !!page.imgCount,
      subject: "Uploaded",
      topic: examTitle || "Mad Cow review",
      stem: parsed.stem,
      choices: parsed.choices,
      correct,
      explanation: explanation || null,
      difficulty: "medium",
      hasImage: !!page.imgCount || /\b(?:image|ultrasound|x-ray|radiograph|shown|arrow|figure)\b/i.test(parsed.stem),
      sourcePage: page.num,
    });
  }
  return questions;
}

/**
 * Parse a continuous ExamSoft-style bank without an AI round trip.
 *
 * Expected shape: repeated `Question N` blocks followed by an `Answer Key` whose entries begin
 * `QN: A - explanation`. The parser intentionally requires several blocks before claiming the
 * document so unrelated prose containing one "Question 1" falls through to the AI parser.
 */
// Lecture compilations restart local numbering and repeat keyed copies later.
// Isolate both boundaries before invoking the ordinary single-question parser.
export function parseLectureCompilationText(fullText, examTitle = "") {
  const source = String(fullText || "").replace(/\r/g, "").replace(/\[PAGE_BREAK:\d+\]/g, "\f")
    .replace(/[ \t]+/g, ' ')
    .replace(/\bAnswer[ \t]*(?:Key[ \t]*)?:[ \t]*([A-Z])[ \t]*[.)]/g, 'Answer: $1.');
  const split = source.search(/Questions with Answers(?: and Explanations)?/i);
  if (split < 0) return null;
  const sections = (text) => {
    const headings = [...text.matchAll(/(?:^|[\n\f])[ \t]*(NB[ \t]+\d{1,3}(?:[ \t]*(?:,[ \t]*(?:and[ \t]+)?|&[ \t]*|and[ \t]+)(?:NB[ \t]*)?\d{1,3})*)[ \t]*[–—-][ \t]*([^\n\f]+)/g)];
    return headings.map((heading, index) => ({
      code: [...heading[1].matchAll(/\d+/g)].map(m => `NB ${m[0].padStart(2, '0')}`).join(' / '),
      lectureNumbers: [...heading[1].matchAll(/\d+/g)].map(m => Number(m[0])), title: heading[2].trim(),
      offset: heading.index + heading[0].length,
      body: text.slice(heading.index + heading[0].length, headings[index + 1]?.index ?? text.length),
    }));
  };
  const originals = sections(source.slice(0, split));
  const keyed = sections(source.slice(split));
  if (originals.length < 2) return null;
  const blocks = (body) => {
    const headings = [...body.matchAll(/(?:^|[\n\f])[ \t]*(\d{1,3})[.)][ \t]*(?=[A-Z])/g)];
    return headings.map((heading, index) => ({ num: Number(heading[1]), start: heading.index + heading[0].length,
      body: body.slice(heading.index + heading[0].length, headings[index + 1]?.index ?? body.length) }));
  };
  const result = [];
  for (const section of originals) {
    const answerSections = keyed.filter((candidate) => candidate.code === section.code);
    const answers = answerSections.flatMap((candidate) => blocks(candidate.body));
    const originalsForSection = blocks(section.body);
    if (answers.length !== originalsForSection.length || new Set(originalsForSection.map((item) => item.num)).size !== originalsForSection.length) {
      throw new Error(`Source/key question count mismatch: ${section.code}`);
    }
    for (const block of originalsForSection) {
      const matches = answers.filter((answer) => answer.num === block.num);
      const keys = matches.map((answer) => answer.body.match(/\bAnswer(?: Key)?:[ \t]*([A-Z])(?:\.|(?=[ \t]*(?:[\n\f]|$)))/i)?.[1]?.toUpperCase()).filter(Boolean);
      let correct = keys.length === 1 ? keys[0] : null;
      if (!correct && matches.length === 1) {
        const answerText = matches[0].body.match(/\bAnswer Key:[ \t]*([^\n\f]+)/i)?.[1]?.normalize('NFKC').trim();
        if (answerText) {
          const options = [...block.body.matchAll(/(?:^|[\n\f])[ \t]*([A-Z])[.)][ \t]*([^\n\f]+)/g)]
            .filter(m => m[2].normalize('NFKC').trim() === answerText);
          if (options.length === 1) correct = options[0][1];
        }
      }
      let question = parseNumberedQuestionBankText(`1. ${block.body}\n${correct ? `Answer Key: 1 ${correct}` : ""}`, examTitle,
        { singleSet: true, allowSingle: true, skipLectureSections: true })[0];
      // Some sources put the complete answer grid (including its letters) in a
      // bitmap. Keep that original item for figure review instead of rejecting
      // the entire compilation or guessing a five-choice grid from its key.
      if (!question && correct && !/(?:^|[\n\f])[ \t]*[A-Z][.)][ \t]+\S/.test(block.body)) {
        question = { stem: block.body.replace(/\s+/g, ' ').trim(), choices: {}, hasImage: true,
          sourceVisualChoicesUnverified: true, sourceKeyCandidate: correct,
          sourceKeyReviewStatus: 'visual-choice-labels-missing' };
        correct = null;
      }
      if (!question) throw new Error(`Incomplete source question: ${section.code} Q${block.num}`);
      // Page-layout artifacts (wrapped hyphens and isolated figure labels) are not stem changes.
      const comparisonStem = body => body.normalize("NFKC").split(/\bAnswer(?: Key)?:/i)[0]
        .replace(/(?:^|[\n\f])[ \t]*[A-Z]\.[ \t]*(?=[\n\f]|$)/g, '\n')
        .split(/(?:^|[\n\f])[ \t]*[A-Z][.)][ \t]+/)[0]
        .replace(/-[ \t]*[\n\f]+[ \t]*/g, '-')
        .replace(/\s+/g, ' ').trim();
      const originalStem = comparisonStem(block.body);
      const answerStem = comparisonStem(matches[0]?.body || '');
      const stemMismatch = !!correct && originalStem !== answerStem;
      const sourceKeyCandidate = correct || question.sourceKeyCandidate;
      const reportedKeyText = matches[0]?.body.match(/\bAnswer(?: Key)?:[ \t]*[A-Z][.)][ \t]*([^\n\f]+)/i)?.[1]?.normalize('NFKC').trim();
      const normalizeOption = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
      const textKeyMatches = reportedKeyText ? Object.entries(question.choices).filter(([,value]) => normalizeOption(value) === normalizeOption(reportedKeyText)) : [];
      const keyTextConflict = !!correct && textKeyMatches.length === 1 && textKeyMatches[0][0] !== correct;
      if (stemMismatch || keyTextConflict) correct = null;
      const page = source.slice(0, section.offset + block.start).split("\f").length;
      result.push({ ...question, id: `${section.code.replace(/[^a-z0-9]/gi, "").toLowerCase()}-q${block.num}`,
        num: result.length + 1, sourceQuestionNumber: block.num, sourceSection: section.code,
        sourceSectionTitle: section.title, sourceLectureNumbers: section.lectureNumbers, sourcePage: page,
        sourceEndPage: page + block.body.trimEnd().split("\f").length - 1, correct,
        ...(keyTextConflict ? {sourceKeyCandidate,sourceKeyReviewStatus:"key-text-conflict",sourceKeyTextCandidate:textKeyMatches[0][0],sourceReportedKeyText:reportedKeyText,sourceKeyCritique:"The source answer letter conflicts with its written answer text. Held from scoring pending verification."} : {}),
        ...(stemMismatch ? {sourceKeyCandidate,sourceKeyReviewStatus:"stem-mismatch",sourceKeyCritique:"Question-only and keyed stems differ; verify the source key before scoring."} : {}),
        explanation: !stemMismatch && matches[0]?.body.match(/\bAnswer(?: Key)?:[^\n]*\n([\s\S]*)/i)?.[1]?.replace(/\s+/g, " ").trim() || null });
    }
  }
  return result;
}

/** Titled behavioral-science chapters repeat local numbers in keyed copies.
 * Reuse the strict compilation reconciler, never a document-wide positional key. */
export function parseTitledQuestionSections(fullText, examTitle = "") {
  const source=String(fullText || '').replace(/\r/g,'').replace(/\[PAGE_BREAK:(\d+)\]/g,'\f');
  const headings=[...source.matchAll(/(?:^|[\n\f])[ \t]*([^\n\f]+?)[ \t]+\((Questions|Answers)\)[ \t]*(?=[\n\f]|$)/gi)];
  const sections=headings.map((h,i)=>({title:h[1].trim(),kind:h[2].toLowerCase(),offset:h.index+h[0].length,
    body:source.slice(h.index+h[0].length,headings[i+1]?.index??source.length)}));
  const originals=sections.filter(s=>s.kind==='questions');
  if(originals.length<2)return null;
  const clean=body=>body.replace(/\bPage[ \t]+\d+[ \t]+of[ \t]+\d+\b/gi,'')
    .replace(/((?:^|[\n\f])[ \t]*\d+[.)][ \t]+)([\s\S]*?)(?=(?:[\n\f])[ \t]*A[.)][ \t]+)/g,
      (_,heading,stem)=>heading+stem.replace(/\s+/g,' ').trim()+'\n');
  const keyed=originals.map(s=>sections.filter(a=>a.kind==='answers'&&a.title===s.title));
  if(keyed.some(matches=>matches.length!==1))throw new Error('Missing or ambiguous titled source answer section.');
  const synthetic=originals.map((s,i)=>`NB ${i+1} – ${s.title}\n${clean(s.body)}`).join('\n')+
    '\nQuestions with Answers\n'+originals.map((s,i)=>`NB ${i+1} – ${s.title}\n${clean(keyed[i][0].body)}`).join('\n');
  return parseLectureCompilationText(synthetic,examTitle).map(q=>{
    const section=originals[q.sourceLectureNumbers[0]-1];
    const mark=[...section.body.matchAll(/(?:^|[\n\f])[ \t]*(\d+)[.)][ \t]+/g)].find(m=>Number(m[1])===q.sourceQuestionNumber);
    const page=source.slice(0,section.offset+(mark?.index||0)).split('\f').length;
    const {sourceLectureNumbers: _syntheticNumbers,...question}=q;
    return {...question,id:`section-${originals.indexOf(section)+1}-q${q.sourceQuestionNumber}`,sourceSection:section.title,sourceSectionTitle:section.title,sourcePage:page,sourceEndPage:page};
  });
}

export function parseNumberedQuestionBankText(fullText, examTitle = "", options = {}) {
  if (!options.skipLectureSections) {
    const titled = parseTitledQuestionSections(fullText, examTitle);
    if (titled) return titled;
    const compilation = parseLectureCompilationText(fullText, examTitle);
    if (compilation) return compilation;
  }
  const source = String(fullText || "").replace(/\r/g, "").replace(/\f/g, "\n")
    .replace(/(^|\n)[ \t]*Q(\d{1,3})[.)][ \t]+/gim, "$1$2. ")
    .replace(/^[ \t]*\d*[ \t]*Click here to enter text\.?[ \t]*$/gim, "");
  const appendDistinct = (primary, extra) => {
    const result = [...primary];
    const normalizeStem = (question) => String(question?.stem || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const indexes = new Map(primary.map((question, index) => [normalizeStem(question), index]));
    for (const question of extra) {
      const key = normalizeStem(question);
      if (!key) continue;
      if (indexes.has(key)) {
        const existingIndex = indexes.get(key);
        const existing = result[existingIndex];
        result[existingIndex] = {
          ...existing,
          explanation: existing.explanation || question.explanation || null,
          hasImage: !!(existing.hasImage || question.hasImage),
          sourcePage: existing.sourcePage || question.sourcePage,
        };
        continue;
      }
      indexes.set(key, result.length);
      result.push(question);
    }
    return result.map((question, index) => ({ ...question, id: `q${index + 1}`, num: index + 1 }));
  };
  // Compilation handouts often concatenate several independently numbered banks. Each bank
  // has its own Answer Key and may repeat every question again under Short Explanations. Parse
  // the clean question run immediately before every key in isolation, then merge those results
  // with the broader fallbacks below. This keeps a later explanation typo (or another section's
  // reused question number) from overriding the compact key printed for the original question.
  if (!options.singleSet && !options.skipIndependentKeys) {
    const keyHeadings = [...source.matchAll(/(?:^|\n)[ \t]*(?:Answers?(?:[ \t]+Key)?(?:[ \t]+AND[ \t]+EXPLANATIONS?)?|Answer[ \t]+key[ \t]+for[^\n]*?)[ \t]*[.:]?[ \t]*(?=\n|\d+\s*[A-Z]\b)/gi)];
    const recovered = [];
    for (let index = 0; index < keyHeadings.length; index++) {
      const heading = keyHeadings[index];
      const before = source.slice(0, heading.index);
      const starts = [...before.matchAll(/(?:^|\n)[ \t]*1[.)][ \t]+(?=\S)/g)];
      const start = starts.at(-1)?.index;
      if (start == null) continue;
      const nextHeading = keyHeadings[index + 1]?.index ?? source.length;
      const isolated = source.slice(start, nextHeading);
      const set = parseNumberedQuestionBankText(isolated, examTitle, { singleSet: true });
      recovered.push(...set.filter((question) => question.correct && question.choices?.[question.correct]));
    }
    if (recovered.length >= 3) {
      const baseline = parseNumberedQuestionBankText(source, examTitle, { ...options, skipIndependentKeys: true });
      return appendDistinct(recovered, baseline);
    }
  }
  const parseInterleavedPairs = () => {
    const headings = [...source.matchAll(/(?:^|\n)[ \t]*(\d{1,3})[.)]?[ \t]+(?=\S)/g)].map((match) => ({
      num: Number(match[1]), start: match.index || 0, bodyStart: (match.index || 0) + match[0].length,
    }));
    const keyed = [...source.matchAll(/(?:^|\n)[ \t]*(\d{1,3})[.)]?[ \t]+(?:The[ \t]+)?answer[ \t]+is[ \t]+([A-Z])\s*:/gim)];
    const resetIndex = keyed.findIndex((answer, index) => index > 0 && Number(answer[1]) <= Number(keyed[index - 1][1]));
    if (resetIndex < 0) return [];
    const priorAnswerStart = keyed[resetIndex - 1].index || 0;
    const firstAnswerStart = keyed[resetIndex].index || 0;
    const scopeStart = headings.filter((heading) => heading.num === Number(keyed[resetIndex][1])
      && heading.start > priorAnswerStart && heading.start < firstAnswerStart).at(-1)?.start;
    if (scopeStart == null) return [];
    const result = [];
    let previousAnswerEnd = scopeStart;
    for (const answer of keyed.slice(resetIndex)) {
      const num = Number(answer[1]);
      const candidate = headings.filter((heading) => heading.num === num && heading.start >= Math.max(previousAnswerEnd, scopeStart) && heading.start < (answer.index || 0)).at(-1);
      previousAnswerEnd = (answer.index || 0) + answer[0].length;
      if (!candidate) continue;
      const body = source.slice(candidate.bodyStart, answer.index);
      const choiceCount = (body.match(/(?:^|\n)[ \t]*(?:\([A-Z]\)|[A-Z][.)])[ \t]+/gim) || []).length;
      if (choiceCount < 2 || choiceCount > 8) continue;
      const parsed = parseNumberedQuestionBankText(`1. ${body}\nAnswer Key: 1 ${answer[2].toUpperCase()}`, examTitle, { singleSet: true, allowSingle: true })[0];
      if (parsed) result.push({ ...parsed, id: `q${result.length + 1}`, num: result.length + 1 });
    }
    return result;
  };
  const parseSparseKeyedSection = (segment) => {
    const answerStart = segment.search(/(?:^|\n)[ \t]*ANSWERS[ \t]*(?=\n)/i);
    if (answerStart < 0) return [];
    const questionPart = segment.slice(0, answerStart);
    const answerPart = segment.slice(answerStart);
    const headings = [...questionPart.matchAll(/(?:^|\n)[ \t]*(\d{1,3})[.)]?[ \t]+(?=\S)/g)].map((match) => ({
      num: Number(match[1]), start: match.index || 0, bodyStart: (match.index || 0) + match[0].length,
    }));
    const keys = [...answerPart.matchAll(/(?:^|\n)[ \t]*(\d{1,3})[.)]?[ \t]+(?:The[ \t]+)?answer[ \t]+is[ \t]+([A-Z])\s*:/gim)];
    const result = [];
    let previousKey = 0;
    for (const key of keys) {
      const num = Number(key[1]);
      if (num <= previousKey) break;
      previousKey = num;
      const index = headings.findIndex((heading) => heading.num === num);
      if (index < 0) continue;
      const heading = headings[index];
      const body = questionPart.slice(heading.bodyStart, headings[index + 1]?.start ?? questionPart.length);
      const parsed = parseNumberedQuestionBankText(`1. ${body}\nAnswer Key: 1 ${key[2].toUpperCase()}`, examTitle, { singleSet: true, allowSingle: true })[0];
      if (parsed) result.push(parsed);
    }
    return result;
  };
  if (!options.singleSet) {
    const appendix = source.match(/(?:Practice[ \t]+MCQ|Practice[ \t]+questions[ \t]+for[ \t]+PDH|Gluconeogenesis[ \t]*\(MCQ[ \t]+with[ \t]+explanations\))[^\n]*/i);
    if (appendix?.index > source.length * 0.2) {
      const primary = parseNumberedQuestionBankText(source.slice(0, appendix.index), examTitle);
      const extra = parseNumberedQuestionBankText(source.slice(appendix.index), examTitle);
      if (primary.length >= 3 && extra.length >= 3) return appendDistinct(primary, extra);
    }
  }
  // Textbook-style homework PDFs can concatenate complete chapter banks, each with its own
  // QUESTIONS/ANSWERS pair. Parse those pairs independently so the second chapter's reset to
  // question 1 does not make the sequential parser stop after the first chapter.
  if (!options.singleSet) {
    const questionSections = [...source.matchAll(/(?:^|\n)[ \t]*QUESTIONS[ \t]*(?=\n)/g)];
    const answerSections = [...source.matchAll(/(?:^|\n)[ \t]*ANSWERS[ \t]*(?=\n)/g)];
    if (questionSections.length > 1 && answerSections.length > 1) {
      const recovered = [];
      for (let index = 0; index < questionSections.length; index++) {
        const start = questionSections[index].index || 0;
        const end = questionSections[index + 1]?.index ?? source.length;
        const segment = source.slice(start, end);
        // Textbook excerpts often omit arbitrary question numbers. Build these chapters only
        // from explicit number-to-answer pairs; positional fallback can otherwise mis-key an
        // unkeyed question after the first numbering gap.
        recovered.push(...parseSparseKeyedSection(segment));
      }
      if (recovered.length >= 3) {
        return appendDistinct(recovered, parseInterleavedPairs());
      }
    }
  }
  const answerHeadingPattern = /(?:^|\n)[ \t]*(?:Answers?(?:[ \t]+Key)?(?:[ \t]+AND[ \t]+EXPLANATIONS?)?|Answer[ \t]+key[ \t]+for[^\n]*?)[ \t]*[.:]?[ \t]*(?=\n|\d+\s*[A-Z]\b)/gi;
  const answerHeadings = [...source.matchAll(answerHeadingPattern)];
  if (!options.singleSet && answerHeadings.length > 1) {
    const recovered = [];
    for (let index = 0; index < answerHeadings.length; index++) {
      const heading = answerHeadings[index];
      const before = source.slice(0, heading.index);
      const starts = [...before.matchAll(/(?:^|\n)[ \t]*1[.)][ \t]+(?=\S)/g)];
      const start = starts.at(-1)?.index;
      if (start == null) continue;
      const end = answerHeadings[index + 1]?.index ?? source.length;
      const set = parseNumberedQuestionBankText(source.slice(start, end), examTitle, { singleSet: true });
      for (const question of set) recovered.push({ ...question, id: `q${recovered.length + 1}`, num: recovered.length + 1 });
    }
    if (recovered.length >= 3) return recovered;
  }
  const answerHeading = source.search(/(?:^|\n)[ \t]*(?:Answers?(?:[ \t]+Key)?(?:[ \t]+AND[ \t]+EXPLANATIONS?)?|Answer[ \t]+key[ \t]+for[^\n]*?)[ \t]*[.:]?[ \t]*(?=\n|\d+\s*[A-Z]\b)/i);
  const questionText = answerHeading >= 0 ? source.slice(0, answerHeading) : source;
  const answerText = answerHeading >= 0 ? source.slice(answerHeading) : "";
  // The quiz runner currently scores one selected letter. Do not silently turn a
  // select-all or matching-table key into its first letter, which creates a false
  // "correct" answer. These items remain in the source PDF for manual study.
  const unsupportedAnswerNumbers = new Set([
    ...answerText.matchAll(/(?:^|\n)\s*(\d+)[.)]\s*[A-Z]\s*[,;/]\s*[A-Z]\b/gim),
    ...answerText.matchAll(/(?:^|\n)\s*(\d+)[.)]\s*Answer\s*:\s*[A-Z]\s*[–—-]\s*[IVX]+\s*;/gim),
  ].map((match) => Number(match[1])));
  const answers = new Map();
  const compactKey = answerText.match(/Answers?\s+Key\s*:\s*([^\n]+)/i)?.[1] || "";
  for (const match of compactKey.matchAll(/(?:^|[,;]\s*)\s*(\d+)\s*([A-Z])\b/gi)) {
    answers.set(Number(match[1]), { correct: match[2].toUpperCase(), explanation: "" });
  }
  const answerRe = /(?:^|\n)\s*Q(\d+)\s*:\s*([A-Z])\s*(?:[—–-])\s*([\s\S]*?)(?=(?:\n\s*Q\d+\s*:)|$)/gi;
  for (const match of answerText.matchAll(answerRe)) {
    answers.set(Number(match[1]), { correct: match[2].toUpperCase(), explanation: match[3].trim() });
  }
  const repeatedQuestionKeyRe = /(?:^|\n)\s*(\d+)[.)]\s+[^\n][\s\S]*?\n\s*Answer(?:\s+Key)?\s*:\s*(?:Option\s+)?([A-Z])\b[.:]?\s*([^\n]*)/gi;
  for (const match of answerText.matchAll(repeatedQuestionKeyRe)) {
    answers.set(Number(match[1]), { correct: match[2].toUpperCase(), explanation: match[3].trim() });
  }
  const commentedQuestionBlockRe = /(?:^|\n)\s*(\d+)[.)]\s+([\s\S]*?)(?=(?:\n\s*\d+[.)]\s+)|$)/g;
  for (const block of answerText.matchAll(commentedQuestionBlockRe)) {
    const keyed = block[2].match(/(?:^|\n)\s*Comment\s*:\s*Answer\s+([A-Z])\s+is\s+correct\b[,.]?\s*([^\n]*)/i);
    if (keyed) answers.set(Number(block[1]), { correct: keyed[1].toUpperCase(), explanation: keyed[2].trim() });
  }
  const proseAnswerRe = /(?:^|\n)\s*(\d+)[.)]?\s+(?:The\s+)?Answer(?:\s+Key)?\s*(?:is|:)?\s*(?:Option\s+)?([A-Z])\b[.:]?\s*([^\n]*)/gi;
  for (const match of source.matchAll(proseAnswerRe)) {
    if (!answers.has(Number(match[1]))) {
      answers.set(Number(match[1]), { correct: match[2].toUpperCase(), explanation: match[3].trim() });
    }
  }
  const listedAnswerRe = /(?:^|\n)\s*(\d+)[.)]\s*([A-Z])\s*(?=\n|$)/gim;
  for (const match of answerText.matchAll(listedAnswerRe)) {
    // A compact/listed key is the document's authoritative answer source. Do not let a
    // later repeated explanation block's prose regex override it or carry a neighboring
    // rationale into this question.
    answers.set(Number(match[1]), { correct: match[2].toUpperCase(), explanation: "" });
  }
  const standaloneAnswers = [...(answerText || source).matchAll(/(?:^|\n)\s*(?:Answer(?:\s+Key)?|Correct)\s*:\s*(?:Option\s+)?([A-Z])\b[.:]?\s*([^\n]*)/gim)]
    .map((match) => ({ correct: match[1].toUpperCase(), explanation: match[2].trim() }));
  const markedCorrectAnswers = [...source.matchAll(/(?:^|\n)\s*(?:\(([A-Z])\)|([A-Z])[.)])\s*([^\n]*(?:yes|correct)[^\n]*)/gim)]
    .filter((match) => !/\b(?:no|incorrect|not correct)\b/i.test(match[3]))
    .map((match) => ({ correct: (match[1] || match[2]).toUpperCase(), explanation: match[3].trim() }));

  const blocks = [];
  // Follow the first sequential 1, 2, 3... run. This prevents lab values,
  // numbered rationale lists and page footers from becoming fake questions.
  // Horizontal spacing only after the number: allowing `\s+` crossed page
  // breaks and misread isolated PDF page numbers as question headings.
  const headingRe = /(?:^|\n)[ \t]*(?:Question[ \t]*(?:#[ \t]*:)?[ \t]*(\d+)[.)]?\s+(?=\S)|(\d+)(?:[.)]\s+|[ \t]+)(?=\S))/gi;
  const candidates = [...questionText.matchAll(headingRe)].map((match) => ({
    num: Number(match[1] || match[2]),
    start: match.index || 0,
    bodyStart: (match.index || 0) + match[0].length,
  }));
  const selected = [];
  let cursor = -1;
  for (let expected = 1; expected <= 200; expected++) {
    const options = candidates.map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate, index }) => index > cursor && candidate.num === expected);
    if (!options.length) break;
    const chosen = options.find(({ candidate, index }) => {
      const next = candidates.find((item, nextIndex) => nextIndex > index && item.num === expected + 1);
      const body = questionText.slice(candidate.bodyStart, next?.start ?? questionText.length);
      return (body.match(/^\s*(?:\([A-Z]\)|[A-Z][.)])\s+/gim) || []).length >= 2;
    }) || options[0];
    selected.push(chosen.candidate);
    cursor = chosen.index;
  }
  for (let index = 0; index < selected.length; index++) {
    const match = selected[index];
    const before = questionText.slice(0, match.start);
    const pageMarkers = [...before.matchAll(/\[PAGE_BREAK(?::(\d+))?\]/g)];
    const sourcePage = pageMarkers.length
      ? Number(pageMarkers.at(-1)?.[1] || pageMarkers.length + 1)
      : 1;
    const end = selected[index + 1]?.start ?? questionText.length;
    blocks.push({ num: match.num, body: questionText.slice(match.bodyStart, end), sourcePage });
  }
  if (blocks.length < (options.allowSingle ? 1 : 3)) return [];

  const parsed = blocks.map(({ num, body, sourcePage }) => {
    const lines = body.split("\n");
    let stemLines = [];
    const choices = {};
    const tableChoices = /(?:^|\n)\s*Option\b[\s\S]{0,2000}(?:^|\n)\s*Answer\s+Key\s*:/im.test(body);
    let letter = null;
    let inlineCorrect = null;
    // A check mark on a choice is the source's own key; rationale prose such as
    // "Answer V - is seen in..." or "answers are..." must not override it.
    let checkedCorrect = null;
    // Exam review exports print the learner's own pick ("Currently Selected: F").
    let learnerAnswer = null;
    const rationaleLines = [];
    let inRationale = false;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || /^\[PAGE_BREAK(?::\d+)?\]$/.test(line)) continue;
      const rationale = line.match(/^Rationale\s*:\s*(.*)$/i);
      if (rationale) {
        inRationale = true;
        letter = null;
        if (rationale[1]) rationaleLines.push(rationale[1]);
        continue;
      }
      const selected = line.match(/^(?:Currently\s+Selected|Your\s+(?:answer|response)|Selected\s+answer)\s*:\s*([A-Z])\b/i);
      if (selected) { learnerAnswer = selected[1].toUpperCase(); continue; }
      const inlineAnswer = line.match(/^(?:(?:The\s+)?Answer(?:\s+Key)?\b\s*(?:is|:)?|Correct\s*:)\s*(?:Option\s+)?([A-Z])\b[.:]?\s*(.*)$/i);
      if (inlineAnswer) {
        inlineCorrect = inlineAnswer[1].toUpperCase();
        inRationale = true;
        letter = null;
        if (inlineAnswer[2]) rationaleLines.push(inlineAnswer[2]);
        continue;
      }
      if (inRationale) {
        if (!/^Attachment\s*:/i.test(line) && !/^_+$/.test(line)) rationaleLines.push(line);
        continue;
      }
      let choice = line.match(/^([✓✔])?\s*(?:\(([A-Z])\)|([A-Z])[.)]|([A-Z])\s{2,})\s*(.*)$/i);
      const tableChoice = !choice && tableChoices ? line.match(/^([A-Z])\s+(.+)$/i) : null;
      if (tableChoice) choice = [tableChoice[0], null, null, null, tableChoice[1], tableChoice[2]];
      if (choice) {
        letter = (choice[2] || choice[3] || choice[4]).toUpperCase();
        choices[letter] = choice[5].trim();
        if (choice[1]) { inlineCorrect = letter; checkedCorrect = letter; }
        if (/\b(?:yes|correct)\b/i.test(choice[5]) && !/\b(?:not correct|incorrect|no)\b/i.test(choice[5])) inlineCorrect = letter;
      } else if (letter) {
        choices[letter] = `${choices[letter]} ${line}`.trim();
      } else {
        stemLines.push(line);
      }
    }
    if (Object.keys(choices).length < 2) {
      const flat = body.replace(/\[PAGE_BREAK(?::\d+)?\]/g, " ").replace(/\s+/g, " ").trim();
      const firstChoice = flat.search(/(?:^|\s)A[.)]\s+/i);
      if (firstChoice >= 0) {
        const choiceText = flat.slice(firstChoice).trim();
        const tokens = [...choiceText.matchAll(/(?:^|\s)([A-Z])[.)]\s+/gi)];
        if (tokens.length >= 2) {
          for (const key of Object.keys(choices)) delete choices[key];
          stemLines = [flat.slice(0, firstChoice).trim()];
          tokens.forEach((token, index) => {
            const start = (token.index || 0) + token[0].length;
            const end = tokens[index + 1]?.index ?? choiceText.length;
            choices[token[1].toUpperCase()] = choiceText.slice(start, end).trim();
          });
        }
      }
    }
    const answer = answers.get(num) || standaloneAnswers[num - 1] || markedCorrectAnswers[num - 1];
    let stem = stemLines.join(" ").replace(/\s+/g, " ").trim();
    const inlineFirstChoice = stem.match(/\s\(([A-Z])\)\s+(.+)$/i);
    if (inlineFirstChoice && !choices[inlineFirstChoice[1].toUpperCase()]) {
      choices[inlineFirstChoice[1].toUpperCase()] = inlineFirstChoice[2].trim();
      stem = stem.slice(0, inlineFirstChoice.index).trim();
    }
    for (const [choiceLetter, choiceValue] of Object.entries({ ...choices })) {
      const embedded = String(choiceValue).match(/\s\(([A-Z])\)\s+(.+)$/i);
      if (!embedded || choices[embedded[1].toUpperCase()]) continue;
      choices[choiceLetter] = choiceValue.slice(0, embedded.index).trim();
      choices[embedded[1].toUpperCase()] = embedded[2].trim();
    }
    const visualOnly = Object.keys(choices).length < 2 && answer?.correct
      && /\b(?:graph|figures?|images?|diagrams?|MRI|micrograph|photomicrograph|histolog|slide|shown|arrow|labeled)\b/i.test(`${stem} ${body}`);
    if (visualOnly) {
      const sourceLabels = [...body.matchAll(/(?:^|[\n\f])[ \t]*([A-Z])[ \t]*(?=[\n\f]|$)/g)].map(match => "ABCDEFGHIJKLMNOPQRSTUVWXYZ".indexOf(match[1]));
      const finalLetter = Math.max(4, "ABCDEFGHIJKLMNOPQRSTUVWXYZ".indexOf(answer.correct), ...sourceLabels);
      for (let optionIndex = 0; optionIndex <= finalLetter; optionIndex++) {
        const optionLetter = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[optionIndex];
        choices[optionLetter] = `Visual option ${optionLetter}`;
      }
    }
    return {
      id: `q${num}`,
      num,
      type: "clinicalVignette",
      imageQuestion: visualOnly,
      ...(visualOnly ? {sourceVisualChoicesUnverified:true} : {}),
      subject: "Uploaded",
      topic: examTitle || "Exam Review",
      stem,
      choices,
      correct: checkedCorrect || answer?.correct || inlineCorrect || null,
      explanation: answer?.explanation || rationaleLines.join(" ").replace(/\s+/g, " ").trim() || null,
      difficulty: "medium",
      choiceLayout: null,
      choiceColumns: null,
      hasImage: visualOnly || questionReferencesVisual(stem) || /\b(?:figure|image|micrograph|photomicrograph|graph|pathway)\b/i.test(stem),
      sourcePage,
      ...(learnerAnswer && choices[learnerAnswer] ? { learnerAnswer } : {}),
    };
  }).filter((q, index, all) => q.stem.length > 20 && Object.keys(q.choices).length >= 2
    && all.findIndex((candidate) => candidate.num === q.num && candidate.stem.length > 20 && Object.keys(candidate.choices).length >= 2) === index);

  const expectedNumbers = options.allowSingle
    ? []
    : [...new Set([...answers.keys(), ...standaloneAnswers.map((_, index) => index + 1)])];
  const present = new Set(parsed.map((question) => question.num));
  for (const missingNum of expectedNumbers.filter((num) => !present.has(num))) {
    const optionsForNumber = candidates.map((candidate, index) => ({ candidate, index })).filter(({ candidate }) => candidate.num === missingNum);
    for (const { candidate, index } of optionsForNumber) {
      const next = candidates.slice(index + 1).find((item) => item.num === missingNum + 1);
      const body = questionText.slice(candidate.bodyStart, next?.start ?? questionText.length);
      const answer = answers.get(missingNum) || standaloneAnswers[missingNum - 1];
      if (!answer?.correct) continue;
      const recovered = parseNumberedQuestionBankText(`1. ${body}\nAnswer Key: 1 ${answer.correct}`, examTitle, { singleSet: true, allowSingle: true })[0];
      if (!recovered) continue;
      parsed.push({ ...recovered, id: `q${missingNum}`, num: missingNum });
      present.add(missingNum);
      break;
    }
  }
  parsed.sort((a, b) => a.num - b.num);

  if (answerHeading >= 0) {
    // Some school PDFs repeat every question after a compact answer key and append
    // comments/rationales to that copy. Those longer copies are not alternate questions:
    // treating them as such leaked comments into stems/options and could shift Q16's
    // explanation onto Q17. Keep the clean question-side parse and attach only the
    // explanation belonging to the same numbered block.
    const explanationBlocks = [...answerText.matchAll(/(?:^|\n)\s*(\d{1,3})[.)]\s+([\s\S]*?)(?=(?:\n\s*\d{1,3}[.)]\s+)|$)/g)];
    const blockData = (match, fallbackCorrect) => {
      const body = match[2];
      const prose = body.match(/(?:^|\n)\s*(?:Explanation|Comment)\s*(?:[—–-]|:)\s*([\s\S]*?)(?=\n\s*(?:\(?[A-Z]\)?[.)]|$))/i)?.[1]
        ?.replace(/\s+/g, " ").trim();
      const choiceLines = [...body.matchAll(/(?:^|\n)\s*\(?([A-Z])\)?[.)]\s*([\s\S]*?)(?=\n\s*\(?[A-Z]\)?[.)]|$)/gi)];
      const explicitlyCorrect = choiceLines.find((choice) => /\bcorrect(?:\s+answer)?\b/i.test(choice[2]) && !/\bincorrect\b/i.test(choice[2]));
      const commentCorrect = body.match(/\bAnswer\s+([A-Z])\s+is\s+correct\b/i)?.[1]?.toUpperCase();
      const correct = explicitlyCorrect?.[1]?.toUpperCase() || commentCorrect || fallbackCorrect;
      const correctChoice = choiceLines.find((choice) => choice[1].toUpperCase() === correct)?.[2]
        ?.replace(/\s+/g, " ")
        .replace(/\b(?:correct\s+answer|correct)\b\s*[-–—:]?\s*/ig, "")
        .trim();
      const explanation = [prose, correctChoice]
        .filter(Boolean)
        .filter((value, index, list) => list.findIndex((candidate) => candidate.toLowerCase() === value.toLowerCase()) === index)
        .join(" ");
      return { correct, explanation, body };
    };
    const words = (value) => new Set(String(value || "").toLowerCase().match(/[a-z]{4,}/g) || []);
    return parsed.filter((question) => !unsupportedAnswerNumbers.has(question.num)).map((question) => {
      const stemWords = words(question.stem);
      const candidatesForNumber = explanationBlocks
        .filter((match) => Number(match[1]) === question.num)
        .map((match) => blockData(match, question.correct))
        .filter((candidate) => (candidate.body.match(/(?:^|\n)\s*\(?[A-Z]\)?[.)]\s+/g) || []).length >= 2)
        .map((candidate) => ({
          ...candidate,
          similarity: [...words(candidate.body)].filter((word) => stemWords.has(word)).length,
        }))
        .sort((a, b) => b.similarity - a.similarity);
      // Reused local numbering is common in compilation PDFs. A same-number block from a
      // neighboring section is not a match unless its stem vocabulary actually overlaps.
      const matching = candidatesForNumber[0]?.similarity >= Math.max(3, Math.ceil(stemWords.size * 0.18))
        ? candidatesForNumber[0]
        : null;
      return {
        ...question,
        // A compact/listed answer key is authoritative. Repeated explanation copies may
        // contain mislabeled letters, so they can enrich the rationale but never change it.
        correct: answers.has(question.num) ? question.correct : matching?.correct || question.correct,
        explanation: (typeof matching?.explanation === "string" ? matching.explanation : null)
          || (typeof question.explanation === "string" ? question.explanation : null)
          || null,
      };
    });
  }
  return parsed.filter((question) => !unsupportedAnswerNumbers.has(question.num));
}

export function mergePdfQuestionCandidates(candidateLists = []) {
  const result = [];
  const keyFor = (question) => String(question?.stem || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const wordsFor = (question) => new Set(String(question?.stem || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  const duplicateOf = (question) => {
    const key = keyFor(question);
    const words = wordsFor(question);
    return result.find((existing) => {
      if (question.sourceSection && existing.sourceSection) {
        return question.sourceSection === existing.sourceSection && question.sourceQuestionNumber === existing.sourceQuestionNumber;
      }
      const existingKey = keyFor(existing);
      if (key && existingKey && (key.includes(existingKey) || existingKey.includes(key))) return true;
      const existingWords = wordsFor(existing);
      const overlap = [...words].filter((word) => existingWords.has(word)).length;
      return overlap >= 8 && overlap / Math.min(words.size || 1, existingWords.size || 1) >= 0.84;
    });
  };
  for (const [listIndex, list] of candidateLists.entries()) {
    for (const question of list || []) {
      const key = keyFor(question);
      const sameNumberNearLength = !question.sourceSection && listIndex > 0 && candidateLists[0]?.length && Math.abs(candidateLists[0].length - list.length) <= 3
        && result.some((existing) => existing.num === question.num);
      if (!key || sameNumberNearLength || duplicateOf(question) || (!question.correct && !question.sourceKeyCandidate) || (question.correct && !question.choices?.[question.correct])) continue;
      result.push(question);
    }
  }
  return result.map((question, index) => ({ ...question, id: question.sourceSection ? question.id : `q${index + 1}`, num: index + 1 }));
}

export function expectedQuestionCountFromAnswerKey(fullText) {
  const compilation = parseLectureCompilationText(fullText);
  if (compilation) return compilation.length;
  const normalizedText = String(fullText || "").replace(/\f/g, "\n");
  const deterministicKeyed = parseNumberedQuestionBankText(normalizedText)
    .filter((question) => question.correct && question.choices?.[question.correct]).length;
  // The deterministic parser has already reconciled reset-numbered sets and excluded
  // unsupported/unkeyed items. That is a stronger count than raw occurrences of words such
  // as "correct" inside teaching prose.
  if (deterministicKeyed >= 3) return deterministicKeyed;
  const bestCount = (count) => Math.max(Number(count) || 0, deterministicKeyed) || null;
  const chapterAnswers = [...normalizedText.matchAll(/(?:^|\n)[ \t]*ANSWERS[ \t]*(?=\n)/g)];
  if (chapterAnswers.length > 1) {
    const explicitKeys = [...normalizedText.matchAll(/(?:^|\n)[ \t]*(\d{1,3})[.)]?[ \t]+(?:The[ \t]+)?answer[ \t]+is[ \t]+[A-Z]\s*:/gim)];
    if (explicitKeys.length >= 3) return bestCount(explicitKeys.length);
  }
  const ids = [...normalizedText.matchAll(/(?:^|\n)\s*Q(\d+)\s*:\s*[A-Z]\b/gim)]
    .map((m) => Number(m[1]))
    .filter(Number.isFinite);
  if (ids.length) return bestCount(new Set(ids).size);
  const source = normalizedText;
  const compact = source.match(/Answers?\s+Key\s*:\s*([^\n]+)/i)?.[1] || "";
  const compactIds = [...compact.matchAll(/(?:^|[,;]\s*)\s*(\d+)\s*[A-Z]\b/gi)].map(match => Number(match[1]));
  if (compactIds.length >= 3) return bestCount(new Set(compactIds).size);
  const answerHeading = source.search(/\n\s*Answers?(?:\s+Key)?(?:\s+AND\s+EXPLANATIONS?)?\s*:?\s*\n/i);
  const answerSection = answerHeading >= 0 ? source.slice(answerHeading) : source;
  const repeatedKeyIds = [...answerSection.matchAll(/(?:^|\n)\s*(\d+)[.)]\s+[^\n][\s\S]*?\n\s*Answer(?:\s+Key)?\s*:\s*(?:Option\s+)?[A-Z]\b/gi)].map(match => Number(match[1]));
  if (repeatedKeyIds.length >= 3) return bestCount(new Set(repeatedKeyIds).size);
  const proseIds = [...source.matchAll(/(?:^|\n)\s*(\d+)[.)]?\s+(?:The\s+)?Answer(?:\s+Key)?\s*(?:is|:)?\s*(?:Option\s+)?[A-Z]\b/gim)]
    .map((match) => Number(match[1]));
  const standalone = (answerSection.match(/(?:^|\n)\s*Answer(?:\s+Key)?\s*:\s*(?:Option\s+)?[A-Z]\b/gim) || []).length;
  const marked = [...answerSection.matchAll(/(?:^|\n)\s*(?:\([A-Z]\)|[A-Z][.)])\s*([^\n]*(?:yes|correct)[^\n]*)/gim)]
    .filter((match) => !/\b(?:no|incorrect|not correct)\b/i.test(match[1])).length;
  const explicitCount = Math.max(new Set(proseIds).size, standalone, marked);
  if (explicitCount >= 3) return bestCount(explicitCount);
  const inlineIds = [...source.matchAll(/(?:^|\n)\s*Question\s*#\s*:\s*(\d+)/gim)]
    .map((match) => Number(match[1]))
    .filter(Number.isFinite);
  const checkedChoices = (source.match(/(?:^|\n)\s*[✓✔]\s*[A-Z][.)]/gim) || []).length;
  return inlineIds.length >= 3 && checkedChoices >= inlineIds.length
    ? bestCount(new Set(inlineIds).size)
    : bestCount(0);
}

/** Extract the original keyed items embedded in an ExamSoft answer report.
 * The red X marks in these reports can indicate the learner's selected wrong
 * option, so only the `>` marker is treated as the authoritative answer key.
 */
export function parseExamSoftReportQuestions(fullText, examTitle = "") {
  const source = String(fullText || "").replace(/\r/g, "");
  const parts = source.split(/\[PAGE_BREAK:(\d+)\]/g);
  const pages = [];
  let pageNumber = 1;
  for (let index = 0; index < parts.length; index++) {
    if (index % 2 === 1) pageNumber = Number(parts[index]) || pageNumber + 1;
    else pages.push({ num: pageNumber, text: parts[index] });
  }
  const questions = [];
  const heading = /^\s*(\d{1,2})\s+(.*?)\s+([01])\s*\/\s*1\s*$/;
  const answerChoice = /^\s*([X>])\s*([A-Z])\s*:\s*(.*)$/i;
  for (const page of pages) {
    const lines = page.text.split("\n");
    const starts = [];
    lines.forEach((line, index) => {
      const match = line.match(heading);
      if (match && Number(match[1]) === questions.length + starts.length + 1) {
        starts.push({ index, number: Number(match[1]), stemStart: match[2].trim(), score: Number(match[3]) });
      }
    });
    for (const [startIndex, start] of starts.entries()) {
      const end = starts[startIndex + 1]?.index ?? lines.length;
      const bodyLines = lines.slice(start.index + 1, end);
      const stemLines = start.stemStart ? [start.stemStart] : [];
      const choices = {};
      let correct = null;
      let rationale = [];
      let outcomes = [];
      let section = "stem";
      for (const raw of bodyLines) {
        const line = raw.trim();
        if (!line) continue;
        const choice = line.match(answerChoice);
        if (choice) {
          section = "choices";
          const letter = choice[2].toUpperCase();
          choices[letter] = choice[3].trim();
          if (choice[1] === ">") correct = letter;
          continue;
        }
        if (/^Rationale\s*:/i.test(line)) {
          section = "rationale";
          rationale.push(line.replace(/^Rationale\s*:\s*/i, ""));
          continue;
        }
        if (/^Learning Outcomes\s*:/i.test(line)) {
          section = "outcomes";
          outcomes.push(line.replace(/^Learning Outcomes\s*:\s*/i, ""));
          continue;
        }
        if (section === "stem") stemLines.push(line);
        else if (section === "rationale") rationale.push(line);
        else if (section === "outcomes") outcomes.push(line);
      }
      if (!correct || !choices[correct] || Object.keys(choices).length < 2) continue;
      const stem = stemLines.join(" ").replace(/\s+/g, " ").trim();
      const priorTitle = lines.slice(0, start.index).map((line) => line.trim()).filter(Boolean).at(-1) || examTitle;
      // Only flag an actual embedded visual/data exhibit. A clinical mention
      // of an imaging modality alone is not a figure and should not trigger a
      // page capture from a scored answer report.
      const hasImage = /\b(?:attached image|shown by the arrow|attached micrograph|shown in the (?:figure|image|graph|chart|table)|following (?:figure|image|graph|chart|table)|Test Patient value)\b/i.test(stem);
      const schoolLearningOutcomes = [...new Set(outcomes.join(" ").replace(/\s+/g, " ").trim()
        .split(/,\s*(?=CATEGORIES\/)/)
        .map((entry) => entry.replace(/^CATEGORIES\/SCHOOL OF MEDICINE\/?/i, "").split("/").at(-1).trim())
        .filter(Boolean))].join(" · ") || null;
      questions.push({
        id: `q${start.number}`, num: start.number, type: "clinicalVignette",
        subject: "ExamSoft", topic: priorTitle || examTitle || "ExamSoft question",
        schoolQuestionTopic: priorTitle || null,
        stem, choices, correct, explanation: rationale.join(" ").replace(/\s+/g, " ").trim() || null,
        schoolLearningOutcomes,
        sourceScore: `${start.score}/1`, sourceAttemptCorrect: start.score === 1,
        sourceKeyStatus: "present", hasImage, imageQuestion: hasImage, sourcePage: page.num,
      });
    }
  }
  return questions;
}

/**
 * Extraction prompt for the standard/AI parse path.
 *
 * Pulled out as a pure function so option-count and table/image handling can be
 * tested without a live model or pdf.js.
 */
export function buildExamExtractionPrompt(text) {
  return (
    "Extract ALL medical exam questions from this text. Return ONLY valid JSON, no markdown:\n" +
    '{"questions":[{' +
    '"stem":"complete question text ending with ?",' +
    '"choices":{"A":"...","B":"...", "...": "as many lettered choices as the source offers"},' +
    '"correct":"A",' +
    '"explanation":"explanation text or null",' +
    '"topic":"medical topic",' +
    '"difficulty":"easy|medium|hard",' +
    '"type":"clinicalVignette|mechanismBased|pharmacology|laboratory",' +
    '"choiceLayout":"table (omit this field entirely if choices are plain text)",' +
    '"choiceColumns":["ordered column headers — only when choiceLayout is table"],' +
    '"hasImage":true' +
    "}]}\n\n" +
    "Rules: Only extract questions actually present. Extract EXACTLY as many lettered choices (A, B, C, D, E, F, and beyond) " +
    "as the source offers for that question — do not force every question to exactly 4, and do not drop extra options past D or E.\n" +
    "If the answer choices are laid out as a table/grid — each option is a full row of values across several columns, not a plain " +
    "sentence — set choiceLayout to \"table\", set choiceColumns to that table's ordered column headers, and represent each option's " +
    "choice as an OBJECT mapping each column header to that row's value (not a flattened sentence).\n" +
    "If a question's stem references a figure, image, photomicrograph, X-ray, or graph that this text extraction cannot reproduce, " +
    "still extract the full stem, choices, and answer, and set hasImage to true — do not fabricate a description of what the image " +
    "shows, and do not drop the question.\n" +
    "If answer key shows correct answer include it. If no explanation exists set to null. Detect question type from content.\n\n" +
    "TEXT:\n" +
    text
  );
}

/**
 * Validate + shape one AI-extracted question. Pure — no network, no pdf.js.
 *
 * `num`/`id` are 1-based and assigned by the caller across all chunks, since a
 * single chunk doesn't know its offset into the full question list.
 */
export function normalizeParsedExamQuestion(raw, num, { examTitle = "" } = {}) {
  if (!raw || typeof raw !== "object" || !raw.stem) return null;
  return {
    id: "q" + num,
    num,
    type: raw.type || "clinicalVignette",
    imageQuestion: false,
    subject: "Uploaded",
    topic: raw.topic || examTitle || "Exam Review",
    stem: raw.stem,
    choices: raw.choices || {},
    correct: raw.correct || null,
    explanation: raw.explanation || null,
    difficulty: raw.difficulty || "medium",
    choiceLayout: raw.choiceLayout === "table" ? "table" : null,
    choiceColumns: Array.isArray(raw.choiceColumns) ? raw.choiceColumns.map(String) : null,
    hasImage: !!raw.hasImage,
  };
}

/**
 * Hang each hasImage question's figure off the question object. Pure — no network.
 *
 * Mirrors `attachImagesToQuestions` in lectureImages.js: a wrong picture is worse than no
 * picture (it reads as a clue), so a question with no scoring match stays imageless.
 */
export function attachImagesToExamQuestions(questions, slideImages) {
  const list = (Array.isArray(slideImages) ? slideImages : []).filter(isUsableImage);
  const qs = Array.isArray(questions) ? questions : [];
  if (!qs.length || !list.length) return qs;
  return qs.map((q) => {
    if (!q?.hasImage || q.image) return q;
    const image = imageForText(`${q.topic || ""} ${q.stem || ""}`, list);
    return image ? { ...q, image } : q;
  });
}

function pageStartsAnotherQuestion(page = {}) {
  const text = String(page.layoutText || page.text || "");
  return /(?:^|\n)\s*(?:question\s*#?\s*:?\s*\d+|\d{1,2}\s+.{8,120}\s+[01]\s*\/\s*1)\b/i.test(text) ||
    (text.match(/(?:^|\n)\s*[A-Z][.)]\s+/g) || []).length >= 4;
}

/**
 * Some school PDFs put a referenced table/radiograph on the immediately
 * following page. Only borrow an adjacent page when it contains a raster
 * exhibit and no separate question/choice set; ambiguous pages stay unattached.
 */
export function attachAdjacentVisualPages(questions, pages = []) {
  const pageByNumber = new Map(pages.map((page) => [Number(page.num), page]));
  return (Array.isArray(questions) ? questions : []).map((question) => {
    if (!question?.hasImage || question.sourceImageUrl || question.sourceImageDataUrl || question.image || !question.sourcePage) return question;
    const current = pageByNumber.get(Number(question.sourcePage));
    if ((current?.imgCount || 0) > 0) return { ...question, sourceVisualPage: Number(question.sourcePage) };
    const candidates = [Number(question.sourcePage) + 1, Number(question.sourcePage) - 1]
      .map((number) => pageByNumber.get(number))
      .filter((page) => (page?.imgCount || 0) > 0 && !pageStartsAnotherQuestion(page));
    return candidates.length ? { ...question, sourceVisualPage: Number(candidates[0].num) } : question;
  });
}

async function parseWithAI(fullText, format, onProgress, examTitle = "") {
  const chunkSize = 10000;
  const overlap = 500;
  const chunks = [];
  for (let i = 0; i < fullText.length; i += chunkSize - overlap) {
    chunks.push(fullText.slice(i, i + chunkSize));
  }

  onProgress?.("🧠 Processing " + chunks.length + " section(s) with AI...");

  const allQuestions = [];
  const seenStems = new Set();

  for (let ci = 0; ci < chunks.length; ci++) {
    onProgress?.("🧠 Section " + (ci + 1) + " of " + chunks.length + "...");

    const prompt = buildExamExtractionPrompt(chunks[ci]);

    try {
      const text = (await callAI(null, prompt, 8000, undefined, 0.1)).trim();
      const cleaned = text
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();
      const first = Math.min(
        cleaned.indexOf("{") === -1 ? Infinity : cleaned.indexOf("{"),
        cleaned.indexOf("[") === -1 ? Infinity : cleaned.indexOf("[")
      );
      const last = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
      if (first === Infinity || last === -1) continue;
      const parsed = JSON.parse(cleaned.slice(first, last + 1));
      const qs = Array.isArray(parsed) ? parsed : parsed.questions || [];

      for (const q of qs) {
        const key = (q.stem || "").slice(0, 60);
        if (!seenStems.has(key) && q.stem && q.stem.length > 20) {
          seenStems.add(key);
          const normalized = normalizeParsedExamQuestion(q, allQuestions.length + 1, { examTitle });
          if (normalized) allQuestions.push(normalized);
        }
      }
    } catch (e) {
      console.warn("Chunk " + (ci + 1) + " parse error:", e.message);
    }
  }

  return allQuestions;
}

async function parseGridFormat(pages, onProgress, options = {}) {
  const minChoiceCount = options.minChoiceCount ?? 6;
  const allQuestions = [];
  const seenStems = new Set();

  const gridPageGroups = [];
  let i = 0;

  while (i < pages.length) {
    const p = pages[i];
    const choiceCount = (p.text.match(/\b[A-F]\./g) || []).length;

    if (choiceCount >= minChoiceCount) {
      const group = { questionPage: p, answerPage: null };

      if (i + 1 < pages.length) {
        const next = pages[i + 1];
        const nextChoices = (next.text.match(/\b[A-F]\./g) || []).length;
        if (
          nextChoices >= 4 ||
          next.text.toLowerCase().includes("answer") ||
          next.text.toLowerCase().includes("correct")
        ) {
          group.answerPage = next;
          i++;
        }
      }
      gridPageGroups.push(group);
    }
    i++;
  }

  onProgress?.("📊 Found " + gridPageGroups.length + " grid question slides...");

  for (let gi = 0; gi < gridPageGroups.length; gi++) {
    const group = gridPageGroups[gi];
    onProgress?.("🧠 Parsing grid slide " + (gi + 1) + " of " + gridPageGroups.length + "...");

    const renderB64 = async (pdfPage) => {
      const vp = pdfPage.getViewport({ scale: 1.8 });
      const canvas = document.createElement("canvas");
      canvas.width = vp.width;
      canvas.height = vp.height;
      await pdfPage.render({
        canvasContext: canvas.getContext("2d"),
        viewport: vp,
      }).promise;
      return canvas.toDataURL("image/png").split(",")[1];
    };

    const questionImg = await renderB64(group.questionPage.pdfPage);
    const answerImg = group.answerPage ? await renderB64(group.answerPage.pdfPage) : null;

    const combinedText =
      group.questionPage.text +
      (group.answerPage ? "\n\nANSWER PAGE:\n" + group.answerPage.text : "");

    const prompt =
      "This is a medical exam slide with multiple questions arranged in a grid/table layout.\n" +
      "Each cell in the grid contains one complete question with answer choices A, B, C, D.\n\n" +
      "Extract EVERY question from this slide. There should be multiple questions per slide.\n\n" +
      "If an answer page is provided, use it to determine the correct answer for each question.\n\n" +
      "Return ONLY valid JSON with no markdown:\n" +
      '{"questions":[{\n' +
      '  "stem": "complete question text ending with ?",\n' +
      '  "choices": {"A": "...", "B": "...", "...": "as many lettered choices as that question offers"},\n' +
      '  "correct": "B",\n' +
      '  "explanation": "why this is correct based on answer page, or null",\n' +
      '  "topic": "medical topic from the lecture title on the slide",\n' +
      '  "difficulty": "easy|medium|hard",\n' +
      '  "type": "clinicalVignette|mechanismBased|pharmacology|laboratory"\n' +
      "}]}\n\n" +
      "Rules:\n" +
      "- Extract ALL questions visible, even if 6 questions are on one slide\n" +
      "- Extract EXACTLY as many lettered choices as each question offers — do not force every question to exactly 4, some run to E or F\n" +
      "- If the answer page shows which answer is correct (highlighted, marked, or labeled), use it\n" +
      "- Set correct to null if you cannot determine the answer\n" +
      "- The topic should come from the lecture title shown on the slide (e.g. 'Lecture 50: Introduction to Nutrition')\n\n" +
      "EXTRACTED TEXT FROM SLIDE:\n" +
      combinedText.slice(0, 4000);

    try {
      const images = [];
      if (answerImg) images.push({ base64: answerImg, mimeType: "image/png" });
      images.push({ base64: questionImg, mimeType: "image/png" });

      const text = (await callAIWithImages(null, prompt, images, 6000, 0.1)).trim();
      const cleaned = text
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();

      const first = Math.min(
        cleaned.indexOf("{") === -1 ? Infinity : cleaned.indexOf("{"),
        cleaned.indexOf("[") === -1 ? Infinity : cleaned.indexOf("[")
      );
      const last = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
      if (first === Infinity || last === -1) continue;

      const parsed = JSON.parse(cleaned.slice(first, last + 1));
      const qs = parsed.questions || parsed;

      for (const q of qs) {
        const key = (q.stem || "").slice(0, 50);
        if (!seenStems.has(key) && q.stem && q.stem.length > 10) {
          seenStems.add(key);
          const normalized = normalizeParsedExamQuestion(q, allQuestions.length + 1);
          if (normalized) allQuestions.push(normalized);
        }
      }
    } catch (e) {
      console.warn("Grid slide " + (gi + 1) + " parse error:", e.message);
    }
  }

  return allQuestions;
}

async function parseSlidedeckFormat(pages, pdf, onProgress) {
  const groups = {};
  for (const p of pages) {
    const m = p.text.match(/^QUESTION\s+(\d+)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!groups[n]) groups[n] = [];
      groups[n].push(p);
    }
  }

  const questions = [];
  const usedPageIndices = new Set();

  const sorted = Object.entries(groups).sort(
    (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)
  );

  for (const [nStr, group] of sorted) {
    for (const p of group) {
      const idx = pages.indexOf(p);
      if (idx !== -1) usedPageIndices.add(idx);
    }
    const n = parseInt(nStr, 10);
    const first = group[0];
    const isImage = first.imgCount > 5 && first.text.length < 200;

    if (isImage) {
      const renderB64 = async (pdfPage) => {
        const vp = pdfPage.getViewport({ scale: 1.5 });
        const canvas = document.createElement("canvas");
        canvas.width = vp.width;
        canvas.height = vp.height;
        await pdfPage.render({
          canvasContext: canvas.getContext("2d"),
          viewport: vp,
        }).promise;
        return canvas.toDataURL("image/png").split(",")[1];
      };
      const qImg = await renderB64(first.pdfPage);
      const aImg =
        group.length > 1 ? await renderB64(group[1].pdfPage) : null;
      const topic =
        first.text.replace(/^QUESTION\s+\d+\s*/i, "").split(/\s{2,}/)[0] ||
        "Histology";
      questions.push({
        id: "q" + n,
        num: n,
        type: "image",
        imageQuestion: true,
        subject: "Histology",
        topic,
        stem:
          "Examine the histological slide. Identify the labeled structures or answer the question.",
        questionPageImage: qImg,
        answerPageImage: aImg,
        choices: {
          A: "(See image)",
          B: "(See image)",
          C: "(See image)",
          D: "(See image)",
        },
        correct: null,
        explanation: "See annotated answer slide.",
        difficulty: "medium",
      });
    } else {
      const raw = first.text.replace(/^QUESTION\s+\d+\s*/i, "");
      const lines = raw.split(/\n/);
      const stemL = [];
      const ch = {};
      let cur = null;
      let inCh = false;
      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        if (/^(Lecture|DLA)\s+\d+/.test(t)) continue;
        const cm = t.match(/^([A-E])[.)]\s*(.*)/);
        if (cm) {
          inCh = true;
          cur = cm[1];
          ch[cur] = cm[2];
        } else if (inCh && cur) ch[cur] += " " + t;
        else if (!inCh) stemL.push(t);
      }
      const expl =
        group.length > 1
          ? group[group.length - 1].text.replace(/^QUESTION\s+\d+\s*/i, "")
          : "";
      let correct = null;
      const ep = [];
      let inE = false;
      for (const line of expl.split(/\n/)) {
        const t = line.trim();
        if (!t) continue;
        const cm = t.match(/^([A-E])[.)]\s*(.*)/);
        if (cm) {
          const c = cm[2];
          if (
            /[Cc]orrect/.test(c) &&
            !/[Ii]ncorrect/.test(c.slice(0, 40))
          )
            correct = cm[1];
          inE = false;
        } else if (/^[Ee]xplanation[:\s]/.test(t)) {
          inE = true;
          const r = t.replace(/^[Ee]xplanation[:\s]*/, "");
          if (r) ep.push(r);
        } else if (inE) ep.push(t);
      }
      const lm = first.text.match(/Lecture\s+\d+[^\n]*/);
      questions.push({
        id: "q" + n,
        num: n,
        type: "clinical",
        imageQuestion: false,
        subject: "FTM2",
        topic: lm ? lm[0].trim().slice(0, 60) : "Review",
        stem: stemL.join(" ").trim(),
        choices: ch,
        correct,
        explanation: ep.join(" ").trim() || null,
        difficulty: "medium",
      });
    }
  }

  // Fallback: scan remaining pages for unlabeled question slides (4+ choices)
  const remainingPages = pages.filter((p, idx) => {
    if (usedPageIndices.has(idx)) return false;
    const choiceCount = (p.text.match(/\b[A-F]\./g) || []).length;
    return choiceCount >= 4;
  });
  if (remainingPages.length > 0) {
    onProgress?.("📄 Parsing " + remainingPages.length + " unlabeled question slide(s)...");
    const extra = await parseGridFormat(remainingPages, onProgress, { minChoiceCount: 4 });
    const baseNum = questions.length;
    for (let ei = 0; ei < extra.length; ei++) {
      const q = extra[ei];
      questions.push({
        ...q,
        id: "q" + (baseNum + ei + 1),
        num: baseNum + ei + 1,
      });
    }
  }

  return questions;
}

export async function extractLectureObjectives(pdfFile, onProgress) {
  await loadPDFJS();
  const arrayBuffer = await pdfFile.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer, verbosity: 0 }).promise;

  onProgress?.("🎯 Scanning for learning objectives...");

  const pagesToScan = Math.min(8, pdf.numPages);
  let combinedText = "";
  const pageImages = [];

  for (let i = 1; i <= pagesToScan; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const text = content.items.map((x) => x.str).join(" ").trim();
    combinedText += `\n--- PAGE ${i} ---\n${text}`;

    if (i <= 4) {
      const vp = page.getViewport({ scale: 1.2 });
      const canvas = document.createElement("canvas");
      canvas.width = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
      pageImages.push(canvas.toDataURL("image/png").split(",")[1]);
    }
  }

  const prompt =
    "This is the beginning of a medical school lecture PDF.\n\n" +
    "Find and extract ALL learning objectives/goals listed in this document.\n" +
    "Learning objectives are usually on a slide titled 'Learning Objectives', 'Objectives', 'Goals', or 'By the end of this lecture'.\n" +
    "They typically start with action verbs like: Describe, Explain, List, Define, Compare, Identify, Discuss, Analyze, Predict, etc.\n\n" +
    "Also extract:\n" +
    "- The lecture number (e.g. Lecture 50, Lec 50, L50)\n" +
    "- The lecture title\n" +
    "- The discipline (BCHM, GNET, HCB, PHAR, PHYS, ANAT, etc.)\n\n" +
    "Return ONLY valid JSON with no markdown:\n" +
    "{\n" +
    '  "lectureNumber": 50,\n' +
    '  "lectureTitle": "Nutrition in Health and Disease",\n' +
    '  "discipline": "BCHM",\n' +
    '  "objectives": [\n' +
    '    "Describe the general structure of proteoglycans",\n' +
    '    "Discuss the functions of hyaluronic acid and heparin"\n' +
    "  ]\n" +
    "}\n\n" +
    'If no objectives are found, return {"objectives": [], "lectureNumber": null, "lectureTitle": null, "discipline": null}\n\n' +
    "EXTRACTED TEXT:\n" +
    combinedText.slice(0, 6000);

  try {
    const text = (
      pageImages[0]
        ? await callAIWithImage(null, prompt, pageImages[0], "image/png", 3000, 0.1)
        : await callAI(null, prompt, 3000, undefined, 0.1)
    ).trim();
    const cleaned = text
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first === -1 || last === -1) return [];

    const parsed = JSON.parse(cleaned.slice(first, last + 1));
    const fileName = (pdfFile.name || "").toLowerCase();
    const lectureTitle = (parsed.lectureTitle || "").trim();
    const titleActMatch = lectureTitle.match(/(dla|sg|tbl|lec|l)\s*(\d+)/i);
    let actType = /dla\b/i.test(fileName)
      ? "DLA"
      : /sg\b|small\s*group/i.test(fileName)
        ? "SG"
        : /tbl\b/i.test(fileName)
          ? "TBL"
          : "LEC";
    let lectureNum = parsed.lectureNumber != null ? parsed.lectureNumber : null;
    if (titleActMatch) {
      const typeFromTitle = titleActMatch[1].toUpperCase().replace(/^LEC$|^L$/, "LEC");
      if (/DLA/.test(typeFromTitle)) actType = "DLA";
      else if (/SG/.test(typeFromTitle)) actType = "SG";
      else if (/TBL/.test(typeFromTitle)) actType = "TBL";
      else actType = "LEC";
      lectureNum = parseInt(titleActMatch[2], 10);
    } else if (lectureNum == null) {
      const numFromFilename = (pdfFile.name || "").match(/(?:lecture|lec|dla|sg|tbl|l)\s*(\d+)/i)?.[1] || lectureTitle.match(/(?:lecture|lec|dla|sg|tbl|l)\s*(\d+)/i)?.[1];
      lectureNum = numFromFilename != null ? parseInt(numFromFilename, 10) : null;
    }
    const activityStr = lectureNum != null ? `${actType} ${lectureNum}` : "Unknown";

    return (parsed.objectives || []).map((obj, i) => ({
      id: "auto_" + Date.now() + "_" + i,
      activity: activityStr,
      discipline: parsed.discipline || "Unknown",
      lectureTitle: parsed.lectureTitle || pdfFile.name,
      lectureNumber: parsed.lectureNumber ?? lectureNum ?? null,
      lectureType: actType,
      objective: typeof obj === "string" ? obj : obj.text || obj.objective || String(obj),
      status: "untested",
      confidence: 0,
      lastTested: null,
      quizScore: null,
      source: "extracted",
    }));
  } catch (e) {
    console.warn("Objective extraction failed:", e.message);
    return [];
  }
}

export function pdfItemsToLayoutText(items = []) {
  const positioned = items
    .filter((item) => String(item?.str || "").trim())
    .map((item, index) => ({
      text: String(item.str).trim().replace(/[\uf061\uf062\uf067\uf064\uf06d]/g, ch => ({ '\uf061': 'α', '\uf062': 'β', '\uf067': 'γ', '\uf064': 'δ', '\uf06d': 'μ' }[ch])),
      x: Number(item?.transform?.[4]),
      y: Number(item?.transform?.[5]),
      width: Number(item.width),
      size: Math.abs(Number(item?.transform?.[0])) || 12,
      index,
    }));
  if (positioned.length < 2 || positioned.filter((item) => Number.isFinite(item.x) && Number.isFinite(item.y)).length < positioned.length * 0.8) {
    return items.map((item) => item.str + (item.hasEOL ? "\n" : " ")).join("").trim();
  }
  const lines = [];
  for (const item of positioned.sort((a, b) => b.y - a.y || a.x - b.x || a.index - b.index)) {
    let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= Math.max(item.size, ...candidate.items.map(run => run.size)) * 0.55);
    if (!line) {
      line = { y: item.y, items: [] };
      lines.push(line);
    }
    line.items.push(item);
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => {
      const baseline = line.items.reduce((largest, item) => item.size > largest.size ? item : largest);
      return line.items.sort((a, b) => a.x - b.x || a.index - b.index).reduce((text, item, index, all) => {
      const previous = all[index - 1];
      // PDF text runs split inside words (bold, kerning, and font changes).
      // Only insert a space when the actual glyph positions leave a word gap.
      const gap = previous ? item.x - previous.x - previous.width : 0;
      const space = previous && (!Number.isFinite(gap) || gap > Math.min(previous.size, item.size) * 0.15);
      const raised = item.size < baseline.size * 0.85 && item.y > baseline.y + 1;
      const lowered = item.size < baseline.size * 0.85 && item.y < baseline.y - 1;
      const symbols = raised ? '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻' : '₀₁₂₃₄₅₆₇₈₉₊₋';
      const value = raised || lowered ? item.text.replace(/[0-9+-]/g, ch => symbols['0123456789+-'.indexOf(ch)]) : item.text;
      return text + (space ? " " : "") + value;
    }, ""); })
    .join("\n")
    .trim();
}

export async function parseExamPDF(file, onProgress, opts = {}) {
  // Markdown/text upload (e.g. pre-verified marker OCR output) — skip pdfjs entirely.
  // No per-page images, so force the standard AI-parse path (grid/slidedeck need PDF pages).
  const _n = (file?.name || "").toLowerCase();
  const _isText =
    _n.endsWith(".md") ||
    _n.endsWith(".markdown") ||
    _n.endsWith(".txt") ||
    file?.type === "text/markdown" ||
    file?.type === "text/plain";

  let pages = [];
  let pdf = null;
  let fullText = "";
  let slideImages = [];
  let deterministicFromPdf = null;

  if (_isText) {
    onProgress?.("📄 Reading markdown/text…");
    const text = await file.text();
    if (!text || text.trim().length < 50) {
      throw new Error("Markdown/text file is empty or too short (< 50 chars)");
    }
    pages = [{ num: 1, text, imgCount: 0, pdfPage: null }];
    fullText = text;
  } else if (opts?.useLlm) {
    onProgress?.("🔍 OCR chain (LLM cleanup)…");
    const { contentResult } = await extractWithSmartFallback(file, onProgress, { useLlm: true });
    fullText = contentResult?.fullText || "";
    if (!fullText.trim()) throw new Error("OCR chain returned no text");
    // Marker already pulled every figure out during OCR (same pipeline lecture ingest
    // uses) — carry them through so hasImage questions get a real image, not just a flag.
    slideImages = (contentResult?.slideImages || []).filter(isUsableImage);
    pages = [{ num: 1, text: fullText, imgCount: 0, pdfPage: null }];
  } else {
    await loadPDFJS();
    const arrayBuffer = await file.arrayBuffer();
    pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer, verbosity: 0 }).promise;

    onProgress?.("📄 Reading " + pdf.numPages + " pages...");

    const OPS = window.pdfjsLib.OPS || {};
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((x) => x.str + (x.hasEOL ? "\n" : " "))
        .join("")
        .trim();
      const layoutText = pdfItemsToLayoutText(content.items);
      let imgCount = 0;
      try {
        const ops = await page.getOperatorList();
        if (ops && ops.fnArray) {
          imgCount = ops.fnArray.filter(
            (fn) =>
              fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject
          ).length;
        }
      } catch (e) {
        // ignore
      }
      let answerLayoutText = layoutText;
      if (opts.readBoldAnswerChoices) {
        const marked = markBoldChoiceItems(content.items, name => {
          try { return page.commonObjs.get(name)?.name || ""; } catch { return ""; }
        });
        answerLayoutText = pdfItemsToLayoutText(marked);
      }
      pages.push({ num: i, text, layoutText, answerLayoutText, imgCount, pdfPage: page });
    }

    const sequentialText = pages.map((p, index) => index === 0 ? p.text : `[PAGE_BREAK:${p.num}]\n${p.text}`).join("\n\n");
    const layoutText = pages.map((p, index) => index === 0 ? p.layoutText : `[PAGE_BREAK:${p.num}]\n${p.layoutText}`).join("\n\n");
    const title = cleanLectureTitle(file.name);
    const extractionErrors = [];
    const candidates = [sequentialText, layoutText].flatMap((text) => {
      try { return [{ text, questions: parseNumberedQuestionBankText(text, title) }]; }
      catch (error) { extractionErrors.push(error); return []; }
    });
    if (!candidates.length) throw extractionErrors[0] || new Error('No complete source question set could be read.');
    // Never splice by ordinal across extraction strategies: a missing question
    // in one numbered section shifts every later ordinal and creates duplicates.
    candidates.sort((a, b) => {
      const keyedA = a.questions.filter((q) => q.correct).length;
      const keyedB = b.questions.filter((q) => q.correct).length;
      return keyedB - keyedA || b.questions.length - a.questions.length || (b.text === layoutText ? 1 : -1);
    });
    deterministicFromPdf = mergePdfQuestionCandidates(candidates.map((candidate) => candidate.questions));
    fullText = candidates[0].text;
  }

  // Some answer-breakdown PDFs are supplied only to key a companion question
  // deck. Allow the uploader to request text extraction without invoking the
  // generic AI parser; the companion merge can then validate every key.
  if (opts?.textOnly) {
    return { questions: [], examTitle: cleanLectureTitle(file.name), totalQuestions: 0, expectedQuestions: null, format: "text", fullText: opts.readBoldAnswerChoices ? pages.map((p,i) => `${i ? `[PAGE_BREAK:${p.num}]\n` : ""}${p.answerLayoutText || p.text}`).join("\n\n") : fullText, chunks: pages.map((p) => ({ text: p.text })) };
  }

  // Explanation handouts have no full exam stems. Handle them before generic
  // extraction so option rationales never become choices or invented vignettes.
  const explanationReview = parseAnswerExplanations(fullText, cleanLectureTitle(file.name));
  if (explanationReview) {
    onProgress?.(`✓ Read ${explanationReview.sourceQuestionCount} explanation summaries; ${explanationReview.questions.length} self-contained review prompts`);
    if (!explanationReview.questions.length) throw new Error("This explanation handout has no self-contained review prompts. Upload the original questions/figures with it.");
    return {
      ...explanationReview, examTitle: cleanLectureTitle(file.name),
      totalQuestions: explanationReview.questions.length, expectedQuestions: explanationReview.questions.length,
      format: "answer-explanations", fullText, chunks: pages.map(p => ({ text: p.text })),
      sourceNotice: "Imported as explanation-based review with abbreviated prompts, not original exam questions. Original clinical vignettes and figures are not present in this handout.",
    };
  }

  const isMadcow = /madcow|m a d c o w/i.test(`${file?.name || ""} ${fullText.slice(0, 600)}`);
  const format = _isText ? "standard" : isMadcow ? "madcow" : detectFormat(pages, fullText);
  const formatLabels = {
    grid: "Grid/table slide format",
    slidedeck: "Slide deck format",
    standard: "Standard question bank format",
    nbme: "NBME style format",
    pairedkey: "Paired school answer-key slides",
    madcow: "Mad Cow question/explanation slides",
    report: "Exam performance report",
  };
  onProgress?.("🔍 Detected: " + (formatLabels[format] || format));
  const reportExpectedQuestionCount = format === "report"
    ? Number(fullText.match(/\bQuestions?\s*:\s*(\d+)/i)?.[1]) || null
    : null;

  const examTitle = cleanLectureTitle(file.name);
  let questions = [];

  const pairedSource = opts.pairedAnswerText ? parsePairedSourceDocuments(fullText, opts.pairedAnswerText) : null;
  const deterministic = pairedSource || (deterministicFromPdf?.length
    ? deterministicFromPdf
    : parseNumberedQuestionBankText(fullText, examTitle));
  const expectedFromKey = expectedQuestionCountFromAnswerKey(fullText);
  if (opts?.requireSourceKeys && _isText && /!\[[^\]]*\]\([^)]+\)/.test(fullText)) {
    throw new Error("This Markdown question bank references external images that are not included in a text upload. Upload the original PDF so RXTrack can preserve its figures.");
  }
  const deterministicKeyedCount = deterministic.filter((question) => question.correct && question.choices?.[question.correct]).length;
  if (opts?.requireSourceKeys && format === "standard" && !expectedFromKey && deterministicKeyedCount < 3) {
    throw new Error("No source answer key was detected. For review summaries or teaching slides, use Upload review sources instead (NB2 import window or lecture Sources & tools). Scored question banks require a printed source answer key; no answers were guessed.");
  }
  if (format === "madcow") {
    questions = parseMadcowPages(pages, examTitle);
    if (questions.length < 10 && !opts?.skipPdf2mdFallback) {
      onProgress?.("🧾 PDF text incomplete — running local pdf2md fallback…");
      try {
        const markdown = await bridgePdf2md(file);
        if (markdown) {
          const mdPages = markdown.split(/(?=!\[\]\(_page_\d+_)/i).map((text, index) => ({ num: index + 1, text, imgCount: /!\[[^\]]*\]\(/.test(text) ? 1 : 0 }));
          const recovered = parseMadcowPages(mdPages, examTitle);
          if (recovered.length > questions.length) questions = recovered;
        }
      } catch (error) { console.warn("pdf2md fallback failed:", error?.message || error); }
    }
    onProgress?.(`✓ Parsed ${questions.length} Mad Cow question/explanation sets locally`);
  } else if (format === "report") {
    questions = parseExamSoftReportQuestions(fullText, examTitle);
    if (questions.length && reportExpectedQuestionCount && questions.length !== reportExpectedQuestionCount) {
      throw new Error(`ExamSoft report contains ${reportExpectedQuestionCount} questions, but only ${questions.length} complete keyed items were extracted. No partial question bank was imported.`);
    }
    onProgress?.(questions.length
      ? `✓ Extracted all ${questions.length} original ExamSoft questions with their answer keys and rationales`
      : "✓ Detected score report; saving grade and category evidence");
  } else if (!opts?.forcePairedKey && !opts?.useLlm && deterministic.length >= 3) {
    onProgress?.(`✓ Parsed ${deterministic.length} questions locally — no AI used`);
    questions = deterministic;
  } else if (format === "pairedkey") {
    questions = await parsePairedKeyFormat(pages, onProgress, examTitle, opts.knownKeys || null);
  } else if (format === "grid") {
    questions = await parseGridFormat(pages, onProgress);
  } else if (format === "slidedeck") {
    questions = await parseSlidedeckFormat(pages, pdf, onProgress);
  } else {
    if (deterministic.length >= 3) {
      onProgress?.("✓ Parsed numbered question bank and answer key");
      questions = deterministic;
    } else {
      onProgress?.("🧠 AI parsing questions...");
      questions = await parseWithAI(fullText, format, onProgress, examTitle);
    }
  }

  questions = attachImagesToExamQuestions(questions.map(q => questionReferencesVisual(q.stem) ? { ...q, hasImage: true, imageDependent: true } : q), slideImages);
  if (format !== "report") questions = attachAdjacentVisualPages(questions, pages);

  if (format === "report" && pdf && questions.some((question) => question.hasImage && question.sourcePage && !question.sourceImageUrl)) {
    // ExamSoft answer reports include the correct option and rationale below
    // each stem. Never attach a complete report page to a practice question.
    // Isolate only the prompt region (stem + any embedded figure/table), ending
    // immediately before the first answer choice. Fail closed if boundaries
    // cannot be identified rather than leaking the answer key.
    for (const question of questions) {
      if (!question.hasImage || !question.sourcePage || question.sourceImageUrl) continue;
      const page = await pdf.getPage(question.sourcePage);
      const viewport = page.getViewport({ scale: 1.35 });
      const textContent = await page.getTextContent();
      const positioned = (textContent.items || []).filter((item) => String(item?.str || "").trim()).map((item, index) => ({
        text: String(item.str).trim(), x: Number(item?.transform?.[4]), y: Number(item?.transform?.[5]),
        size: Math.abs(Number(item?.transform?.[0])) || 10, index,
      }));
      const lines = [];
      for (const item of positioned.sort((a, b) => b.y - a.y || a.x - b.x || a.index - b.index)) {
        let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= Math.max(item.size, ...candidate.items.map((run) => run.size)) * 0.55);
        if (!line) { line = { y: item.y, items: [] }; lines.push(line); }
        line.items.push(item);
      }
      const rows = lines.sort((a, b) => b.y - a.y).map((line) => ({
        y: line.y,
        text: line.items.sort((a, b) => a.x - b.x).map((item) => item.text).join(" ").replace(/\s+/g, " ").trim(),
      }));
      const questionIndex = rows.findIndex((row) => new RegExp(`^${question.num}\\s+`).test(row.text));
      const optionIndex = rows.findIndex((row, index) => index > questionIndex && /^[X>]\s*[A-Z]\s*:/i.test(row.text));
      if (questionIndex < 0 || optionIndex <= questionIndex) {
        throw new Error(`Could not safely isolate the figure/table for ExamSoft question ${question.num}. The report was not imported with a full-page image, to protect its answer key.`);
      }
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
      const top = Math.max(0, Math.floor(viewport.convertToViewportPoint(0, rows[questionIndex].y + 18)[1]));
      const bottom = Math.min(canvas.height, Math.ceil(viewport.convertToViewportPoint(0, rows[optionIndex].y + 9)[1]));
      if (bottom <= top) throw new Error(`Could not safely crop the source exhibit for ExamSoft question ${question.num}.`);
      const crop = document.createElement("canvas");
      crop.width = canvas.width;
      crop.height = bottom - top;
      crop.getContext("2d").drawImage(canvas, 0, top, canvas.width, crop.height, 0, 0, crop.width, crop.height);
      question.sourceImageDataUrl = crop.toDataURL("image/jpeg", 0.9);
    }
  } else if (pdf && questions.some((question) => question.sourceSection && question.hasImage)) {
    for (const question of questions.filter((item) => item.sourceSection && item.hasImage)) {
      const canvases = [];
      const endPage = Math.max(question.sourcePage, Number(question.sourceEndPage) || Number(question.sourceVisualPage) || question.sourcePage);
      for (let pageNumber = question.sourcePage; pageNumber <= endPage; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1.35 });
        const content = await page.getTextContent();
        const text = pdfItemsToLayoutText(content.items);
        let height = viewport.height;
        if (/Questions with Answers/i.test(text)) {
          const heading = content.items.find((item) => /Questions/i.test(item.str));
          if (!heading) throw new Error("Cannot safely hide the answer section in the source figure.");
          height = Math.floor(viewport.convertToViewportPoint(0, heading.transform[5] + Math.abs(heading.transform[0]) * 1.5)[1]);
          if (height <= 0) throw new Error("Source figure overlaps the answer section.");
        }
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        const crop = document.createElement("canvas");
        crop.width = canvas.width;
        crop.height = height;
        crop.getContext("2d").drawImage(canvas, 0, 0);
        canvases.push(crop);
      }
      const combined = document.createElement("canvas");
      combined.width = Math.max(...canvases.map((canvas) => canvas.width));
      combined.height = canvases.reduce((height, canvas) => height + canvas.height, 0);
      let top = 0;
      for (const canvas of canvases) { combined.getContext("2d").drawImage(canvas, 0, top); top += canvas.height; }
      question.sourceImageDataUrl = combined.toDataURL("image/jpeg", 0.82);
      if (!question.sourceImageDataUrl.startsWith("data:image/")) throw new Error(`Could not render the required figure on page ${question.sourcePage}.`);
    }
  } else if (format !== "report" && pdf && questions.some((question) => question.hasImage && question.sourcePage && !question.sourceImageUrl)) {
    const pageData = new Map();
    for (const question of questions) {
      if (!question.hasImage || !question.sourcePage || question.sourceImageUrl) continue;
      const visualPage = Number(question.sourceVisualPage || question.sourcePage);
      if (!pageData.has(visualPage)) {
        const page = await pdf.getPage(visualPage);
        const viewport = page.getViewport({ scale: 1.35 });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        pageData.set(visualPage, canvas.toDataURL("image/jpeg", 0.82));
      }
      question.sourceImageDataUrl = pageData.get(visualPage);
    }
  }

  // A numbered answer key is a stronger completeness signal than an AI
  // parser's self-reported output. Never overwrite a good bank with a silent
  // partial import (the 30-question ExamSoft file previously landed as 17).
  const keyedCount = questions.filter((question) => question.correct && question.choices?.[question.correct]).length;
  const accountedKeys = rows => rows.filter(q => q.correct && q.choices?.[q.correct] || q.sourceKeyReviewStatus === 'visual-choice-labels-missing' && q.sourceKeyCandidate || ['stem-mismatch','key-text-conflict'].includes(q.sourceKeyReviewStatus) && q.sourceKeyCandidate && q.choices?.[q.sourceKeyCandidate]).length;
  if (expectedFromKey && (questions.length < expectedFromKey || accountedKeys(questions) < expectedFromKey)) {
    const recovered = parseNumberedQuestionBankText(fullText, examTitle);
    if (recovered.length >= expectedFromKey && accountedKeys(recovered) >= expectedFromKey) {
      questions = attachImagesToExamQuestions(recovered, slideImages);
      onProgress?.(`✓ Recovered all ${expectedFromKey} questions from the answer key`);
    } else {
      throw new Error(
        `Partial import blocked: the answer key contains ${expectedFromKey} questions, but only ${questions.length} questions and ${keyedCount} keyed answers were extracted. ` +
        `${opts?.useLlm ? "Try again with LLM cleanup off." : "This file was parsed locally; its question/key layout still needs another deterministic rule."}`
      );
    }
  }

  onProgress?.("✓ Extracted " + questions.length + " questions");

  const chunks = pages.map((p) => ({ text: p.text }));

  return {
    questions,
    examTitle,
    totalQuestions: questions.length,
    expectedQuestions: expectedFromKey || (questions.length ? reportExpectedQuestionCount : null),
    format,
    fullText,
    chunks,
    sourceIssues: [...(pairedSource?.sourceIssues || []), ...questions.filter(q=>['stem-mismatch','key-text-conflict','visual-choice-labels-missing'].includes(q.sourceKeyReviewStatus)).map(q=>({questionId:q.id,issue:'source-key-review',message:`${q.sourceSection} Q${q.sourceQuestionNumber}: source wording or visual answer labels need verification; answer held for review.`}))],
    lectureNumber: detectLectureNumber(examTitle || ""),
    lectureTitle: examTitle || "",
  };
}
