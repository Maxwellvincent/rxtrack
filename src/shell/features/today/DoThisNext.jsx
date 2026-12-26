import { useMemo } from "react";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as generatedQuestionsStore from "../../../stores/generatedQuestions.js";
import { useReserveStatus } from "../../reserve/useQuestionReserveBuilder.js";
import { instantQuestionCount, RESERVE_QUIZ, readyLectureCount } from "../../reserve/questionReserve.js";
import { useRecallDue } from "../lectures/useRecallDue.js";
import { objectivePracticePlan } from "../../../engine/objectivePractice.js";
import { lectureConceptBar } from "../../../engine/conceptBar.js";
import { FIRST_PASS_QUIZ_MAX, PASS_QUIZ_MAX } from "../../../engine/nextLectureQuiz.js";
import { pickNextTask } from "../../../engine/doThisNext.js";
import { queueItemDone } from "./weekCalendar.js";

const label = (row) => `${row.type || ""}${row.number != null ? ` ${row.number}` : ""}`.trim();

/**
 * One prominent button at the top of Today that starts the single best next
 * task. It only offers tasks whose questions are already prepared, so tapping
 * it opens instantly; nothing here waits on AI. Beside it, how many of the
 * upcoming lectures already have a full quiz ready.
 */
export function DoThisNext({ userId, queue = [], doneIds, rows = [], priorityIds = [], objectivesFor, evidence = {}, examDate = null, onRun, busy = null }) {
  const questionsResource = useStoreResource(generatedQuestionsStore, userId);
  const reserveStatus = useReserveStatus();
  const recall = useRecallDue(userId, { notify: false });
  const questionsVersion = questionsResource.data;
  // Re-read counts whenever the question pool changes or the builder adds a batch.
  const instant = useMemo(() => {
    const cache = new Map();
    return (id) => {
      if (!userId || !id) return 0;
      if (!cache.has(id)) cache.set(id, instantQuestionCount(questionsVersion?.[id]?.questions || [], Date.now()));
      return cache.get(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, questionsVersion, reserveStatus.lastAdded]);

  const weakLectures = useMemo(() => rows.filter((row) => row?.id && row.lec).map((row) => {
    const objectives = objectivesFor?.(row.id) || [];
    const plan = objectivePracticePlan(objectives, evidence);
    const bar = lectureConceptBar(plan.rows, { objectives, evidence, examDate });
    return { id: row.id, label: label(row), title: row.title || row.lec?.lectureTitle || "", weakIds: bar.toWork.filter((concept) => concept.status === "weak").map((concept) => concept.id) };
  }).filter((row) => row.weakIds.length), [rows, objectivesFor, evidence, examDate]);

  const task = useMemo(() => pickNextTask({
    queue: queue.map((item) => ({
      id: item.row.id,
      kind: item.kind === "review" ? "review" : "first",
      label: label(item.row),
      title: item.row.title || "",
      done: queueItemDone(item, doneIds),
      plannedCount: item.kind === "review"
        ? (item.row.passes?.today?.remaining?.length ? Math.min(PASS_QUIZ_MAX, item.row.passes.today.remaining.length) : undefined)
        : (item.row.firstPassLeft?.questions ? Math.min(FIRST_PASS_QUIZ_MAX, item.row.firstPassLeft.questions) : undefined),
    })),
    instantOf: instant,
    recallDue: recall.due,
    weakLectures,
  }), [queue, doneIds, instant, recall.due, weakLectures]);

  const upcoming = priorityIds.slice(0, 12);
  const readyCount = readyLectureCount(upcoming, instant, RESERVE_QUIZ);
  const building = reserveStatus.running;

  return <section aria-label="Do this next" className="ac-hero">
    <h3>{task ? "Up next" : "Today’s queue"}</h3>
    {task
      ? <button type="button" disabled={busy === task.lectureId} onClick={() => onRun?.(task)}
        className="w-full rounded-xl bg-accent px-5 py-3 text-left text-base font-semibold text-white disabled:opacity-50">
        {task.text.replace(/^Next: /, '')} →
      </button>
      : <p className="text-sm text-text-2">{queue.some((item) => !queueItemDone(item, doneIds)) ? "Your next quiz is still being prepared in the background. Use the plan below meanwhile; nothing here will make you wait." : "Nothing left that's ready right now. Today's plan below shows what's done."}</p>}
    <p className="text-xs text-text-3">
      {upcoming.length ? `⚡ ${readyCount} of ${upcoming.length} upcoming lectures ready` : "⚡ No upcoming lectures planned"}
      {building ? ` · preparing ${building.title || "a lecture"} in the background` : ""}
      {task?.waiting ? ` · skipped ${task.waiting} item${task.waiting === 1 ? "" : "s"} still being prepared` : ""}
    </p>
  </section>;
}
