import { describe, expect, it } from "vitest";
import { icsToSchedule, parseIcs } from "./icsToSchedule.js";
import { mergeScheduleIntoStores } from "./mergeSchedule.js";
import { upsertLecture } from "../shell/logic/lectureIngest.js";
import { PRIOR_TERM, provenanceFor } from "../lectureProvenance.js";

const event = (day, time, summary, extra = "") =>
  `BEGIN:VEVENT\r\nDTSTART;TZID=America/Grenada:${day}T${time}00\r\nDTEND;TZID=America/Grenada:${day}T${time}30\r\nSUMMARY:${summary}\r\n${extra}END:VEVENT\r\n`;
const ICS = "BEGIN:VCALENDAR\r\nX-WR-CALNAME:T3 (BPM3)\r\n" + [
  event("20270111", "0800", "BPM3 Lecture 01", "LOCATION:Adams\r\n  Hall\\, East\r\n"),
  event("20270111", "1300", "BPM3 SG 01 (Group A)"),
  event("20270112", "0800", "BPM3 Lecture 03"),
  event("20270114", "1100", "BPM3 IMCQ 01"),
  event("20270114", "1700", "ExamSoft Quiz 01 opens"),
  event("20270116", "1700", "ExamSoft Quiz 01 DUE", "BEGIN:VALARM\r\nSUMMARY:alarm\r\nTRIGGER:-PT3H\r\nEND:VALARM\r\n"),
  event("20270201", "0750", "EXAM 01 (Midterm)"),
  event("20270219", "0750", "EXAM 02 (Final)"),
  event("20270226", "0750", "Completion Exams (if required)"),
  "BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270208\r\nSUMMARY:HOLIDAY: Independence Day\r\nEND:VEVENT\r\n",
].join("") + "END:VCALENDAR\r\n";
const at = (day) => ({ now: new Date(`${day}T12:00:00`) });

describe("course calendar import", () => {
  it("reads dates, clock times, folded lines and ignores alarm fields", () => {
    const events = parseIcs(ICS);
    expect(events).toHaveLength(10);
    expect(events[0]).toMatchObject({ date: "2027-01-11", start: "8:00am", activity: "lecture", number: 1, location: "Adams Hall, East" });
    expect(events[5]).toMatchObject({ raw: "ExamSoft Quiz 01 DUE", start: "5:00pm", activity: "ESoft Quiz" });
  });

  it("makes one block with lectures, the midterm as its exam, and the rest as assessments", () => {
    const { termName, blocks } = icsToSchedule(parseIcs(ICS), at("2026-12-23"));
    expect(termName).toBe("Term 3");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ name: "BPM 3", startDate: "2027-01-11", examDate: "2027-02-01", lectures: [{ number: 1, date: "2027-01-11" }, { number: 3, date: "2027-01-12" }] });
    expect(blocks[0].assessments.map((a) => `${a.activity} ${a.number} ${a.date}`)).toEqual(["IMCQ 1 2027-01-14", "ESoft Quiz 1 2027-01-16", "Exam 2 2027-02-19"]);
  });

  it("points at the final when imported again after the midterm", () => {
    expect(icsToSchedule(parseIcs(ICS), at("2027-02-02")).blocks[0].examDate).toBe("2027-02-19");
  });

  it("finds nothing in a calendar that is not a course schedule", () => {
    expect(icsToSchedule(parseIcs(event("20270111", "0800", "Dentist"))).blocks).toEqual([]);
  });

  it("dates lectures already uploaded, and lets later uploads fill the slots", () => {
    const { termName, blocks } = icsToSchedule(parseIcs(ICS), at("2026-12-23"));
    const existing = {
      terms: [{ id: "t", name: "Term 3", blocks: [{ id: "b", name: "BPM3" }] }],
      lectures: [
        { id: "up", blockId: "b", termId: "t", lectureType: "LEC", lectureNumber: 1, lectureTitle: "Foundations", uploadedAt: "x", ...provenanceFor(PRIOR_TERM) },
        { id: "dla", blockId: "b", termId: "t", lectureType: "DLA", lectureNumber: 3, lectureTitle: "Probability", uploadedAt: "x" },
      ],
    };
    const merged = mergeScheduleIntoStores(blocks, existing, { termName });
    expect(merged.terms[0].blocks).toHaveLength(1);
    expect(merged.lectures.find((l) => l.id === "up")).toMatchObject({ lectureDate: "2027-01-11", confirmation: "unconfirmed" });
    // DLA 03 is not Lecture 03, so the lecture still gets its own slot.
    const slot = merged.lectures.find((l) => l.lectureType === "LEC" && l.lectureNumber === 3);
    expect(slot.lectureDate).toBe("2027-01-12");
    expect(merged.lectures.find((l) => l.id === "dla").lectureDate ?? null).toBeNull();
    expect([...merged.changedLectureIds].sort()).toEqual([slot.id, "up"].sort());
    expect(merged.summary).toMatchObject({ lecturesAdded: 1, lecturesDated: 1, blocksUpdated: 1 });

    const { lecture, action } = upsertLecture(merged.lectures, { id: "new", blockId: "b", lectureType: "LEC", lectureNumber: 3, lectureTitle: "Micro I", lectureDate: null, chunks: [{ text: "x" }], ...provenanceFor(PRIOR_TERM) });
    expect(action).toBe("filled");
    expect(lecture).toMatchObject({ id: slot.id, lectureTitle: "Micro I", lectureDate: "2027-01-12" });

    // Importing twice changes nothing more.
    const again = mergeScheduleIntoStores(blocks, merged, { termName });
    expect(again.changedLectureIds).toEqual([]);
  });
});
