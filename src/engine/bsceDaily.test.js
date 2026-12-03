import { describe, it, expect } from "vitest";
import { bsceDailyTarget, bsceAnsweredOn, BSCE_PER_DAY, BSCE_FOCUS_PER_DAY } from "./bsceDaily.js";

const dates = { bsceExamDate: "2026-12-09", otherExamDates: ["2026-12-07"] };

describe("bsceDailyTarget", () => {
  it("runs a 20-question set alongside the earlier exam", () => {
    expect(bsceDailyTarget({ todayKey: "2026-12-03", ...dates })).toMatchObject({ count: BSCE_PER_DAY, phase: "alongside" });
    expect(BSCE_PER_DAY).toBe(20);
  });
  it("rests on the other exam's day and goes all in between the exams", () => {
    expect(bsceDailyTarget({ todayKey: "2026-12-07", ...dates })).toMatchObject({ count: 0, phase: "other-exam" });
    expect(bsceDailyTarget({ todayKey: "2026-12-08", ...dates })).toMatchObject({ count: BSCE_FOCUS_PER_DAY, phase: "focus" });
  });
  it("stops on and after the BSCE and without a date", () => {
    expect(bsceDailyTarget({ todayKey: "2026-12-09", ...dates }).count).toBe(0);
    expect(bsceDailyTarget({ todayKey: "2026-12-10", ...dates }).count).toBe(0);
    expect(bsceDailyTarget({ todayKey: "2026-12-03", bsceExamDate: null }).count).toBe(0);
  });
  it("is a focus day when no other exam comes first", () => {
    expect(bsceDailyTarget({ todayKey: "2026-12-08", bsceExamDate: "2026-12-09", otherExamDates: ["2026-11-20"] }).phase).toBe("focus");
  });
});

describe("bsceAnsweredOn", () => {
  it("counts answers given on the study day in CBSE sessions", () => {
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    const at = Date.parse("2026-12-03T15:00:00Z"), before = Date.parse("2026-12-02T15:00:00Z");
    const sessions = [
      { sessionId: "a", blockId: "cbse-prep", questions: [{ questionId: "q1", choices: { A: 1 } }, { questionId: "q2", choices: { A: 1 } }], answers: [{ questionId: "q1", value: "A", answeredAt: at }, { questionId: "q2", value: "A", answeredAt: before }] },
      { sessionId: "b", blockId: "nb3", questions: [{ questionId: "q3", choices: { A: 1 } }], answers: [{ questionId: "q3", value: "A", answeredAt: at }] },
    ];
    expect(bsceAnsweredOn(sessions, "2026-12-03", { blockId: "cbse-prep", dayKeyOf: day })).toBe(1);
  });
});
