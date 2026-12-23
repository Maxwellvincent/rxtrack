import { describe, expect, it } from "vitest";
import { moveBlock, moveTerm, orderTerms } from "./termOrder.js";

const T = (id, name, extra) => ({ id, name, blocks: [], ...extra });
const ids = (list) => list.map((x) => x.id);
const start = [T("1", "Term 1"), T("2", "Term 2"), T("c", "Comprehensive"), T("3", "Term 3")];

describe("term order", () => {
  it("is by number until the learner moves one", () => {
    expect(ids(orderTerms(start))).toEqual(["1", "2", "3", "c"]);
  });

  it("follows a drag up or down, and is kept", () => {
    const up = moveTerm(start, "3", "1");
    expect(ids(orderTerms(up))).toEqual(["3", "1", "2", "c"]);
    expect(ids(orderTerms(moveTerm(up, "3", "c")))).toEqual(["1", "2", "c", "3"]);
    expect(moveTerm(start, "3", "3")).toBe(start);
  });

  it("slots a term added later after the lower-numbered ones", () => {
    const dragged = moveTerm(start, "c", "1");
    expect(ids(orderTerms([...dragged, T("4", "Term 4")]))).toEqual(["c", "1", "2", "3", "4"]);
  });
});

describe("block order", () => {
  const terms = [T("2", "Term 2", { blocks: [{ id: "a" }, { id: "n1", groupTitle: "NB" }, { id: "n2", groupTitle: "NB" }, { id: "b" }] }), T("3", "Term 3", { blocks: [{ id: "z" }] })];
  const after = (from, to) => ids(moveBlock(terms, from, to)[0].blocks);

  it("moves a block past others, and past a whole group", () => {
    expect(after("b", "a")).toEqual(["b", "a", "n1", "n2"]);
    expect(after("a", "n1")).toEqual(["n1", "n2", "a", "b"]);
    expect(after("b", "n2")).toEqual(["a", "b", "n1", "n2"]);
  });

  it("keeps sub-blocks in their group and blocks in their term", () => {
    expect(after("n2", "n1")).toEqual(["a", "n2", "n1", "b"]);
    expect(moveBlock(terms, "n1", "a")).toBe(terms);
    expect(moveBlock(terms, "a", "z")).toBe(terms);
  });
});
