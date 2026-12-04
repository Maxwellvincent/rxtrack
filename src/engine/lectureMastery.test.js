import { describe, expect, it } from "vitest";
import { recurringMisconceptions, weakObjectives, weaknessRetest, masteryExamPlan, unitDashboardRows, objectiveMatrix } from "./lectureMastery.js";

const objectives = [{ id: "o1", objective: "Narcolepsy" }, { id: "o2", objective: "OSA" }, { id: "o3", objective: "Insomnia" }];
const units = [{ id: "u1", title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }, { id: "u2", title: "OSA", start: 5, end: 8, objectiveIds: ["o2"] }, { id: "u3", title: "Insomnia", start: 9, end: 10, objectiveIds: ["o3"] }];
const miss = (q, obj, selected, keyed, at) => ({ questionKey: q, objectiveIds: [obj], correct: false, at, learningContext: { selected, keyed } });

describe("misconception tracking", () => {
  it("flags a wrong choice picked on 2+ different questions, and resolves it after a later correct answer", () => {
    const journal = [miss("q1", "o1", "Cataplexy is a seizure", "Orexin loss", 1), miss("q2", "o1", "cataplexy is a SEIZURE", "Orexin loss", 2),
      miss("q3", "o2", "Central apnea", "Airway collapse", 3), miss("q4", "other", "Central apnea", "x", 4)];
    const found = recurringMisconceptions({ learningJournal: journal }, objectives);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ selected: "Cataplexy is a seizure", count: 2, objectiveIds: ["o1"], resolved: false, keyed: ["Orexin loss"] });
    const later = recurringMisconceptions({ learningJournal: [...journal, { questionKey: "q5", objectiveIds: ["o1"], correct: true, at: 5 }] }, objectives);
    expect(later[0].resolved).toBe(true);
    const assisted = recurringMisconceptions({ learningJournal: journal.map(e => ({ ...e, assisted: true })) }, objectives);
    expect(assisted).toEqual([]);
  });
});

describe("weakness retest and mastery exam", () => {
  const planRows = [{ id: "o1", attempts: 4, correct: 3, ready: false, state: "developing" }, { id: "o2", attempts: 3, correct: 1, ready: false, state: "struggling" }, { id: "o3", attempts: 5, correct: 5, ready: true, state: "ready" }];
  const mis = [{ key: "x", selected: "Central apnea", keyed: ["Airway collapse"], count: 2, objectiveIds: ["o1"], resolved: false }];

  it("orders open misconceptions, then struggling, then developing; ready objectives are left out", () => {
    expect(weakObjectives(objectives, planRows, []).map(o => o.id)).toEqual(["o2", "o1"]);
    expect(weakObjectives(objectives, planRows, mis).map(o => o.id)).toEqual(["o1", "o2"]);
  });

  it("retests open gaps with fresh questions scoped to their units' slides", () => {
    const r = weaknessRetest(objectives, planRows, mis, units);
    expect(r.count).toBe(4);
    expect(r.objectives[0]).toMatchObject({ id: "o1", _pageRanges: [[1, 4]] });
    expect(r.note).toContain("Never repeat or lightly reword");
    expect(r.note).toContain('Picked "Central apnea" on 2 questions when the answer was "Airway collapse"');
    expect(weaknessRetest(objectives, [], [], units)).toBeNull();
  });

  it("sizes the mastery exam 15–25 and covers every objective, weak first", () => {
    const exam = masteryExamPlan(objectives, planRows, mis);
    expect(exam.count).toBe(15);
    expect(exam.objectives.map(o => o.id)).toEqual(["o1", "o2", "o3"]);
    expect(exam.note).toContain("cover every listed objective");
    expect(masteryExamPlan(Array.from({ length: 12 }, (_, i) => ({ id: `x${i}` })), [], []).count).toBe(25);
    expect(masteryExamPlan([], [], [])).toBeNull();
  });
});

describe("mastery dashboard", () => {
  const now = 1_000_000;
  const progress = {
    u1: { coverage: "covered", reconstruction: { score: 0.8 }, recall: { step: 3, dueAt: now + 3600000, history: [{ passed: true, step: 2 }] } },
    u2: { coverage: "in_progress", recall: { step: 0, dueAt: now - 1 } },
  };
  const planRows = [{ id: "o1", attempts: 4, correct: 4, ready: true }, { id: "o2", attempts: 0 }];

  it("gives each unit its next action", () => {
    const rows = unitDashboardRows(units, progress, planRows, now);
    expect(rows.map(r => r.next.key)).toEqual(["wait", "recall", "study"]);
    expect(rows[0].next.label).toBe("Next recall in 1 h 0 min");
  });

  it("builds the objective × studied/reconstructed/tested/applied/retained matrix", () => {
    const evidence = { objectives: { o1: { orderLevels: { "second-order": { attempts: 2, correct: 1 } } } } };
    const m = objectiveMatrix(objectives, units, progress, planRows, evidence);
    expect(m[0].cells).toEqual({ studied: true, reconstructed: true, tested: true, applied: true, retained: true });
    expect(m[1].cells).toEqual({ studied: true, reconstructed: false, tested: false, applied: false, retained: false });
    expect(m[2].cells.studied).toBe(false);
  });
});
