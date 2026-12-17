// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { QuestionExplanation } from "./QuestionExplanation.jsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const base = { text: "Lead inhibits ALA dehydratase.", correctLetter: "A", whyWrong: {}, choices: { A: "Increased ALA", B: "Decreased ALA" } };
let root;
const show = (props) => {
  const host = document.createElement("div");
  root = createRoot(host);
  act(() => root.render(<QuestionExplanation {...base} {...props} />));
  return host;
};
afterEach(() => act(() => root?.unmount()));

describe("QuestionExplanation board facts", () => {
  it("labels board facts as not from the slides", () => {
    const host = show({ boardFacts: ["Lead exposure is classic in older homes."] });
    expect(host.querySelector('[data-testid="board-facts"]').textContent).toMatch(/Board fact.*not from your slides.*Lead exposure is classic/s);
  });
  it("shows board facts in the inline-notes layout too", () => {
    expect(show({ notesInline: true, boardFacts: ["AIP is autosomal dominant."] }).querySelector('[data-testid="board-facts"]')).toBeTruthy();
  });
  it("shows nothing extra for slide-only questions", () => {
    expect(show({}).querySelector('[data-testid="board-facts"]')).toBeNull();
  });
});
