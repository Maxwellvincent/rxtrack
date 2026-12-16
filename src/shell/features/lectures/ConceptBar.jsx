import { useMemo, useState } from "react";
import { lectureConceptBar, conceptBarLabel, CONCEPT_MARK, CONCEPT_WORD } from "../../../engine/conceptBar.js";

const SEGMENT = { solid: "bg-good", shaky: "bg-warn", weak: "bg-bad", unseen: "bg-border" };
const TEXT = { solid: "text-good", shaky: "text-warn", weak: "text-bad", unseen: "text-text-3" };

/**
 * "Main concepts: 7 of 10 solid" with a segmented bar and the concepts still to
 * work on. Instant: built from stored practice rows and the mastery ladder.
 * Every status carries a symbol and a word, never colour alone.
 */
export function ConceptBar({ rows = [], objectives = [], evidence = {}, examDate = null, now: nowProp = null, onPractice = null, onOpenMap = null }) {
  const [mountedAt] = useState(() => Date.now());
  const now = nowProp ?? mountedAt;
  const bar = useMemo(() => lectureConceptBar(rows, { objectives, evidence, now, examDate }), [rows, objectives, evidence, now, examDate]);
  if (!bar.total) return null;
  const label = conceptBarLabel(bar);
  return (
    <details className="mt-2 text-xs" aria-label="Main concepts">
      <summary className="cursor-pointer list-none">
        <span className="font-semibold text-text-1">Main concepts: {bar.counts.solid} of {bar.total} solid</span>
        <span className="ml-2 text-text-2">{label.split(" · ").slice(1).join(" · ")}</span>
        <span role="img" aria-label={label} className="mt-1 flex h-2 w-full max-w-sm overflow-hidden rounded-full bg-bg-elevated">
          {["solid", "shaky", "weak", "unseen"].map((status) => bar.counts[status] > 0 && (
            <span key={status} className={SEGMENT[status]} style={{ width: `${(bar.counts[status] / bar.total) * 100}%` }} />
          ))}
        </span>
      </summary>
      {bar.toWork.length > 0 ? (
        <ul className="mt-2 flex max-w-2xl flex-col gap-1">
          {bar.toWork.map((concept) => (
            <li key={concept.id} className="flex items-baseline gap-2">
              <span className={`shrink-0 font-semibold ${TEXT[concept.status]}`}>{CONCEPT_MARK[concept.status]} {CONCEPT_WORD[concept.status]}</span>
              <span className="min-w-0 flex-1 truncate text-text-2" title={concept.text}>{concept.text}</span>
              {concept.attempts > 0 && concept.accuracy != null && <span className="shrink-0 text-text-3">{Math.round(concept.accuracy * 100)}% of {concept.attempts}</span>}
              {concept.emphasis > 0 && <span className="shrink-0 text-text-3">school ×{concept.emphasis}</span>}
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-good">✓ Every main concept is solid.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {onPractice && bar.toWork.length > 0 && (
          <button type="button" className="rounded border border-border px-2 py-0.5 font-semibold" onClick={() => onPractice(bar.toWork.slice(0, 5).map((concept) => concept.id))}>
            Quiz the {Math.min(5, bar.toWork.length)} weakest
          </button>
        )}
        {onOpenMap && <button type="button" className="rounded border border-border px-2 py-0.5 font-semibold" onClick={onOpenMap}>Concept map</button>}
      </div>
      <p className="mt-2 text-text-3">✓ solid: ready, or two verified applications · ✕ weak: missed last time or under 60% · ◐ shaky: answered, not solid yet · ○ not tested yet</p>
    </details>
  );
}
