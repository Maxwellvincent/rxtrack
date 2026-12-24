import { useEffect, useMemo, useState } from "react";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as recallStore from "../../../stores/recallSchedule.js";
import { explainChecksToday } from "../../../engine/explainSchedule.js";

const NOTIFIED_KEY = "rxt-recall-notified";
const readNotified = () => { try { return new Set(JSON.parse(globalThis.localStorage?.getItem(NOTIFIED_KEY) || "[]")); } catch { return new Set(); } };
const writeNotified = (set) => { try { globalThis.localStorage?.setItem(NOTIFIED_KEY, JSON.stringify([...set].slice(-200))); } catch { /* storage unavailable */ } };

/**
 * Pure: due and upcoming recall checks across lectures, soonest first, then
 * today's explain checks (a few a day; the rest wait without being shown).
 */
export function recallQueue(entries = {}, now = Date.now()) {
  const all = Object.values(entries || {});
  const rows = all.filter(e => e?.dueAt && !e.done && e.kind !== "explain").sort((a, b) => a.dueAt - b.dueAt);
  return { due: [...rows.filter(e => e.dueAt <= now), ...explainChecksToday(all.filter(e => e?.kind === "explain"), now)], upcoming: rows.filter(e => e.dueAt > now) };
}

/**
 * Recall checks across every lecture, with a clock that ticks each second while
 * one is within the hour. When a check comes due it fires one browser
 * notification (if allowed); clicking it calls onOpen(entry).
 */
export function useRecallDue(userId, { notify = true, onOpen = null } = {}) {
  const resource = useStoreResource(recallStore, userId);
  const [now, setNow] = useState(() => Date.now());
  const queue = useMemo(() => recallQueue(resource.data?.entries, now), [resource.data, now]);
  const next = queue.upcoming[0]?.dueAt;
  // Explain checks are due for the whole day, so they neither tick nor notify.
  const timedDue = useMemo(() => queue.due.filter(e => e.kind !== "explain"), [queue.due]);
  useEffect(() => {
    const fast = next && next - Date.now() < 3600000;
    const timer = setInterval(() => setNow(Date.now()), fast || timedDue.length ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [next, timedDue.length]);
  useEffect(() => {
    if (!notify || typeof Notification === "undefined" || Notification.permission !== "granted" || !timedDue.length) return;
    const sent = readNotified();
    let changed = false;
    for (const entry of timedDue) {
      const id = `${entry.lectureId}:${entry.unitId}@${entry.dueAt}`;
      if (sent.has(id)) continue;
      sent.add(id); changed = true;
      try {
        const note = new Notification(`Recall due: ${entry.unitTitle}`, { body: `${entry.lectureTitle || "Lecture"} · close the slides and rebuild it from memory`, tag: id });
        note.onclick = () => { globalThis.focus?.(); onOpen?.(entry); note.close(); };
      } catch { /* notifications unavailable */ }
    }
    if (changed) writeNotified(sent);
  }, [notify, timedDue, onOpen]);
  return { ...queue, timedDue, now, loading: resource.loading };
}
