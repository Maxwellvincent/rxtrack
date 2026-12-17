import { LabAnnotatedText } from "./LabValue.jsx";
import { ChoiceValue } from "./ChoiceValue.jsx";

function cleanText(text) {
  return String(text || "").replace(/\[PAGE_BREAK(?::\d+)?\]/gi, " ").replace(/\s+/g, " ").trim();
}

function parsedBullets(text) {
  const clean = cleanText(text);
  const sourceChoicePattern = /\bChoice\s+([A-H])\b\s*/gi;
  const sourceMatches = [...clean.matchAll(sourceChoicePattern)];
  if (sourceMatches.length) {
    const bullets = sourceMatches.map((match, index) => ({
      letter: match[1].toUpperCase(),
      body: clean.slice(match.index + match[0].length, sourceMatches[index + 1]?.index ?? clean.length).replace(/^\s*[:–—-]\s*/, "").trim(),
    })).filter((item) => item.body);
    return { lead: clean.slice(0, sourceMatches[0].index).replace(/\bINCORRECT ANSWERS\s*:?\s*$/i, "").trim(), bullets };
  }
  const parts = clean.split(/\s*\(([A-H])\)\s*/);
  const bullets = [];
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const body = String(parts[i + 1] || "").trim();
    if (body) bullets.push({ letter: parts[i], body: cleanText(body) });
  }
  return { lead: String(parts[0] || "").trim(), bullets };
}

function condensedSourcePoint(text, correctText = "") {
  const clean = cleanText(text);
  const sentences = (clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || []).map((part) => part.trim())
    .filter((part) => part.length > 20 && !/^(?:INCORRECT ANSWERS\b|Choice\s+[A-H]\b)/i.test(part));
  if (!sentences.length) return clean.slice(0, 360);
  const answer = String(correctText || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const answerLead = answer.split(" ").filter((word) => word.length > 3).slice(0, 3).join(" ");
  const ranked = sentences.map((sentence, index) => {
    const lower = sentence.toLowerCase();
    let score = Math.max(0, 2 - index * 0.15);
    if (/because|therefore|indicat|result|caus|leads? to|due to|deficien|inactivat|inhibit|increase|decreas|characteriz/i.test(sentence)) score += 3;
    if (answerLead && lower.includes(answerLead)) score += 5;
    if (/incorrect|wrong answer|distractor|however,? (?:the )?(?:other|remaining)/i.test(sentence)) score -= 2;
    return { sentence, index, score };
  });
  const selected = ranked.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 2).sort((a, b) => a.index - b.index).map((item) => item.sentence);
  let summary = selected.join(" ");
  if (summary.length > 460) summary = `${summary.slice(0, 457).replace(/\s+\S*$/, "")}…`;
  return summary;
}

const CHOICE_STOPWORDS = new Set(["which", "following", "other", "about", "their", "there", "these", "those", "would", "could", "should", "being", "after", "before"]);

/** Per-choice reasoning for showing directly under each answer choice, plus the general lead. */
export function choiceNotes({ text, whyWrong, choices = {}, correctLetter, sourceType = null } = {}) {
  const parsed = parsedBullets(text);
  const structured = Object.keys(whyWrong || {}).filter((letter) => letter in choices)
    .map((letter) => ({ letter, body: cleanText(whyWrong[letter]) })).filter((item) => item.body);
  const bullets = structured.length ? structured : parsed.bullets.filter((item) => item.letter in choices);
  const notes = Object.fromEntries(bullets.map(({ letter, body }) => [letter, body]));
  if (correctLetter && !notes[correctLetter] && sourceType === "question-bank" && text) {
    const condensed = condensedSourcePoint(text, choices[correctLetter]);
    if (condensed) notes[correctLetter] = condensed;
  }
  // A source rationale often names a distractor in passing ("Although
  // benzodiazepines can be used…"); that sentence belongs under that choice.
  if (text) {
    const sentences = (cleanText(text).match(/[^.!?]+[.!?]+|[^.!?]+$/g) || []).map((part) => part.replace(/^\s*Explanation:\s*/i, "").trim());
    for (const [letter, value] of Object.entries(choices)) {
      if (notes[letter] || letter === correctLetter || typeof value !== "string") continue;
      const words = value.toLowerCase().match(/[a-z]{5,}/g)?.filter((word) => !CHOICE_STOPWORDS.has(word)) || [];
      if (!words.length) continue;
      const stems = words.map((word) => word.slice(0, Math.max(5, word.length - 2)));
      const hit = sentences.find((sentence) => { const lower = sentence.toLowerCase(); return stems.every((stem) => lower.includes(stem)); });
      if (hit) notes[letter] = hit;
    }
  }
  return { notes, lead: parsed.lead };
}

/** The reasoning note rendered under one answer choice after reveal (symbols + text, never color alone). */
export function ChoiceNote({ note, letter, correctLetter, pickedLetter, aiWritten = false }) {
  if (!note) return null;
  const correct = letter === correctLetter, picked = letter === pickedLetter;
  const label = (correct ? "✓ Why this is right" : picked ? "✕ Why your answer is wrong" : "Why not") + (aiWritten ? " (AI)" : "");
  return <div data-testid={`choice-note-${letter}`} className={`border-t px-3 py-2 text-[13px] leading-relaxed ${correct ? "border-good/30 text-text-1" : picked ? "border-bad/30 text-text-1" : "border-border text-text-2"}`}>
    <span className="mr-1 font-semibold">{label}:</span><LabAnnotatedText text={note} />
  </div>;
}

/** Shared answer reasoning for lecture quizzes, Practice, and submitted Exams. */
// Standard board-level facts the question used that are not on the lecture
// slides. Labelled so the learner can tell them apart from slide content.
export function BoardFactsNote({ facts }) {
  const list = (Array.isArray(facts) ? facts : []).map(String).filter(Boolean);
  if (!list.length) return null;
  return (
    <div data-testid="board-facts" className="rounded border border-border bg-bg-elevated p-2 text-[12px] leading-snug text-text-3">
      <span className="mr-1 rounded bg-panel px-1.5 py-0.5 text-[11px] font-semibold text-text-2">Board fact</span>
      not from your slides:
      <ul className="mt-1 list-disc pl-5">{list.map((fact) => <li key={fact}>{fact}</li>)}</ul>
    </div>
  );
}

export function QuestionExplanation({ text, correctLetter, whyWrong, choices = {}, sourceType = null, selectedLetter = null, notesInline = false, aiWritten = false, boardFacts = [] }) {
  const parsed = parsedBullets(text);
  const structured = Object.keys(whyWrong || {})
    .filter((letter) => letter in choices)
    .sort()
    .map((letter) => ({ letter, body: cleanText(whyWrong[letter]) }));
  const bullets = structured.length ? structured : parsed.bullets;
  const correctReason = bullets.find(item => item.letter === correctLetter)?.body || "";
  const selectedContrast = selectedLetter !== correctLetter ? bullets.find(item => item.letter === selectedLetter) : null;
  const isSourceBank = sourceType === "question-bank";
  const condensed = isSourceBank ? condensedSourcePoint(text, choices[correctLetter]) : "";
  const primaryCorrectReason = isSourceBank ? (condensed || correctReason || parsed.lead) : (parsed.lead || correctReason);

  if (notesInline) {
    // Per-choice reasoning already sits under each choice; keep only the general point.
    const inlineNotes = choiceNotes({ text, whyWrong, choices, correctLetter, sourceType }).notes;
    const general = parsed.lead && parsed.lead !== inlineNotes[correctLetter] ? parsed.lead : (!Object.keys(inlineNotes).length ? cleanText(text) : "");
    if (!general && !isSourceBank && !boardFacts?.length) return null;
    return (
      <div className="space-y-2 rounded border-l-2 border-accent bg-panel p-3 text-[14px] leading-relaxed text-text-2">
        {aiWritten && <div className="text-[11px] font-semibold text-text-3">AI-written rationale · not from the school key</div>}
        {general && <div data-testid="general-explanation"><LabAnnotatedText text={general} className="block" /></div>}
        <BoardFactsNote facts={boardFacts} />
      </div>
    );
  }
  return (
    <div className="space-y-2 rounded border-l-2 border-accent bg-panel p-3 text-[14px] leading-relaxed text-text-2">
      {aiWritten && <div className="text-[11px] font-semibold text-text-3">AI-written rationale · not from the school key</div>}
      {primaryCorrectReason && <div data-testid="correct-answer-reason" className="rounded border border-good/30 bg-bg-elevated p-2.5">
        <div className="mb-1 font-semibold text-text-1">Why {correctLetter} is correct</div>
        <LabAnnotatedText text={primaryCorrectReason} className="block" />
      </div>}
      {selectedContrast && <div data-testid="selected-answer-reason" className="rounded border border-bad/30 bg-bg-elevated p-2.5">
        <div className="mb-1 font-semibold text-text-1">Why your answer ({selectedLetter}) is incorrect</div>
        <LabAnnotatedText text={selectedContrast.body} className="block" />
      </div>}
      {bullets.length > 0 && !isSourceBank && (
        <details className="rounded border border-border/60 bg-bg-elevated p-2.5">
        <summary className="cursor-pointer font-semibold text-text-2">Compare answer choices</summary>
        <ul className="flex flex-col gap-2 border-t border-border/40 pt-2" aria-label="Answer-choice reasoning">
          {bullets.map(({ letter, body }) => {
            const correct = letter === correctLetter;
            return (
              <li key={letter} className="flex items-start gap-2 rounded border border-border/70 bg-bg-elevated p-2.5">
                <span className={`mt-0.5 shrink-0 rounded border border-border bg-bg px-1.5 py-0.5 font-mono text-[11px] font-bold ${correct ? "text-good" : "text-text-3"}`}>
                  {correct ? "✓" : "✕"} {letter}
                </span>
                <span className="flex-1">
                  {choices[letter] && <strong className="text-text-1"><ChoiceValue value={choices[letter]} table={choices[letter] && typeof choices[letter] === "object"} /> — </strong>}
                  <LabAnnotatedText text={body} className={correct ? "text-text-2" : "text-text-3"} />
                </span>
              </li>
            );
          })}
        </ul>
        </details>
      )}
      {isSourceBank && (parsed.lead || bullets.length > 0) && <details className="rounded border border-border/60 bg-bg-elevated p-2.5">
        <summary className="cursor-pointer font-semibold text-text-2">Full source rationale{bullets.length ? " and choice notes" : ""}</summary>
        {parsed.lead && <div className="mt-2"><LabAnnotatedText text={parsed.lead} className="block" /></div>}
        {bullets.length > 0 && <ul className="mt-2 flex flex-col gap-2 border-t border-border/40 pt-2" aria-label="Answer-choice reasoning">
          {bullets.map(({ letter, body }) => <li key={letter} className="flex items-start gap-2 rounded border border-border/70 bg-bg p-2.5">
            <span className={`mt-0.5 shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[11px] font-bold ${letter === correctLetter ? "text-good" : "text-text-3"}`}>{letter === correctLetter ? "✓" : "✕"} {letter}</span>
            <span className="flex-1">{choices[letter] && <strong className="text-text-1"><ChoiceValue value={choices[letter]} table={choices[letter] && typeof choices[letter] === "object"} /> — </strong>}<LabAnnotatedText text={body} className="text-text-2" /></span>
          </li>)}
        </ul>}
      </details>}
      <BoardFactsNote facts={boardFacts} />
    </div>
  );
}
