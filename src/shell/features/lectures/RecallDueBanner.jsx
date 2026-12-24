import { formatCountdown } from "../../../engine/lectureCompanion.js";
import { useRecallDue } from "./useRecallDue.js";

const keyOf = e => `${e.lectureId}:${e.unitId}`;

/** Presentational: recall checks due now (any lecture), else the next one within the hour. */
export function RecallDueStrip({ due = [], upcoming = [], now, onOpen }) {
  const soon = upcoming.filter(e => e.dueAt - now < 3600000);
  if (!due.length && !soon.length) return null;
  return <div role={due.length ? "alert" : "status"} className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-panel px-3 py-2 text-sm">
    {due.length ? <>
      <strong>⏰ Recall due</strong>
      {due.slice(0, 4).map(e => <button key={keyOf(e)} type="button" onClick={() => onOpen(e)} className="rounded border border-accent px-2 py-0.5 font-semibold text-accent">
        {e.unitTitle} <span className="font-normal text-text-3">· {e.lectureTitle}</span></button>)}
      {due.length > 4 && <span className="text-text-3">+{due.length - 4} more on Today</span>}
    </> : <span className="text-text-2">⏱ Next recall: <strong>{soon[0].unitTitle}</strong> ({soon[0].lectureTitle}) in <span className="font-mono">{formatCountdown(soon[0].dueAt - now)}</span></span>}
  </div>;
}

/**
 * Shell-wide recall watcher: owns the ticking clock (so only this strip
 * re-renders each second) and fires browser notifications when checks come due.
 */
export function RecallDueBanner({ userId, onOpen, hidden = false }) {
  // Explain checks stay on Today: they can be done any time that day.
  const { timedDue, upcoming, now } = useRecallDue(userId, { onOpen });
  if (hidden) return null;
  return <RecallDueStrip due={timedDue} upcoming={upcoming} now={now} onOpen={onOpen} />;
}

/** Today's plan: every due or upcoming recall check, soonest first. */
export function RecallTodayRows({ userId, onOpen }) {
  const { due, upcoming, now } = useRecallDue(userId, { notify: false });
  const today = upcoming.filter(e => e.dueAt - now < 86400000);
  if (!due.length && !today.length) return null;
  return <ol aria-label="Recall checks" className="flex flex-col divide-y divide-border rounded-lg border border-border">
    {[...due, ...today].map(e => {
      const explain = e.kind === "explain", isDue = explain || e.dueAt <= now;
      return <li key={keyOf(e)} className="flex items-center gap-2 px-3 py-2 text-sm">
        <span aria-hidden="true" className="w-4 font-mono">{explain ? "✍️" : isDue ? "⏰" : "⏱"}</span>
        <span className="shrink-0 font-semibold">{explain ? "Explain" : "Recall"}</span>
        <span className="min-w-0 flex-1 truncate text-text-2" title={`${e.unitTitle} · ${e.lectureTitle}`}>{e.unitTitle} <span className="text-text-3">· {e.lectureTitle}</span></span>
        <span className="shrink-0 text-xs text-text-3">{explain ? "today" : isDue ? "due now" : `in ${formatCountdown(e.dueAt - now)}`}{e.step != null ? ` · check ${e.step + 1}` : ""}</span>
        <button type="button" onClick={() => onOpen(e)} className="shrink-0 rounded border border-border px-2 py-0.5 text-xs">{explain ? "Explain now" : isDue ? "Recall now" : "Open"}</button>
      </li>;
    })}
  </ol>;
}
