import { useBankDisplayName } from "../../hooks/useBankDisplayName.jsx";
const pct = (value) => value == null ? "—" : `${Math.round(value * 100)}%`;
const MARK = { done: "✓", started: "◐", new: "○" };
const STATUS = { done: "all answered", started: "in progress", new: "not started" };

/**
 * Every ESoft quiz in the BSCE pool, Term 1 → Term 2, with what has been
 * answered (any session counts). Practice runs the quiz in its original order;
 * Redo runs only its missed questions. Misses also feed the BSCE daily set.
 */
export function EsoftChecklist({ rows = [], busy = false, onPractice, missedOf, blocks = [], onFile, guessOf = () => null, bare = false }) {
  const bankName = useBankDisplayName();
  if (!rows.length) return null;
  const termNames = [...new Set(blocks.map((block) => block.termName || "Other"))];
  const terms = [...new Set(rows.map((row) => row.term))];
  const done = rows.filter((row) => row.status === "done").length;
  return <section aria-label="ESoft quizzes" className={bare ? "" : "rounded-xl border border-border p-5"}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      {!bare && <h2 className="text-lg font-semibold">ESoft quizzes</h2>}
      <p className="text-sm text-text-2">{done}/{rows.length} quizzes fully answered · misses come back in the daily set</p>
    </div>
    {terms.map((term) => {
      const termRows = rows.filter((row) => row.term === term);
      const termDone = termRows.filter((row) => row.status === "done").length;
      const groups = [...new Set(termRows.map((row) => row.blockId || ""))];
      return <details key={term} open={termDone < termRows.length || undefined} className="mt-4">
        <summary className="cursor-pointer text-sm font-semibold text-text-2">{term} · {termDone}/{termRows.length} done{termDone === termRows.length ? " ✓" : ""}</summary>
        {groups.map((blockId) => {
          const block = blocks.find((item) => item.id === blockId);
          const groupRows = termRows.filter((row) => (row.blockId || "") === blockId);
          return <div key={blockId || "unfiled"} className="mt-3">
            <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-text-3">{block?.name || "⚠ Not filed"}</h4>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {groupRows.map((row) => {
                const missed = missedOf(row);
                const filed = !!block;
                const share = row.total ? Math.round((row.answered / row.total) * 100) : 0;
                return <li key={row.id} className="flex flex-col gap-1.5 rounded-lg border border-border bg-bg-elevated p-3 text-sm">
                  <div className="flex items-start gap-2">
                    <span aria-hidden="true" className="font-mono">{MARK[row.status]}</span>
                    <span className="min-w-0 flex-1 font-medium leading-snug" title={row.id}>{bankName(row.id)}</span>
                  </div>
                  <div className="h-1 overflow-hidden rounded bg-border" aria-hidden="true"><div className="h-full bg-accent" style={{ width: `${share}%` }} /></div>
                  <span className="text-xs text-text-3">{STATUS[row.status]} · {row.answered}/{row.total} · {pct(row.accuracy)} right</span>
                  {!filed && onFile && blocks.length > 0 && <FiledUnder row={row} blocks={blocks} termNames={termNames} busy={busy} onFile={onFile} guess={guessOf(row)} />}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy} onClick={() => onPractice(row, row.questions)} className="rounded border border-border px-2.5 py-1 text-xs font-semibold disabled:opacity-50">
                      {row.status === "new" ? "Start" : row.status === "done" ? "Retake" : "Continue"}
                    </button>
                    {missed.length > 0 && <button type="button" disabled={busy} onClick={() => onPractice(row, missed, true)} className="rounded border border-border px-2.5 py-1 text-xs disabled:opacity-50">
                      Redo {missed.length} missed
                    </button>}
                  </div>
                </li>;
              })}
            </ul>
          </div>;
        })}
      </details>;
    })}
  </section>;
}

function FiledUnder({ row, blocks, termNames, busy, onFile, guess }) {
  const bankName = useBankDisplayName();
  const filed = blocks.some((block) => block.id === row.blockId);
  const suggest = !filed && guess ? guess : null;
  return <span className="flex flex-wrap items-center gap-1 text-xs">
    <label className="inline-flex items-center gap-1 text-text-3">
      {filed ? "Filed under" : "⚠ Not filed"}
      <select aria-label={`Filed under for ${bankName(row.id)}`} disabled={busy} value={filed ? row.blockId : ""}
        onChange={(event) => event.target.value && onFile(row, event.target.value)} className="rounded border border-border bg-panel px-1 py-0.5 text-text-1">
        {!filed && <option value="">Choose block…</option>}
        {termNames.map((term) => <optgroup key={term} label={term}>
          {blocks.filter((block) => (block.termName || "Other") === term).map((block) => <option key={block.id} value={block.id}>{block.name}</option>)}
        </optgroup>)}
      </select>
    </label>
    {suggest && <button type="button" disabled={busy} onClick={() => onFile(row, suggest.id)} className="rounded border border-border px-2 py-0.5 disabled:opacity-50"
      title={`Name suggests ${suggest.termName ? `${suggest.termName} · ` : ""}${suggest.name}`}>File under {suggest.name}?</button>}
  </span>;
}
