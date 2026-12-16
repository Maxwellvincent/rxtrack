import { describe, expect, it } from "vitest";
import { layoutStem } from "./stemLayout.js";

describe("layoutStem", () => {
  it("leaves a plain vignette alone", () => {
    const stem = "A 40-year-old man has a pulse of 84/min. Which of the following is most likely?";
    expect(layoutStem(stem)).toEqual({ intro: stem, labs: [], bullets: [], figures: [], leadIn: "" });
  });
  it("turns flattened lab bullets into rows and splits off the lead-in", () => {
    const out = layoutStem("He is thirsty. Laboratory studies on admission show: • Serum glucose: 550 mg/dL (Normal: 70-100 mg/dL) • Urinalysis: positive for glucose and ketone bodies Which of the following arterial blood gas (ABG) results is most likely to be observed in this patient?");
    expect(out.intro).toBe("He is thirsty. Laboratory studies on admission show:");
    expect(out.labs).toEqual([
      { label: "Serum glucose", value: "550 mg/dL", normal: "70-100 mg/dL" },
      { label: "Urinalysis", value: "positive for glucose and ketone bodies", normal: "" },
    ]);
    expect(out.leadIn).toBe("Which of the following arterial blood gas (ABG) results is most likely to be observed in this patient?");
  });
  it("moves figure captions out of the stem", () => {
    const out = layoutStem("Studies were performed. The data is shown. •FIGURE A: EcoRI restriction map of the human α-tropomyosin gene. •FIGURE B: Southern blot •FIGURE C: Northern blot Which of the following best explains the results?");
    expect(out.intro).toBe("Studies were performed. The data is shown.");
    expect(out.figures).toEqual([
      { id: "A", caption: "EcoRI restriction map of the human α-tropomyosin gene." },
      { id: "B", caption: "Southern blot" },
      { id: "C", caption: "Northern blot" },
    ]);
    expect(out.leadIn).toBe("Which of the following best explains the results?");
    expect(out.labs).toEqual([]);
  });
});
