import { describe, expect, it } from "vitest";
import { bankBlockIds, guessHomeBlock, listedForBlock, markedExamBlockIds, withBankMoved, withExamBlock, withHomeBlock } from "./bankExamBlocks.js";

const meta = {
  a: { filename: "NB IMCQ 7", blockId: "cbse-prep", mappingProgress: { scope: { homeBlockId: "nb2" } } },
  b: { filename: "ESoft 7", blockId: "nb2" },
};

describe("bank exam blocks", () => {
  it("marks a bank as another block's exam material without touching other banks", () => {
    const next = withExamBlock(meta, "NB IMCQ 7", "nb3", true);
    expect(markedExamBlockIds(next.a)).toEqual(["nb3"]);
    expect(next.b).toBe(meta.b);
    expect(bankBlockIds(next.a)).toEqual(["cbse-prep", "nb2", "nb3"]);
  });

  it("lists a marked bank in the exam block and keeps it in its filed block", () => {
    const next = withExamBlock(meta, "ESoft 7", "nb3", true);
    expect(listedForBlock(next.b, "nb3")).toBe(true);
    expect(listedForBlock(next.b, "nb2")).toBe(true);
    expect(listedForBlock(next.b, "nb1")).toBe(false);
  });

  it("unmarks, and never marks a bank for its own filed block", () => {
    const marked = withExamBlock(meta, "ESoft 7", "nb3", true);
    expect(markedExamBlockIds(withExamBlock(marked, "ESoft 7", "nb3", false).b)).toEqual([]);
    expect(markedExamBlockIds(withExamBlock(meta, "ESoft 7", "nb2", true).b)).toEqual([]);
  });
});

describe("home block", () => {
  it("files an existing bank under a new block and drops that block from its exam-material marks", () => {
    const start = { b: { filename: "ESoft 7", blockId: "nb2", examBlockIds: ["nb3", "cpr1"] }, c: { filename: "Other", blockId: "ftm" } };
    const next = withHomeBlock(start, "ESoft 7", "nb3");
    expect(next.b).toMatchObject({ filename: "ESoft 7", blockId: "nb3", examBlockIds: ["cpr1"] });
    expect(next.c).toBe(start.c);
  });
  it("creates a meta entry for a bank that has none", () => {
    const next = withHomeBlock({}, "BPM2 ESOFT Quiz 3", "bpm2");
    expect(Object.values(next)).toEqual([expect.objectContaining({ filename: "BPM2 ESOFT Quiz 3", blockId: "bpm2", sourceKind: "school" })]);
  });
  it("guesses the block from the quiz name only when one block matches", () => {
    const blocks = [{ id: "a", name: "BPM 2" }, { id: "b", name: "CPR 1" }, { id: "c", name: "CPR 2" }, { id: "d", name: "FTM" }, { id: "e", name: "NB 2" }, { id: "f", name: "NB 3" }, { id: "x", name: "CBSE Prep", kind: "cbse" }];
    const guess = name => guessHomeBlock(name, blocks)?.id ?? null;
    expect(guess("BPM2 ESOFT QUIZ7 F2026 with answers")).toBe("a");
    expect(guess("CPR 1 ESoft Quiz 2 with answers")).toBe("b");
    expect(guess("CPR 2 ESoft Quiz 3 with answers")).toBe("c");
    expect(guess("FTM ESoft Quiz 4 with answers")).toBe("d");
    expect(guess("NB ESOFT 2 Answer Explanations")).toBe("e");
    expect(guess("NB IMCQ quiz")).toBe(null); // NB 2 and NB 3 both match: no guess
    expect(guess("Lecture notes")).toBe(null);
  });
});

describe("withBankMoved", () => {
  it("refiles a bank and drops the mark that listed it in the block it left", () => {
    const meta = { a: { filename: "Q7", blockId: "nb2", examBlockIds: ["nb3"] }, b: { filename: "Other", blockId: "nb3" } };
    expect(withBankMoved(meta, "Q7", "nb3", "nb2")).toEqual({ a: { filename: "Q7", blockId: "nb2", examBlockIds: [] }, b: { filename: "Other", blockId: "nb3" } });
    expect(listedForBlock(withBankMoved(meta, "Q7", "nb3", "nb2").a, "nb3")).toBe(false);
  });
  it("files a bank from its home block into another block", () => {
    const moved = withBankMoved({ a: { filename: "Q7", blockId: "nb3" } }, "Q7", "nb3", "nb2");
    expect(moved.a.blockId).toBe("nb2");
    expect(listedForBlock(moved.a, "nb3")).toBe(false);
    expect(listedForBlock(moved.a, "nb2")).toBe(true);
  });
});
