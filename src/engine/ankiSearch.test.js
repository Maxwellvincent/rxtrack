import { describe, expect, it } from "vitest";
import { ankiSearchFor } from "./ankiSearch.js";

describe("ankiSearchFor", () => {
  const map = { objectives: {
    "SOM.NB.3.NSCI.0175": [["0175", "PL_Lec::NB_3::NB_Lecture_55_Emotions"]],
    "SOM.DM.BCHM.0175": [["0175", "PL_Lec::DM::DM_Lecture_2"]],
  } };
  it("pairs the 4-digit objective tag with its lecture tag so other courses' 0175 do not match", () => {
    const result = ankiSearchFor([{ objectiveCode: "SOM.NB.3.NSCI.0175" }], map);
    expect(result.query).toBe("((tag:PL_Obj::0175 tag:PL_Lec::NB_3::NB_Lecture_55_Emotions)) -tag:PL_Superseded::*");
    expect(result.query).not.toContain("DM_Lecture_2");
  });
  it("reports objectives without tagged notes", () => {
    const result = ankiSearchFor([{ objectiveCode: "SOM.NB.3.NSCI.0175" }, { objectiveCode: "NONE" }], map);
    expect(result.matched).toHaveLength(1);
    expect(result.missing).toHaveLength(1);
  });
  it("returns no query when nothing matches", () => {
    expect(ankiSearchFor([{ objectiveCode: "NONE" }], map).query).toBe("");
  });
});
