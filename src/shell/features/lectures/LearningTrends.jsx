import { useMemo, useState } from "react";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as recallStore from "../../../stores/recallSchedule.js";
import { learningTrends, lectureTrendInputs, blockTrendInputs, pctOf, trendWords } from "../../../engine/companionAnalytics.js";
import { lectureReflections } from "../../../engine/lectureMastery.js";
import { ERROR_REASON_LABEL } from "../exam/questionReading.js";

const BARS = "▁▂▃▄▅▆▇█";
const bar = pct => (pct == null ? "" : BARS[Math.min(7, Math.floor(pct / 12.5))]);
const codeOf = reason => { const label = ERROR_REASON_LABEL[reason] || reason; return label.includes(" · ") ? label.split(" · ")[0] : label; };
const cell = (num, n) => (n ? <span><span aria-hidden="true" className="font-mono">{bar(pctOf(num, n))} </span>{pctOf(num, n)}% <span className="text-text-3">({num}/{n})</span></span> : <span className="text-text-3">—</span>);

/** Learning trends over time for this lecture or the whole block (counts and words, not colour). */
export function LearningTrends({ userId, objectives, evidence, units, progress, totalSlides, blockObjectives = [], blockLectureIds = [], now }) {
  const [scope, setScope] = useState("lecture");
  const index = useStoreResource(recallStore, userId);
  const { mode, rows } = useMemo(() => {
    const scoped = scope === "block" ? blockObjectives : objectives;
    const reflections = lectureReflections(evidence || {}, scoped).events;
    const input = scope === "block"
      ? blockTrendInputs({ blockObjectives, evidence: evidence || {}, reflections, recallEntries: index.data?.entries, lectureIds: blockLectureIds })
      : lectureTrendInputs({ objectives, evidence: evidence || {}, reflections, units, progress, totalSlides });
    return learningTrends({ ...input, ...(now ? { now } : {}) });
  }, [scope, objectives, evidence, units, progress, totalSlides, blockObjectives, blockLectureIds, index.data, now]);
  const summary = [
    ["Independent accuracy", trendWords(rows, r => pctOf(r.independent.correct, r.independent.n))],
    ["Assisted accuracy", trendWords(rows, r => pctOf(r.assisted.correct, r.assisted.n))],
    ["Recall pass rate", trendWords(rows, r => pctOf(r.recall.passed, r.recall.n))],
  ].filter(([, w]) => w);
  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="text-sm font-semibold text-text-1">Learning trends · by {mode}</h4>
      <div role="group" aria-label="Trend scope" className="flex gap-1 text-xs">
        {[["lecture", "This lecture"], ["block", "Whole block"]].map(([k, label]) => <button key={k} type="button" aria-pressed={scope === k} onClick={() => setScope(k)}
          className={`rounded border px-2 py-0.5 ${scope === k ? "border-accent font-semibold text-accent" : "border-border text-text-2"}`}>{scope === k ? "▸ " : ""}{label}</button>)}
      </div>
    </div>
    {!rows.length ? <p className="text-xs text-text-3">○ No activity yet {scope === "block" ? "in this block" : "on this lecture"}: answers, recall checks and covered units will show here over time.</p> : <>
      {summary.length > 0 && <ul className="text-xs text-text-2">{summary.map(([k, w]) => <li key={k}>{k}: {w}</li>)}</ul>}
      <div className="overflow-x-auto"><table className="w-full text-left text-xs" aria-label="Learning trends">
        <thead className="text-text-3"><tr><th className="py-1 pr-2 font-medium">{mode === "week" ? "Week" : "Day"}</th><th className="pr-2 font-medium">Independent</th><th className="pr-2 font-medium">Assisted</th><th className="pr-2 font-medium">Recall pass</th><th className="pr-2 font-medium">Coverage</th><th className="font-medium">Error codes</th></tr></thead>
        <tbody className="divide-y divide-border">{rows.map(r => <tr key={r.key}>
          <td className="py-1 pr-2">{r.label}</td>
          <td className="pr-2">{cell(r.independent.correct, r.independent.n)}</td>
          <td className="pr-2">{cell(r.assisted.correct, r.assisted.n)}</td>
          <td className="pr-2">{cell(r.recall.passed, r.recall.n)}</td>
          <td className="pr-2">{r.coverage.pct != null ? `${r.coverage.pct}% of slides` : `${r.coverage.units} unit${r.coverage.units === 1 ? "" : "s"}`}</td>
          <td>{Object.keys(r.codes).length ? Object.entries(r.codes).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${codeOf(k)}×${n}`).join(" ") : <span className="text-text-3">—</span>}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="text-xs text-text-3">Bars and percentages are the share correct (or passed) that {mode}; numbers in brackets are counts. Coverage is cumulative. Error codes are the miss reasons you picked.</p>
    </>}
  </div>;
}
