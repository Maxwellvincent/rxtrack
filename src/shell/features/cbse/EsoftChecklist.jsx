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
      return <div key={term} className="mt-4">
        <h3 className="text-sm font-semibold text-text-2">{term} · {termRows.filter((row) => row.status === "done").length}/{termRows.length} done</h3>
        <ol className="mt-2 flex flex-col divide-y divide-border rounded-lg border border-border">
          {termRows.map((row) => {
            const missed = missedOf(row);
            return <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span aria-hidden="true" className="w-4 font-mono">{MARK[row.status]}</span>
              <span className="min-w-0 flex-1 truncate" title={row.id}>{bankName(row.id)}</span>
              <span className="shrink-0 text-xs text-text-3">{STATUS[row.status]} · {row.answered}/{row.total} · {pct(row.accuracy)} right</span>
              {onFile && blocks.length > 0 && <FiledUnder row={row} blocks={blocks} termNames={termNames} busy={busy} onFile={onFile} guess={guessOf(row)} />}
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

function FiledUnder({ row, blocks, termNames, busy, onFile, guess }) {
  const bankName = useBankDisplayName();
  const filed = blocks.some((block) => block.id === row.blockId);
  const suggest = !filed && guess ? guess : null;
  return <span className="flex shrink-0 items-center gap-1 text-xs">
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
