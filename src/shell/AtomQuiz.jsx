import {ConnectionFeedback} from '../ui/ConnectionFeedback.jsx';
import {HelpMeReason} from '../ui/HelpMeReason.jsx';
import {assistanceFields,compactCoachState} from '../engine/practiceAssistance.js';
import { hasReusableQuestionReview } from "../engine/questionReuse.js";
import { questionLearningContext, missContextForAnswer } from "../engine/learningLoop.js";
import { LearningGapNote } from "../ui/LearningGapNote.jsx";
import * as questionRatingsStore from "../stores/questionRatings.js";
import { QuestionExplanation, ChoiceNote, choiceNotes } from "../ui/QuestionExplanation.jsx";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "../ui/Button.jsx";
import { advanceOnEnter } from "../ui/nextQuestion.js";
import { highlightRanges, sameHighlight } from "../ui/highlightRanges.js";
import { classify, atomsToReview } from "../engine/calibration.js";
import { appendCalibration } from "../engine/calibrationStore.js";
import { recordAnswer } from "../stores/lectureQuestionStats.js";
import { recordAtomAnswer } from "../stores/atomProgress.js";
import { quizAnswerKey, questionHistory } from "../engine/questionHistory.js";
import { ExplainOtherChoicesButton, mergeAiChoiceNotes } from "../ui/ExplainOtherChoices.jsx";
import { questionEvidenceKey, read as readLearnerEvidence, recordEvidenceAwait, recordReflection, recordSelfCheck } from "../stores/learnerEvidence.js";
import { CoverOptions, PredictionCheck, ReasoningToggle } from "./features/exam/CoverOptions.jsx";
import { coverAnswerEntry, readCoverPreference, selfCheckObjectiveIds, shouldCoverOptions, writeCoverPreference } from "../engine/activeRecall.js";
import { classifyLeadIn, ERROR_REASONS } from "./features/exam/questionReading.js";
import * as objectivesStore from "../stores/blockObjectives.js";
import { recordObjectiveAttempt, selectBlockObjectives, storageKeyFor, toEntry } from "./logic/objectives.js";
import * as generatedQuestionsStore from "../stores/generatedQuestions.js";
import { LabAnnotatedText } from "../ui/LabValue.jsx";
import { useFocusHudSignal } from "./hooks/useFocusHudSignal.js";
import { recordAttempt as recordMentalModelAttempt } from "../stores/mentalModelImpact.js";
import { QuestionQualityRating } from "../ui/QuestionQualityRating.jsx";
import { ChoiceValue, hasTableChoices } from "../ui/ChoiceValue.jsx";
import { classifyQuestionOrder, hasCurrentReasoningAudit, QUESTION_ORDER_LABELS } from "../engine/questionOrder.js";
import { orderedChoiceEntries } from "./features/exam/choiceOrder.js";
import { AtomQuizReview, recordForQuestion } from "./AtomQuizReview.jsx";

const nowMs = () => Date.now();

const CONF = [
  { level: 1, label: "Guess" },
  { level: 2, label: "Unsure" },
  { level: 3, label: "Leaning" },
  { level: 4, label: "Confident" },
  { level: 5, label: "Certain" },
];

const GAP = {
  "confident-right": { text: "Right — and you were sure. Solid.", cls: "text-good" },
  "confident-wrong": { text: "Wrong — but you were sure. ⚠ Landmine.", cls: "text-bad font-bold" },
  "unsure-right": { text: "Right — though you weren't sure.", cls: "text-good" },
  "unsure-wrong": { text: "Wrong — and you knew you weren't sure.", cls: "text-bad" },
};

// Calibrated quiz over atom-generated questions: pick → rate confidence → reveal
// gap. Confidence logs to the block's calibration record; session ends with the
// accuracy-by-confidence curve + landmine list.
export function AtomQuiz({ questions, blockId = "lecture-extract", blockName = "", lectureTitle = "", lectureNumber = null, lectureId = null, userId, onDone, onExit, onReviewAtom, onAnswer, onCheckpoint, initialState = null, expectedCount = null, preparing = false, onPrepareMore = null, preparationError = null, objectiveReport = null, sessionKey = null }) {
  const [assistance,setAssistance]=useState(()=>initialState?.assistance || {});
  const [attemptHistory, setAttemptHistory] = useState(null);
  const [, setChoiceNotesRevision] = useState(0);
  const assistanceRef=useRef(assistance);
  const [coachBusy,setCoachBusy]=useState({});
  const [evidenceSaveError,setEvidenceSaveError]=useState('');
  const [i, setI] = useState(() => Math.max(0, Number(initialState?.i) || 0));
  const [picked, setPicked] = useState(() => initialState?.picked ?? null);
  const [confidence, setConfidence] = useState(() => initialState?.confidence ?? null);
  const [records, setRecords] = useState(() => Array.isArray(initialState?.records) ? initialState.records : []);
  const [done, setDone] = useState(false);
  // Index of an earlier, answered question being looked at read-only; null = the live question.
  const [reviewIndex, setReviewIndex] = useState(null);
  const [crossed, setCrossed] = useState(() => new Set(initialState?.crossed || [])); // letters eliminated by user
  const [errorReason, setErrorReason] = useState(() => initialState?.errorReason ?? null);
  // Covered options: predictions keyed by question index, saved with the quiz checkpoint.
  const [covers, setCovers] = useState(() => initialState?.covers || {});
  const [coverOn, setCoverOn] = useState(() => readCoverPreference());
  const questionStartedAtRef = useRef(null);
  const evidenceSessionId = useId();
  const evidenceSessionKeyRef = useRef(sessionKey || `quiz:${lectureId || blockId}:${evidenceSessionId}`);
  useEffect(() => { questionStartedAtRef.current = nowMs(); }, [i]);
  const currentIndex = Math.min(i, Math.max(0, questions.length - 1));
  const presentedStem = !done ? questions[currentIndex]?.stem : null;
  useEffect(() => {
    if (lectureId && presentedStem) generatedQuestionsStore.recordPresentation(userId, lectureId, presentedStem);
  }, [lectureId, userId, presentedStem]);

  // Keyed by stem (same key generatedQuestions dedupes on) — select text in
  // the stem to mark it, like underlining on a real exam. Seeded from
  // this quiz session only. New quizzes should not silently reopen old marks;
  // newly made marks are still saved for later reference.
  const [highlights, setHighlights] = useState(() => initialState?.highlights || {});
  const checkpoint = useMemo(() => ({ i, picked, confidence, records, crossed: [...crossed], errorReason, highlights, assistance, covers }), [i, picked, confidence, records, crossed, errorReason, highlights, assistance, covers]);
  const checkpointRef = useRef(checkpoint);
  useEffect(() => { checkpointRef.current = checkpoint; onCheckpoint?.(checkpoint); }, [checkpoint, onCheckpoint]);
  useEffect(() => () => onCheckpoint?.(checkpointRef.current), [onCheckpoint]);

  useFocusHudSignal("questions", questions[currentIndex]?.topic ?? null, { enabled: !done });

  const onHighlight = useCallback(
    (stem, phrase) => {
      setHighlights((prev) => {
        const existing = highlightRanges(stem, prev[stem]);
        if (existing.some(h => sameHighlight(h, phrase))) return prev;
        return { ...prev, [stem]: [...existing, phrase] };
      });
      if (lectureId) generatedQuestionsStore.addHighlight(userId, lectureId, stem, phrase);
    },
    [lectureId, userId]
  );

  const removeHighlight = (stem, range) => {
    const next = range ? highlightRanges(stem, highlights[stem]).filter(h => !sameHighlight(h, range)) : [];
    setHighlights(prev => ({ ...prev, [stem]: next }));
    if (lectureId) generatedQuestionsStore.setHighlights(userId, lectureId, stem, next);
  };

  if (done) return <Summary records={records.filter(r => !questionRatingsStore.isExcluded(userId, r))} onExit={onExit} onReviewAtom={onReviewAtom} objectiveReport={objectiveReport} />;

  const q = questions[currentIndex];
  if (!q) {
    return (
      <div className="rounded-lg border border-border bg-bg-elevated p-4 text-sm text-text-2">
        <div className="font-semibold text-text-1">This quiz has no available question.</div>
        <div className="mt-1">The question set changed while the page was updating. Return to the lecture and start the quiz again.</div>
        <Button className="mt-3" onClick={onExit}>Back to lecture</Button>
      </div>
    );
  }
  const displayedTotal = preparing ? Math.max(questions.length, Number(expectedCount) || 0) : questions.length;
  const missingCount = Math.max(0, (Number(expectedCount) || 0) - questions.length);
  const revealed = confidence != null;
  // Earlier answers to this exact question, captured before this answer was recorded.
  const pastAttempts = revealed && attemptHistory?.index === currentIndex ? attemptHistory.value : null;
  const sourceNotes = revealed ? choiceNotes({ text: q.explanation, whyWrong: q.whyWrong, choices: q.choices, correctLetter: q.correct, sourceType: q.sourceType }).notes : {};
  const { notes: revealedNotes, aiLetters } = revealed ? mergeAiChoiceNotes(q, sourceNotes) : { notes: {}, aiLetters: new Set() };
  const correct = revealed && picked === q.correct;
  const quadrant = revealed ? classify({ confidence, correct }) : null;
  const coverEntry = covers[currentIndex] || null;
  const covered = shouldCoverOptions({ session: { format: "practice", status: "in_progress" }, question: { ...q, coverAnswer: coverEntry }, picked: revealed ? "revealed" : picked, enabled: coverOn });
  const recordCover = (patch) => setCovers(previous => ({ ...previous, [currentIndex]: coverAnswerEntry(previous[currentIndex], patch) }));

  const rate = (level) => {
    if (picked == null || revealed || coachBusy[currentIndex]) return;
    const help=assistanceRef.current[currentIndex] || {};
    const assisted=help.used===true;
    const helpFields=assistanceFields({assistance:help});
    const isCorrect = picked === q.correct;
    const responseMs = nowMs() - questionStartedAtRef.current;
    setConfidence(level);
    const answerAt=nowMs();
    const answerKey=quizAnswerKey(q);
    setAttemptHistory({ index: currentIndex, value: questionHistory(readLearnerEvidence(userId)?.evidenceJournal || [], questionEvidenceKey(answerKey)) });
    const answerEventId=`quiz:${evidenceSessionKeyRef.current}:${currentIndex}:${questionEvidenceKey(answerKey)}`;
    const rec = {
      ...helpFields,
      questionIndex: currentIndex, picked,
      eventId:answerEventId,ts:answerAt,lectureId, blockId, sessionKey: evidenceSessionKeyRef.current,
      questionKey: answerKey,
      learningContext: questionLearningContext(q, picked),
      objectiveFacetId:q.objectiveFacetId || null,objectivePartId:q.objectivePartId || null,objectivePartIds:Array.isArray(q.objectivePartIds)?q.objectivePartIds:[],sourceRelationshipIds:q.sourceRelationshipIds || [],relationshipSourceVersion:q.relationshipSourceVersion || null,
      concept: q.topic || q.stem.slice(0, 60),
      stem: q.stem.slice(0, 100),
      confidence: level,
      correct: isCorrect,
      atomKey: q.atomKey || null,
      objectiveIds: q.objectiveIds || [],
      objectiveTexts: q.objectiveTexts || [],
      responseMs,
      taskType: q.taskType || classifyLeadIn(q.stem),
      orderLevel: q.orderLevel || classifyQuestionOrder(q),
      reasoningVerified: hasCurrentReasoningAudit(q),
      difficulty: q.difficulty || null,
    };
    appendCalibration(userId, blockId, rec);
    const evidenceQuestionKey = questionEvidenceKey(answerKey);
    const priorObjectiveEvidence = readLearnerEvidence(userId)?.objectives || {};
    const newEvidenceObjectiveIds = (q.objectiveIds || []).filter((objectiveId) =>
      ![...(priorObjectiveEvidence[objectiveId]?.questionKeys || []),...(priorObjectiveEvidence[objectiveId]?.assistedQuestionKeys||[])].includes(evidenceQuestionKey)
    );
    recordEvidenceAwait(userId, {
      ...helpFields,
      eventId:answerEventId,at:answerAt,source: "quiz",
      sessionKey: evidenceSessionKeyRef.current,
      blockId,
      lectureId,
      objectiveIds: q.objectiveIds || [],
      questionKey: evidenceQuestionKey,
      atomKey: q.atomKey || null,
      correct: isCorrect,
      confidence: level,
      sourceConceptKeys: q.sourceConceptKeys || [],
      objectiveFacetId:q.objectiveFacetId || null,objectivePartId:q.objectivePartId || null,objectivePartIds:Array.isArray(q.objectivePartIds)?q.objectivePartIds:[],sourceRelationshipIds:q.sourceRelationshipIds || [],relationshipSourceVersion:q.relationshipSourceVersion || null,
      difficulty: q.difficulty || null,
      learningContext: missContextForAnswer(q,picked,isCorrect,assisted),
      misconception: !isCorrect ? (level >= 4 ? "landmine" : "knowledge-gap") : null,
      responseMs,
      taskType: q.taskType || classifyLeadIn(q.stem),
      orderLevel: q.orderLevel || classifyQuestionOrder(q),
      reasoningVerified: hasCurrentReasoningAudit(q),
      ...(q.crossLecture ? { crossLecture: true } : {}),
      ...(q.crossLecture && q.secondaryObjectiveIds?.length ? { secondaryObjectiveIds: q.secondaryObjectiveIds, secondaryLectureId: q.crossLecture.partnerLectureId || null } : {}),
      ...(covers[currentIndex] ? { recallAttempted: Boolean(covers[currentIndex].prediction) } : {}),
    }).catch(error=>setEvidenceSaveError(error.message));
    // Source-grounded fallbacks preserve access when AI generation is unavailable,
    // but foundational recognition is not equivalent to an independently reviewed
    // ExamSoft-style objective test and must not graduate objective mastery.
    if (!assisted && blockId && newEvidenceObjectiveIds.length && q.generationMode !== "grounded-fallback" && q.qualityAudit?.status !== "local-validated") {
      const objectiveMap = objectivesStore.read(userId) || {};
      let blockObjectives = selectBlockObjectives(objectiveMap, blockId);
      for (const objectiveId of [...new Set(newEvidenceObjectiveIds)]) {
        blockObjectives = recordObjectiveAttempt(blockObjectives, objectiveId, isCorrect, new Date());
      }
      const storeKey = storageKeyFor(objectiveMap, blockId);
      objectivesStore.write(userId, { ...objectiveMap, [storeKey]: toEntry(objectiveMap[storeKey], blockObjectives) });
    }
    // Counted at reveal, not at "next": leaving the round here still cost you the question, so
    // the lecture's total has to reflect it.
    if (lectureId) {
      recordAnswer(userId, lectureId, isCorrect);
      if (!assisted) generatedQuestionsStore.recordUse(userId, lectureId, q.stem, isCorrect);
      if (!assisted) recordMentalModelAttempt(userId, lectureId, {
        correct: isCorrect,
        responseMs,
        difficulty: q.difficulty || null,
        taskType: q.taskType || classifyLeadIn(q.stem),
        orderLevel: q.orderLevel || classifyQuestionOrder(q),
      reasoningVerified: hasCurrentReasoningAudit(q),
        stem: q.stem,
      });
      // Only questions generated one-per-atom carry an exact atomKey (Quiz mode's free-form
      // generator doesn't, yet) — no atomKey means no mastery claim gets made on its behalf.
      if (!assisted && q.atomKey) recordAtomAnswer(userId, lectureId, q.atomKey, isCorrect, { ...q, picked, confidence: level });
    }
    onAnswer?.({ correct: isCorrect, question: q, confidence: level, responseMs });
    setRecords((prev) => [...prev, rec]);
  };

  const next = () => {
    if (preparing && currentIndex + 1 >= questions.length) return;
    if (currentIndex + 1 >= questions.length) {
      setDone(true);
      const eligibleRecords = records.filter(r => !questionRatingsStore.isExcluded(userId, r));
      const correctCount = eligibleRecords.filter((r) => r.correct).length;
      const confSum = eligibleRecords.reduce((s, r) => s + (r.confidence || 0), 0);
      const avgConfidence = eligibleRecords.length ? confSum / (eligibleRecords.length * 5) : 0; // normalize 1-5 → 0-1
      const hasLandmines = eligibleRecords.some((r) => !r.correct && r.confidence >= 4);
      onDone?.({ correct: correctCount, total: eligibleRecords.length, avgConfidence, hasLandmines, records: eligibleRecords, allRecords: records });
      return;
    }
    setI(currentIndex + 1); setPicked(null); setConfidence(null); setCrossed(new Set()); setErrorReason(null);
  };

  // Looking back at an answered question never changes the live one.
  if (reviewIndex != null && questions[reviewIndex]) {
    return (
      <div className="quiz-surface mb-5 space-y-3">
        <div className="quiz-header">
          <div className="quiz-context"><span className="quiz-kicker">Active quiz · review</span><span className="quiz-context-title">{lectureTitle}</span></div>
          <div className="quiz-header-actions"><span className="quiz-count">{reviewIndex + 1}<span>/{displayedTotal}</span></span></div>
        </div>
        <AtomQuizReview question={questions[reviewIndex]} record={recordForQuestion(records, reviewIndex)} index={reviewIndex} total={displayedTotal}
          canPrev={reviewIndex > 0} canNext
          onPrev={() => setReviewIndex(reviewIndex - 1)}
          onNext={() => setReviewIndex(reviewIndex + 1 >= currentIndex ? null : reviewIndex + 1)}
          onBack={() => setReviewIndex(null)} />
      </div>
    );
  }

  return (
    <div className="quiz-surface mb-5 space-y-3" onKeyDown={(event) => advanceOnEnter(event, next, revealed)}>
      <div className="quiz-header">
        <div className="quiz-context" title={[blockName, lectureTitle].filter(Boolean).join(" · ")}>
          <span className="quiz-kicker">Active quiz</span>
          <span className="quiz-context-title">
          {blockName && <span className="text-text-3">{blockName} · </span>}
          {lectureNumber != null && <span className="text-text-3">Lecture {lectureNumber} · </span>}
          {lectureTitle && <span className="text-text-1">{lectureTitle} · </span>}
          {q.generationMode === "grounded-fallback" ? "Foundational lecture check" : "Objective quiz — recognition & application"}
          {q.orderLevel && <span className="ml-2 text-text-3">· {QUESTION_ORDER_LABELS[q.orderLevel]}</span>}
          </span>
        </div>
        <div className="quiz-header-actions">
          {currentIndex > 0 && <button type="button" className="quiz-save-button" onClick={() => setReviewIndex(currentIndex - 1)}>← Prev</button>}
          <span className="quiz-count">{currentIndex + 1}<span>/{displayedTotal}</span></span>
          {preparing && <span className="quiz-preparing"> · preparing more</span>}
          {onExit && <button type="button" onClick={() => { onCheckpoint?.(checkpointRef.current); onExit(); }} className="quiz-save-button">Save & leave</button>}
        </div>
      </div>
      <div
        className="quiz-progress-track h-1.5 overflow-hidden rounded-full bg-panel"
        role="progressbar"
        aria-label="Quiz progress"
        aria-valuemin={1}
        aria-valuemax={displayedTotal}
        aria-valuenow={currentIndex + 1}
      >
        <div
          className="h-full rounded-full bg-accent transition-[width]"
          style={{ width: `${((currentIndex + 1) / displayedTotal) * 100}%` }}
        />
      </div>
      {evidenceSaveError&&<p role="alert" className="text-sm text-bad">Progress could not sync: {evidenceSaveError}. Return to Today when connected to check and recover saved answer history.</p>}
      <div className="quiz-question-card rounded-lg border border-border bg-bg-elevated p-3">
        {q.sourceType === "question-bank" && <p className="mb-2 text-xs text-text-3">Original school question · {q.sourceFile}</p>}
        {q.generationMode === "grounded-fallback" && (
          <div className="mb-2 rounded border border-border bg-panel px-3 py-2 text-xs text-text-2">
            Source-grounded fallback · reinforces lecture recall, but does not count as an ExamSoft-style objective test.
          </div>
        )}
        {/* Stimulus first, the way a real Step 1 item presents it: read the tissue, then the
            stem. No caption — the label would answer the question. */}
        {q.image?.url && (
          <img
            src={q.image.url}
            alt="Histologic image accompanying this question"
            loading="lazy"
            className="mb-2 max-h-64 w-full rounded-lg border border-border bg-panel object-contain"
          />
        )}
        <div className="mb-2 flex justify-end"><ReasoningToggle on={coverOn} onChange={on => { setCoverOn(on); writeCoverPreference(on); }} /></div>
        <div className="quiz-stem-wrap">
        <LabAnnotatedText
          text={q.stem}
          className="quiz-stem mb-2 block text-sm text-text-1"
          highlights={highlights[q.stem]}
          onHighlight={(phrase) => onHighlight(q.stem, phrase)}
          onRemoveHighlight={(range) => removeHighlight(q.stem, range)}
        />
        {!!highlights[q.stem]?.length && <button className="quiz-clear-highlights mb-2 min-h-9 text-xs text-text-2 underline" onClick={() => removeHighlight(q.stem, null)}>Clear highlights</button>}
        </div>
        {!revealed && <HelpMeReason key={`${currentIndex}:${q.id || q.stem}`} question={{...q,lectureId:q.lectureId||lectureId,blockId}} userId={userId} initialState={assistance[currentIndex]?.coach} onBusy={value=>setCoachBusy(previous=>({...previous,[currentIndex]:value}))}
          onAssist={async()=>{
            const prior=assistanceRef.current[currentIndex] || {};
            const next={...assistanceRef.current,[currentIndex]:{...prior,used:true,kind:'help-me-reason',turns:(prior.turns||0)+1}};
            assistanceRef.current=next;setAssistance(next);
            checkpointRef.current={...checkpointRef.current,assistance:next};
            const saved=await onCheckpoint?.(checkpointRef.current);
            if(saved===false)throw Error("Could not save assisted-practice status. Retry when connected.");
          }} onState={coach=>{
            const next={...assistanceRef.current,[currentIndex]:{...assistanceRef.current[currentIndex],coach:compactCoachState(coach)}};
            assistanceRef.current=next;setAssistance(next);checkpointRef.current={...checkpointRef.current,assistance:next};return onCheckpoint?.(checkpointRef.current);
          }} />}
        {revealed && assistance[currentIndex]?.used && <p className="mb-2 text-xs text-accent-text">Assisted answer · does not establish independent readiness.</p>}
        {covered && <CoverOptions key={`cover:${currentIndex}:${q.id || q.stem}`} question={q} onCommit={text => recordCover({ prediction: text })} onSkip={() => recordCover({ skipped: true })} onDisable={() => { setCoverOn(false); writeCoverPreference(false); }} />}
        {/* Per-choice reasoning shows under each choice once revealed. */}
        <div className="quiz-choice-list flex flex-col gap-1.5" hidden={covered}>
          {orderedChoiceEntries(q.choices).map(([letter, txt]) => {
            const isPicked = picked === letter;
            const isCrossed = !revealed && crossed.has(letter);
            const borderCls = !revealed
              ? isCrossed
                ? "border-border opacity-40 cursor-pointer"
                : isPicked
                  ? "border-accent"
                  : "border-border hover:border-border-strong cursor-pointer"
              : letter === q.correct
                ? "border-good"
                : isPicked
                  ? "border-bad"
                  : "border-border opacity-60";
            return (
              <div key={letter} className="flex flex-col">
              <div className="quiz-choice-row flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={revealed}
                  onClick={() => !revealed && !isCrossed && setPicked(isPicked ? null : letter)}
                  aria-pressed={isPicked}
                  className={"quiz-choice flex flex-1 items-center gap-2 rounded-lg border bg-bg px-3 py-2 text-left text-xs text-text-1 " + borderCls}
                >
                  <span className="quiz-choice-letter font-mono text-text-3">{letter}</span>
                  <span className={isCrossed ? "quiz-choice-copy line-through text-text-3 flex-1" : "quiz-choice-copy flex-1"}><ChoiceValue value={txt} columns={q.choiceColumns || []} table={hasTableChoices(q)} /></span>
                  {isPicked && !revealed && <span className="rounded bg-accent px-2 py-0.5 text-[10px] font-bold text-white">SELECTED</span>}
                  {revealed && letter === q.correct && <span className="rounded border-2 border-good bg-bg px-2 py-0.5 text-[10px] font-black text-text-1">✓ CORRECT</span>}
                  {revealed && isPicked && letter !== q.correct && <span className="rounded border-2 border-bad bg-bg px-2 py-0.5 text-[10px] font-black text-text-1">✕ YOUR ANSWER</span>}
                </button>
                {/* Cross-out toggle — only before reveal */}
                {!revealed && (
                  <button
                    onClick={() => setCrossed((prev) => {
                      const next = new Set(prev);
                      next.has(letter) ? next.delete(letter) : next.add(letter);
                      // Unselect if crossing out the picked answer
                      if (next.has(letter) && picked === letter) setPicked(null);
                      return next;
                    })}
                    aria-label={`${isCrossed ? "Restore" : "Eliminate"} answer ${letter}`}
                    aria-pressed={isCrossed}
                    title={`${isCrossed ? "Restore" : "Eliminate"} answer ${letter}`}
                    className={[
                      "flex h-9 w-9 flex-shrink-0 items-center justify-center rounded border font-mono text-[12px] transition-colors",
                      isCrossed
                        ? "border-border bg-panel text-text-2 hover:border-border-strong"
                        : "border-border text-text-3 hover:border-border-strong hover:text-bad",
                    ].join(" ")}
                  >
                    {isCrossed ? "↩" : "✕"}
                  </button>
                )}
              </div>
              {revealed && <div className="mx-1 rounded-b-lg border border-t-0 border-border bg-bg-elevated"><ChoiceNote note={revealedNotes[letter]} letter={letter} correctLetter={q.correct} pickedLetter={picked} aiWritten={aiLetters.has(letter)} /></div>}
              </div>
            );
          })}
        </div>

        {picked != null && !revealed && (
          <div className="quiz-confidence mt-3 rounded-lg border border-border-strong bg-panel p-2">
            <div className="mb-1.5 font-mono text-[12px] uppercase tracking-wider text-text-3">How sure? (1–5)</div>
            <div className="flex gap-1.5">
              {CONF.map((c) => (
                <button key={c.level} onClick={() => rate(c.level)}
                  className="flex flex-1 flex-col items-center rounded-lg border border-border py-1.5 hover:border-accent">
                  <span className="font-mono text-xs text-text-1">{c.level}</span>
                  <span className="text-[13px] text-text-3">{c.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {revealed && (
          <div className="quiz-feedback mt-3 space-y-2">
            <PredictionCheck question={q} entry={coverEntry} onSelfCheck={value => { recordCover({ selfCheck: value }); recordSelfCheck(userId, { questionKey: quizAnswerKey(q), objectiveIds: selfCheckObjectiveIds(q), check: value }); }} />
            <ExplainOtherChoicesButton question={q} notes={revealedNotes} onDone={() => setChoiceNotesRevision((value) => value + 1)} />
            <div className={"quiz-result text-xs " + (GAP[quadrant]?.cls || "")}>
              {correct ? "✓ " : "✕ "}{assistance[currentIndex]?.used ? (correct?"Correct after guidance — check a fresh case later.":"This connection still needs repair.") : GAP[quadrant]?.text}
            </div>
            {/* The atom/concept this question was testing — named here, not just buried in
                the end-of-quiz landmine list, so a miss tells you what to go re-study while
                the question is still on screen. Falls back to nothing rather than the stem:
                a topic-less label is worse than no label. */}
            <div className="text-xs text-text-2" data-testid="question-history">
              {pastAttempts
                ? <>Seen before: {pastAttempts.count}× · <span className="font-mono">{pastAttempts.results.map((ok) => ok ? "✓" : "✕").join(" ")}</span> · {pastAttempts.correct}/{pastAttempts.count} correct{pastAttempts.lastAt ? ` · last ${new Date(pastAttempts.lastAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}</>
                : "First time you've answered this question."}
            </div>
            {q.topic && q.topic !== "Uploaded" && q.topic !== "Exam Review" && (
              <div className="font-mono text-[11px] uppercase tracking-wider text-text-3">
                Concept: <span className="font-semibold text-text-1 normal-case tracking-normal">{q.topic}</span>
              </div>
            )}
            {(q.explanation || Object.keys(q.whyWrong || {}).length > 0) && (
              <QuestionExplanation
                notesInline
                selectedLetter={picked}
                sourceType={q.sourceType}
                text={q.explanation}
                correctLetter={q.correct}
                whyWrong={q.whyWrong}
                choices={q.choices}
              />
            )}
            <ConnectionFeedback question={q} userId={userId} lectureId={lectureId} blockId={blockId} />
            {!correct && <LearningGapNote key={q.questionKey || q.id || currentIndex} userId={userId} question={q} blockId={blockId} lectureId={lectureId} />}
            <details key={`review-tools-${currentIndex}-${q.id}`} className="text-sm">
              <summary className="cursor-pointer py-2 text-text-3 hover:text-text-1">Review tools · optional</summary>
              <div className="mt-2 space-y-2">
            {q.reasoningAudit?.status === "verified" && (
              <details className="rounded border border-border p-3 text-sm" data-testid="verified-reasoning">
                <summary className="cursor-pointer font-semibold">Reasoning chain</summary>
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-text-2">
                  {q.reasoningAudit.steps.map((step, index) => <li key={index}>{step}</li>)}
                </ol>
                <p className="mt-2 text-xs text-text-3">{q.sourceType === "question-bank" ? `Original school question from ${q.sourceFile || "your uploaded bank"}. Its source key is preserved; it has not been relabeled as independently reviewed advanced practice.` : hasReusableQuestionReview(q) ? "Checked against this lecture’s source and the current reasoning standard." : "This saved question used an earlier review standard. Fresh quizzes use the updated checks."}</p>
              </details>
            )}
            <QuestionQualityRating userId={userId} question={{...q, lectureId:q.lectureId || lectureId}} />
            <div className="rounded border border-border p-3 text-sm">
              <strong>{q.generationMode === "grounded-fallback" ? "School objective supported" : "School objective practiced"}</strong>
              {q.objectiveTexts?.length ? q.objectiveTexts.map(o => <p key={o.id}>{o.code ? `${o.code} ` : ""}{o.text}</p>)
                : q.objectiveIds?.length ? <p className="text-text-2">Linked to this lecture's school objective. The internal ID is intentionally hidden.</p>
                : <p className="text-text-2">No objective link recorded for this question. Atom practice alone does not establish objective coverage.</p>}
            </div>
            {!correct && (
              <div className="rounded-lg border border-border bg-panel p-2.5">
                <div className="mb-2 font-mono text-[12px] font-bold text-text-2">What most caused this miss?</div>
                <div className="flex flex-wrap gap-1.5">
                  {ERROR_REASONS.map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        if (errorReason === value) return;
                        recordReflection(userId, value, errorReason, q.questionKey || q.poolId || q.id || q.questionId || `stem:${q.stem || ""}`);
                        setErrorReason(value);
                      }}
                      aria-pressed={errorReason === value}
                      className={`rounded border px-2 py-1 text-[12px] ${errorReason === value ? "border-accent text-text-1" : "border-border text-text-3 hover:text-text-1"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
              </div>
            </details>
            {!preparing && missingCount > 0 && currentIndex + 1 >= questions.length && (
              <div role="status" className="rounded-lg border border-border bg-bg-elevated p-3 text-sm text-text-2">
                <p>You’ve reached the end of the {questions.length} available questions. {missingCount} of your requested questions still need preparation.</p>
                {preparationError && <p className="mt-2 text-sm text-text-2">Preparation stopped: {preparationError}</p>}
                {onPrepareMore && <Button className="mt-2" onClick={onPrepareMore}>Prepare remaining {missingCount} questions</Button>}
              </div>
            )}
            <Button className="quiz-next-button" onClick={next} disabled={preparing && currentIndex + 1 >= questions.length}>
              {preparing && currentIndex + 1 >= questions.length ? "Preparing next question…" : currentIndex + 1 >= questions.length ? missingCount > 0 ? `Finish ${questions.length} available questions` : "See results" : "Next →"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function Summary({ records, onExit, onReviewAtom, objectiveReport }) {
  const toReview = atomsToReview(records);
  const objectivesToRepair = objectivesToReview(records);
  const objectivesTested = new Set(records.flatMap((record) => record.objectiveIds || [])).size;
  const supportingAtomsTested = new Set(records.map((record) => record.atomKey).filter(Boolean)).size;
  const pct = (a) => (a == null ? "—" : Math.round(a * 100) + "%");
  return (
    <div className="mb-5 space-y-3">
      <div className="rounded-lg border border-border bg-bg-elevated p-4">
        <div className="text-3xl font-bold text-text-1">{pct(records.length ? records.filter((r) => r.correct).length / records.length : null)}</div>
        <div className="text-sm text-text-2">{records.filter((r) => r.correct).length} / {records.length} correct · Quiz complete</div>
        {records.some(r=>r.assisted)&&<p className="mt-1 text-xs text-text-3">{records.filter(r=>r.assisted).length} assisted answers · excluded from independent readiness.</p>}
        {(objectivesTested > 0 || supportingAtomsTested > 0) && (
          <div className="mt-1 text-xs text-text-3">
            {objectivesTested} objective{objectivesTested === 1 ? "" : "s"} tested
            {supportingAtomsTested > 0 ? ` · ${supportingAtomsTested} supporting atom${supportingAtomsTested === 1 ? "" : "s"}` : ""}
          </div>
        )}
      </div>
      {objectiveReport}
      {!objectiveReport && objectivesToRepair.length > 0 && (
        <section className="rounded-lg border border-bad bg-bg-elevated p-3" aria-labelledby="objectives-to-review-heading">
          <div id="objectives-to-review-heading" className="mb-2 font-mono text-[12px] uppercase tracking-wider text-bad">
            ⚠ {objectivesToRepair.length} school objective{objectivesToRepair.length === 1 ? "" : "s"} to review
          </div>
          <ol className="flex flex-col gap-3">
            {objectivesToRepair.map((objective) => (
              <li key={objective.id} className="rounded border border-border bg-panel p-3">
                {objective.code && <div className="font-mono text-[11px] text-text-3">{objective.code}</div>}
                <div className="text-sm font-semibold leading-snug text-text-1">
                  {objective.text || "Linked school objective — its text was not saved with this question."}
                </div>
                <div className="mt-1 text-[12px] text-text-3">
                  {objective.misses} question{objective.misses === 1 ? "" : "s"} missed
                  {objective.landmines > 0 ? ` · ${objective.landmines} confident miss${objective.landmines === 1 ? "" : "es"}` : ""}
                </div>
                {objective.concepts.length > 0 && (
                  <div className="mt-1.5 text-[13px] text-text-2">
                    Review through: {objective.concepts.join(" · ")}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {toReview.length > 0 && objectivesToRepair.length === 0 && (
        <div className="rounded-lg border border-warn/50 bg-bg-elevated p-3 text-sm text-text-2">
          These misses were not saved with a school-objective link. Review the supporting facts below, then return to the lecture’s objective list.
        </div>
      )}
      {/* Every atom left needs-review this session, not just the landmines (sure-but-wrong) —
          those are still sorted first, but a plain miss deserves a way back too instead of
          silently not appearing anywhere. */}
      {toReview.length > 0 && (
        <div className="rounded-lg border border-bad bg-bg-elevated p-3">
          <div className="mb-1.5 font-mono text-[12px] uppercase tracking-wider text-bad">
            {toReview.length} supporting fact{toReview.length === 1 ? "" : "s"} to repair
          </div>
          <ul className="flex flex-col gap-2">
            {toReview.map((r) => {
              const landmine = classify(r) === "confident-wrong";
              const label = (
                <>
                  <span className="text-[13px] font-semibold text-text-1">✕ {r.concept}</span>
                  {landmine && (
                    <span className="ml-1.5 rounded bg-bad/15 px-1 font-mono text-[13px] text-bad">
                      sure but wrong
                    </span>
                  )}
                  {r.stem && (
                    <span className="block font-mono text-[11px] text-text-3 leading-snug">
                      {r.stem}{r.stem.length >= 100 ? "…" : ""}
                    </span>
                  )}
                </>
              );
              return (
                <li key={r.atomKey}>
                  {onReviewAtom ? (
                    <button
                      onClick={() => onReviewAtom(r.atomKey)}
                      className="flex w-full flex-col gap-0.5 rounded text-left hover:underline"
                    >
                      {label}
                    </button>
                  ) : (
                    <div className="flex flex-col gap-0.5">{label}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {onExit && <Button onClick={onExit}>Back to lecture & model repairs</Button>}
    </div>
  );
}

/**
 * Roll missed questions up to the school objective they were designed to test.
 * Objective wording is copied onto the quiz record at answer time so the result remains useful
 * even if the lecture objective store changes while the learner is taking the quiz.
 */
export function objectivesToReview(records = []) {
  const textById = new Map();
  for (const record of records) {
    for (const objective of record?.objectiveTexts || []) {
      if (!objective?.id) continue;
      textById.set(objective.id, {
        code: String(objective.code || "").trim(),
        text: String(objective.text || objective.objective || "").trim(),
      });
    }
  }

  const grouped = new Map();
  for (const record of records) {
    if (!record || record.correct) continue;
    for (const id of [...new Set(record.objectiveIds || [])]) {
      if (!id) continue;
      const current = grouped.get(id) || {
        id,
        ...(textById.get(id) || { code: "", text: "" }),
        misses: 0,
        landmines: 0,
        concepts: [],
      };
      current.misses += 1;
      if (classify(record) === "confident-wrong") current.landmines += 1;
      if (record.concept && !current.concepts.includes(record.concept)) current.concepts.push(record.concept);
      grouped.set(id, current);
    }
  }

  return [...grouped.values()].sort((a, b) => b.landmines - a.landmines || b.misses - a.misses);
}
