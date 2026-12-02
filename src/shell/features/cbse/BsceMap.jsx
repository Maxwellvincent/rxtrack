import { useMemo, useState } from "react";
import { buildBsceMap, bsceQuestionsFor, STATUS_LABELS } from "./bsceMap.js";
import { cbseQuestionKey } from "./cbsePrep.js";
import { formatCounts } from "./ReportTargets.jsx";

const pct = value => value == null ? "—" : `${Math.round(value * 100)}%`;
const STATUS_ORDER = ["weak", "mixed", "untested", "strong", "no-questions"];
const STATUS_CLASS = { weak: "border-bad text-bad", strong: "border-accent text-accent", mixed: "border-border text-text-1", untested: "border-border text-text-2", "no-questions": "border-border text-text-3" };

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
  return <span className="flex h-5 w-full overflow-hidden rounded border border-border" aria-hidden="true">
    {STATUS_ORDER.filter(status => counts[status]).map(status => <span key={status} title={`${counts[status]} ${STATUS_LABELS[status].label}`}
      className={`flex items-center justify-center text-[10px] font-bold ${status === "weak" ? "bg-bad text-white" : status === "strong" ? "bg-accent text-white" : status === "mixed" ? "bg-bg-elevated text-text-1" : "bg-bg text-text-3"}`}
      style={{ width: `${(100 * counts[status]) / total}%` }}>{STATUS_LABELS[status].symbol}</span>)}
  </span>;
}

function TopicRow({ row, busy, onPractice }) {
  const formats = formatCounts(row.formats);
  return <li className="flex flex-wrap items-start justify-between gap-2 border-b border-border py-2 text-sm">
    <span className="min-w-0 flex-1"><span className="text-text-3">#{row.n}</span> {row.topic}
      <span className="block text-xs text-text-2">{row.questions.length ? `${row.questions.length} school Qs${formats ? ` (${formats})` : ""}` : "No school questions on this yet"}{row.answered ? ` · ${row.correct}/${row.answered} right (${pct(row.accuracy)})` : ""}{row.reportHits.length ? ` · report: ${row.reportHits.map(entry => `${entry.concept}${entry.reportScore != null ? ` ${Math.round(entry.reportScore)}%` : ""}`).join("; ")}` : ""}</span></span>
    <span className="flex items-center gap-2"><StatusChip status={row.status} />{!!row.questions.length && <button disabled={busy} className="text-xs font-semibold text-accent underline disabled:opacity-40" onClick={() => onPractice(`#${row.n} ${row.topic}`, [row])}>Practice</button>}</span>
  </li>;
}

/**
 * BSCE blueprint map: the 180 high-yield BSCE topics by system and discipline,
 * each marked weak / mixed / strong / not practiced from school-question
 * accuracy (ESoft, IMCQ, homework) and score-report categories.
 */
export function BsceMap({ pool = [], itemHistory = new Map(), weakConcepts = {}, sessions = [], calibration = {}, busy = false, onPractice }) {
  const map = useMemo(() => buildBsceMap({ pool, itemHistory, keyOf: cbseQuestionKey, weakConcepts, sessions, calibration }), [pool, itemHistory, weakConcepts, sessions, calibration]);
  const [open, setOpen] = useState(null), [weakOnly, setWeakOnly] = useState(false);
  const launch = (label, rows) => {
    const questions = bsceQuestionsFor(rows, { count: 20, itemHistory, keyOf: cbseQuestionKey });
    if (questions.length) onPractice(label, questions);
  };
  return <section aria-label="BSCE blueprint map" className="rounded-xl border border-border p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-lg font-semibold">BSCE blueprint map</h2>
        <p className="mt-1 text-sm text-text-2">The 180 high-yield BSCE topics by system and discipline, scored from your ESoft, IMCQ and homework answers plus score-report categories. ✕ weak = under 70% on 2+ answers or a report category below target · ✓ strong = 80%+ on 3+ answers.</p></div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={weakOnly} onChange={e => setWeakOnly(e.target.checked)} />Weak & untested only</label>
    </div>
    <div className="mt-3"><StatusCounts counts={map.counts} /><p className="mt-1 text-xs text-text-3">{map.questions} school questions map to {map.topics.filter(row => row.questions.length).length} of 180 topics · {map.answered} answered · {pct(map.accuracy)} overall. Topics marked ○ have no school questions: cover them with outside BSCE/NBME practice.</p></div>
    <ul className="mt-4 space-y-2">
      {map.systems.map(system => {
        const expanded = open === system.id;
        const shown = system.disciplines.map(group => ({ ...group, rows: weakOnly ? group.rows.filter(row => ["weak", "mixed", "untested"].includes(row.status)) : group.rows })).filter(group => group.rows.length);
        const target = system.rows.filter(row => row.status !== "strong");
        return <li key={system.id} className="rounded-lg border border-border">
          <button type="button" aria-expanded={expanded} className="w-full p-3 text-left" onClick={() => setOpen(expanded ? null : system.id)}>
            <span className="flex flex-wrap items-center justify-between gap-2"><strong>{system.label}</strong><span className="text-sm text-text-2">{system.topics} topics · {system.answered ? `${pct(system.accuracy)} on ${system.answered} answered` : "no answers yet"}{system.reports.length ? ` · report: ${reportSummary(system.reports)}` : ""}</span></span>
            <span className="mt-2 block"><StatusBar counts={system.counts} total={system.topics} /></span>
            <span className="mt-1 block"><StatusCounts counts={system.counts} /></span>
          </button>
          {expanded && <div className="border-t border-border p-3">
            {!!target.some(row => row.questions.length) && <button disabled={busy} className="mb-3 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-40" onClick={() => launch(system.label, target)}>Practice {system.label.split(" (")[0]} — missed & unseen first</button>}
            {shown.map(group => <div key={group.discipline} className="mb-3">
              <h3 className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold"><span>{group.discipline} <span className="font-normal text-text-2">· {group.topics} topics{group.answered ? ` · ${pct(group.accuracy)}` : ""}</span></span><StatusCounts counts={group.counts} /></h3>
              <ul>{[...group.rows].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.n - b.n).map(row => <TopicRow key={row.n} row={row} busy={busy} onPractice={launch} />)}</ul>
            </div>)}
            {!shown.length && <p className="text-sm text-text-2">Nothing weak or untested here.</p>}
          </div>}
        </li>;
      })}
    </ul>
  </section>;
}
