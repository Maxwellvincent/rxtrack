import { useEffect, useMemo, useState } from "react";
import { conceptBarFor, CONCEPT_MARK, CONCEPT_WORD } from "../../../engine/conceptBar.js";
import { conceptGroups, conceptMapModel } from "../../../engine/conceptMap.js";
import { objectiveConnectionMap } from "../../../engine/objectiveConnections.js";
import { requestConnectionMap, useConnectionMapQueue } from "../../reserve/connectionMapQueue.js";

const FILL = { solid: "var(--good)", shaky: "var(--warn)", weak: "var(--bad)", unseen: "var(--border)" };
const TEXT = { solid: "text-good", shaky: "text-warn", weak: "text-bad", unseen: "text-text-3" };
const STATE_WORD = { repair: "needs repair", due: "retest due", unseen: "not tested", waiting: "practiced" };
const SIZE = 360;

function ConceptDetail({ node, onPractice }) {
  if (!node) return <p className="text-sm text-text-3">Tap a concept to see it and quiz it.</p>;
  return <div className="flex flex-col gap-2 text-sm">
    <p><span className={`font-semibold ${TEXT[node.status]}`}>{CONCEPT_MARK[node.status]} {CONCEPT_WORD[node.status]}</span>
      {node.attempts > 0 && node.accuracy != null && <span className="ml-2 text-text-3">{Math.round(node.accuracy * 100)}% of {node.attempts}</span>}</p>
    <p className="text-text-1">{node.code ? <span className="mr-1 font-mono text-xs text-text-3">{node.code}</span> : null}{node.text}</p>
    {node.teaches && node.teaches !== node.text && <p className="text-xs text-text-2">{node.teaches}</p>}
    {node.connections?.length > 0 && <ul className="flex flex-col gap-1 text-xs text-text-2">
      {node.connections.map((row) => <li key={row.id}>• {row.label}{row.state ? <span className="text-text-3"> · {STATE_WORD[row.state] || row.state}</span> : null}{row.buildsOn.length ? <span className="text-text-3"> · builds on {row.buildsOn.join(", ")}</span> : null}{row.page != null ? <span className="text-text-3"> · slide {row.page}</span> : null}</li>)}
    </ul>}
    {onPractice && <button type="button" onClick={() => onPractice([node.id])} className="self-start rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white">Quiz this concept</button>}
  </div>;
}

/**
 * One-screen map of how a lecture's main concepts connect, coloured by the
 * concept bar. Built only from saved data (no AI at view time). Without a
 * stored connection map it lists the concepts grouped by unit and queues the
 * map build in the background.
 */
export function ConceptMap({ userId, rows = [], objectives = [], evidence = {}, examDate = null, catalog = {}, scope = null, units = [], onPractice = null, onClose, lectureConcepts = null, questions = [], explanations = null }) {
  const [now] = useState(() => Date.now());
  const [selectedId, setSelectedId] = useState(null);
  const queue = useConnectionMapQueue();
  const bar = useMemo(() => conceptBarFor(rows, { objectives, evidence, now, examDate, lectureConcepts, questions, explanations }), [rows, objectives, evidence, now, examDate, lectureConcepts, questions, explanations]);
  const map = useMemo(() => (scope?.objectives?.length ? objectiveConnectionMap(catalog || {}, evidence, scope, now) : []), [catalog, evidence, scope, now]);
  const model = useMemo(() => conceptMapModel({ concepts: bar.concepts, map, width: SIZE, height: SIZE }), [bar.concepts, map]);
  const groups = useMemo(() => conceptGroups(bar.concepts, units), [bar.concepts, units]);
  const unmapped = useMemo(() => map.filter((group) => !group.mapped).map((group) => group.objective), [map]);
  const buildState = scope?.lectureId ? queue[scope.lectureId] : null;

  useEffect(() => {
    if (!unmapped.length || !scope?.lectureId) return;
    requestConnectionMap({ userId, scope, objectives: unmapped });
  }, [userId, scope, unmapped]);

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  const selected = byId.get(selectedId) || null;
  const practice = onPractice ? (ids) => { onPractice(ids); onClose?.(); } : null;

  return <div role="dialog" aria-modal="true" aria-label="Concept map" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3" onClick={onClose}>
    <div className="flex max-h-full w-full max-w-3xl flex-col gap-3 overflow-y-auto rounded-2xl border border-border bg-bg-elevated p-4 shadow-lg" onClick={(event) => event.stopPropagation()}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Concept map</h2>
          <p className="text-xs text-text-3">{bar.counts.solid} of {bar.total} solid · ✓ solid · ◐ shaky · ✕ weak · ○ not tested yet{model.edges.length ? " · lines join concepts taught on the same slides" : ""}</p>
        </div>
        <button type="button" onClick={onClose} className="rounded border border-border px-2 py-1 text-sm">Close</button>
      </div>
      {model.mapped ? <div className="flex flex-col gap-3 md:flex-row">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`${model.nodes.length} concepts, ${model.edges.length} links`} className="w-full max-w-sm shrink-0 self-center">
          {model.edges.map((edge) => {
            const a = byId.get(edge.from), b = byId.get(edge.to);
            const active = selectedId && (edge.from === selectedId || edge.to === selectedId);
            return <line key={`${edge.from}-${edge.to}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} style={{ stroke: active ? "var(--accent)" : "var(--border)" }} strokeWidth={active ? 2.5 : 1.5}>
              <title>Both taught on slide {edge.pages.join(", ")}</title>
            </line>;
          })}
          {model.nodes.map((node) => <g key={node.id} role="button" tabIndex={0} aria-label={`${node.index}. ${CONCEPT_WORD[node.status]}: ${node.text}`} onClick={() => setSelectedId(node.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedId(node.id); } }} className="cursor-pointer">
            <circle cx={node.x} cy={node.y} r={selectedId === node.id ? 19 : 16} style={{ fill: FILL[node.status], stroke: selectedId === node.id ? "var(--accent)" : "var(--bg-elevated)" }} strokeWidth="3" />
            <text x={node.x} y={node.y + 4} textAnchor="middle" fontSize="12" fontWeight="700" style={{ fill: node.status === "unseen" ? "var(--text-1)" : "#fff" }}>{node.index}</text>
            <title>{CONCEPT_MARK[node.status]} {node.text}</title>
          </g>)}
        </svg>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <ConceptDetail node={selected} onPractice={practice} />
          <ol className="flex flex-col gap-0.5 text-xs">
            {model.nodes.map((node) => <li key={node.id}>
              <button type="button" onClick={() => setSelectedId(node.id)} className={`w-full truncate text-left ${selectedId === node.id ? "font-semibold text-text-1" : "text-text-2"}`} title={node.text}>
                <span className={TEXT[node.status]}>{node.index}. {CONCEPT_MARK[node.status]}</span> {node.text}
              </button>
            </li>)}
          </ol>
        </div>
      </div> : <div className="flex flex-col gap-3">
        <p className="text-xs text-text-2">{buildState === "failed" ? "The connection map could not be built this time; your concepts are listed by unit below." : "No connection map saved for this lecture yet. It is being built in the background; meanwhile, your concepts by unit:"}</p>
        {groups.map((group) => <section key={group.title}>
          <h3 className="text-sm font-semibold">{group.title}</h3>
          <ul className="mt-1 flex flex-col gap-0.5 text-sm">
            {group.concepts.map((concept) => <li key={concept.id} className="flex items-baseline gap-2">
              <span className={`shrink-0 text-xs font-semibold ${TEXT[concept.status]}`}>{CONCEPT_MARK[concept.status]} {CONCEPT_WORD[concept.status]}</span>
              <span className="min-w-0 flex-1 text-text-2">{concept.text}</span>
              {practice && concept.status !== "solid" && <button type="button" onClick={() => practice([concept.id])} className="shrink-0 rounded border border-border px-2 py-0.5 text-xs">Quiz</button>}
            </li>)}
          </ul>
        </section>)}
      </div>}
    </div>
  </div>;
}
