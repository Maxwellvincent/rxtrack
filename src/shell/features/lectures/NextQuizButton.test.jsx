// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NextQuizButton } from "./LectureStudyFlow.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("shows the auto-sized quiz with why, and runs that plan", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const onRun = vi.fn();
  const plan = { kind: "pass", count: 3, focusIds: ["a", "b", "c"], pass: 2, target: 3, left: 3 };
  act(() => root.render(<NextQuizButton plan={plan} onRun={onRun} />));
  expect(host.textContent).toContain("▸ Pass 2/3 · 3 questions");
  expect(host.textContent).toContain("Objectives not yet right today (3 left)");
  act(() => host.querySelector("button").click());
  expect(onRun).toHaveBeenCalledWith(plan);
  act(() => root.render(<NextQuizButton plan={{ kind: "first", count: 7, sittings: 1 }} onRun={onRun} />));
  expect(host.textContent).toContain("▸ First pass · 7 questions");
  expect(host.textContent).toContain("Understanding pass");
  act(() => root.unmount());
});
