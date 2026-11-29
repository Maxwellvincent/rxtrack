/** Objectives the quiz builder repeatedly could not write a question for from this lecture's text. */
export function SourceGapNotice({ objectives = [], total = 0, onReExtract = null }) {
  if (!objectives.length) return null;
  const n = objectives.length;
  return <div role="status" className="mb-4 rounded-lg border border-warn/50 bg-warn/5 p-3 text-sm">
    <p className="font-semibold">⚠ {n} of {total} objective{total === 1 ? "" : "s"} can&apos;t be quizzed from this lecture&apos;s text</p>
    <p className="mt-1 text-text-2">Two or more quizzes targeted {n === 1 ? "it" : "them"} and no question could be written from the extracted slides, so this lecture&apos;s first pass cannot finish. The content is likely in slide images, or the upload is missing pages.</p>
    <details className="mt-1"><summary className="cursor-pointer text-xs text-text-3">Show {n === 1 ? "the objective" : `the ${n} objectives`}</summary>
      <ul className="mt-1 list-disc pl-5 text-xs text-text-2">{objectives.map(o => <li key={o.id || o.code}>{o.objective || o.text}</li>)}</ul>
    </details>
    {onReExtract
      ? <button type="button" onClick={onReExtract} className="mt-2 rounded bg-accent px-2 py-1 text-xs font-semibold text-white">↻ Re-extract with OCR</button>
      : <p className="mt-2 text-xs text-text-3">Fix: Sources → ↻ Re-extract PDF, with “Read slides as images (OCR)” ticked.</p>}
  </div>;
}

const lectureLabel = lecture => `${lecture.lectureType || "Lec"}${lecture.lectureNumber != null ? ` ${lecture.lectureNumber}` : ""}`;

/** Block-wide list of lectures whose first pass is blocked by missing lecture text. */
export function SourceGapLectureList({ rows = [], onStudyLecture = null }) {
  if (!rows.length) return <p className="mb-3 text-sm text-text-2">✓ Every lecture&apos;s text has supported its quiz questions so far.</p>;
  return <section aria-label="Lectures blocked by missing text" className="mb-4 rounded-lg border border-warn/50 bg-warn/5 p-3">
    <h3 className="text-sm font-semibold">⚠ {rows.length} lecture{rows.length === 1 ? "" : "s"} can&apos;t be fully quizzed from the extracted text</h3>
    <p className="mt-1 text-xs text-text-2">Quizzes repeatedly could not write questions for these objectives. Open the lecture and re-extract it with OCR, or upload the missing pages.</p>
    <ul className="mt-2 divide-y divide-border text-sm">{rows.map(({ lecture, blocked, total }) => <li key={lecture.id} className="flex items-baseline gap-2 py-1.5">
      <span className="shrink-0 font-semibold">⚠ {lectureLabel(lecture)}</span>
      <span className="min-w-0 flex-1 truncate text-text-2">{lecture.lectureTitle || lecture.filename || "Lecture"}</span>
      <span className="shrink-0 text-xs text-text-3">{blocked.length} of {total} objectives blocked</span>
      {onStudyLecture && <button type="button" onClick={() => onStudyLecture(lecture.id)} className="shrink-0 rounded border border-border px-2 py-0.5 text-xs">Open</button>}
    </li>)}</ul>
  </section>;
}
