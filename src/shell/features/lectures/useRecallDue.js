import { useEffect, useMemo, useState } from "react";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as recallStore from "../../../stores/recallSchedule.js";

const NOTIFIED_KEY = "rxt-recall-notified";
const readNotified = () => { try { return new Set(JSON.parse(globalThis.localStorage?.getItem(NOTIFIED_KEY) || "[]")); } catch { return new Set(); } };
const writeNotified = (set) => { try { globalThis.localStorage?.setItem(NOTIFIED_KEY, JSON.stringify([...set].slice(-200))); } catch { /* storage unavailable */ } };

/** Pure: due and upcoming recall checks across lectures, soonest first. */
export function recallQueue(entries = {}, now = Date.now()) {
  const rows = Object.values(entries || {}).filter(e => e?.dueAt && !e.done).sort((a, b) => a.dueAt - b.dueAt);
  return { due: rows.filter(e => e.dueAt <= now), upcoming: rows.filter(e => e.dueAt > now) };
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
  useEffect(() => {
    const fast = next && next - Date.now() < 3600000;
    const timer = setInterval(() => setNow(Date.now()), fast || queue.due.length ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [next, queue.due.length]);
  useEffect(() => {
    if (!notify || typeof Notification === "undefined" || Notification.permission !== "granted" || !queue.due.length) return;
    const sent = readNotified();
    let changed = false;
    for (const entry of queue.due) {
      const id = `${entry.lectureId}:${entry.unitId}@${entry.dueAt}`;
      if (sent.has(id)) continue;
      sent.add(id); changed = true;
      try {
        const note = new Notification(`Recall due: ${entry.unitTitle}`, { body: `${entry.lectureTitle || "Lecture"} · close the slides and rebuild it from memory`, tag: id });
        note.onclick = () => { globalThis.focus?.(); onOpen?.(entry); note.close(); };
      } catch { /* notifications unavailable */ }
    }
    if (changed) writeNotified(sent);
  }, [notify, queue.due, onOpen]);
  return { ...queue, now, loading: resource.loading };
}
