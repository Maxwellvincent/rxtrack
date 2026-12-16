import { describe, expect, it } from "vitest";
import { nextTaskLabel, pickNextTask } from "./doThisNext.js";

const ready = counts => id => counts[id] ?? 0;

describe("pickNextTask", () => {
  it("picks the first unfinished queue item whose questions are ready", () => {
    const task = pickNextTask({
      queue: [
        { id: "a", kind: "first", label: "DLA 1", title: "Done one", done: true },
        { id: "b", kind: "review", label: "DLA 2", title: "DLA 2 Porphyrias" },
      ],
      instantOf: ready({ a: 30, b: 14 }),
    });
    expect(task).toMatchObject({ kind: "review", lectureId: "b", count: 10, waiting: 0 });
    expect(task.text).toBe("Next: Review · DLA 2 Porphyrias (10 q)");
  });

  it("skips items whose questions are still being prepared instead of waiting", () => {
    const task = pickNextTask({
      queue: [{ id: "a", kind: "first", label: "DLA 1", title: "Heme" }, { id: "b", kind: "first", label: "DLA 2", title: "Iron" }],
      instantOf: ready({ a: 2, b: 7 }),
    });
    expect(task).toMatchObject({ kind: "first", lectureId: "b", count: 7, waiting: 1 });
  });

  it("accepts a small planned quiz once all of it is ready", () => {
    const task = pickNextTask({ queue: [{ id: "a", kind: "review", plannedCount: 3 }], instantOf: ready({ a: 3 }) });
    expect(task).toMatchObject({ lectureId: "a", count: 3 });
  });

  it("falls back to a due recall check, then the weakest concepts", () => {
    const recall = pickNextTask({
      queue: [{ id: "a", kind: "first" }],
      instantOf: ready({}),
      recallDue: [{ lectureId: "r", unitId: "u1", unitTitle: "Heme synthesis" }],
    });
    expect(recall).toMatchObject({ kind: "recall", lectureId: "r", unitId: "u1" });
    expect(recall.text).toBe("Next: Recall check · Heme synthesis");

    const weak = pickNextTask({
      weakLectures: [
        { id: "x", label: "DLA 3", title: "Lipids", weakIds: ["o1"] },
        { id: "y", label: "DLA 4", title: "Porphyrias", weakIds: ["o1", "o2", "o3", "o4", "o5", "o6"] },
        { id: "z", label: "DLA 5", title: "Not ready", weakIds: ["o1", "o2", "o3", "o4", "o5", "o6", "o7"] },
      ],
      instantOf: ready({ x: 20, y: 8, z: 1 }),
    });
    expect(weak).toMatchObject({ kind: "weak", lectureId: "y", count: 8, focusIds: ["o1", "o2", "o3", "o4", "o5"] });
  });

  it("returns null when nothing is ready", () => {
    expect(pickNextTask({ queue: [{ id: "a", kind: "review" }], instantOf: ready({ a: 1 }) })).toBeNull();
    expect(nextTaskLabel(null)).toBe("");
  });
});
