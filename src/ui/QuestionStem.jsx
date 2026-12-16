import { createPortal } from "react-dom";
import { useState } from "react";
import { LabAnnotatedText, parseText } from "./LabValue.jsx";
import { sameHighlight } from "./highlightRanges.js";
import { layoutStem } from "../engine/stemLayout.js";

/** Session-local annotations. Exam stems never expose lab-reference hints. */
export function QuestionStem({ text, questionId, toolsTarget = null, toolsInBody = true }) {
  const [byText, setByText] = useState({});
  const [highlightEnabled, setHighlightEnabled] = useState(true);
  const [copyNotice, setCopyNotice] = useState("");
  const [showLabRanges, setShowLabRanges] = useState(false);
  const scope = JSON.stringify([questionId ?? null, text]);
  const highlights = byText[scope] || [];
  const hasLabValues = parseText(text || "").some((part) => part.type === "lab");
  const change = (next) => setByText(prev => ({ ...prev, [scope]: next }));
  const layout = layoutStem(text || "");
  const block = (part, id, className = "") => {
    const blockHighlights = highlights.filter(h => (h.block || "stem") === id);
    return <LabAnnotatedText text={part} className={className} annotateLabs={true} showInlineLabRanges={showLabRanges}
      highlights={blockHighlights} onHighlight={highlightEnabled ? range => { const next = { ...range, block: id }; change(highlights.some(h => sameHighlight(h, next) && (h.block || "stem") === id) ? highlights : [...highlights, next]); } : undefined}
      onRemoveHighlight={range => change(highlights.filter(h => !(sameHighlight(h, range) && (h.block || "stem") === id)))} />;
  };
  const tools = <>
    <div className="mb-2 flex gap-3 text-xs text-text-3"><button type="button" aria-pressed={highlightEnabled} className="underline" onClick={() => setHighlightEnabled(v => !v)}>{highlightEnabled ? 'Highlighting on' : 'Select text to copy'}</button><button type="button" className="underline" onClick={async () => { try { await navigator.clipboard.writeText(text || ''); setCopyNotice('Question copied'); } catch { setCopyNotice('Select text and use Copy'); } }}>Copy question</button>{copyNotice && <span role="status">{copyNotice}</span>}</div>
    {hasLabValues && <div className="mb-1">
      <button type="button" aria-pressed={showLabRanges} className="text-[11px] font-medium text-text-3 underline underline-offset-2 hover:text-text-1" onClick={() => setShowLabRanges(value => !value)}>
        {showLabRanges ? "Hide lab & vital reference ranges" : "Show lab & vital reference ranges"}
      </button>
      {showLabRanges && <span className="ml-2 text-[11px] text-text-3">Usual adult reference ranges shown inline; ranges vary by lab and patient.</span>}
    </div>}
    {!!highlights.length && <button className="min-h-9 text-xs text-text-2 underline" onClick={()=>change([])}>Clear highlights</button>}
  </>;
  return <div className="mb-2">
    {toolsTarget ? createPortal(tools, toolsTarget) : toolsInBody ? tools : null}
    {layout.labs.length || layout.figures.length || layout.bullets.length || layout.leadIn ? <div className="space-y-3 text-[15px] leading-relaxed text-text-1 sm:text-base">
      {layout.intro && <p>{block(layout.intro, "intro")}</p>}
      {!!layout.labs.length && <table className="w-full max-w-xl border-collapse text-[14px] sm:text-[15px]" aria-label="Laboratory results">
        <thead><tr className="border-b border-border text-left text-xs uppercase tracking-wide text-text-3"><th className="py-1 pr-4 font-semibold">Test</th><th className="py-1 pr-4 font-semibold">Result</th>{layout.labs.some(row => row.normal) && <th className="py-1 font-semibold">Reference</th>}</tr></thead>
        <tbody>{layout.labs.map((row, i) => <tr key={i} className="border-b border-border/50 align-top"><td className="py-1 pr-4">{row.label}</td><td className="py-1 pr-4 font-medium">{row.value}</td>{layout.labs.some(r => r.normal) && <td className="py-1 text-text-2">{row.normal}</td>}</tr>)}</tbody>
      </table>}
      {!!layout.bullets.length && <ul className="list-disc space-y-1 pl-5">{layout.bullets.map((item, i) => <li key={i}>{block(item, `bullet-${i}`)}</li>)}</ul>}
      {!!layout.figures.length && <ul className="space-y-0.5 text-[13px] text-text-2" aria-label="Figure captions">{layout.figures.map(figure => <li key={figure.id}><span className="font-semibold text-text-1">Figure {figure.id}.</span> {figure.caption}</li>)}</ul>}
      {layout.leadIn && <p className="font-medium">{block(layout.leadIn, "lead-in")}</p>}
    </div> : block(text, "stem", "block whitespace-pre-line text-[15px] leading-relaxed text-text-1 sm:text-base")}
  </div>;
}
