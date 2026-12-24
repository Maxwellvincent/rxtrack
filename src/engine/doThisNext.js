/**
 * "Do this next": the single best next study task that can start instantly,
 * i.e. whose questions are already prepared. Nothing here waits on AI.
 *
 * Order:
 * 1. The first unfinished item in today's frozen queue whose lecture has
 *    enough ready questions (items still being prepared are skipped, not
 *    waited for).
 * 2. A recall check that is due now (saved prompts, no generation).
 * 3. A quiz on the weakest concepts of the lecture with the most weak
 *    concepts that has ready questions.
 * Returns null when nothing is ready.
 */
export const MIN_READY_TO_START = 5;
export const NEXT_QUIZ_MAX = 10;
export const FIRST_PASS_MAX = 20;
export const WEAK_FOCUS_MAX = 5;

const VERB = { first: "First pass", review: "Review", recall: "Recall check", explain: "Explain from memory", weak: "Weak concepts" };

const shortTitle = (title = "") => String(title).replace(/^(NB\s+)?(DLA\s+)?\d+\s*[-–:]?\s*/i, "").trim() || String(title).trim();

/** "Next: Review · DLA 2 Porphyrias (10 q)" */
export function nextTaskLabel(task) {
  if (!task) return "";
  const name = [task.label, shortTitle(task.title)].filter(Boolean).join(" ");
  const size = task.count ? ` (${task.count} q)` : "";
  return `Next: ${VERB[task.entry?.kind] || VERB[task.kind] || "Study"} · ${name}${size}`;
}

/**
 * queue: [{ id, kind: "first" | "review", label, title, done, plannedCount? }]
 * instantOf(lectureId): questions a quiz on that lecture can open with now.
 * recallDue: due recall checks [{ lectureId, unitId, unitTitle, lectureTitle }].
 * weakLectures: [{ id, label, title, weakIds }] (from each lecture's concept bar).
 */
export function pickNextTask({ queue = [], instantOf = () => 0, recallDue = [], weakLectures = [], minReady = MIN_READY_TO_START } = {}) {
  let waiting = 0;
  for (const item of queue) {
    if (!item?.id || item.done) continue;
    const kind = item.kind === "review" ? "review" : "first";
    const planned = Math.max(1, Number(item.plannedCount) || (kind === "first" ? FIRST_PASS_MAX : NEXT_QUIZ_MAX));
    const ready = Number(instantOf(item.id)) || 0;
    if (ready < Math.min(minReady, planned)) { waiting += 1; continue; }
    const task = { kind, lectureId: item.id, label: item.label || "", title: item.title || "", count: Math.min(planned, ready), waiting };
    return { ...task, text: nextTaskLabel(task) };
  }
  const recall = recallDue.find(entry => entry?.lectureId);
  if (recall) {
    const task = { kind: "recall", lectureId: recall.lectureId, unitId: recall.unitId ?? null, entry: recall, label: "", title: recall.unitTitle || recall.lectureTitle || "", count: 0, waiting };
    return { ...task, text: nextTaskLabel(task) };
  }
  const weak = [...weakLectures]
    .filter(lecture => lecture?.id && lecture.weakIds?.length)
    .sort((a, b) => b.weakIds.length - a.weakIds.length)
    .find(lecture => (Number(instantOf(lecture.id)) || 0) >= minReady);
  if (weak) {
    const focusIds = weak.weakIds.slice(0, WEAK_FOCUS_MAX);
    const task = { kind: "weak", lectureId: weak.id, label: weak.label || "", title: weak.title || "", focusIds, count: Math.min(NEXT_QUIZ_MAX, Number(instantOf(weak.id)) || 0), waiting };
    return { ...task, text: nextTaskLabel(task) };
  }
  return null;
}
