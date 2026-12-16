import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuestionBanks } from "../../hooks/useQuestionBanks.js";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import { useLectures } from "../../hooks/useLectures.js";
import { useObjectives } from "../../hooks/useObjectives.js";
import { useTerms } from "../../hooks/useTerms.js";
import * as bankMetaStore from "../../../stores/questionBankMeta.js";
import * as weakStore from "../../../stores/weakConcepts.js";
import * as evidenceStore from "../../../stores/learnerEvidence.js";
import * as schoolResultsStore from "../../../stores/schoolResults.js";
import * as calibrationStore from "../../../stores/calibrationByBlock.js";
import * as termsStore from "../../../stores/terms.js";
import * as bsceLabelsStore from "../../../stores/bsceLabels.js";
import { createSessionShape } from "../../../examSessions.js";
import { createExamSession, listExamSessions } from "../../../firebaseData.js";
import { createQuestionPool } from "../../../questionPool.js";
import { ExamSessionRunner } from "../exam/ExamSessionRunner.jsx";
import { examDurationMs } from "../exam/examTiming.js";
import { callAI } from "../../../aiClient.js";
import { CBSE_SOURCE_OPTIONS, cbseSourceCounts, CBSE_BLOCK_ID, buildCbsePool, cbseProgress, selectCbseQuestions, bsceScheduleInputs, esoftChecklist, cbseQuestionKey } from "./cbsePrep.js";
import { EsoftChecklist } from "./EsoftChecklist.jsx";
import { flattenBlocks } from "../../data.js";
import { guessHomeBlock, withHomeBlock } from "../../logic/bankExamBlocks.js";
import { bsceDailyTarget, bsceAnsweredOn, BSCE_PER_DAY } from "../../../engine/bsceDaily.js";
import { useExamDates } from "../../hooks/useExamDates.js";
import { studyDayKey, studyDayRange } from "../../../studyDay.js";
import { ScoreReportUpload } from "../exam/ScoreReportUpload.jsx";
import { ReportTargets } from "./ReportTargets.jsx";
import { BsceMap } from "./BsceMap.jsx";
import { Sheet } from "../../../ui/Sheet.jsx";
import { PracticeModeTabs } from "../lectures/PracticeModeTabs.jsx";
import { reportTargetRows } from "../../logic/reportTargets.js";
import { GENERATED_TARGET, topUpCategoryQuestions } from "../../logic/reportTargetTopUp.js";
import * as generatedStore from "../../../stores/generatedQuestions.js";
import { selectBlockObjectives } from "../../logic/objectives.js";
import { useLecturePartsInventory } from "../../hooks/useObjectiveParts.js";
import { bankDisplayName } from "../../logic/bankDisplayName.js";

const percent = value => value == null ? "—" : `${Math.round(value * 100)}%`;
export function CbseDashboard({ userId, block, onReviewLecture, onManageSources, onUploadBanks = null, autoStartToday = false, onAutoStarted = null }) {
  const examDates = useExamDates(userId);
  const banks = useQuestionBanks(userId), meta = useStoreResource(bankMetaStore, userId), lectures = useLectures(null, userId);
  const objectives = useObjectives(null, userId), terms = useTerms(userId), weak = useStoreResource(weakStore, userId);
  const evidence = useStoreResource(evidenceStore, userId), calibration = useStoreResource(calibrationStore, userId);
  const schoolResults = useStoreResource(schoolResultsStore, userId);
  const bsceLabels = useStoreResource(bsceLabelsStore, userId);
  const [history, setHistory] = useState({ userId: null, sessions: [], error: null });
  const [refresh, setRefresh] = useState(0), [active, setActive] = useState(null), [reviewing, setReviewing] = useState(false);
  const [count, setCount] = useState(15), [mode, setMode] = useState("balanced"), [source, setSource] = useState("all"), [term, setTerm] = useState("all");
  const examName = block.name || "CBSE Prep";
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [importBlock, setImportBlock] = useState("");
  const [sheet, setSheet] = useState(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  const [pageTab, setPageTab] = useState(() => { try { return localStorage.getItem("rxt-cbse-tab") || "systems"; } catch { return "systems"; } });
  const chooseTab = id => { setPageTab(id); try { localStorage.setItem("rxt-cbse-tab", id); } catch { /* per-device convenience only */ } };
  const [examStart, setExamStart] = useState(block.examDate || "2026-12-09"), [examEnd, setExamEnd] = useState(block.examWindowEnd || "2026-12-10");
  useEffect(() => {
    let alive = true;
    listExamSessions(userId, null).then(sessions => { if (alive) setHistory({ userId, sessions, error: null }); })
      .catch(e => { if (alive) setHistory({ userId, sessions: [], error: e.message || "Could not load exam history." }); });
    return () => { alive = false; };
  }, [userId, refresh]);
  const sessions = useMemo(() => history.userId === userId ? history.sessions : [], [history, userId]);
  const pool = useMemo(() => buildCbsePool(banks.data, meta.data, lectures.data, terms.data), [banks.data, meta.data, lectures.data, terms.data]);
  const sourceCounts = useMemo(() => cbseSourceCounts(pool.questions, term), [pool.questions, term]);
  const poolTerms = useMemo(() => [...new Set(pool.questions.map(q => q.sourceTermName).filter(Boolean))].sort(), [pool.questions]);
  const sourceLabel = CBSE_SOURCE_OPTIONS.find(option => option.id === source)?.label || "All banks";
  const partLectureIds = useMemo(() => (lectures.data || []).map(lecture => lecture.id), [lectures.data]);
  const parts = useLecturePartsInventory(userId, partLectureIds);
  const progress = useMemo(() => cbseProgress({ sessions, calibration: calibration.data, weakConcepts: weak.data, objectives: objectives.data, evidence: evidence.data, lectures: lectures.data, parts: parts.data, pool: pool.questions }), [sessions, calibration.data, weak.data, objectives.data, evidence.data, lectures.data, parts.data, pool.questions]);
  const labels = useMemo(() => Object.fromEntries((lectures.data || []).map(l => [l.id, l.lectureTitle || l.title])), [lectures.data]);
  const objectiveMap = useMemo(() => Object.fromEntries(progress.objectives.map(o => [o.id, { id: o.id, objective: o.text }])), [progress.objectives]);
  const resources = [banks, meta, lectures, objectives, terms, weak, evidence, calibration, schoolResults];
  const loading = resources.some(resource => resource.loading) || history.userId !== userId;
  const loadError = resources.find(resource => resource.error)?.error?.message || (history.userId === userId ? history.error : null);
  const completed = useCallback(() => { setActive(null); setRefresh(value => value+1); }, []);
  // Report categories practiced back to target stop steering "weak" sets.
  const improvedReportIds = useMemo(() => new Set(reportTargetRows({ weakConcepts: weak.data, sessions, calibration: calibration.data }).filter(row => row.practice.improved).map(row => row.entry.id)), [weak.data, sessions, calibration.data]);
  const blockNames = useMemo(() => Object.fromEntries((terms.data || []).flatMap(item => (item.blocks || []).map(b => [b.id, b.name]))), [terms.data]);
  // BSCE daily set: sized by phase (alongside another exam, that exam's day,
  // the days between it and the BSCE), earlier days' misses first.
  const todayKey = studyDayKey(new Date(), userId);
  const daily = bsceDailyTarget({ todayKey, ...bsceScheduleInputs(terms.data || [], examDates.data || {}) });
  const doneToday = bsceAnsweredOn(sessions, todayKey, { blockId: CBSE_BLOCK_ID, dayKeyOf: at => studyDayKey(at, userId) });
  const todayCount = Math.min(daily.count || BSCE_PER_DAY, pool.questions.length);
  const startSession = async (format, { title, sourceFile, questions }) => {
    const now = Date.now(), sessionId = crypto.randomUUID();
    const session = createSessionShape({ sessionId, blockId: CBSE_BLOCK_ID, format, title, contentScope: "cbse:all-terms",
      questions, lectureIds: [...new Set(questions.map(q => q.lectureId).filter(Boolean))], sourceType: "question-bank", sourceFile,
      startedAt: format === "exam" ? now : null, deadline: format === "exam" ? now+examDurationMs(questions.length) : null });
    // Generated questions come from the question pool: its commit saves the
    // session and marks them used in one transaction.
    const pooled = questions.some(q => q.poolId && q.sourceType !== "question-bank");
    const result = pooled ? await createQuestionPool(userId, CBSE_BLOCK_ID).commit(session) : await createExamSession(userId, session);
    if (!result?.ok) throw new Error(result?.error || "Could not save the practice session.");
    setReviewing(false); setActive(sessionId);
  };
  const practiceCategory = async (entry, questions, row) => {
    setError(""); setBusy(true);
    try {
      await startSession("practice", { title: `${examName} · ${entry.concept}`, sourceFile: `${examName} · report target · ${entry.concept}`, questions });
      // Lecture-study questions are marked presented so the next set gets fresh ones.
      for (const question of questions.filter(q => q.generatedStore)) generatedStore.recordPresentation(userId, question.lectureId, question.stem);
      // Restock this category in the background when generated supply runs low.
      const left = (row?.generated?.length || 0) - questions.filter(q => q.sourceKind === "generated").length;
      if (row?.target && left < GENERATED_TARGET) void topUpCategoryQuestions({ userId, target: row.target, have: Math.max(0, left) }).catch(() => {});
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const esoftRows = useMemo(() => esoftChecklist(pool.questions, progress.itemHistory), [pool.questions, progress.itemHistory]);
  const fileBlocks = useMemo(() => flattenBlocks(terms.data, []).filter(block => block.id !== CBSE_BLOCK_ID && block.kind !== "cbse"), [terms.data]);
  const fileEsoft = async (row, blockId) => {
    setError(""); setBusy(true);
    try { await bankMetaStore.writeAwait(userId, withHomeBlock(bankMetaStore.read(userId), row.id, blockId)); }
    catch (e) { setError(e.message || "Could not file the quiz."); } finally { setBusy(false); }
  };
  const esoftMissed = row => row.questions.filter(q => progress.itemHistory.get(cbseQuestionKey(q))?.correct === false);
  const practiceEsoft = async (row, questions, missedOnly = false) => {
    setError(""); setBusy(true);
    const ordered = [...questions].sort((a, b) => (Number(a.sourceQuestionNumber) || 0) - (Number(b.sourceQuestionNumber) || 0));
    try { await startSession("practice", { title: `${bankDisplayName(meta.data, row.id)}${missedOnly ? " · missed" : ""}`, sourceFile: `${examName} · ESoft · ${row.id}`, questions: ordered }); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const practiceBsce = async (label, questions) => {
    setError(""); setBusy(true);
    try { await startSession("practice", { title: `${examName} · ${label}`, sourceFile: `${examName} · BSCE map · ${label}`, questions }); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const launch = async (format, preset = null) => {
    setError(""); setBusy(true);
    try {
      const options = preset || { count: Number(count), mode, source, term };
      const runSource = options.source, runTerm = options.term;
      const runLabel = CBSE_SOURCE_OPTIONS.find(option => option.id === runSource)?.label || "All banks";
      const selected = selectCbseQuestions(pool.questions, { ...progress, reports: progress.reports.filter(row => !improvedReportIds.has(row.id)) }, options);
      if (selected.error) throw new Error(selected.error);
      await startSession(format, { title: preset ? `${examName} · Today's set ${studyDayKey(new Date(), userId)}` : runSource === "all" ? examName : `${examName} · ${runLabel}`,
        sourceFile: `${examName} · ${runSource === "all" ? "mixed school questions" : runLabel}${runTerm === "all" ? "" : ` · ${runTerm}`}`, questions: selected.questions });
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const startTodaySet = () => launch("exam", { count: todayCount, mode: "repair-first", source: "all", term: "all", todayStart: studyDayRange(new Date(), userId).startAt });
  // Opened from Today's plan: resume today's open set, else start it, once.
  const [autoStarted, setAutoStarted] = useState(false);
  useEffect(() => {
    if (!autoStartToday || autoStarted || loading || loadError || busy || active) return;
    setAutoStarted(true); onAutoStarted?.();
    const resume = sessions.find(s => s.blockId === CBSE_BLOCK_ID && ["in_progress", "finalizing"].includes(s.status));
    if (resume) { setReviewing(false); setActive(resume.sessionId); return; }
    if (pool.questions.length) void startTodaySet();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStartToday, autoStarted, loading, loadError, busy, active, sessions, pool.questions.length]);
  const saveDates = async () => {
    setBusy(true); setError("");
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(examStart) || !/^\d{4}-\d{2}-\d{2}$/.test(examEnd) || examEnd < examStart) throw new Error("Choose a valid exam date window.");
      const current = termsStore.read(userId) || [];
      await termsStore.writeAwait(userId, current.map(term => ({ ...term, blocks: (term.blocks || []).map(item => item.id === CBSE_BLOCK_ID ? { ...item, examDate: examStart, examWindowEnd: examEnd } : item) })));
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  if (active) return <div className="p-5"><ExamSessionRunner sessionId={active} userId={userId} blockId={CBSE_BLOCK_ID} blockName={examName} lectures={lectures.data || []} objectivesById={objectiveMap} lectureLabelsByLectureId={labels} onNavigateToLecture={onReviewLecture} onExit={completed} onSubmitted={reviewing ? null : completed} callAI={callAI} /></div>;
  const originalBlocks = (terms.data || []).flatMap(term => (term.blocks || []).filter(item => item.id !== CBSE_BLOCK_ID).map(item => ({ ...item, termName: term.name })));
  const due = new Date(`${block.examDate || examStart}T00:00:00`), days = Math.max(0, Math.ceil((due-new Date())/86400000));
  const open = sessions.filter(s => s.blockId === CBSE_BLOCK_ID && ["in_progress", "finalizing"].includes(s.status));
  const countValid = Number.isInteger(Number(count)) && Number(count) >= 1 && Number(count) <= 80;
  const field = "mt-1 block rounded-lg border border-border bg-bg p-2";
  const grades = Object.values(schoolResults.data || {}).sort((a,b) => String(b.date).localeCompare(String(a.date))).slice(0,10);
  const esoftDone = esoftRows.filter(row => row.status === "done").length;
  const tabs = [
    { id: "systems", label: "Systems" },
    ...(esoftRows.length ? [{ id: "esoft", label: "ESoft quizzes", badge: `${esoftDone}/${esoftRows.length}` }] : []),
    { id: "reports", label: "Report targets" },
    { id: "history", label: "History", badge: progress.history.length ? String(progress.history.length) : "" },
  ];
  const tab = tabs.some(item => item.id === pageTab) ? pageTab : "systems";
  return <div className="mx-auto max-w-6xl space-y-5 p-5 sm:p-8">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-3xl font-bold">{examName}</h1>
        <p className="mt-1 text-sm text-text-2">Exam {block.examDate || examStart} – {block.examWindowEnd || examEnd} · <strong className="text-text-1">{days} days left</strong>{!loading && progress.answered > 0 && <> · {progress.answered} answered · {percent(progress.accuracy)} correct</>}</p>
      </div>
      <button type="button" className="rounded-lg border border-border px-3 py-2 text-sm text-text-2 hover:text-text-1" onClick={() => setSheet("sources")}>Sources &amp; dates</button>
    </header>
    {loading && <p role="status">Loading school sources and performance across your terms…</p>}
    {(error || loadError) && <div role="alert" className="rounded-lg border border-bad p-3">{error || loadError}<button className="ml-3 underline" onClick={() => setRefresh(value => value+1)}>Reload results</button></div>}
    {!loading && !loadError && <section aria-label="Practice" className="flex flex-wrap items-center justify-between gap-4 rounded-xl border-2 border-accent px-5 py-4">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold">Today&apos;s set <span className="text-sm font-normal text-text-2">· {todayCount} timed{daily.count > 0 && <> · {doneToday >= daily.count ? `✓ ${doneToday} answered today` : `${doneToday}/${daily.count} answered today`}</>}</span></h2>
        <p className="text-sm text-text-2">{daily.phase === "other-exam" ? `Exam day for your other block: no set planned (optional ${todayCount}).` : "Earlier misses first, then weak areas and unseen, across every term."}{daily.phase === "alongside" && ` ${BSCE_PER_DAY} a day until ${daily.nextOther}, then a bigger set.`}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {open.map(s => <button key={s.sessionId} className="rounded-lg border border-accent px-4 py-2.5 font-semibold" onClick={() => { setReviewing(false); setActive(s.sessionId); }}>Resume {s.format === "exam" ? "exam" : "quiz"} · {s.questions?.length} Qs</button>)}
        <button disabled={busy || !pool.questions.length} className="rounded-lg bg-accent px-5 py-2.5 font-semibold text-white disabled:opacity-40" onClick={startTodaySet}>Start today&apos;s set</button>
        <button type="button" className="rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-text-2 hover:text-text-1" onClick={() => setSheet("custom")}>Custom…</button>
      </div>
    </section>}
    {!loading && !loadError && <PracticeModeTabs ariaLabel="CBSE sections" modes={tabs} value={tab} onChange={chooseTab} />}
    {!loading && !loadError && tab === "systems" && <BsceMap pool={pool.questions} labels={bsceLabels.data?.labels || {}} itemHistory={progress.itemHistory} weakConcepts={weak.data || {}} sessions={sessions} calibration={calibration.data || {}} busy={busy} onPractice={practiceBsce} ask={callAI} />}
    {!loading && !loadError && tab === "esoft" && <EsoftChecklist bare rows={esoftRows} busy={busy} onPractice={practiceEsoft} missedOf={esoftMissed} blocks={fileBlocks} onFile={fileEsoft} guessOf={row => guessHomeBlock(row.id, fileBlocks)} />}
    {!loading && !loadError && tab === "reports" && <ReportTargets bare userId={userId} weakConcepts={weak.data || {}} pool={pool.questions} sessions={sessions} calibration={calibration.data || {}} itemHistory={progress.itemHistory} lectureTitles={labels} blockNames={blockNames} busy={busy} refreshKey={refresh} onPractice={practiceCategory} onReviewLecture={onReviewLecture} />}
    {!loading && !loadError && tab === "history" && <section aria-label="History" className="grid gap-6 lg:grid-cols-[2fr_1fr]">
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-3">Attempts</h3>
        {!progress.history.length && <p className="mt-2 text-sm text-text-2">Your completed school quizzes and exams will appear here.</p>}
        <ul className="mt-1">{progress.history.slice(0,15).map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2 text-sm"><span>{row.label}<small className="ml-2 text-text-3">{new Date(row.at).toLocaleDateString()}</small></span><span>{row.correct}/{row.answered} · {percent(row.correct/row.answered)}<button className="ml-3 text-accent underline" onClick={() => { setReviewing(true); setActive(row.id); }}>Review</button></span></li>)}</ul>
      </div>
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-3">School grades</h3>
        {!grades.length && <p className="mt-2 text-sm text-text-2">No school grades saved yet.</p>}
        <ul className="mt-1">{grades.map(row => <li key={row.id} className="flex justify-between gap-3 border-b border-border py-2 text-sm"><span>{row.name} · {row.date}</span><strong>{Math.round(row.percent)}%</strong></li>)}</ul>
      </div>
    </section>}
    <Sheet open={sheet === "custom"} title="Custom practice" onClose={closeSheet}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Questions<input aria-label="Question count" type="number" min="1" max="80" value={count} onChange={e => setCount(e.target.value)} className={`${field} w-full`} /></label>
        <label className="text-sm">Focus<select value={mode} onChange={e => setMode(e.target.value)} className={`${field} w-full`}><option value="balanced">Mixed review</option><option value="weak">Weak areas & missed questions</option><option value="unseen">Unseen school questions</option></select></label>
        <label className="text-sm">Source<select aria-label="Question source" value={source} onChange={e => setSource(e.target.value)} className={`${field} w-full`}>{CBSE_SOURCE_OPTIONS.map(option => <option key={option.id} value={option.id} disabled={!sourceCounts[option.id]}>{option.label} ({sourceCounts[option.id] || 0})</option>)}</select></label>
        <label className="text-sm">Term<select aria-label="Term" value={term} onChange={e => setTerm(e.target.value)} className={`${field} w-full`}><option value="all">All terms</option>{poolTerms.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
      </div>
      <p className="mt-3 text-xs text-text-3">{term === "all" ? pool.questions.length : sourceCounts.all} eligible original questions{source !== "all" ? ` · ${sourceCounts[source] || 0} ${sourceLabel}` : ""} · timed at 72 s per question</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button disabled={busy || !countValid} className="rounded-lg bg-accent px-4 py-2.5 font-semibold text-white disabled:opacity-40" onClick={() => { closeSheet(); void launch("practice"); }}>Practice quiz</button>
        <button disabled={busy || !countValid} className="rounded-lg border border-accent px-4 py-2.5 font-semibold disabled:opacity-40" onClick={() => { closeSheet(); void launch("exam"); }}>Timed practice exam</button>
      </div>
    </Sheet>
    <Sheet open={sheet === "sources"} title="Sources, score reports & exam dates" onClose={closeSheet} width="max-w-2xl">
      <p className="text-sm text-text-2">{pool.sources} uploaded banks · {pool.questions.length} questions · {pool.duplicates} duplicates merged · {pool.excluded} incomplete items left out.{onUploadBanks && <> <button type="button" className="font-semibold text-accent underline" onClick={onUploadBanks}>Upload {examName} question banks</button></>}</p>
      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wide text-text-3">Exam window</h3>
      <div className="mt-2 flex flex-wrap items-end gap-3"><label className="text-sm">Earliest<input type="date" value={examStart} onChange={e => setExamStart(e.target.value)} className={field} /></label><label className="text-sm">Latest<input type="date" value={examEnd} onChange={e => setExamEnd(e.target.value)} className={field} /></label><button disabled={busy} className="rounded-lg border border-border px-3 py-2" onClick={saveDates}>Save</button></div>
      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wide text-text-3">Import from a block</h3>
      <div className="mt-2 flex flex-wrap gap-2"><select aria-label="Original block for import" value={importBlock} onChange={e => setImportBlock(e.target.value)} className="rounded-lg border border-border bg-bg p-2"><option value="">Choose original block…</option>{originalBlocks.map(item => <option key={item.id} value={item.id}>{item.termName} · {item.name}</option>)}</select><button disabled={!importBlock} className="rounded-lg border border-border px-3 py-2 disabled:opacity-40" onClick={() => onManageSources(importBlock)}>Import questions or reports</button></div>
      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wide text-text-3">Score reports</h3>
      <div className="mt-2"><ScoreReportUpload userId={userId} blocks={originalBlocks} lectures={lectures.data || []} objectivesForBlock={id => selectBlockObjectives(objectives.data, id)} /></div>
    </Sheet>
  </div>;
}
