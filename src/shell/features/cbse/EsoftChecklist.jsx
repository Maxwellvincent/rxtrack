const pct = (value) => value == null ? "—" : `${Math.round(value * 100)}%`;
const MARK = { done: "✓", started: "◐", new: "○" };
const STATUS = { done: "all answered", started: "in progress", new: "not started" };

/**
 * Every ESoft quiz in the BSCE pool, Term 1 → Term 2, with what has been
 * answered (any session counts). Practice runs the quiz in its original order;
 * Redo runs only its missed questions. Misses also feed the BSCE daily set.
 */
export function EsoftChecklist({ rows = [], busy = false, onPractice, missedOf }) {
  if (!rows.length) return null;
  const terms = [...new Set(rows.map((row) => row.term))];
  const done = rows.filter((row) => row.status === "done").length;
  return <section aria-label="ESoft quizzes" className="rounded-xl border border-border p-5">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-semibold">ESoft quizzes</h2>
      <p className="text-sm text-text-2">{done}/{rows.length} quizzes fully answered · misses come back in the daily set</p>
    </div>
    {terms.map((term) => {
      const termRows = rows.filter((row) => row.term === term);
      return <div key={term} className="mt-4">
        <h3 className="text-sm font-semibold text-text-2">{term} · {termRows.filter((row) => row.status === "done").length}/{termRows.length} done</h3>
        <ol className="mt-2 flex flex-col divide-y divide-border rounded-lg border border-border">
          {termRows.map((row) => {
            const missed = missedOf(row);
            return <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span aria-hidden="true" className="w-4 font-mono">{MARK[row.status]}</span>
              <span className="min-w-0 flex-1 truncate" title={row.id}>{row.id}</span>
              <span className="shrink-0 text-xs text-text-3">{STATUS[row.status]} · {row.answered}/{row.total} · {pct(row.accuracy)} right{row.block ? ` · ${row.block}` : ""}</span>
              <button type="button" disabled={busy} onClick={() => onPractice(row, row.questions)} className="shrink-0 rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50">
                {row.status === "new" ? "Start" : "Practice"}
              </button>
              {missed.length > 0 && <button type="button" disabled={busy} onClick={() => onPractice(row, missed, true)} className="shrink-0 rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50">
                Redo {missed.length} missed
              </button>}
            </li>;
          })}
        </ol>
      </div>;
    })}
  </section>;
}
