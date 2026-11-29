import { describe, expect, it } from "vitest";
import { isObjectiveTableHeader } from "./objectiveTableHeader.js";
import { filterExtractedObjectivesQuality } from "../ingest/objectives.js";
import { selectLectureObjectives } from "../shell/logic/objectives.js";

describe("isObjectiveTableHeader", () => {
  it("flags table column headings parsed as objectives", () => {
    for (const text of [
      "Anxiety Disorders Lecture Objectives Code Description",
      "Learning Objectives",
      "Objective Code | Objective Description",
      "Code Description",
      "Lecture 56 Objectives Number Objective",
    ]) expect(isObjectiveTableHeader(text)).toBe(true);
  });
  it("keeps real objectives, including ones that mention codes or descriptions", () => {
    for (const text of [
      "Describe the basic features of the DSM-5 classification system",
      "Clinically differentiate the anxiety disorders from other psychiatric disorders",
      "Explain the genetic code and describe how codons specify amino acids",
      "Apply the diagnostic descriptors of provisional, unspecified and prior history",
    ]) expect(isObjectiveTableHeader(text)).toBe(false);
  });
});

it("drops a header row at import even when it borrowed a school code", () => {
  const rows = [
    { code: "SOM.MK.II.BPM2.4.NB.4.BEHS.0068", objective: "Anxiety Disorders Lecture Objectives Code Description" },
    { code: "SOM.MK.II.BPM2.4.NB.2.BEHS.0068", objective: "Describe the biopsychosocial factors contributing to anxiety disorders" },
  ];
  expect(filterExtractedObjectivesQuality(rows, { lectureTitle: "LEC 56" }).map((o) => o.objective))
    .toEqual(["Describe the biopsychosocial factors contributing to anxiety disorders"]);
});

it("leaves a stored header row out of the lecture's objectives", () => {
  const lecture = { id: "lec56", lectureNumber: 56, lectureType: "LEC" };
  const stored = [
    { id: "real", linkedLecId: "lec56", objective: "Describe the management of anxiety disorders" },
    { id: "junk", linkedLecId: "lec56", objective: "Anxiety Disorders Lecture Objectives Code Description" },
  ];
  expect(selectLectureObjectives(stored, lecture).map((o) => o.id)).toEqual(["real"]);
});
