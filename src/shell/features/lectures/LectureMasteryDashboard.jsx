import { COVERAGE, COVERAGE_MARK, retentionStatus } from "../../../engine/lectureCompanion.js";
import { MATRIX_COLUMNS, objectiveMatrix, unitDashboardRows } from "../../../engine/lectureMastery.js";
import { LearningTrends } from "./LearningTrends.jsx";

const label = o => (o.code ? `${o.code} · ` : "") + (o.objective || o.text || o.title || o.id);

/** Mastery dashboard: a row per unit (coverage, mastery, retention, next action) and the objective matrix. */
export function LectureMasteryDashboard({ units, objectives, planRows, progress, evidence, now, intervals, misconceptions = [], busy = false, onUnitAction, onRetest, onExam, exam, userId = null, totalSlides = null, blockObjectives = [], blockLectureIds = [] }) {
  const rows = unitDashboardRows(units, progress, planRows, now);
  const matrix = objectiveMatrix(objectives, units, progress, planRows, evidence);
  const open = misconceptions.filter(m => !m.resolved);
  return <div className="flex flex-col gap-3 rounded-xl border border-border bg-panel p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-base font-semibold text-text-1">Mastery dashboard</h3>
      {exam && <button type="button" disabled={busy} onClick={onExam} className="rounded bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">🏁 Lecture mastery exam · {exam.count} questions</button>}
    </div>
    <p className="text-xs text-text-3">Coverage = studied the slides. Mastery = shown on independent questions. Retention = passed spaced recall checks. Each is tracked on its own.</p>

    <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead className="text-xs text-text-3"><tr><th className="py-1 pr-2 font-medium">Unit</th><th className="pr-2 font-medium">Coverage</th><th className="pr-2 font-medium">Mastery</th><th className="pr-2 font-medium">Retention</th><th className="font-medium">Next action</th></tr></thead>
      <tbody className="divide-y divide-border">{rows.map(r => {
        const retention = retentionStatus(r.recall, intervals);
        return <tr key={r.unit.id}>
          <td className="py-1.5 pr-2"><span className="font-medium text-text-1">{r.unit.title}</span> <span className="text-xs text-text-3">{r.unit.start}–{r.unit.end}</span></td>
          <td className="pr-2 text-xs">{COVERAGE_MARK[r.coverage]} {COVERAGE[r.coverage]}</td>
          <td className="pr-2 text-xs">{r.mastery.mark} {r.mastery.label}{r.mastery.total ? ` · ${r.mastery.ready}/${r.mastery.total}` : ""}</td>
          <td className="pr-2 text-xs">{retention.mark} {retention.label}</td>
          <td>{["done", "wait"].includes(r.next.key) ? <span className="text-xs text-text-3">{r.next.label}</span>
            : <button type="button" disabled={busy && ["quiz", "retest"].includes(r.next.key)} onClick={() => onUnitAction(r)} className="rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50">{r.next.label}</button>}</td>
        </tr>;
      })}</tbody>
    </table></div>

    {open.length > 0 && <div className="rounded-lg border border-border p-3 text-sm">
      <p className="font-semibold">⚠ Recurring wrong associations · {open.length}</p>
      <ul className="mt-1 space-y-1 text-xs text-text-2">{open.map(m => <li key={m.key}>Picked “{m.selected}” on {m.count} questions{m.keyed.length ? <> when the answer was “{m.keyed.join("” / “")}”</> : null} · retested first</li>)}</ul>
      <button type="button" disabled={busy} onClick={onRetest} className="mt-2 rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50">🎯 Retest these now</button>
    </div>}
    {misconceptions.some(m => m.resolved) && <p className="text-xs text-text-3">✓ Resolved: {misconceptions.filter(m => m.resolved).map(m => `“${m.selected}”`).join(", ")} (answered correctly since)</p>}

    <div className="overflow-x-auto"><table className="w-full text-left text-sm" aria-label="Objective mastery matrix">
      <thead className="text-xs text-text-3"><tr><th className="py-1 pr-2 font-medium">Objective</th>{MATRIX_COLUMNS.map(c => <th key={c.key} className="px-1 text-center font-medium">{c.label}</th>)}</tr></thead>
      <tbody className="divide-y divide-border">{matrix.map(m => <tr key={m.objective.id}>
        <td className="py-1.5 pr-2 text-xs text-text-1">{label(m.objective)}{!m.owners.length && <span className="text-text-3"> · ⚠ not in any unit</span>}</td>
        {MATRIX_COLUMNS.map(c => <td key={c.key} className="px-1 text-center font-mono text-xs" aria-label={`${c.label}: ${m.cells[c.key] ? "yes" : "no"}`}>{m.cells[c.key] ? "✓" : "○"}</td>)}
      </tr>)}</tbody>
    </table></div>
    <p className="text-xs text-text-3">✓ yes · ○ not yet. Reconstructed = rebuild scored 70%+. Applied = a correct clinical-application question. Retained = passed every scheduled recall check.</p>
    <LearningTrends userId={userId} objectives={objectives} evidence={evidence} units={units} progress={progress} totalSlides={totalSlides} blockObjectives={blockObjectives} blockLectureIds={blockLectureIds} now={now} />
  </div>;
}
