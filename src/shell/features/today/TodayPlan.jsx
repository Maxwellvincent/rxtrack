import { queueItemDone } from "./weekCalendar.js";
import { PASS_QUIZ_MAX } from "../../../engine/nextLectureQuiz.js";
import { RecallTodayRows } from "../lectures/RecallDueBanner.jsx";
const label = (row) => `${row.type}${row.number != null ? ` ${row.number}` : ""}`;
/** "pass 2/3 · 4 objectives left today" for a review item. */
export const passLabel = (row) => {
  const p = row.passes;
  if (!p) return null;
  // A pass finished today already counts in `done`.
  const pass = row.plannedPass ?? (p.today?.complete ? p.done : p.done + 1);
  const left = p.today?.remaining?.length || 0;
  return `pass ${pass}/${p.target}${p.weak ? " ⚠ weak" : ""}${p.today?.complete ? "" : p.today?.started ? ` · ${left} objective${left === 1 ? "" : "s"} left today` : ""}`;
};
/** Review button: the auto-sized count when today's pass is known, else "Quiz" (sized on open). */
const reviewButtonLabel = (row) => {
  const left = row.passes?.today?.remaining?.length || 0;
  return left && !row.passes.today.complete ? `Quiz ${Math.min(PASS_QUIZ_MAX, left)}` : "Quiz";
};
const shortTitle = (row) => String(row.title || "").replace(/^(NB\s+)?(DLA\s+)?\d+\s*[-–:]?\s*/i, "") || row.title;

/**
 * The BSCE daily set beside the block plan: earlier misses first, then weak
 * and unseen school questions. Opens CBSE Prep and starts (or resumes) it.
 */
export function BsceRow({ bsce, onStart }) {
  const finished = bsce.count > 0 && bsce.done >= bsce.count;
  const status = bsce.phase === "other-exam"
    ? "exam day: no BSCE set planned"
    : `${Math.min(bsce.done, bsce.count)}/${bsce.count} today · misses first${bsce.phase === "alongside" ? ` · bigger sets after ${bsce.nextOther}` : " · final push"}`;
  return <div className={`flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm ${finished ? "opacity-60" : ""}`}>
    <span aria-hidden="true" className="w-4 font-mono">{finished ? "✓" : "◇"}</span>
    <span className="shrink-0 font-semibold">BSCE set</span>
    <span className="min-w-0 flex-1 truncate text-xs text-text-3">{status}</span>
    <button type="button" onClick={onStart} className="shrink-0 rounded border border-border px-2 py-0.5 text-xs">
      {finished ? "More" : bsce.phase === "other-exam" ? "Optional" : bsce.done ? "Continue" : `Start ${bsce.count}`}
    </button>
  </div>;
}

/**
 * Today's planned lectures (the calendar's today column) as one queue: first
 * passes, then reviews as 10-question quizzes on weak objectives. Start /
 * Continue opens the first item not done yet; come back here for the next one.
 */
export function TodayPlan({ queue = [], bumped = [], extra = [], cap, unscheduled = [], passShort = [], budget = null, doneIds, onStudy, onReview, onSkim, busy = null, bsce = null, onBsce = null, userId = null, onRecall = null }) {
  // A first pass finished earlier today counts as done even without a check.
  const isDone = (item) => queueItemDone(item, doneIds);
  const done = queue.filter(isDone).length;
  const next = queue.find((item) => !isDone(item));
  const run = (item) => item.kind === "review" ? onReview(item.row) : onStudy(item.row.id);

  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="font-semibold text-text-1">{queue.length ? `${done} of ${queue.length} done today` : "Nothing planned today"}</p>
        <p className="text-xs text-text-3">Up to {cap} lectures a day · first passes, then review passes sized for you: each objective right once, misses asked again</p>
      </div>
      {next && <button type="button" disabled={busy === next.row.id} onClick={() => run(next)}
        className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        ▸ {done ? "Continue" : "Start today"}: {label(next.row)} {next.kind === "review" ? "review" : "first pass"}
      </button>}
      {!next && queue.length > 0 && <p className="text-sm font-semibold">✓ Today&apos;s plan is done</p>}
    </div>
    {queue.length > 0 && <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
      {queue.map((item, index) => {
        const finished = isDone(item);
        const acc = item.row.strength?.accuracy;
        return <li key={`${item.row.id}-${item.kind}`} className={`flex items-center gap-2 px-3 py-2 text-sm ${finished ? "opacity-60" : ""}`}>
          <span aria-hidden="true" className="w-4 font-mono">{finished ? "✓" : item.kind === "review" ? "↻" : item.row.sourceBlocked ? "⚠" : "○"}</span>
          <span className="w-5 shrink-0 text-xs text-text-3">{index + 1}</span>
          <span className="shrink-0 font-semibold">{label(item.row)}</span>
          <span className="min-w-0 flex-1 truncate text-text-2" title={item.row.title}>{shortTitle(item.row)}</span>
          <span className="shrink-0 text-xs text-text-3">{item.kind === "review" ? (passLabel(item.row) || `review${acc != null ? ` · ${Math.round(acc * 100)}%` : ""}`) : item.row.sourceBlocked ? `⚠ blocked: ${item.row.sourceBlocked} objective${item.row.sourceBlocked === 1 ? "" : "s"} missing from lecture text` : item.studiedToday ? "studied today (off plan)" : "first pass"}{finished ? " · done" : ""}</span>
          <button type="button" disabled={busy === item.row.id} onClick={() => run(item)} className="shrink-0 rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50">
            {item.kind === "review" ? reviewButtonLabel(item.row) : "Study"}
          </button>
        </li>;
      })}
    </ol>}
    {bsce && onBsce && <BsceRow bsce={bsce} onStart={onBsce} />}
    {userId && onRecall && <RecallTodayRows userId={userId} onOpen={onRecall} />}
    {(bumped.length > 0 || extra.length > 0) && <p className="text-xs text-text-3">
      {bumped.length > 0 && <>↪ Carried over to the next plan to make room: {bumped.map(label).join(", ")}. </>}
      {extra.length > 0 && <>+ Also studied today (no planned slot left): {extra.map(label).join(", ")}.</>}
    </p>}
    {budget?.lectures > 0 && <p className="text-xs text-text-2">
      ○ First pass: {budget.unmapped ? "at least " : ""}{budget.questions} question{budget.questions === 1 ? "" : "s"} left across {budget.lectures} lecture{budget.lectures === 1 ? "" : "s"}
      {budget.perDay ? ` · about ${budget.perDay} a day for ${budget.daysLeft} day${budget.daysLeft === 1 ? "" : "s"} to finish before the exam` : ""}
      {budget.unmapped ? ` · ${budget.unmapped} lecture${budget.unmapped === 1 ? " has" : "s have"} no part map yet (built on its first quiz), so the real number is higher` : ""}
    </p>}
    {passShort.length > 0 && <p className="text-xs text-text-2">
      ⚠ No room before the exam for a second pass of: {passShort.map(label).join(", ")}. Raise the daily limit or fit them in as extra study.
    </p>}
    {unscheduled.length > 0 && <div className="rounded-lg border border-border p-3 text-sm">
      <p className="font-semibold">⚠ {unscheduled.length} first pass{unscheduled.length === 1 ? "" : "es"} won&apos;t fit before the exam</p>
      <p className="text-xs text-text-3">Skim instead: read the lecture&apos;s objectives, then answer 5 recall questions (about 15 minutes).</p>
      <ul className="mt-2 flex flex-wrap gap-2">{unscheduled.map((row) => <li key={row.id}>
        <button type="button" disabled={busy === row.id} onClick={() => onSkim(row)} className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50">Skim {label(row)}</button>
      </li>)}</ul>
    </div>}
  </div>;
}
