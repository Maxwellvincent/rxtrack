import { describe, expect, it } from "vitest";
import { lectureSourceGaps, recordSourceGaps, sourceGapOutcome } from "./objectiveSourceGaps.js";

const plan = [{ id: "a" }, { id: "b" }, { id: "c" }];

describe("sourceGapOutcome", () => {
  it("lists targeted objectives that got no question", () => {
    const outcome = sourceGapOutcome({ plan, questions: [{ objectiveIds: ["a"] }], unsupportedIds: ["c"] });
    expect(outcome.missed).toEqual([{ id: "b", reason: "no_accepted_question" }, { id: "c", reason: "writer_reported_shortfall" }]);
    expect(outcome.covered).toEqual(["a"]);
  });
  it("says nothing about the source after a provider failure or cancel", () => {
    expect(sourceGapOutcome({ plan, providerFailed: true })).toBeNull();
    expect(sourceGapOutcome({ plan, aborted: true })).toBeNull();
  });
});

describe("source gap records", () => {
  it("flags an objective missed in two quizzes and clears it once covered", () => {
    const miss = { missed: [{ id: "b", reason: "no_accepted_question" }], covered: ["a"] };
    let store = recordSourceGaps(null, { lectureId: "L", outcome: miss, at: 1 });
    expect(lectureSourceGaps(store, plan)).toEqual([]);
    store = recordSourceGaps(store, { lectureId: "L", outcome: miss, at: 2 });
    expect(lectureSourceGaps(store, plan).map(o => o.id)).toEqual(["b"]);
    store = recordSourceGaps(store, { lectureId: "L", outcome: { missed: [], covered: ["b"] }, at: 3 });
    expect(lectureSourceGaps(store, plan)).toEqual([]);
  });
  it("ignores misses older than a re-extraction and objectives that now have answers", () => {
    const miss = { missed: [{ id: "b", reason: "no_accepted_question" }], covered: [] };
    let store = recordSourceGaps(null, { lectureId: "L", outcome: miss, at: 1000 });
    store = recordSourceGaps(store, { lectureId: "L", outcome: miss, at: 2000 });
    expect(lectureSourceGaps(store, plan, { contentUpdatedAt: new Date(3000).toISOString() })).toEqual([]);
    expect(lectureSourceGaps(store, plan, { evidence: { objectives: { b: { attempts: 1 } } } })).toEqual([]);
  });
});

it("lists a block's lectures with blocked objectives, most blocked first", async () => {
  const { blockSourceGapLectures } = await import("./objectiveSourceGaps.js");
  const store = { objectives: {
    a1: { lectureId: "A", misses: 2, lastMissAt: 5 },
    b1: { lectureId: "B", misses: 3, lastMissAt: 5 }, b2: { lectureId: "B", misses: 2, lastMissAt: 5 },
  } };
  const objectives = [{ id: "a1", linkedLecId: "A" }, { id: "b1", linkedLecId: "B" }, { id: "b2", linkedLecId: "B" }, { id: "b3", linkedLecId: "B" }];
  const rows = blockSourceGapLectures(store, [{ id: "A" }, { id: "B" }, { id: "C" }], objectives);
  expect(rows.map(row => [row.lecture.id, row.blocked.length, row.total])).toEqual([["B", 2, 3], ["A", 1, 1]]);
});
