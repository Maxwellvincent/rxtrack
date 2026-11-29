import { useState } from "react";
import { PART_MARK, partStatus, lecturePartsTrend } from "../../../engine/objectiveParts.js";

const WORD = { earned: "earned", struggling: "missed last time", tested: "tested, not yet earned", untested: "untested" };

/**
 * One objective's parts: "Parts 3/5 earned ✓ — ✓ Duration · ✕ Catatonia · ○ …".
 * Every mark carries a symbol and screen-reader words, never colour alone.
 */
export function PartsLine({ parts = [], className = "mt-1 text-xs text-text-2" }) {
  if (!(parts?.length > 1)) return null;
  const earned = parts.filter((part) => part.earned).length;
  const label = `Parts earned ${earned} of ${parts.length}: ${parts.map((part) => `${part.label} ${WORD[partStatus(part)]}`).join(", ")}`;
  return (
    <p className={className} aria-label={label}>
      <span aria-hidden="true">Parts {earned}/{parts.length} earned ✓ — {parts.map((part) => `${PART_MARK[partStatus(part)]} ${part.label}`).join(" · ")}</span>
    </p>
  );
}

export const PARTS_LEGEND = "Parts: ✓ earned (2 correct, latest correct) · ✕ missed last time · ◐ tested · ○ untested";

/** "▲ 4 parts earned this week (1 last week) · 9/20 parts earned ✓" for one lecture. */
export function PartsProgressLine({ objectives = [], now: nowProp }) {
  const [mountedAt] = useState(() => Date.now());
  const trend = lecturePartsTrend(objectives, nowProp ?? mountedAt);
  if (!trend.total) return null;
  const arrow = trend.thisWeek > trend.lastWeek ? "▲" : trend.thisWeek < trend.lastWeek ? "▼" : "▶";
  const direction = trend.thisWeek > trend.lastWeek ? "up from" : trend.thisWeek < trend.lastWeek ? "down from" : "same as";
  return (
    <p className="mb-2 text-sm text-text-2" role="status"
      aria-label={`${trend.thisWeek} parts earned this week, ${direction} ${trend.lastWeek} last week. ${trend.earned} of ${trend.total} parts earned across ${trend.objectives} multi-part objectives.`}>
      <span aria-hidden="true">{arrow} <strong>{trend.thisWeek} part{trend.thisWeek === 1 ? "" : "s"} earned this week</strong> ({trend.lastWeek} last week) · {trend.earned}/{trend.total} parts earned ✓</span>
    </p>
  );
}
