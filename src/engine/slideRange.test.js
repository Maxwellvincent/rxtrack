import { describe, expect, it } from "vitest";
import { fillerKind, skippedSlides, skippedSummary, contentRanges, parseSlideRange, rangeUnit, nextRange, prevRange, trimToContent } from "./slideRange.js";

describe("parseSlideRange", () => {
  it("reads dashes, en dashes, 'to' and single slides", () => {
    expect(parseSlideRange("14-22", 40)).toMatchObject({ start: 14, end: 22 });
    expect(parseSlideRange(" 14 – 22 ", 40)).toMatchObject({ start: 14, end: 22 });
    expect(parseSlideRange("14 to 22", 40)).toMatchObject({ start: 14, end: 22 });
    expect(parseSlideRange("7", 40)).toMatchObject({ start: 7, end: 7 });
  });
  it("clamps to the real slides and rejects empty, unreadable or backwards input", () => {
    expect(parseSlideRange("35-60", 40)).toEqual({ start: 35, end: 40, clamped: true });
    expect(parseSlideRange("0-3", 40)).toEqual({ start: 1, end: 3, clamped: true });
    expect(parseSlideRange("", 40).error).toMatch(/Enter the slides/);
    expect(parseSlideRange("abc", 40).error).toMatch(/two slide numbers/);
    expect(parseSlideRange("22-14", 40).error).toMatch(/runs backwards/);
    expect(parseSlideRange("50-60", 40).error).toMatch(/has 40 slides/);
  });
});

describe("filler slides", () => {
  it("flags title, copyright, objectives, reading lists, closing and blank slides", () => {
    expect(fillerKind("Basic Principles of Medicine II Module: Nervous System Lecture No: NB 62 Sleep-Wake Disorders", 1, 40)).toBe("title");
    expect(fillerKind("2 Copyright All year 1 course materials, whether in print or online, are protected by copyright.", 2, 40)).toBe("warning");
    expect(fillerKind("This lecture is being recorded for educational use", 3, 40)).toBe("warning");
    expect(fillerKind("Lecture Objectives\nSOM.MK.I.BPM2.4.NB.1.NSCI.0308 Define consciousness", 12, 47)).toBe("objectives");
    expect(fillerKind("3 Recommended Reading The American Psychiatric Publishing Textbook of Psychiatry", 3, 46)).toBe("references");
    expect(fillerKind("THANK YOU! someone@example.edu", 40, 40)).toBe("closing");
    expect(fillerKind("Connect with me someone@example.edu", 46, 46)).toBe("closing");
    expect(fillerKind("Questions?", 20, 40)).toBe("closing");
    expect(fillerKind("29", 29, 47)).toBe("blank");
  });
  it("keeps teaching slides, including short section headers and black box warnings", () => {
    expect(fillerKind("CAUSES OF SUBSTANCE USE DISORDERS", 10, 46)).toBeNull();
    expect(fillerKind("Warning: black box warning for suicidality in young adults on SSRIs", 14, 40)).toBeNull();
    expect(fillerKind("Narcolepsy: orexin neuron loss in the lateral hypothalamus", 8, 40)).toBeNull();
  });
  it("puts back slides the student un-skipped and summarises the rest", () => {
    const pages = ["Lecture 1 Title", "Copyright protected by copyright", "Teaching", "Questions?"].map((text, i) => ({ n: i + 1, text }));
    const skipped = skippedSlides(pages, [4]);
    expect([...skipped]).toEqual([[1, "title"], [2, "warning"]]);
    expect(skippedSummary(skipped)).toBe("Skipped 2 slides (title, warnings)");
    expect(contentRanges(1, 4, skipped)).toEqual([[3, 4]]);
    expect(contentRanges(1, 6, new Map([[3, "blank"]]))).toEqual([[1, 2], [4, 6]]);
  });
});

describe("range units", () => {
  it("borrows objectives from overlapping AI units, else uses all of the lecture's", () => {
    const units = [{ id: "a", start: 1, end: 5, objectiveIds: ["o1"] }, { id: "b", start: 6, end: 9, objectiveIds: ["o2"] }];
    expect(rangeUnit(4, 7, units, [])).toMatchObject({ id: "range:4-7", title: "Slides 4–7", objectiveIds: ["o1", "o2"] });
    expect(rangeUnit(4, 7, [], [{ id: "x" }]).objectiveIds).toEqual(["x"]);
  });
  it("offers the next range of the same length, starting on a teaching slide", () => {
    expect(nextRange({ start: 14, end: 22 }, 40)).toEqual({ start: 23, end: 31 });
    expect(nextRange({ start: 30, end: 38 }, 40, new Map([[39, "closing"]]))).toEqual({ start: 40, end: 40 });
    expect(nextRange({ start: 30, end: 39 }, 40, new Map([[40, "closing"]]))).toBeNull();
  });
});

describe("NB 59-style openings", () => {
  it("skips the part marker, a title on slide 2, a safe-space note and the session aims", () => {
    expect(fillerKind("## Part 1 · NB+59+Depressive+Disorders+%26+Bipolar+and+Related+Disorders.pdf", 1, 68)).toBe("title");
    expect(fillerKind("Basic Principles of Medicine II Module: Nervous System & Behavioral Sciences Lecture NB 59: Depressive Disorders & Bipolar and Related Disorders Vineeta Ramnauth MBBS", 2, 68)).toBe("title");
    expect(fillerKind("4 Commitment to a This topic may be complex and emotionally challenging. Safe and Supportive Please take care of yourself", 5, 68)).toBe("warning");
    expect(fillerKind("5 Aim of the Session Students should be able to: Diagnose Differentiate Manage", 6, 68)).toBe("objectives");
    expect(fillerKind("7 Mood • Subjective emotional state as reported by the patient", 8, 68)).toBeNull();
  });
});

describe("stepping between sections", () => {
  const skipped = new Map([[1, "title"], [2, "warning"], [10, "objectives"]]);
  it("trims a range to its teaching slides", () => {
    expect(trimToContent(1, 6, skipped)).toEqual({ start: 3, end: 6 });
    expect(trimToContent(1, 2, skipped)).toBeNull();
  });
  it("steps back a same-length range, ending and starting on teaching slides", () => {
    expect(prevRange({ start: 11, end: 14 }, 40, skipped)).toEqual({ start: 6, end: 9 });
    expect(prevRange({ start: 3, end: 6 }, 40, skipped)).toBeNull();
  });
});
