import { describe, expect, it } from "vitest";
import { projectionSnapshot, withProjectionSnapshot, projectionBefore, predictedVsActual, gapWords, MAX_SNAPSHOTS_PER_BLOCK } from "./predictedVsActual.js";

const snap = (date, percent, coverage = 60) => ({ date, percent, coverage, answered: 6, objectives: 10, at: 0 });

describe("projectionSnapshot", () => {
  it("stores the projection as a rounded percent for a day", () => {
    expect(projectionSnapshot({ score: 0.7234, coverage: 0.5, answered: 5, objectives: 10 }, { date: "2026-12-10", at: 1 }))
      .toEqual({ date: "2026-12-10", percent: 72.3, coverage: 50, answered: 5, objectives: 10, at: 1 });
  });
  it("returns null without a projection or a valid date", () => {
    expect(projectionSnapshot(null, { date: "2026-12-10" })).toBeNull();
    expect(projectionSnapshot({ score: 0.7 }, { date: "Dec 10" })).toBeNull();
  });
});

describe("withProjectionSnapshot", () => {
  it("adds and replaces one snapshot per block per day", () => {
    const one = withProjectionSnapshot({}, "b1", snap("2026-12-10", 70));
    const two = withProjectionSnapshot(one, "b1", snap("2026-12-10", 72));
    expect(two.b1["2026-12-10"].percent).toBe(72);
    expect(Object.keys(two.b1)).toHaveLength(1);
  });
  it("returns the same object when nothing changed, so no write is needed", () => {
    const one = withProjectionSnapshot({}, "b1", snap("2026-12-10", 70));
    expect(withProjectionSnapshot(one, "b1", snap("2026-12-10", 70))).toBe(one);
  });
  it("keeps only the newest snapshots per block", () => {
    let store = {};
    for (let i = 0; i < MAX_SNAPSHOTS_PER_BLOCK + 5; i++) {
      const date = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      store = withProjectionSnapshot(store, "b1", snap(date, 50));
    }
    const days = Object.keys(store.b1).sort();
    expect(days).toHaveLength(MAX_SNAPSHOTS_PER_BLOCK);
    expect(days[0]).toBe("2026-01-06");
  });
});

describe("projectionBefore", () => {
  const store = { b1: { "2026-12-01": snap("2026-12-01", 60), "2026-12-08": snap("2026-12-08", 70), "2026-12-12": snap("2026-12-12", 75) } };
  it("uses the latest snapshot strictly before the exam date", () => {
    expect(projectionBefore(store, "b1", "2026-12-12").percent).toBe(70);
  });
  it("ignores snapshots older than the age limit", () => {
    expect(projectionBefore(store, "b1", "2026-12-30")).toBeNull();
  });
  it("is null for another block or a bad date", () => {
    expect(projectionBefore(store, "b2", "2026-12-12")).toBeNull();
    expect(projectionBefore(store, "b1", "soon")).toBeNull();
  });
});

describe("predictedVsActual", () => {
  const store = { b1: { "2026-12-08": snap("2026-12-08", 70), "2026-11-20": snap("2026-11-20", 80), "2026-10-02": snap("2026-10-02", 85) } };
  const results = [
    { id: "r1", blockId: "b1", name: "Renal exam", kind: "exam", date: "2026-12-10", percent: 78 },
    { id: "r2", blockId: "b1", name: "Quiz 2", kind: "quiz", date: "2026-11-21", percent: 74 },
    { id: "r3", blockId: "b1", name: "Quiz 1", kind: "quiz", date: "2026-10-01", percent: 90 },
    { id: "r4", blockId: "b1", name: "Old exam", kind: "exam", date: "2026-09-01", percent: 65 },
    { id: "x", blockId: "b2", name: "Other block", kind: "exam", date: "2026-12-10", percent: 50 },
  ];

  it("pairs each result with the projection before it, newest first, with the gap", () => {
    const { rows } = predictedVsActual(results, store, "b1");
    expect(rows.map((row) => row.id)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(rows[0]).toMatchObject({ actual: 78, predicted: 70, predictedDate: "2026-12-08", basis: "before", gap: 8 });
    expect(rows[1]).toMatchObject({ predicted: 80, gap: -6, basis: "before" });
  });

  it("falls back to a snapshot from the exam day or just after, marked after", () => {
    const { rows } = predictedVsActual(results, store, "b1");
    expect(rows[2]).toMatchObject({ predicted: 85, basis: "after", gap: 5 });
    expect(rows[3]).toMatchObject({ predicted: null, basis: null, gap: null });
  });

  it("summarises only predictions made before the exam", () => {
    expect(predictedVsActual(results, store, "b1").summary).toEqual({ count: 2, meanGap: 1, meanAbsGap: 7 });
    expect(predictedVsActual([], store, "b1").summary).toBeNull();
  });
});

describe("gapWords", () => {
  it("describes the gap in plain words", () => {
    expect(gapWords(8)).toBe("you beat the prediction by 8");
    expect(gapWords(-6)).toBe("6 below the prediction");
    expect(gapWords(1)).toBe("about right");
    expect(gapWords(null)).toBe("");
  });
});
