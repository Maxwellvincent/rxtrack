import { describe, expect, it } from "vitest";
import { lecturePasses, PASS_TARGET, WEAK_PASS_TARGET } from "./relearningPasses.js";

const objectives = [{ id: "o1" }, { id: "o2", code: "BEHS.2" }, { id: "o3" }];
const dayKeyOf = (at) => new Date(at).toISOString().slice(0, 10);
const at = (day, minute = 0) => Date.parse(`${day}T12:00:00Z`) + minute * 60_000;
const ev = (day, minute, id, correct, extra = {}) => ({ at: at(day, minute), objectiveIds: [id], correct, ...extra });
const firstPass = (day) => [ev(day, 0, "o1", true), ev(day, 1, "o2", true), ev(day, 2, "o3", false)];
const passes = (journal, opts = {}) => lecturePasses(objectives, journal, { firstPassComplete: true, todayKey: "2026-12-05", dayKeyOf, ...opts });

describe("lecturePasses (criterion-1 successive relearning)", () => {
  it("counts no pass until the first pass is complete", () => {
    const result = passes(firstPass("2026-12-01"), { firstPassComplete: false });
    expect(result.done).toBe(0);
    expect(result.target).toBe(WEAK_PASS_TARGET); // 2 of 3 first answers right
  });

  it("counts the first pass as pass 1 and a later day with every objective correct once as the next pass", () => {
    const journal = [...firstPass("2026-12-01"),
      // Day 2: o3 missed first, relearned later the same day → criterion met.
      ev("2026-12-02", 0, "o1", true), ev("2026-12-02", 1, "o3", false), ev("2026-12-02", 2, "BEHS.2", true), ev("2026-12-02", 9, "o3", true)];
    const result = passes(journal);
    expect(result.done).toBe(2);
    expect(result.lastPassDay).toBe("2026-12-02");
    expect(result.sessions.map((s) => [s.day, s.complete, s.firstAccuracy])).toEqual([["2026-12-02", true, 2 / 3]]);
  });

  it("does not count a day that leaves an objective never answered correctly", () => {
    const journal = [...firstPass("2026-12-01"), ev("2026-12-02", 0, "o1", true), ev("2026-12-02", 1, "o2", true), ev("2026-12-02", 2, "o3", false)];
    expect(passes(journal).done).toBe(1);
  });

  it("ignores assisted answers and the first-pass day itself", () => {
    const journal = [...firstPass("2026-12-01"), ev("2026-12-01", 5, "o3", true),
      ev("2026-12-02", 0, "o1", true, { assisted: true }), ev("2026-12-02", 1, "o2", true), ev("2026-12-02", 2, "o3", true)];
    expect(passes(journal).done).toBe(1);
  });

  it("reports today's progress: objectives still owed a correct answer today", () => {
    const journal = [...firstPass("2026-12-01"), ev("2026-12-05", 0, "o1", true), ev("2026-12-05", 1, "o2", false)];
    const result = passes(journal);
    expect(result.today).toEqual({ started: true, complete: false, remaining: ["o2", "o3"] });
  });

  it("is weak when first-answer accuracy over the last two passes is under 70%", () => {
    const journal = [...firstPass("2026-11-28"),
      ev("2026-11-30", 0, "o1", false), ev("2026-11-30", 1, "o2", true), ev("2026-11-30", 2, "o3", false),
      ev("2026-12-02", 0, "o1", true), ev("2026-12-02", 1, "o2", false), ev("2026-12-02", 2, "o3", true)];
    const result = passes(journal);
    expect(result.weak).toBe(true);
    expect(result.target).toBe(WEAK_PASS_TARGET);
  });

  it("is weak when first-answer accuracy drops 15 points or more between the last two passes", () => {
    const four = [...objectives, { id: "o4" }, { id: "o5" }];
    const all = (day, wrong = []) => four.map((o, i) => ev(day, i, o.id, !wrong.includes(o.id)));
    const journal = [...all("2026-11-28"), ...all("2026-11-30"), ...all("2026-12-02", ["o1"])];
    const result = lecturePasses(four, journal, { firstPassComplete: true, todayKey: "2026-12-05", dayKeyOf });
    expect(result.sessions.map((s) => s.firstAccuracy)).toEqual([1, 0.8]);
    expect(result.weak).toBe(true);
  });

  it("is not weak when recent first answers are strong", () => {
    const all = (day) => objectives.map((o, i) => ev(day, i, o.id, true));
    const result = passes([...all("2026-11-28"), ...all("2026-11-30")]);
    expect(result.weak).toBe(false);
    expect(result.target).toBe(PASS_TARGET);
  });

  it("falls back to first-pass accuracy before any review", () => {
    expect(passes(firstPass("2026-12-01")).weak).toBe(true); // 2/3 < 70%
  });
});
