import { useMemo, useState } from "react";
import { Baby, Bone, Brain, ChevronDown, Dna, Droplets, FlaskConical, GraduationCap, HeartHandshake, HeartPulse, Search, Shield, Sparkles, Utensils, Wind } from "lucide-react";
import { buildBsceMap, bsceQuestionsFor, reviewLinks, STATUS_LABELS, topicReviewPrompt } from "./bsceMap.js";
import { cbseQuestionKey } from "./cbsePrep.js";
import { formatCounts } from "./ReportTargets.jsx";

const pct = value => value == null ? "—" : `${Math.round(value * 100)}%`;
const STATUS_ORDER = ["weak", "mixed", "untested", "strong", "no-questions"];
const STATUS_CLASS = { weak: "border-bad text-bad", strong: "border-accent text-accent", mixed: "border-border text-text-1", untested: "border-border text-text-2", "no-questions": "border-border text-text-3" };
const SYSTEM_ICONS = { gen: Dna, imm: Shield, beh: HeartHandshake, neu: Brain, msk: Bone, cvs: HeartPulse, rsp: Wind, ren: Droplets, gi: Utensils, rpr: Baby, end: FlaskConical };
const shortLabel = label => label.split(" (")[0];
const clip = (text, max) => { const value = String(text || "").replace(/\s+/g, " ").trim(); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };

/** Distinct report categories, lowest score first, at most three. */
export function reportSummary(entries = []) {
  const byConcept = new Map();
  for (const entry of entries) {
    const key = String(entry.concept || "").replace(/^\d+\s+/, "").trim();
    const prior = byConcept.get(key);
    if (!prior || (entry.reportScore != null && (prior.reportScore == null || entry.reportScore < prior.reportScore))) byConcept.set(key, { ...entry, concept: key });
  }
  return [...byConcept.values()].sort((a, b) => (a.reportScore ?? 101) - (b.reportScore ?? 101)).slice(0, 3)
    .map(entry => `${entry.concept}${entry.reportScore != null ? ` ${Math.round(entry.reportScore)}%` : ""}`).join("; ");
}

/** "✕ Weak" — symbol and word, never color alone. */
export function StatusChip({ status }) {
  const { symbol, label } = STATUS_LABELS[status];
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${STATUS_CLASS[status]}`}><span aria-hidden="true">{symbol}</span>{label}</span>;
}

function StatusCounts({ counts }) {
  return <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-2">{STATUS_ORDER.filter(status => counts[status]).map(status => <span key={status}><span aria-hidden="true">{STATUS_LABELS[status].symbol}</span> {counts[status]} {STATUS_LABELS[status].label.toLowerCase()}</span>)}</span>;
}

/** Stacked bar of topic statuses, each segment labelled with its symbol. */
function StatusBar({ counts, total }) {
  return <span className="flex h-4 w-full overflow-hidden rounded border border-border" aria-hidden="true">
    {STATUS_ORDER.filter(status => counts[status]).map(status => <span key={status} title={`${counts[status]} ${STATUS_LABELS[status].label}`}
      className={`flex items-center justify-center text-[10px] font-bold ${status === "weak" ? "bg-bad text-white" : status === "strong" ? "bg-accent text-white" : status === "mixed" ? "bg-bg-elevated text-text-1" : "bg-bg text-text-3"}`}
      style={{ width: `${(100 * counts[status]) / total}%` }}>{STATUS_LABELS[status].symbol}</span>)}
  </span>;
}

/** One missed question: stem, the pick, the key. */
function MissLine({ miss }) {
  const { question, picked } = miss, choices = question.choices || {};
  return <li className="rounded-lg bg-bg p-2 text-xs">
    <span className="block text-text-1">{clip(question.stem, 220)}</span>
    <span className="mt-1 block">{picked && picked !== question.correct && <span className="mr-3 text-bad"><span aria-hidden="true">✕</span> You: {picked}. {clip(choices[picked], 60)}</span>}
      <span className="text-accent"><span aria-hidden="true">✓</span> Key: {question.correct}. {clip(choices[question.correct], 80)}</span></span>
    <span className="mt-0.5 block text-text-3">{question.sourceFile}{miss.topic ? ` · BSCE #${miss.topic.n} ${miss.topic.topic}` : ""}</span>
  </li>;
}

/** One subtopic's misses (e.g. Neuro · Pathology · Demyelinating & degenerative diseases) with review actions. */
function SubtopicRow({ group, systemLabel, busy, ask }) {
  const [open, setOpen] = useState(false);
  return <li className="border-b border-border py-2 text-sm">
    <button type="button" aria-expanded={open} className="flex w-full items-start justify-between gap-2 text-left" onClick={() => setOpen(!open)}>
      <span className="min-w-0 flex-1">{group.subtopic}<span className="block text-xs text-text-2">{group.discipline}{group.misses.some(miss => miss.topic) ? ` · BSCE ${[...new Set(group.misses.filter(miss => miss.topic).map(miss => `#${miss.topic.n}`))].join(", ")}` : ""}</span></span>
      <span className="flex items-center gap-2"><span className="rounded-full border border-bad px-2 py-0.5 text-xs font-semibold text-bad"><span aria-hidden="true">✕</span> {group.misses.length} missed</span><ChevronDown size={16} aria-hidden="true" className={`text-text-3 transition-transform ${open ? "rotate-180" : ""}`} /></span>
    </button>
    {open && <div className="mt-2 pl-4">
      <ul className="space-y-2">{group.misses.map(miss => <MissLine key={cbseQuestionKey(miss.question)} miss={miss} />)}</ul>
      <ReviewActions topic={group.subtopic === "Other" ? `${systemLabel} ${group.misses[0]?.question.choices?.[group.misses[0]?.question.correct] || ""}`.trim() : `${group.subtopic} ${systemLabel}`} misses={group.misses} busy={busy} ask={ask} onPractice={null} />
    </div>}
  </li>;
}

/** Review actions for one topic: app practice, Bootcamp, AI summary, Google. */
function ReviewActions({ topic, misses, busy, onPractice, ask }) {
  const [ai, setAi] = useState({ state: "idle", text: "" });
  const links = reviewLinks(topic);
  const runAi = async () => {
    setAi({ state: "loading", text: "" });
    try {
      const { system, user } = topicReviewPrompt(topic, misses);
      const text = await ask(system, user, 700);
      setAi({ state: "done", text: String(text || "").trim() || "No answer came back. Try again." });
    } catch (error) { setAi({ state: "error", text: error.message || "AI review failed." }); }
  };
  const chip = "inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-semibold hover:border-accent";
  return <div className="mt-2">
    <div className="flex flex-wrap gap-2">
      {onPractice && <button disabled={busy} className={`${chip} bg-accent text-white border-accent disabled:opacity-40`} onClick={onPractice}>Practice</button>}
      <a className={chip} href={links.bootcamp} target="_blank" rel="noreferrer"><GraduationCap size={14} aria-hidden="true" />Bootcamp ↗</a>
      {ask && <button type="button" disabled={ai.state === "loading"} className={`${chip} disabled:opacity-40`} onClick={runAi}><Sparkles size={14} aria-hidden="true" />{ai.state === "loading" ? "Reviewing…" : ai.state === "done" ? "Redo AI review" : "AI quick review"}</button>}
      <a className={chip} href={links.google} target="_blank" rel="noreferrer"><Search size={14} aria-hidden="true" />Google ↗</a>
    </div>
    {ai.state !== "idle" && ai.state !== "loading" && <div role={ai.state === "error" ? "alert" : "status"} className={`mt-2 whitespace-pre-wrap rounded-lg border p-3 text-sm ${ai.state === "error" ? "border-bad" : "border-accent/40 bg-panel"}`}>{ai.text}</div>}
  </div>;
}

function TopicRow({ row, busy, onPractice, ask }) {
  const [open, setOpen] = useState(false);
  const formats = formatCounts(row.formats);
  return <li className="border-b border-border py-2 text-sm">
    <button type="button" aria-expanded={open} className="flex w-full flex-wrap items-start justify-between gap-2 text-left" onClick={() => setOpen(!open)}>
      <span className="min-w-0 flex-1"><span className="text-text-3">#{row.n}</span> {row.topic}
        <span className="block text-xs text-text-2">{row.questions.length ? `${row.questions.length} school Qs${formats ? ` (${formats})` : ""}` : "No school questions on this yet"}{row.answered ? ` · ${row.correct}/${row.answered} right (${pct(row.accuracy)})` : ""}{row.misses.length ? ` · ${row.misses.length} missed` : ""}{row.reportHits.length ? ` · report: ${row.reportHits.map(entry => `${entry.concept}${entry.reportScore != null ? ` ${Math.round(entry.reportScore)}%` : ""}`).join("; ")}` : ""}</span></span>
      <span className="flex items-center gap-2"><StatusChip status={row.status} /><ChevronDown size={16} aria-hidden="true" className={`text-text-3 transition-transform ${open ? "rotate-180" : ""}`} /></span>
    </button>
    {open && <div className="mt-2 pl-4">
      {!!row.misses.length && <ul className="space-y-2">{row.misses.map(miss => <MissLine key={cbseQuestionKey(miss.question)} miss={miss} />)}</ul>}
      <ReviewActions topic={row.topic} misses={row.misses} busy={busy} ask={ask} onPractice={row.questions.length ? () => onPractice(`#${row.n} ${row.topic}`, [row]) : null} />
    </div>}
  </li>;
}

function SystemCard({ system, expanded, onToggle }) {
  const Icon = SYSTEM_ICONS[system.id] || Dna;
  const weak = system.counts.weak;
  return <button type="button" aria-expanded={expanded} onClick={onToggle}
    className={`flex h-full flex-col gap-2 rounded-xl border p-4 text-left transition hover:border-accent ${expanded ? "border-accent ring-1 ring-accent" : weak ? "border-bad/60" : "border-border"}`}>
    <span className="flex items-start justify-between gap-2">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${weak ? "bg-bad/10 text-bad" : "bg-accent/10 text-accent"}`}><Icon size={22} aria-hidden="true" /></span>
      <span className="text-right"><strong className="block text-xl leading-none">{pct(system.accuracy)}</strong><span className="text-[11px] text-text-3">{system.answered ? `${system.answered} answered` : "no answers yet"}</span></span>
    </span>
    <strong className="text-sm leading-tight">{system.label}</strong>
    <StatusBar counts={system.counts} total={system.topics} />
    <StatusCounts counts={system.counts} />
    {!!system.missed && <span className="text-xs font-semibold text-bad"><span aria-hidden="true">✕</span> {system.missed} missed {system.missed === 1 ? "question" : "questions"}</span>}
    {!!system.reports.length && <span className="text-[11px] text-text-2">Report: {reportSummary(system.reports)}</span>}
  </button>;
}

/**
 * BSCE blueprint map: the 180 high-yield BSCE topics as a grid of systems.
 * Opening a system lists its topics by discipline, weakest first; opening a
 * topic shows the school questions missed on it and review actions.
 */
export function BsceMap({ pool = [], itemHistory = new Map(), weakConcepts = {}, sessions = [], calibration = {}, busy = false, onPractice, ask = null }) {
  const map = useMemo(() => buildBsceMap({ pool, itemHistory, keyOf: cbseQuestionKey, weakConcepts, sessions, calibration }), [pool, itemHistory, weakConcepts, sessions, calibration]);
  const [open, setOpen] = useState(null), [weakOnly, setWeakOnly] = useState(false), [discipline, setDiscipline] = useState("all");
  const launch = (label, rows) => {
    const questions = bsceQuestionsFor(rows, { count: 20, itemHistory, keyOf: cbseQuestionKey });
    if (questions.length) onPractice(label, questions);
  };
  const system = map.systems.find(item => item.id === open);
  const toggle = id => { setOpen(open === id ? null : id); setDiscipline("all"); };
  const groups = system ? system.disciplines.filter(group => discipline === "all" || group.discipline === discipline)
    .map(group => ({ ...group, rows: weakOnly ? group.rows.filter(row => ["weak", "mixed", "untested"].includes(row.status)) : group.rows })).filter(group => group.rows.length) : [];
  const target = system ? system.rows.filter(row => row.status !== "strong") : [];
  const SystemIcon = system ? SYSTEM_ICONS[system.id] || Dna : null;
  return <section aria-label="BSCE blueprint map" className="rounded-xl border border-border p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-lg font-semibold">BSCE blueprint map</h2>
        <p className="mt-1 text-sm text-text-2">The 180 high-yield BSCE topics by system, scored from your ESoft, IMCQ and homework answers (including picks recorded on uploaded quiz reviews) plus score-report categories. Open a system for its 180-topic checklist, then your missed questions filed by discipline and board-review subtopic, each with review actions.</p>
        <p className="mt-1 text-xs text-text-3">✕ weak = under 70% on 2+ answers or a report category below target · ~ mixed · ✓ strong = 80%+ on 3+ answers · ? not practiced · ○ no school questions</p></div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={weakOnly} onChange={e => setWeakOnly(e.target.checked)} />Weak & untested only</label>
    </div>
    <div className="mt-3"><StatusCounts counts={map.counts} /><p className="mt-1 text-xs text-text-3">{map.questions} school questions map to {map.topics.filter(row => row.questions.length).length} of 180 topics · {map.answered} answered · {pct(map.accuracy)} overall.</p></div>
    <ul className="mt-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {map.systems.map(item => <li key={item.id}><SystemCard system={item} expanded={open === item.id} onToggle={() => toggle(item.id)} /></li>)}
    </ul>
    {system && <div className="mt-4 rounded-xl border border-accent/50 bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold"><SystemIcon size={20} aria-hidden="true" />{system.label}<span className="font-normal text-text-2">· {system.topics} topics</span></h3>
        {target.some(row => row.questions.length) && <button disabled={busy} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-40" onClick={() => launch(system.label, target)}>Practice {shortLabel(system.label)} — missed & unseen first</button>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Discipline">
        {[{ discipline: "all", counts: system.counts }, ...system.disciplines].map(group => <button key={group.discipline} type="button" aria-pressed={discipline === group.discipline}
          className={`rounded-full border px-3 py-1 text-xs ${discipline === group.discipline ? "border-accent text-accent" : "border-border text-text-2"}`} onClick={() => setDiscipline(group.discipline)}>
          {group.discipline === "all" ? "All" : group.discipline}{group.counts.weak ? ` · ✕ ${group.counts.weak}` : ""}</button>)}
      </div>
      {groups.map(group => <div key={group.discipline} className="mt-4">
        <h4 className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold"><span>{group.discipline} <span className="font-normal text-text-2">· {group.topics} topics{group.answered ? ` · ${pct(group.accuracy)}` : ""}</span></span><StatusCounts counts={group.counts} /></h4>
        <ul>{[...group.rows].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || b.misses.length - a.misses.length || a.n - b.n).map(row => <TopicRow key={row.n} row={row} busy={busy} ask={ask} onPractice={launch} />)}</ul>
      </div>)}
      {!groups.length && !system.subtopics.length && <p className="mt-3 text-sm text-text-2">Nothing weak or untested here.</p>}
      {!!system.subtopics.length && <div className="mt-6 border-t border-border pt-4">
        <h4 className="text-sm font-semibold"><span aria-hidden="true">✕</span> Your misses by subtopic <span className="font-normal text-text-2">· {system.missed} missed {shortLabel(system.label)} {system.missed === 1 ? "question" : "questions"}, grouped by discipline and board-review subtopic</span></h4>
        <ul className="mt-2">{system.subtopics.filter(group => discipline === "all" || group.discipline === discipline).map(group => <SubtopicRow key={`${group.discipline}:${group.subtopic}`} group={group} systemLabel={shortLabel(system.label)} busy={busy} ask={ask} />)}</ul>
      </div>}
    </div>}
    {!!map.unfiledMisses.length && <details className="mt-4 rounded-xl border border-border p-4">
      <summary className="cursor-pointer text-sm font-semibold"><span aria-hidden="true">✕</span> {map.unfiledMisses.length} missed questions not yet filed to a system</summary>
      <ul className="mt-3">{[{ discipline: "Mixed", subtopic: "Other", misses: map.unfiledMisses }].map(group => <SubtopicRow key="unfiled" group={group} systemLabel="" busy={busy} ask={ask} />)}</ul>
    </details>}
  </section>;
}
