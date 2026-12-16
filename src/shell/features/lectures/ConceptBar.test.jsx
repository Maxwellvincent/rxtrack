// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ConceptBar } from "./ConceptBar.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const rows = [
  { id: "a", text: "Starling forces", attempts: 5, worked: true, ready: true, state: "ready", accuracy: 1 },
  { id: "b", text: "Nephrotic vs nephritic", attempts: 2, worked: true, state: "struggling", accuracy: 0 },
  { id: "c", text: "RAAS", attempts: 0, worked: false, state: "untested" },
];

it("shows how many main concepts are solid, lists the rest weakest first, and quizzes them", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const onPractice = vi.fn();
  act(() => root.render(<ConceptBar rows={rows} now={0} onPractice={onPractice} />));
  expect(host.textContent).toContain("Main concepts: 1 of 3 solid");
  expect(host.textContent).toContain("1 weak · 1 not tested yet");
  const items = [...host.querySelectorAll("li")].map((li) => li.textContent);
  expect(items[0]).toContain("✕ weak");
  expect(items[0]).toContain("Nephrotic vs nephritic");
  expect(items[1]).toContain("○ not tested yet");
  act(() => host.querySelector("button").click());
  expect(onPractice).toHaveBeenCalledWith(["b", "c"]);
  act(() => root.unmount());
});

it("renders nothing for a lecture without objectives", () => {
  const host = document.createElement("div"), root = createRoot(host);
  act(() => root.render(<ConceptBar rows={[]} />));
  expect(host.textContent).toBe("");
  act(() => root.unmount());
});
