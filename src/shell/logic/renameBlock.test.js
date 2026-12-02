import { describe, expect, it } from "vitest";
import { renameBlockInTerms } from "./renameBlock.js";

const terms = [{ id: "t", name: "Comprehensive", blocks: [{ id: "cbse-prep", name: "CBSE Prep", kind: "cbse", examDate: "2026-12-09" }, { id: "b2", name: "NB 3" }] }];

describe("renameBlockInTerms", () => {
  it("renames only the chosen block and keeps its id and fields", () => {
    const out = renameBlockInTerms(terms, "cbse-prep", "  BSCE   Prep ");
    expect(out[0].blocks[0]).toEqual({ id: "cbse-prep", name: "BSCE Prep", kind: "cbse", examDate: "2026-12-09" });
    expect(out[0].blocks[1]).toBe(terms[0].blocks[1]);
    expect(terms[0].blocks[0].name).toBe("CBSE Prep");
  });
  it("rejects empty names and unknown blocks", () => {
    expect(() => renameBlockInTerms(terms, "cbse-prep", "  ")).toThrow("Enter a block name.");
    expect(() => renameBlockInTerms(terms, "gone", "X")).toThrow("no longer");
  });
});
