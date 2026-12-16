import { useMemo } from "react";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as schoolResults from "../../../stores/schoolResults.js";
import * as scoreProjections from "../../../stores/scoreProjections.js";
import { predictedVsActual, gapWords } from "../../../engine/predictedVsActual.js";

/**
 * Predicted vs real score for each school exam or quiz of the block: the
 * projected score saved on Today before the exam, next to the actual result.
 */
export function PredictedVsActual({ blockId, userId }) {
  const results = useStoreResource(schoolResults, userId);
  const projections = useStoreResource(scoreProjections, userId);
  const { rows, summary } = useMemo(
    () => predictedVsActual(Object.values(results.data || {}), projections.data || {}, blockId),
    [results.data, projections.data, blockId],
  );
  if (results.loading || projections.loading) return <p className="text-sm text-text-3">Loading school results…</p>;
  if (!rows.length) return <p className="text-sm text-text-2">No school results yet. Upload a score report or save a result below, and each one shows here next to the score Today projected before it.</p>;
  return (
    <div className="text-sm">
      {summary && <p className="mb-2 font-semibold">
        Over {summary.count} result{summary.count === 1 ? "" : "s"}: predictions were off by {summary.meanAbsGap} points on average
        {Math.abs(summary.meanGap) >= 2 ? ` · the app tends to ${summary.meanGap > 0 ? "under" : "over"}-predict by ${Math.abs(summary.meanGap)}` : ""}.
      </p>}
      <table className="w-full max-w-3xl text-left">
        <thead className="text-xs text-text-3"><tr><th className="py-1 pr-3 font-normal">Result</th><th className="py-1 pr-3 font-normal">Predicted</th><th className="py-1 pr-3 font-normal">Real</th><th className="py-1 font-normal">Gap</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-t border-border align-baseline">
              <td className="py-1.5 pr-3"><span className="font-semibold">{row.name}</span> <span className="text-xs text-text-3">{row.kind} · {row.date}</span></td>
              <td className="py-1.5 pr-3">
                {row.predicted == null ? <span className="text-text-3">— no projection saved</span> : <>
                  {row.predicted}%
                  <span className="ml-1 text-xs text-text-3">{row.basis === "after" ? `(${row.predictedDate}, after the exam)` : `(${row.predictedDate})`}{row.coverage != null && row.coverage < 50 ? " · few objectives answered" : ""}</span>
                </>}
              </td>
              <td className="py-1.5 pr-3 font-semibold">{row.actual}%</td>
              <td className={`py-1.5 ${row.gap == null ? "text-text-3" : Math.abs(row.gap) < 2 ? "text-good" : row.gap > 0 ? "text-good" : "text-bad"}`}>
                {row.gap == null ? "—" : <>{row.gap > 0 ? "▲ +" : row.gap < 0 ? "▼ " : "● "}{row.gap} <span className="text-xs">({gapWords(row.gap)})</span></>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-text-3">Predicted = Today's projected score from the last day before the exam (up to 14 days earlier); it is saved each day you open Today. Results entered for exams before this started have no prediction.</p>
    </div>
  );
}
