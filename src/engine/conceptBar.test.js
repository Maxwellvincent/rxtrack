import { describe, expect, it } from "vitest";
import { conceptStatus, lectureConceptBar, conceptBarLabel } from "./conceptBar.js";

const t0 = Date.UTC(2026, 11, 1);
const answer = (n, correct, extra = {}) => ({ questionKey: `q${n}`, correct, at: t0 + n * 60_000, orderLevel: "first-order", taskType: "recognition", reasoningVerified: true, ...extra });
const app = (n, correct) => answer(n, correct, { orderLevel: "second-order", taskType: "clinical-application" });

describe("conceptStatus", () => {
  it("is unseen with no answers", () => {
    expect(conceptStatus({ attempts: 0, worked: false, state: "untested" }, { rung: 0 })).toBe("unseen");
  });
  it("is weak when struggling or a ladder repair is due", () => {
    expect(conceptStatus({ attempts: 2, worked: true, state: "struggling" }, { rung: 1 })).toBe("weak");
    expect(conceptStatus({ attempts: 3, worked: true, state: "developing" }, { rung: 1, repairDue: true })).toBe("weak");
  });
  it("is solid when ready or at Application on the ladder", () => {
    expect(conceptStatus({ attempts: 5, worked: true, ready: true, state: "ready" }, { rung: 1 })).toBe("solid");
    expect(conceptStatus({ attempts: 3, worked: true, state: "developing" }, { rung: 2 })).toBe("solid");
  });
  it("is shaky when answered but not yet solid", () => {
    expect(conceptStatus({ attempts: 1, worked: true, state: "developing" }, { rung: 1 })).toBe("shaky");
  });
});

describe("lectureConceptBar", () => {
  const rows = [
    { id: "a", code: "1", text: "Starling forces", attempts: 3, worked: true, state: "developing", accuracy: 1 },
    { id: "b", code: "2", text: "Nephrotic vs nephritic", attempts: 2, worked: true, state: "struggling", accuracy: 0 },
    { id: "c", code: "3", text: "RAAS", attempts: 0, worked: false, state: "untested" },
    { id: "d", code: "4", text: "ADH", attempts: 1, worked: true, state: "developing", accuracy: 1 },
    { id: "e", code: "5", text: "Diuretics", attempts: 0, worked: false, state: "untested" },
  ];
  const evidence = { objectives: { a: { recentFreshAnswers: [answer(1, true), app(2, true), app(3, true)] } } };
  const objectives = [{ id: "c" }, { id: "e", _schoolEmphasis: 4 }];

  it("counts solid, weak, shaky and unseen concepts from stored evidence", () => {
    const bar = lectureConceptBar(rows, { objectives, evidence, now: t0 });
    expect(bar.total).toBe(5);
    expect(bar.counts).toEqual({ solid: 1, shaky: 1, weak: 1, unseen: 2 });
    expect(bar.solidShare).toBeCloseTo(0.2);
  });

  it("lists concepts to work on weak first, then unseen (most school-tested first), then shaky", () => {
    const bar = lectureConceptBar(rows, { objectives, evidence, now: t0 });
    expect(bar.toWork.map((concept) => concept.id)).toEqual(["b", "e", "c", "d"]);
  });

  it("handles a lecture with no objectives", () => {
    const bar = lectureConceptBar([], {});
    expect(bar.total).toBe(0);
    expect(conceptBarLabel(bar)).toBe("");
  });

  it("labels the bar in words", () => {
    const bar = lectureConceptBar(rows, { objectives, evidence, now: t0 });
    expect(conceptBarLabel(bar)).toBe("1 of 5 solid · 1 weak · 1 shaky · 2 not tested yet");
  });
});
