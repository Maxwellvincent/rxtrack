// icsToSchedule.js — read a course calendar (.ics) into the same block
// descriptors scheduleToBlocks makes from a schedule .md. A calendar covers one
// module ("BPM3 Lecture 01", "EXAM 01 (Midterm)"), so it becomes one block.

const MODULE = /\bBPM\s*(\d+)\b/i;

const unescape = (s) => s.replace(/\\n/gi, "\n").replace(/\\([\\;,])/g, "$1");
const clock = (t) => (t ? `${Number(t.slice(0, 2)) % 12 || 12}:${t.slice(2, 4)}${Number(t.slice(0, 2)) >= 12 ? "pm" : "am"}` : null);

function parseActivity(summary) {
  const text = summary.replace(MODULE, "").trim();
  const number = (re) => { const m = text.match(re); return m ? Number(m[1]) : null; };
  if (/^Lecture\s*\d+/i.test(text)) return { activity: "lecture", number: number(/(\d+)/) };
  if (/^IMCQ\b/i.test(text)) return { activity: "IMCQ", number: number(/(\d+)/) };
  // A quiz is listed when it opens and again when it is due; the due date is the one to plan for.
  if (/^(?:ExamSoft|ESoft) Quiz\b/i.test(text)) return { activity: /\bopens?\b/i.test(text) ? "quiz opens" : "ESoft Quiz", number: number(/(\d+)/) };
  if (/^Exam\s*\d+/i.test(text)) return { activity: "Exam", number: number(/(\d+)/) };
  if (/^SG\b/i.test(text)) return { activity: "SG", number: number(/(\d+)/) };
  return { activity: "other", number: null };
}

/** Calendar text → events with date, start, end, activity, number, location. */
export function parseIcs(text) {
  // Long lines are folded onto a continuation line that starts with a space.
  const lines = String(text || "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events = [];
  let event = null, nested = 0;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { event = {}; nested = 0; continue; }
    if (!event) continue;
    if (line === "END:VEVENT") {
      if (event.DTSTART && event.SUMMARY) {
        const [day, time] = event.DTSTART.split("T");
        events.push({
          raw: event.SUMMARY,
          date: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`,
          start: clock(time),
          end: clock((event.DTEND || "").split("T")[1]),
          location: event.LOCATION || null,
          ...parseActivity(event.SUMMARY),
        });
      }
      event = null;
      continue;
    }
    // An alarm inside the event has its own fields; they are not the event's.
    if (line.startsWith("BEGIN:")) { nested += 1; continue; }
    if (line.startsWith("END:")) { nested -= 1; continue; }
    const m = !nested && line.match(/^(DTSTART|DTEND|SUMMARY|LOCATION)(?:;[^:]*)?:(.*)$/);
    if (m) event[m[1]] = unescape(m[2]);
  }
  return events;
}

/**
 * Events → { termName, blocks }. The block's exam is the next one still to come,
 * so importing again after the midterm points the plan at the final; the other
 * exams are kept as assessments.
 */
export function icsToSchedule(events, { now = new Date() } = {}) {
  const module = events.map((e) => e.raw.match(MODULE)?.[1]).find(Boolean);
  if (!module) return { termName: null, blocks: [] };
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const dated = [...events].sort((a, b) => a.date.localeCompare(b.date));
  const lectures = [];
  for (const e of dated) {
    if (e.activity === "lecture" && !lectures.some((l) => l.number === e.number)) lectures.push({ number: e.number, date: e.date });
  }
  const exams = dated.filter((e) => e.activity === "Exam");
  const exam = exams.find((e) => e.date >= today) || exams.at(-1) || null;
  const system = `BPM${module}`;
  return {
    termName: `Term ${module}`,
    blocks: [{
      system,
      name: `BPM ${module}`,
      startDate: lectures[0]?.date || null,
      examDate: exam?.date || null,
      lectures: lectures.sort((a, b) => a.number - b.number),
      assessments: dated
        .filter((e) => ["IMCQ", "ESoft Quiz"].includes(e.activity) || (e.activity === "Exam" && e !== exam))
        .map(({ activity, number, date, start, end, location }) => ({ activity, number, date, start, end, location })),
    }],
  };
}
