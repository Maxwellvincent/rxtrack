import { describe, expect, it } from "vitest";
import { learningTrends, lectureTrendInputs, blockTrendInputs, trendWords, pctOf } from "./companionAnalytics.js";

const D = 86400000;
const day0 = new Date(2026, 11, 1, 10).getTime();

describe("learning analytics over time", () => {
  it("buckets by day for recent data: independent vs assisted, recall pass rate, cumulative coverage, error codes", () => {
    const t = learningTrends({
      answers: [{ at: day0, correct: true }, { at: day0 + 1000, correct: false }, { at: day0, correct: true, assisted: true }, { at: day0 + D, correct: true }],
      reflections: [{ at: day0, reason: "knowledge-gap" }, { at: day0 + D, reason: "missed-key-clue" }, { at: day0 + D, reason: "missed-key-clue" }],
      checks: [{ at: day0, passed: false }, { at: day0 + D, passed: true }],
      covered: [{ at: day0, slides: 6 }, { at: day0 + D, slides: 4 }], totalSlides: 40, now: day0 + 2 * D });
    expect(t.mode).toBe("day");
    expect(t.rows.map(r => r.label)).toEqual(["12/1", "12/2"]);
    expect(t.rows[0]).toMatchObject({ independent: { n: 2, correct: 1 }, assisted: { n: 1, correct: 1 }, recall: { n: 1, passed: 0 }, codes: { "knowledge-gap": 1 }, coverage: { pct: 15, units: 1 } });
    expect(t.rows[1]).toMatchObject({ independent: { n: 1, correct: 1 }, recall: { n: 1, passed: 1 }, codes: { "missed-key-clue": 2 }, coverage: { pct: 25, units: 2 } });
    expect(trendWords(t.rows, r => pctOf(r.independent.correct, r.independent.n))).toBe("↑ up from 50% to 100%");
    expect(trendWords(t.rows, r => pctOf(r.assisted.correct, r.assisted.n))).toBeNull();
  });

  it("switches to weeks for longer spans and keeps the last 8 periods", () => {
    const answers = Array.from({ length: 12 }, (_, i) => ({ at: day0 - i * 7 * D, correct: i % 2 === 0 }));
    const t = learningTrends({ answers, now: day0 });
    expect(t.mode).toBe("week");
    expect(t.rows).toHaveLength(8);
    expect(t.rows.at(-1).label).toMatch(/^Week of /);
    expect(learningTrends({ now: day0 }).rows).toEqual([]);
  });

  it("builds lecture and block inputs", () => {
    const evidence = { evidenceJournal: [{ at: 1, objectiveIds: ["o1"], correct: true }, { at: 2, objectiveIds: ["x"], correct: false }] };
    const units = [{ id: "u1", start: 1, end: 5 }, { id: "u2", start: 6, end: 8 }];
    const progress = { u1: { coverage: "covered", coveredAt: 5, recall: { history: [{ at: 9, passed: true }] } }, u2: { coverage: "in_progress" } };
    const l = lectureTrendInputs({ objectives: [{ id: "o1" }], evidence, units, progress, totalSlides: 8 });
    expect(l.answers).toHaveLength(1);
    expect(l.checks).toEqual([{ at: 9, passed: true }]);
    expect(l.covered).toEqual([{ at: 5, slides: 5 }]);
    const b = blockTrendInputs({ blockObjectives: [{ id: "o1" }, { id: "x" }], evidence, lectureIds: ["L1"],
      recallEntries: { a: { lectureId: "L1", coveredAt: 3, slides: 4, checks: [{ at: 4, passed: false }] }, b: { lectureId: "L9", coveredAt: 3, checks: [{ at: 4, passed: true }] } } });
    expect(b.answers).toHaveLength(2);
    expect(b.checks).toEqual([{ at: 4, passed: false }]);
    expect(b.covered).toEqual([{ at: 3, slides: 4 }]);
  });
});
