import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { callAIJSON } from "../../../aiClient.js";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as companionStore from "../../../stores/lectureCompanion.js";
import * as recallStore from "../../../stores/recallSchedule.js";
import { recurringMisconceptions, weaknessRetest, masteryExamPlan } from "../../../engine/lectureMastery.js";
import { LectureMasteryDashboard } from "./LectureMasteryDashboard.jsx";
import { CompanionAnkiCards } from "./CompanionAnkiCards.jsx";
import { CompanionExport } from "./CompanionExport.jsx";
import { relatedLecturesForUnits, relatedWeakSpots, relatedFocusNote } from "../../../engine/companionLinks.js";
import { formatLectureLabel } from "../../../lectureTitle.js";
import { AnkiSearchButton } from "../anki/AnkiSearchButton.jsx";
import { CompanionSheet } from "./CompanionSheet.jsx";
import { skippedSlides, skippedSummary, fillerCandidates, FILLER_LABEL, contentSlides, contentRanges, parseSlideRange, rangeUnit, nextRange, prevRange, trimToContent, isRangeUnit } from "../../../engine/slideRange.js";
import { recallIndexEntry } from "./companionRecall.js";
import {
  COVERAGE, COVERAGE_MARK, FRAMEWORKS, SEGMENT_SYSTEM, VERIFY_SYSTEM, currentUnitIndex, fallbackUnits, lecturePages, mergeWithNext,
  nextCoverage, normalizeUnits, scopeObjectivesToUnit, normalizeVerify, reconstructionScore, renameUnit, segmentPrompt, setUnitRange, splitUnit, unitCoverage,
  unitMastery, unitText, verifyPrompt, startRecall, recordRecall, countsAsRecall, recallDue, retentionStatus, formatCountdown,
  recallIntervals, parseRecallIntervals, formatInterval, RECALL_PASS,
} from "../../../engine/lectureCompanion.js";

const MICRO_SIZES = [3, 4, 5];
const RECALL_QUESTIONS = 4; // closed-book recall check
const CLINICAL_QUESTIONS = 5;
const DEFAULT_RANGE = 6; // slides in a section when there are no suggested units and no earlier range
const STUDY_CAP_MS = 20 * 60 * 1000; // one sitting counts at most 20 minutes (tab left open)
const minutes = ms => { const m = Math.round((ms || 0) / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const objectiveLabel = o => `${o.code ? `${o.code} ` : ""}${o.objective || o.text || o.title || ""}`.trim();

/**
 * Lecture Companion: the lecture as conceptual units, studied one at a time
 * (read → close and rebuild from memory → check against the slides → quiz the
 * unit). Coverage (studied) and mastery (shown on questions) stay separate.
 */
export function LectureCompanion({ userId, lecture, title, text, objectives = [], planRows = [], busy = false,
  onQuiz, onOpenPractice, sourceUrl = null, onOpenSource = null, ai = callAIJSON, openRecallUnitId = null, onRecallOpened = null, evidence = null, termName = "", blockName = "", blockObjectives = [], blockLectures = [] }) {
  const lectureId = lecture?.id;
  const adapter = useMemo(() => ({
    read: id => companionStore.read(id, lectureId),
    isHydrated: id => companionStore.isHydrated(id, lectureId),
    readError: () => null,
    subscribe: cb => companionStore.subscribe(lectureId, cb),
  }), [lectureId]);
  const resource = useStoreResource(adapter, userId);
  const state = resource.data || companionStore.empty();
  const pages = useMemo(() => lecturePages(text), [text]);
  // Units grouped 5 slides at a time because the AI was down are not suggestions: step by range instead.
  const aiUnits = useMemo(() => (state.source === "fallback" ? [] : state.units || []), [state.units, state.source]);
  const ranges = useMemo(() => state.ranges || [], [state.ranges]);
  // What you study: the AI's suggested units plus any slide ranges you picked yourself.
  const units = useMemo(() => [...aiUnits, ...ranges], [aiUnits, ranges]);
  const skipped = useMemo(() => skippedSlides(pages, state.unskipped || []), [pages, state.unskipped]);
  const contentPages = useMemo(() => pages.filter(p => !skipped.has(p.n)), [pages, skipped]);
  const savedIndex = units.length ? currentUnitIndex(units, state) : -1;
  const sections = useMemo(() => aiUnits.filter(u => contentSlides(u.start, u.end, skipped).length > 0), [aiUnits, skipped]);
  // Nothing picked yet: the next unstudied teaching slides (first suggested unit, else a range from the first teaching slide).
  const defaultUnit = useMemo(() => {
    const open = sections.find(u => unitCoverage(state.progress, u.id) !== "covered");
    if (sections.length) return open || sections[0];
    const covered = new Set(ranges.filter(u => unitCoverage(state.progress, u.id) === "covered").flatMap(u => contentSlides(u.start, u.end, skipped)));
    const first = contentPages.find(p => !covered.has(p.n)) || contentPages[0];
    if (!first) return null;
    const size = state.lastRange ? Math.max(1, state.lastRange.end - state.lastRange.start + 1) : DEFAULT_RANGE;
    const r = trimToContent(first.n, Math.min(pages.length, first.n + size - 1), skipped) || { start: first.n, end: first.n };
    return rangeUnit(r.start, r.end, aiUnits, objectives);
  }, [sections, ranges, state.progress, state.lastRange, contentPages, pages.length, skipped, aiUnits, objectives]);
  const index = savedIndex;
  const unit = (state.currentUnitId && savedIndex >= 0 && units[savedIndex]?.id === state.currentUnitId ? units[savedIndex] : null) || defaultUnit;
  const unitProgress = (unit && state.progress?.[unit.id]) || {};
  const [stage, setStage] = useState("home"); // home (the card) | a sheet: read | rebuild | verify | dashboard | anki | export | units | edit | settings
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [microSize, setMicroSize] = useState(5);

  const save = useCallback(async update => {
    setError("");
    try { return await companionStore.change(userId, lectureId, update); }
    catch (e) { setError(e?.message || "Could not save your progress."); return null; }
  }, [userId, lectureId]);
  const settingsResource = useStoreResource(recallStore.settings, userId);
  const intervals = recallIntervals(settingsResource.data?.minutes);
  // Keep the cross-lecture index (Today, due banner, notifications) in step with a unit's schedule.
  // Also carries check history, slide count and when the unit was covered, for block-wide learning trends.
  const indexRecall = useCallback((u, recall) => {
    const p = companionStore.read(userId, lectureId)?.progress?.[u.id] || {};
    return recallStore.setEntry(userId, lectureId, u.id, recallIndexEntry(u, recall, p, title, contentSlides(u.start, u.end, skipped).length)).catch(() => {});
  }, [userId, lectureId, title, skipped]);
  const saveUnit = useCallback((unitId, update) => save(s => ({ progress: { ...s.progress, [unitId]: { ...(s.progress?.[unitId] || {}), ...update(s.progress?.[unitId] || {}) } } })), [save]);

  // ── Segmentation ──
  const segment = useCallback(async () => {
    if (pages.length < 2) return;
    setWorking("Breaking the lecture into concept units…"); setError("");
    let next = [], source = "ai";
    try {
      const raw = await ai(SEGMENT_SYSTEM, segmentPrompt({ title, pages, objectives }), { units: [] }, 2500, undefined, 0.2, { timeoutMs: 120000 });
      next = normalizeUnits(raw?.units, pages.length, objectives);
    } catch { next = []; }
    if (next.length < 2 && pages.length > 6) { next = fallbackUnits(pages.length, objectives); source = "fallback"; }
    await save(s => ({ units: next, currentUnitId: source === "fallback" ? s.currentUnitId : next[0]?.id || null, source, segmentedAt: Date.now() }));
    setWorking("");
  }, [ai, pages, objectives, title, save]);
  const autoSegmented = useRef(false);
  useEffect(() => {
    if (autoSegmented.current || resource.loading || aiUnits.length || pages.length < 2 || !lectureId) return;
    // Suggested units are optional: when the AI was down, try again at most once an hour.
    const timer = setTimeout(() => {
      if (autoSegmented.current || (state.source === "fallback" && Date.now() - (state.segmentedAt || 0) < 3600000)) return;
      autoSegmented.current = true; void segment();
    }, 0);
    return () => clearTimeout(timer);
  }, [resource.loading, aiUnits.length, pages.length, lectureId, segment, state.source, state.segmentedAt]);

  // ── Study time: counted while reading or rebuilding, capped per sitting ──
  const startedAt = useRef(null);
  const activeUnitId = unit?.id || null;
  useEffect(() => {
    if (!activeUnitId || !["read", "rebuild"].includes(stage)) return undefined;
    startedAt.current = Date.now();
    const unitId = activeUnitId;
    return () => {
      const spent = Math.min(STUDY_CAP_MS, Date.now() - (startedAt.current || Date.now()));
      startedAt.current = null;
      if (spent > 5000) void saveUnit(unitId, p => ({ studyMs: (p.studyMs || 0) + spent }));
    };
  }, [stage, activeUnitId, saveUnit]);

  const [now, setNow] = useState(() => Date.now());
  const nextDue = useMemo(() => Math.min(...units.map(u => state.progress?.[u.id]?.recall?.dueAt || Infinity)), [units, state.progress]);
  useEffect(() => {
    if (!Number.isFinite(nextDue)) return undefined;
    const fast = nextDue - Date.now() < 3600000;
    const timer = setInterval(() => setNow(Date.now()), fast ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [nextDue]);
  const dueUnits = units.filter(u => recallDue(state.progress?.[u.id]?.recall, now));
  const nextUnit = units.find(u => state.progress?.[u.id]?.recall?.dueAt === nextDue);
  // Opened from a due banner, notification or Today: go straight to that unit's recall.
  const openedRecall = useRef(null);
  useEffect(() => {
    if (!openRecallUnitId) { openedRecall.current = null; return; }
    if (openedRecall.current === openRecallUnitId || !units.some(u => u.id === openRecallUnitId)) return;
    const target = openRecallUnitId;
    const timer = setTimeout(() => {
      if (openedRecall.current === target) return;
      openedRecall.current = target;
      const u = units.find(x => x.id === target);
      void save(() => ({ currentUnitId: target })).then(() => { if (u) onQuiz?.(...recallQuizArgs(u, objectives, skipped)); onRecallOpened?.(); });
    }, 0);
    return () => clearTimeout(timer);
  }, [openRecallUnitId, units, save, onRecallOpened, onQuiz, objectives, skipped]);

  const unitObjectives = useMemo(() => (unit ? objectives.filter(o => unit.objectiveIds.includes(o.id)) : []), [unit, objectives]);
  // Questions work on any selected slides: linked objectives when there are some, else the lecture's, scoped to those slides.
  const scopeFor = u => scopeObjectives(objectives, u, skipped);
  // Shown ranges are trimmed to teaching slides (a unit's title/objective slides aren't part of what you study).
  const shown = u => (u ? trimToContent(u.start, u.end, skipped) || u : u);
  const sectionHint = u => (!u ? null : isRangeUnit(u) ? slidesLabel(shown(u)) : `${u.title} · ${slidesLabel(shown(u))}`);
  const coverageCounts = useMemo(() => {
    // Teaching slides only (filler is left out of both sides); overlapping ranges count once.
    const covered = units.filter(u => unitCoverage(state.progress, u.id) === "covered");
    const slides = new Set(covered.flatMap(u => contentSlides(u.start, u.end, skipped)));
    return { covered: covered.length, pct: contentPages.length ? Math.round((100 * slides.size) / contentPages.length) : 0 };
  }, [units, state.progress, skipped, contentPages.length]);
  const masteryCounts = useMemo(() => {
    const linked = objectives.filter(o => units.some(u => u.objectiveIds.includes(o.id)));
    const ready = planRows.filter(r => r.ready && linked.some(o => o.id === r.id)).length;
    return { ready, total: linked.length };
  }, [objectives, units, planRows]);
  const totalStudy = Object.values(state.progress || {}).reduce((n, p) => n + (p.studyMs || 0), 0);
  const unitStatus = unit ? statusLabel(unitCoverage(state.progress, unit.id), unitProgress) : "";

  // Select a unit or slide range as the current section (a picked range is remembered for the lecture).
  const select = useCallback(u => save(s => ({ currentUnitId: u.id,
    ...(isRangeUnit(u) ? { ranges: [...(s.ranges || []).filter(x => x.id !== u.id), u].slice(-40), lastRange: { start: u.start, end: u.end } } : {}) })), [save]);
  const openUnit = useCallback(async (u, nextStage = "read") => {
    if (!u) return;
    await select(u);
    await save(s => ({ progress: { ...s.progress, [u.id]: { ...(s.progress?.[u.id] || {}), coverage: nextCoverage(s.progress?.[u.id]?.coverage, "studied") } } }));
    setStage(nextStage);
  }, [select, save]);
  const goTo = (i, nextStage = "read") => openUnit(units[i], nextStage);
  const quizUnit = async (target = unit) => {
    if (!target?.id) return;
    await select(target);
    void saveUnit(target.id, p => ({ quizzes: (p.quizzes || 0) + 1, coverage: nextCoverage(p.coverage, "studied") }));
    onQuiz?.(microSize, scopeFor(target), `Micro quiz on "${target.title}" (lecture ${slidesLabel(target)}) only: independent retrieval, conceptual relationships, mechanism accuracy and basic clinical application. Do not test other parts of the lecture.`);
  };
  // Independent recall = a short closed-book question set, scored automatically (a due 5/15 min check passes at 70%).
  const recallQuiz = async (target = unit) => {
    if (!target?.id) return;
    await select(target);
    onQuiz?.(...recallQuizArgs(target, objectives, skipped));
  };
  const recallUnit = u => recallQuiz(u);
  const clinicalQuiz = async (target = unit) => {
    if (!target?.id) return;
    await select(target);
    onQuiz?.(CLINICAL_QUESTIONS, scopeFor(target), `Clinical quiz on "${target.title}" (lecture ${slidesLabel(target)}): clinical vignettes with fresh scenarios, mechanism-based reasoning, telling similar disorders apart, predicting findings and interpreting tests, management. Use only content from these slides.`);
  };
  const misconceptions = useMemo(() => recurringMisconceptions(evidence || {}, objectives), [evidence, objectives]);
  const openMisconceptions = misconceptions.filter(m => !m.resolved);
  const related = useMemo(() => relatedLecturesForUnits({ units: aiUnits, objectives, blockObjectives, lectureId, lectures: blockLectures, labelOf: formatLectureLabel }), [aiUnits, objectives, blockObjectives, lectureId, blockLectures]);
  const relatedWeak = useMemo(() => relatedWeakSpots(related, evidence || {}), [related, evidence]);
  const [withRelated, setWithRelated] = useState(false);
  const blockLectureIds = useMemo(() => [...new Set([lectureId, ...blockLectures.map(l => l.id), ...blockObjectives.map(o => o.linkedLecId)].filter(Boolean))], [lectureId, blockLectures, blockObjectives]);
  const relatedNote = withRelated ? relatedFocusNote(relatedWeak) : "";
  const retest = weaknessRetest(objectives, planRows, misconceptions, units);
  const exam = masteryExamPlan(objectives.filter(o => units.some(u => u.objectiveIds.includes(o.id))), planRows, misconceptions);
  const runRetest = () => retest ? onQuiz?.(retest.count, retest.objectives, [retest.note, relatedNote].filter(Boolean).join("\n")) : onOpenPractice?.("weak");
  const runExam = () => exam && onQuiz?.(exam.count, exam.objectives, [exam.note, relatedNote].filter(Boolean).join("\n"));
  const onUnitAction = row => {
    const i = units.findIndex(u => u.id === row.unit.id);
    if (row.next.key === "study") return goTo(i, "read");
    if (row.next.key === "recall") return recallUnit(row.unit);
    if (row.next.key === "quiz") return quizUnit(row.unit);
    if (row.next.key === "retest") return runRetest();
    return goTo(i, "rebuild");
  };
  // Step to the previous/next section: suggested units when there are any, else same-length ranges; filler skipped.
  const stepFrom = (u, dir) => {
    if (!u) return null;
    if (sections.length) {
      const i = sections.findIndex(x => x.id === u.id);
      const j = i >= 0 ? i + dir : dir > 0 ? sections.findIndex(x => x.start > u.start) : sections.findLastIndex(x => x.end < u.start);
      return sections[j] || null;
    }
    const r = dir > 0 ? nextRange(u, pages.length, skipped) : prevRange(u, pages.length, skipped);
    const t = r && (trimToContent(r.start, r.end, skipped) || r);
    return t ? rangeUnit(t.start, t.end, aiUnits, objectives) : null;
  };
  const pickRange = (start, end) => {
    const t = trimToContent(start, end, skipped) || { start, end };
    return select(rangeUnit(t.start, t.end, aiUnits, objectives));
  };
  // Done: these slides are covered, the 5/15 min recall timer starts, and the next section is selected.
  const markDone = async (target = unit) => {
    if (!target?.id) return;
    await select(target);
    let recall = null;
    await saveUnit(target.id, p => { recall = startRecall(p.recall, Date.now(), intervals); return { coverage: "covered", coveredAt: p.coveredAt || Date.now(), recall }; });
    if (recall) await indexRecall(target, recall);
    const next = stepFrom(target, 1);
    if (next) await select(next);
    setStage("home");
  };
  const toggleSkip = n => save(s => {
    const back = new Set(s.unskipped || []);
    if (back.has(n)) back.delete(n); else back.add(n);
    return { unskipped: [...back].sort((a, b) => a - b) };
  });
  const studyNext = () => {
    if (!unit) return;
    if (unitCoverage(state.progress, unit.id) !== "covered") return openUnit(unit, "read");
    return openUnit(stepFrom(unit, 1) || unit, "read");
  };

  if (!lectureId) return null;
  if (pages.length < 2) {
    return <section aria-label="Lecture Companion" className="mx-auto w-full max-w-[640px] rounded-2xl border border-border bg-panel p-4 text-sm text-text-2">
      <h2 className="text-base font-semibold text-text-1">Lecture Companion</h2>
      <p className="mt-2">{text ? "⚠ This lecture's text has no slide breaks, so it can't be split into units yet. Re-extract it from Sources & tools." : "Loading the lecture slides…"}</p>
    </section>;
  }

  const unitCovered = unit ? unitCoverage(state.progress, unit.id) === "covered" : false;
  const studyTarget = unitCovered ? stepFrom(unit, 1) || unit : unit;
  const recallNow = unit ? recallDue(unitProgress.recall, now) : false;
  const close = () => setStage("home");
  const saveIntervals = list => recallStore.settings.save(userId, list).catch(e => setError(e?.message || "Could not save the recall spacing."));
  const sheetTitle = !unit && stage !== "edit" ? "" : {
    read: `Study · ${unit?.title}`, rebuild: `Study · ${unit?.title}`, verify: `Study · ${unit?.title}`,
    dashboard: "Objective coverage & mastery", anki: "Targeted Anki cards", export: "Export to Obsidian",
    units: `Units · ${units.length}`, edit: "Edit units", settings: "Recall settings",
  }[stage] || "";

  return <section aria-label="Lecture Companion" className="mx-auto w-full max-w-[640px]">
    <div className="rounded-2xl border border-border bg-panel p-3 shadow-sm">
      <div className="rounded-xl bg-bg p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs uppercase tracking-wide text-text-3">Active lecture</span>
          <RecallHeaderChip dueUnits={dueUnits} nextUnit={nextUnit} nextDue={nextDue} now={now} recall={unitProgress.recall} intervals={intervals} onRecall={recallUnit} />
        </div>
        <h2 className="mt-1 text-2xl font-semibold leading-tight text-text-1">{title}</h2>
        {unit && !isRangeUnit(unit) && <p className="mt-2 text-sm text-text-2">Current unit: <strong className="text-text-1">{unit.title}</strong></p>}
        {unit && <SectionControl key={unit.id} unit={shown(unit)} total={pages.length} covered={unitCovered}
          canPrev={!!stepFrom(unit, -1)} canNext={!!stepFrom(unit, 1)} onPick={pickRange}
          onPrev={() => { const u = stepFrom(unit, -1); if (u) void select(u); }} onNext={() => { const u = stepFrom(unit, 1); if (u) void select(u); }} onDone={() => markDone()} />}
        <SkippedSlides pages={pages} skipped={skipped} unskipped={state.unskipped || []} onToggle={toggleSkip} />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Tile label="Slide position" value={unit ? `${unitProgress.lastSlide || contentSlides(unit.start, unit.end, skipped)[0] || unit.start}/${pages.length}` : "—"} />
        <Tile label="Unit status" value={unitStatus || "—"} />
      </div>
      {working && <p role="status" className="mt-3 px-1 text-sm text-text-2">◐ {working}</p>}
      {error && <p role="alert" className="mt-3 px-1 text-sm text-text-2">{error}</p>}
      {unit && <nav aria-label="Companion actions" className="mt-3 flex flex-col gap-2">
        <Row icon="📖" label="Study next section" hint={sectionHint(studyTarget)} onClick={studyNext} />
        <Row icon={recallNow ? "⏰" : "🧠"} label={recallNow ? "Recall check due · test independent recall" : "Test independent recall"} disabled={busy}
          hint={`${RECALL_QUESTIONS} closed-book questions · ${slidesLabel(shown(unit))}`} onClick={() => recallQuiz()} />
        <Row icon="🩺" label="Generate clinical quiz" disabled={busy} hint={`${CLINICAL_QUESTIONS} vignettes · ${slidesLabel(shown(unit))}`} onClick={() => clinicalQuiz()} />
        <Row icon="📊" label="Audit objective coverage" hint={`${coverageCounts.pct}% covered${masteryCounts.total ? ` · ${masteryCounts.ready}/${masteryCounts.total} shown` : ""}`} onClick={() => setStage("dashboard")} />
        <Row icon="🎯" label={retest ? `Retest weaknesses · ${retest.count} fresh questions` : "Retest weaknesses"} disabled={busy}
          hint={retest ? `${retest.objectives.length} open gap${retest.objectives.length === 1 ? "" : "s"}${openMisconceptions.length ? ` · ⚠ ${openMisconceptions.length} recurring` : ""}` : "opens Weak spots"} onClick={runRetest} />
        <Row icon="🃏" label="Generate targeted Anki cards" hint="preview first" onClick={() => setStage("anki")} />
      </nav>}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs text-text-3">
        {units.length > 0 && <button type="button" className="underline hover:text-text-1" onClick={() => setStage("units")}>☰ Units ({units.length})</button>}
        {unit && <button type="button" className="underline hover:text-text-1" onClick={() => setStage("export")}>📝 Export to Obsidian</button>}
        <button type="button" className="underline hover:text-text-1" onClick={() => setStage("settings")}>⏱ Recall settings</button>
        <span className="ml-auto">Studied {minutes(totalStudy)}</span>
      </div>
    </div>

    {stage !== "home" && sheetTitle && <CompanionSheet title={sheetTitle} onClose={close}>
      {error && <p role="alert" className="mb-3 text-sm text-text-2">{error}</p>}
      {unit && stage === "read" && <ReadUnit unit={unit} pages={contentPages} progress={unitProgress} objectives={unitObjectives} sourceUrl={sourceUrl} onOpenSource={onOpenSource}
        onSlide={n => saveUnit(unit.id, () => ({ lastSlide: n }))} onWrite={() => setStage("rebuild")} busy={busy}
        onDone={() => markDone(unit)} onRecall={() => recallQuiz(unit)} />}
      {unit && stage === "rebuild" && <RebuildUnit unit={unit} pages={contentPages} objectives={objectives} progress={unitProgress} ai={ai}
        dueNow={countsAsRecall(unitProgress.recall, now)}
        onChecked={async (explanation, result) => {
          const score = reconstructionScore(result) ?? 0, at = Date.now();
          let recall = null;
          await saveUnit(unit.id, p => {
            // A due check is graded and moves the schedule; any other rebuild starts it if needed.
            recall = countsAsRecall(p.recall, at) ? recordRecall(p.recall, { score, at }, intervals) : startRecall(p.recall, at, intervals);
            return { reconstruction: { explanation: explanation.slice(0, 4000), result, score, at, recallCheck: countsAsRecall(p.recall, at) },
              attempts: (p.attempts || 0) + 1, coverage: nextCoverage(p.coverage, "studied"), recall };
          });
          if (recall) await indexRecall(unit, recall);
          setStage("verify");
        }} />}
      {unit && stage === "verify" && <VerifyUnit unit={unit} pages={pages} progress={unitProgress} now={now} busy={busy} canQuiz={unitObjectives.length > 0}
        onRetry={() => setStage("rebuild")} onReread={() => setStage("read")}
        onCovered={async () => {
          let recall = null;
          await saveUnit(unit.id, p => { recall = startRecall(p.recall, Date.now(), intervals); return { coverage: "covered", coveredAt: p.coveredAt || Date.now(), recall }; });
          if (recall) await indexRecall(unit, recall);
          setStage("home");
        }} onQuiz={() => quizUnit()} />}
      {stage === "dashboard" && <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Tile label="Coverage" value={`${coverageCounts.pct}%`} sub={`${coverageCounts.covered}/${units.length} units covered`} />
          <Tile label="Mastery" value={masteryCounts.total ? `${masteryCounts.ready}/${masteryCounts.total}` : "—"} sub="objectives shown on questions" />
        </div>
        <Row icon="🏁" label={exam ? `Lecture mastery exam · ${exam.count} questions` : "Lecture mastery exam"} disabled={busy || !exam}
          hint={exam ? "every objective, earlier misses first" : "link objectives to units first"} onClick={runExam} />
        {relatedWeak.length > 0 && <label className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
          <input type="checkbox" checked={withRelated} onChange={e => setWithRelated(e.target.checked)} />
          <span>Pull in {relatedWeak.length} related weak spot{relatedWeak.length === 1 ? "" : "s"} from {[...new Set(relatedWeak.map(s => s.label))].join(", ")} <span className="text-xs text-text-3">(retest and mastery exam)</span></span>
        </label>}
        <LectureMasteryDashboard units={units} objectives={objectives} planRows={planRows} progress={state.progress} evidence={evidence}
          now={now} intervals={intervals} misconceptions={misconceptions} busy={busy} onUnitAction={onUnitAction} onRetest={runRetest} onExam={runExam} exam={exam}
          userId={userId} totalSlides={pages.length} blockObjectives={blockObjectives} blockLectureIds={blockLectureIds} />
      </div>}
      {stage === "anki" && <div className="flex flex-col gap-3">
        <div className="rounded-lg border border-border px-3 py-2 text-sm"><span className="mr-2" aria-hidden="true">🃏</span>Existing cards for this unit: <AnkiSearchButton userId={userId} objectives={unitObjectives} label="this unit's objectives" /></div>
        <CompanionAnkiCards userId={userId} lectureTitle={title} units={units} progress={state.progress} objectives={objectives} evidence={evidence || {}}
          misconceptions={misconceptions} pages={pages} added={state.anki?.added || []} ai={ai}
          onAdded={texts => save(s => ({ anki: { ...(s.anki || {}), added: [...(s.anki?.added || []), ...texts].slice(-500), at: Date.now() } }))} />
      </div>}
      {stage === "export" && <CompanionExport lecture={lecture} title={title} termName={termName} blockName={blockName} units={units} progress={state.progress} objectives={objectives}
        planRows={planRows} evidence={evidence || {}} misconceptions={misconceptions} intervals={intervals} studyMs={totalStudy} />}
      {stage === "units" && <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Row icon="❓" label={`Quiz current section · ${microSize} questions`} disabled={busy || !unitObjectives.length}
            hint={unitObjectives.length ? unit?.title : "link an objective to this unit under Edit units"} onClick={() => quizUnit()}
            extra={<select aria-label="Micro quiz size" value={microSize} onChange={e => setMicroSize(Number(e.target.value))} className="rounded border border-border bg-panel px-1 text-xs">
              {MICRO_SIZES.map(n => <option key={n} value={n}>{n}</option>)}</select>} />
        </div>
        <ol className="divide-y divide-border rounded-lg border border-border">
          {units.map((u, i) => {
            const coverage = unitCoverage(state.progress, u.id), mastery = unitMastery(u, planRows);
            return <li key={u.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 text-sm ${i === index ? "bg-bg" : ""}`}>
              <span className="min-w-0 flex-1"><span className="font-medium text-text-1">{i === index ? "▸ " : ""}{u.title}</span> <span className="text-xs text-text-3">slides {u.start}–{u.end}</span></span>
              <span className="text-xs text-text-2">{COVERAGE_MARK[coverage]} {COVERAGE[coverage]}</span>
              {related[u.id]?.length > 0 && <span className="w-full text-xs text-text-3">↔ related in {related[u.id].map(r => `${r.label} (${r.terms.join(", ")})`).join(" · ")}</span>}
              <span className="text-xs text-text-2">{mastery.mark} {mastery.label}</span>
              <RecallChip recall={state.progress?.[u.id]?.recall} now={now} intervals={intervals} onRecall={() => recallUnit(u)} />
              <button type="button" className="rounded border border-border px-2 py-0.5 text-xs" onClick={() => goTo(i, "read")}>{coverage === "unstudied" ? "Study" : "Open"}</button>
            </li>;
          })}
        </ol>
        <button type="button" className="self-start rounded border border-border px-3 py-1.5 text-sm" onClick={() => setStage("edit")}>🗂 Edit units</button>
      </div>}
      {stage === "edit" && <EditUnits units={aiUnits} pages={pages} objectives={objectives} onSave={next => save(s => ({ units: next, source: "manual",
        currentUnitId: next.some(u => u.id === s.currentUnitId) ? s.currentUnitId : next[0]?.id || null }))
        .then(() => recallStore.pruneLecture(userId, lectureId, [...next, ...ranges].map(u => u.id)).catch(() => {}))} onResegment={segment} working={!!working} />}
      {stage === "settings" && <RecallBar dueUnits={dueUnits} nextUnit={nextUnit} nextDue={nextDue} now={now} intervals={intervals} onRecall={recallUnit} onSaveIntervals={saveIntervals} />}
    </CompanionSheet>}
  </section>;
}

const slidesLabel = u => (u ? `slides ${u.start}–${u.end}` : "");

/** Questions work on any selected slides: linked objectives when there are some, else the lecture's, scoped to those slides. */
function scopeObjectives(objectives, u, skipped) {
  const linked = scopeObjectivesToUnit(objectives, u);
  return withoutFiller(linked.length ? linked : objectives.map(o => ({ ...o, _pageRange: [u.start, u.end] })), u, skipped);
}

/** onQuiz arguments for a closed-book recall question set; the meta lets the finished quiz score the recall check. */
function recallQuizArgs(u, objectives, skipped) {
  return [RECALL_QUESTIONS, scopeObjectives(objectives, u, skipped),
    `Closed-book recall check on "${u.title}" (lecture ${slidesLabel(u)}) only: ${RECALL_QUESTIONS} short questions on the key facts, definitions, mechanisms and distinctions taught on these slides. Do not test other parts of the lecture.`,
    { recallUnitId: u.id, slides: contentSlides(u.start, u.end, skipped).length }];
}

/** Leave filler slides out of a quiz's slide scope (real slide numbers kept). */
function withoutFiller(objectives, unit, skipped) {
  const runs = contentRanges(unit.start, unit.end, skipped);
  if (runs.length === 1 && runs[0][0] === unit.start && runs[0][1] === unit.end) return objectives;
  return objectives.map(o => { const next = { ...o, _pageRanges: runs.length ? runs : [[unit.start, unit.end]] }; delete next._pageRange; return next; });
}

/** Slides [a]–[b] ‹ › Done ✓ — the current section, editable, stepped, finished in one tap. */
function SectionControl({ unit, total, covered, canPrev, canNext, onPick, onPrev, onNext, onDone }) {
  const [from, setFrom] = useState(String(unit.start));
  const [to, setTo] = useState(String(unit.end));
  const [error, setError] = useState("");
  const changed = from.trim() !== String(unit.start) || to.trim() !== String(unit.end);
  const submit = event => {
    event.preventDefault();
    const parsed = parseSlideRange(to.trim() ? `${from.trim()}-${to.trim()}` : from, total);
    if (parsed.error) { setError(parsed.error); return; }
    setError("");
    void onPick(parsed.start, parsed.end);
  };
  const box = "w-14 rounded-md border border-border bg-panel px-2 py-1 text-center text-base font-semibold text-text-1";
  const step = "rounded-md border border-border px-2.5 py-1 text-base text-text-1 hover:border-accent disabled:opacity-30";
  return <form onSubmit={submit} aria-label="Slides you're studying" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-text-2">
    <span className="font-medium text-text-1">Slides</span>
    <input aria-label="First slide" inputMode="numeric" value={from} onChange={e => { setFrom(e.target.value); setError(""); }} className={box} />
    <span aria-hidden="true">–</span>
    <input aria-label="Last slide" inputMode="numeric" value={to} onChange={e => { setTo(e.target.value); setError(""); }} className={box} />
    {changed && <button type="submit" className="rounded-md border border-accent px-3 py-1 text-sm font-semibold text-accent">Go</button>}
    <span className="ml-auto flex items-center gap-1.5">
      <button type="button" aria-label="Previous section" disabled={!canPrev} onClick={onPrev} className={step}>‹</button>
      <button type="button" aria-label="Next section" disabled={!canNext} onClick={onNext} className={step}>›</button>
      <button type="button" onClick={onDone} aria-pressed={covered}
        className={`rounded-md border px-3 py-1 text-sm font-semibold ${covered ? "border-border text-text-2" : "border-accent text-accent"}`}>{covered ? "✓ Done" : "Done ✓"}</button>
    </span>
    {error && <p role="alert" className="w-full text-xs text-text-2">{error.startsWith("✕") ? error : `✕ ${error}`}</p>}
  </form>;
}

function SkippedSlides({ pages, skipped, unskipped, onToggle }) {
  const [open, setOpen] = useState(false);
  const flagged = fillerCandidates(pages);
  if (!flagged.length) return null;
  const summary = skippedSummary(skipped) || "No slides skipped";
  return <div className="mt-2 text-xs text-text-3">
    <span>{summary}</span> · <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} className="underline hover:text-text-1">{open ? "hide" : "show"}</button>
    {open && <ul className="mt-1 flex flex-wrap gap-1.5">{flagged.map(({ n, kind }) => {
      const back = unskipped.includes(n);
      return <li key={n}><button type="button" onClick={() => onToggle(n)} aria-pressed={!back} title={back ? "Skip this slide again" : "Put this slide back"}
        className="rounded-full border border-border px-2 py-0.5 text-text-2 hover:border-accent">{back ? "○" : "✕"} {n} {FILLER_LABEL[kind]}{back ? " · kept" : " · skipped"}</button></li>;
    })}</ul>}
  </div>;
}

function RecallHeaderChip({ dueUnits, nextUnit, nextDue, now, recall, intervals, onRecall }) {
  const chip = "rounded-full border px-2.5 py-0.5 text-xs";
  if (dueUnits.length) return <button type="button" onClick={() => onRecall(dueUnits[0])} className={`${chip} border-accent font-semibold text-accent`}>
    ⏰ Recall due · {dueUnits[0].title}{dueUnits.length > 1 ? ` +${dueUnits.length - 1}` : ""}</button>;
  if (Number.isFinite(nextDue) && nextUnit) return <span className={`${chip} border-border text-text-2`} title={`Next closed-book recall: ${nextUnit.title}`}>⏰ Recall in <span className="font-mono">{formatCountdown(nextDue - now)}</span></span>;
  if (recall?.done) { const r = retentionStatus(recall, intervals); return <span className={`${chip} border-border text-text-2`}>{r.mark} {r.label}</span>; }
  return null;
}

function RecallChip({ recall, now, intervals, onRecall }) {
  const retention = retentionStatus(recall, intervals);
  if (!recall) return <span className="text-xs text-text-3">{retention.mark} {retention.label}</span>;
  if (recall.done) return <span className="text-xs text-text-2">{retention.mark} {retention.label}</span>;
  const due = recallDue(recall, now);
  return <span className="flex items-center gap-1 text-xs text-text-2">
    <span>{retention.mark} {retention.label}</span>
    {due ? <button type="button" onClick={onRecall} className="rounded border border-accent px-2 py-0.5 font-semibold text-accent">⏰ Recall due</button>
      : <span title="Next closed-book recall check">⏱ {formatCountdown(recall.dueAt - now)}</span>}
  </span>;
}

function RecallBar({ dueUnits, nextUnit, nextDue, now, intervals, onRecall, onSaveIntervals }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [bad, setBad] = useState(false);
  const canNotify = typeof Notification !== "undefined";
  const [permission, setPermission] = useState(() => (canNotify ? Notification.permission : "unsupported"));
  return <div className="mt-3 rounded-lg border border-border p-3 text-sm">
    {dueUnits.length > 0 ? <div role="alert" className="flex flex-wrap items-center gap-2">
      <strong>⏰ Recall due:</strong>{dueUnits.map(u => <button key={u.id} type="button" onClick={() => onRecall(u)} className="rounded border border-accent px-2 py-0.5 font-semibold text-accent">{u.title}</button>)}
    </div> : Number.isFinite(nextDue) && nextUnit ? <div>⏱ Next recall: <strong>{nextUnit.title}</strong> in <span className="font-mono">{formatCountdown(nextDue - now)}</span></div>
      : <div className="text-text-3">○ Recall checks start when you rebuild a unit or mark it covered.</div>}
    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-3">
      <span>Spacing: {intervals.map(formatInterval).join(" → ")}</span>
      {!editing && <button type="button" className="underline" onClick={() => { setDraft(intervals.map(formatInterval).join(", ")); setEditing(true); }}>Change</button>}
      {editing && <><input aria-label="Recall spacing" value={draft} onChange={e => { setDraft(e.target.value); setBad(false); }} className="w-56 rounded border border-border bg-bg px-2 py-0.5 text-text-1" />
        <button type="button" className="underline" onClick={() => { const parsed = parseRecallIntervals(draft); if (!parsed) { setBad(true); return; } onSaveIntervals(parsed); setEditing(false); }}>Save</button>
        {bad && <span role="alert">✕ Use numbers with min, h, d or w, e.g. 5, 15, 1d, 3d</span>}</>}
      {canNotify && permission === "default" && <button type="button" className="underline" onClick={() => Notification.requestPermission().then(setPermission)}>🔔 Turn on recall notifications</button>}
      {permission === "granted" && <span>🔔 notifications on</span>}
      {permission === "denied" && <span>🔕 notifications blocked in browser settings</span>}
    </div>
  </div>;
}

function statusLabel(coverage, progress) {
  if (coverage === "covered") return progress.quizzes ? "Covered · quizzed" : "Ready to test";
  if (progress.reconstruction) return "Rebuilt · fix gaps";
  return COVERAGE[coverage];
}

function Tile({ label, value, sub }) {
  return <div className="rounded-xl border border-border px-4 py-3"><div className="text-xs text-text-3">{label}</div>
    <div className="mt-1 text-lg font-semibold text-text-1">{value}</div>{sub && <div className="text-[11px] text-text-3">{sub}</div>}</div>;
}

function Row({ icon, label, hint, onClick, disabled, extra }) {
  return <div className="flex w-full items-center gap-2 rounded-xl border border-border px-4 py-1 transition-colors hover:border-accent">
    <button type="button" disabled={disabled} onClick={onClick} className="flex min-h-11 flex-1 items-center gap-3 text-left text-sm text-text-1 disabled:opacity-50">
      <span aria-hidden="true" className="text-base">{icon}</span>
      <span className="min-w-0 flex-1"><span className="block font-medium">{label}</span>{hint && <span className="block truncate text-xs text-text-3">{hint}</span>}</span>
      <span aria-hidden="true" className="text-text-3">›</span>
    </button>{extra}
  </div>;
}

function ReadUnit({ unit, pages, progress, objectives, sourceUrl, onOpenSource, onSlide, onDone, onRecall, onWrite, busy = false }) {
  // pages are the teaching slides only; numbers stay the lecture's real slide numbers.
  const slides = pages.filter(p => p.n >= unit.start && p.n <= unit.end);
  const [i, setI] = useState(() => Math.max(0, slides.findIndex(p => p.n >= (progress.lastSlide || unit.start))));
  const at = Math.min(i, Math.max(0, slides.length - 1));
  const page = slides[at];
  const move = to => { const next = Math.min(slides.length - 1, Math.max(0, to)); setI(next); if (slides[next]) onSlide(slides[next].n); };
  return <div className="rounded-xl border border-border bg-panel p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-base font-semibold text-text-1">Read · {unit.title}</h3>
      <span className="text-xs text-text-3">Read to understand, then say it out loud from memory.</span>
    </div>
    {objectives.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-text-2">{objectives.map(o => <li key={o.id}>{objectiveLabel(o)}</li>)}</ul>}
    <div className="mt-3 rounded-lg border border-border bg-bg p-3">
      <div className="mb-2 flex items-center justify-between text-xs text-text-3"><span>{page ? `Slide ${page.n} · ${at + 1} of ${slides.length} in this ${unit.kind === "range" ? "range" : "unit"}` : "Every slide here was skipped as filler"}</span>
        {sourceUrl ? <a className="text-accent underline" href={`${sourceUrl}#page=${page?.n}`} target="_blank" rel="noreferrer">Open slide {page?.n} in the PDF</a>
          : onOpenSource ? <button type="button" className="text-accent underline" onClick={onOpenSource}>Load original PDF</button> : null}</div>
      <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap font-sans text-sm text-text-1">{page?.text || "(This slide has no text — open it in the PDF.)"}</pre>
    </div>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={at <= 0} onClick={() => move(at - 1)} className="rounded border border-border px-3 py-1.5 text-sm disabled:opacity-40">← Previous</button>
      <button type="button" disabled={at >= slides.length - 1} onClick={() => move(at + 1)} className="rounded border border-border px-3 py-1.5 text-sm disabled:opacity-40">Next →</button>
      <span className="ml-auto flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={onRecall} className="rounded border border-border px-3 py-1.5 text-sm disabled:opacity-40">🧠 Test recall · {RECALL_QUESTIONS} questions</button>
        <button type="button" onClick={onDone} className="rounded border border-accent px-3 py-1.5 text-sm font-semibold text-accent">Done ✓</button>
      </span>
    </div>
    <button type="button" onClick={onWrite} className="mt-2 text-xs text-text-3 underline hover:text-text-1">✎ Write it out (optional)</button>
  </div>;
}

function RebuildUnit({ unit, pages, objectives, progress, ai, onChecked, dueNow = false }) {
  const [explanation, setExplanation] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const frame = unit.framework && FRAMEWORKS[unit.framework];
  const check = async () => {
    setChecking(true); setError("");
    try {
      const raw = await ai(VERIFY_SYSTEM, verifyPrompt({ unit, slideText: unitText(unit, pages), explanation, objectives }), {}, 2000, undefined, 0.1, { timeoutMs: 120000 });
      const result = normalizeVerify(raw, unit);
      if (!result.correct.length && !result.missing.length && !result.incorrect.length && !result.incomplete.length) throw new Error("The checker returned nothing usable. Try again.");
      await onChecked(explanation, result);
    } catch (e) { setError(e?.message || "Could not check your reconstruction."); }
    finally { setChecking(false); }
  };
  return <div className="rounded-xl border border-border bg-panel p-4">
    <h3 className="text-base font-semibold text-text-1">{dueNow ? "⏰ Recall check" : "Rebuild from memory"} · {unit.title}</h3>
    {dueNow && <p className="mt-1 text-sm text-text-2">Closed book. This attempt is scored against the slides and moves your recall schedule (pass at 70%).</p>}
    <p className="mt-1 text-sm text-text-2">Slides are hidden. Explain the unit in your own words: what it is, how the pieces connect, the mechanism, and how it shows up clinically.</p>
    {frame && <p className="mt-2 text-xs text-text-3">Structure: {frame.join(" → ")}</p>}
    {progress.reconstruction && <p className="mt-2 text-xs text-text-3">Last attempt: {Math.round((progress.reconstruction.score ?? 0) * 100)}% of checked points right.</p>}
    <textarea aria-label="Your reconstruction" value={explanation} onChange={e => setExplanation(e.target.value)} rows={12}
      className="mt-3 w-full rounded-lg border border-border bg-bg p-3 text-sm text-text-1" placeholder="Type or dictate everything you remember…" />
    {error && <p role="alert" className="mt-2 text-sm text-text-2">✕ {error}</p>}
    <button type="button" disabled={checking || explanation.trim().length < 40} onClick={check}
      className="mt-2 rounded border border-accent px-3 py-1.5 text-sm font-semibold text-accent disabled:opacity-40">{checking ? "Checking against the slides…" : "Check against the slides"}</button>
    {explanation.trim().length < 40 && <span className="ml-2 text-xs text-text-3">write at least a few sentences</span>}
  </div>;
}

function VerifyUnit({ unit, pages, progress, now, busy, canQuiz, onRetry, onReread, onCovered, onQuiz }) {
  const r = progress.reconstruction?.result;
  const [open, setOpen] = useState(null);
  if (!r) return null;
  const slide = n => n && <button type="button" className="ml-1 text-xs text-accent underline" onClick={() => setOpen(open === n ? null : n)}>slide {n}</button>;
  const shown = open && pages.find(p => p.n === open);
  const score = progress.reconstruction.score;
  return <div className="rounded-xl border border-border bg-panel p-4">
    <h3 className="text-base font-semibold text-text-1">Checked against slides {unit.start}–{unit.end}</h3>
    <p className="mt-1 text-sm text-text-2">{score == null ? "" : `${Math.round(score * 100)}% of checked points right. `}{r.summary}</p>
    {progress.reconstruction.recallCheck && <p className="mt-1 text-sm font-semibold text-text-1">{progress.reconstruction.score >= RECALL_PASS ? "✓ Recall check passed" : "✕ Recall check below 70%"}{progress.recall?.done ? ` · ✓ ${retentionStatus(progress.recall).label.toLowerCase()}` : progress.recall?.dueAt ? ` · next check in ${formatCountdown(progress.recall.dueAt - now)}` : ""}</p>}
    {!progress.reconstruction.recallCheck && progress.recall?.dueAt && <p className="mt-1 text-xs text-text-3">⏱ First recall check in {formatCountdown(progress.recall.dueAt - now)}.</p>}
    <Group title="✓ Correct" items={r.correct.map((t, i) => <li key={i}>{t}</li>)} />
    <Group title="○ Missing" items={r.missing.map((m, i) => <li key={i}>{m.point}{slide(m.slide)}</li>)} />
    <Group title="✕ Incorrect" items={r.incorrect.map((m, i) => <li key={i}><span className="line-through">{m.claim}</span> → {m.fix}{slide(m.slide)}</li>)} />
    <Group title="◐ Incomplete mechanism" items={r.incomplete.map((m, i) => <li key={i}>{m.point}{m.fix ? ` → ${m.fix}` : ""}{slide(m.slide)}</li>)} />
    <Group title="⚠ Not supported by the slides" items={r.unsupported.map((t, i) => <li key={i}>{t}</li>)} />
    {shown && <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-bg p-3 font-sans text-sm text-text-1">[Slide {shown.n}]{"\n"}{shown.text}</pre>}
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" onClick={onRetry} className="rounded border border-border px-3 py-1.5 text-sm">Try again from memory</button>
      <button type="button" onClick={onReread} className="rounded border border-border px-3 py-1.5 text-sm">Re-read the slides</button>
      <button type="button" onClick={onCovered} className="rounded border border-border px-3 py-1.5 text-sm">✓ Mark unit covered</button>
      <button type="button" disabled={busy || !canQuiz} onClick={onQuiz} className="rounded border border-accent px-3 py-1.5 text-sm font-semibold text-accent disabled:opacity-40">Quiz this unit</button>
    </div>
  </div>;
}

function Group({ title, items }) {
  if (!items.length) return null;
  return <div className="mt-3"><div className="text-sm font-semibold text-text-1">{title} · {items.length}</div><ul className="mt-1 list-disc pl-5 text-sm text-text-2">{items}</ul></div>;
}

function EditUnits({ units, pages, objectives, onSave, onResegment, working }) {
  const [draft, setDraft] = useState(units);
  const [selected, setSelected] = useState(0);
  const u = draft[selected];
  const changed = JSON.stringify(draft) !== JSON.stringify(units);
  const range = (start, end) => setDraft(d => setUnitRange(d, selected, Number(start), Number(end), pages.length));
  return <div className="rounded-xl border border-border bg-panel p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-base font-semibold text-text-1">Edit units</h3>
      <button type="button" disabled={working} onClick={onResegment} className="text-xs text-accent underline disabled:opacity-40">Re-split with AI (replaces your edits)</button></div>
    <ol className="mt-2 flex flex-col gap-1">
      {draft.map((x, i) => <li key={x.id}><button type="button" aria-pressed={i === selected} onClick={() => setSelected(i)}
        className={`w-full rounded border px-2 py-1 text-left text-sm ${i === selected ? "border-accent" : "border-border"}`}>{i === selected ? "▸ " : ""}{x.title} · slides {x.start}–{x.end} · {x.objectiveIds.length} objective{x.objectiveIds.length === 1 ? "" : "s"}</button></li>)}
    </ol>
    {u && <div className="mt-3 flex flex-col gap-2 rounded-lg border border-border p-3 text-sm">
      <label className="flex items-center gap-2">Name<input aria-label="Unit name" value={u.title} onChange={e => setDraft(d => renameUnit(d, selected, e.target.value))} className="flex-1 rounded border border-border bg-bg px-2 py-1" /></label>
      <div className="flex flex-wrap items-center gap-2">Slides
        <input aria-label="First slide" type="number" min={1} max={pages.length} value={u.start} onChange={e => range(e.target.value, u.end)} className="w-20 rounded border border-border bg-bg px-2 py-1" />–
        <input aria-label="Last slide" type="number" min={1} max={pages.length} value={u.end} onChange={e => range(u.start, e.target.value)} className="w-20 rounded border border-border bg-bg px-2 py-1" />
        <button type="button" disabled={selected >= draft.length - 1} onClick={() => setDraft(d => mergeWithNext(d, selected))} className="rounded border border-border px-2 py-1 text-xs disabled:opacity-40">Merge with next</button>
        <button type="button" disabled={u.end <= u.start} onClick={() => setDraft(d => splitUnit(d, selected, Math.ceil((u.start + u.end + 1) / 2)))} className="rounded border border-border px-2 py-1 text-xs disabled:opacity-40">Split in half</button>
      </div>
      <fieldset className="mt-1"><legend className="text-xs text-text-3">Objectives this unit teaches</legend>
        <div className="mt-1 flex max-h-48 flex-col gap-1 overflow-auto">{objectives.map(o => <label key={o.id} className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={u.objectiveIds.includes(o.id)} onChange={e => setDraft(d => d.map((x, i) => i !== selected ? x
            : { ...x, objectiveIds: e.target.checked ? [...x.objectiveIds, o.id] : x.objectiveIds.filter(id => id !== o.id) }))} />{objectiveLabel(o)}</label>)}</div>
      </fieldset>
    </div>}
    <button type="button" disabled={!changed} onClick={() => onSave(draft)} className="mt-3 rounded border border-accent px-3 py-1.5 text-sm font-semibold text-accent disabled:opacity-40">Save units</button>
  </div>;
}

