import { describe, expect, it } from "vitest";
import { lecturePages, normalizeUnits, fallbackUnits, mergeWithNext, splitUnit, setUnitRange, unitMastery, currentUnitIndex,
  normalizeVerify, reconstructionScore, nextCoverage, segmentPrompt, unitText } from "./lectureCompanion.js";

const ranges = units => units.map(u => [u.start, u.end]);
const objectives = [{ id: "o1", objective: "Narcolepsy" }, { id: "o2", objective: "OSA" }];

describe("lecture companion units", () => {
  it("splits lecture text into numbered slides", () => {
    expect(lecturePages("a\fb\f c ")).toEqual([{ n: 1, text: "a" }, { n: 2, text: "b" }, { n: 3, text: "c" }]);
  });
  it("normalizes AI units into contiguous ranges covering every slide", () => {
    const units = normalizeUnits([
      { title: "Narcolepsy", start: 4, end: 9, objectiveIds: ["o1", "bogus"] },
      { title: "Intro", start: 2, end: 3 },
      { title: "Inside", start: 5, end: 6 },
      { title: "OSA", start: 12, end: 30, framework: "pathology" },
    ], 20, objectives);
    expect(ranges(units)).toEqual([[1, 3], [4, 9], [10, 20]]);
    expect(units[1].objectiveIds).toEqual(["o1"]);
    expect(units[2].framework).toBe("pathology");
  });
  it("falls back to fixed groups and supports merge, split and range edits", () => {
    let units = fallbackUnits(12, objectives, 5);
    expect(ranges(units)).toEqual([[1, 5], [6, 10], [11, 12]]);
    units = mergeWithNext(units, 1);
    expect(ranges(units)).toEqual([[1, 5], [6, 12]]);
    units = splitUnit(units, 1, 9);
    expect(ranges(units)).toEqual([[1, 5], [6, 8], [9, 12]]);
    expect(ranges(setUnitRange(units, 1, 4, 10, 12))).toEqual([[1, 3], [4, 10], [11, 12]]);
    expect(ranges(setUnitRange(units, 1, 7, 7, 12))).toEqual([[1, 6], [7, 7], [8, 12]]);
    expect(ranges(setUnitRange(units, 1, 1, 12, 12))).toEqual([[1, 12]]);
  });
  it("prompts with slide labels and objective ids, and pulls a unit's slide text", () => {
    const pages = lecturePages("Title\fNarcolepsy: orexin loss\fOSA");
    expect(segmentPrompt({ title: "Sleep", pages, objectives })).toContain("[Slide 2] Narcolepsy: orexin loss");
    expect(segmentPrompt({ title: "Sleep", pages, objectives })).toContain("id=o1");
    expect(unitText({ start: 2, end: 3 }, pages)).toBe("[Slide 2]\nNarcolepsy: orexin loss\n\n[Slide 3]\nOSA");
  });
  it("tracks mastery from questions, separately from coverage", () => {
    const unit = { objectiveIds: ["o1", "o2"] };
    expect(unitMastery(unit, []).label).toBe("No objectives linked");
    expect(unitMastery(unit, [{ id: "o1", attempts: 0 }, { id: "o2", attempts: 0 }]).label).toBe("Not assessed");
    expect(unitMastery(unit, [{ id: "o1", attempts: 4, correct: 1, state: "struggling" }, { id: "o2", attempts: 0 }]).label).toBe("Needs reinforcement");
    expect(unitMastery(unit, [{ id: "o1", attempts: 4, correct: 4, ready: true }, { id: "o2", attempts: 3, correct: 3, ready: true }]).mark).toBe("✓");
  });
  it("resumes the saved unit, else the first not covered", () => {
    const units = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(currentUnitIndex(units, { currentUnitId: "c" })).toBe(2);
    expect(currentUnitIndex(units, { progress: { a: { coverage: "covered" } } })).toBe(1);
    expect(nextCoverage("covered", "studied")).toBe("covered");
    expect(nextCoverage("unstudied", "studied")).toBe("in_progress");
  });
  it("normalizes a verification and keeps slide numbers inside the unit", () => {
    const result = normalizeVerify({ correct: ["orexin loss"], missing: [{ point: "cataplexy", slide: 5 }, { point: "HLA", slide: 99 }],
      incorrect: [{ claim: "REM latency long", fix: "REM latency short", slide: "6" }], unsupported: ["x"], summary: "ok" }, { start: 4, end: 9 });
    expect(result.missing).toEqual([{ point: "cataplexy", slide: 5 }, { point: "HLA", slide: null }]);
    expect(result.incorrect[0].slide).toBe(6);
    expect(reconstructionScore(result)).toBeCloseTo(1 / 4);
  });
});

describe("miss reason suggestions", () => {
  it("suggests unstudied only when every unit holding the question's objectives is unstudied", async () => {
    const { suggestMissReasons } = await import("./lectureCompanion.js");
    const companion = { units: [{ id: "a", objectiveIds: ["o1"] }, { id: "b", objectiveIds: ["o2"] }], progress: { b: { coverage: "covered" } } };
    expect(suggestMissReasons({ objectiveIds: ["o1"] }, companion)).toEqual(["unstudied"]);
    expect(suggestMissReasons({ objectiveIds: ["o2"] }, companion)).toEqual([]);
    expect(suggestMissReasons({ objectiveIds: ["o9"] }, companion)).toEqual([]);
    expect(suggestMissReasons({ objectiveIds: ["o1"] }, null)).toEqual([]);
  });
});

describe("unit quiz scope", () => {
  it("keeps objectives with parts on the unit's slides and tags them with its range", async () => {
    const { scopeObjectivesToUnit } = await import("./lectureCompanion.js");
    const unit = { start: 13, end: 18, objectiveIds: ["a", "b", "c"] };
    const objectives = [{ id: "a", _parts: [{ page: 2 }, { page: 15 }] }, { id: "b", _parts: [{ page: 30 }] }, { id: "c" }, { id: "d" }];
    expect(scopeObjectivesToUnit(objectives, unit).map(o => [o.id, o._pageRange])).toEqual([["a", [13, 18]], ["c", [13, 18]]]);
  });
});
