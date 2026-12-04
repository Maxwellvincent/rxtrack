import { describe, expect, it } from "vitest";
import { conceptTerms, relatedLecturesForUnits, relatedWeakSpots, relatedFocusNote } from "./companionLinks.js";

const block = [
  { id: "a1", linkedLecId: "L62", objective: "Describe narcolepsy, cataplexy and hypocretin neuron loss" },
  { id: "b1", linkedLecId: "L61", objective: "Explain how hypocretin neurons in the lateral hypothalamus stabilize wakefulness and suppress cataplexy" },
  { id: "c1", linkedLecId: "L63", objective: "Describe the ascending reticular activating system" },
  { id: "d1", linkedLecId: "L64", objective: "Describe anorexia nervosa" },
  { id: "e1", linkedLecId: "L65", objective: "Describe patient presentation of bulimia" },
  { id: "f1", linkedLecId: "L66", objective: "Describe schizophrenia" },
];
const units = [{ id: "u1", title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["a1"] }];
const lectures = [{ id: "L61", lectureNumber: 61, lectureTitle: "Sleep" }];

describe("links between lectures", () => {
  it("extracts content terms without generic verbs", () => {
    expect([...conceptTerms("Describe the patient presentation of hypocretin neurons")]).toEqual(["hypocretin", "neuron"]);
  });

  it("relates a unit to lectures sharing 2+ distinctive terms", () => {
    const rel = relatedLecturesForUnits({ units, objectives: [block[0]], blockObjectives: block, lectureId: "L62", lectures, labelOf: l => `LEC ${l.lectureNumber}` });
    expect(rel.u1).toEqual([{ lectureId: "L61", label: "LEC 61", terms: ["hypocretin", "neuron", "cataplexy"], objectives: [block[1]] }]);
  });

  it("offers weak related objectives as an integration focus", () => {
    const related = { u1: [{ lectureId: "L61", label: "LEC 61", terms: [], objectives: [block[1]] }] };
    const evidence = { objectives: { b1: { attempts: 3, correct: 1 } } };
    const spots = relatedWeakSpots(related, evidence);
    expect(spots.map(s => [s.objective.id, s.label])).toEqual([["b1", "LEC 61"]]);
    expect(relatedFocusNote(spots)).toContain("- LEC 61: Explain how hypocretin neurons");
    expect(relatedWeakSpots(related, {})).toEqual([]);
  });
});
