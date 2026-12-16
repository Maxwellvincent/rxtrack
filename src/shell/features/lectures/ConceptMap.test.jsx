// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

const request = vi.fn();
const mapState = { groups: [] };
vi.mock("../../reserve/connectionMapQueue.js", () => ({ requestConnectionMap: (...args) => request(...args), useConnectionMapQueue: () => ({}) }));
vi.mock("../../../engine/objectiveConnections.js", () => ({ objectiveConnectionMap: () => mapState.groups }));

const { ConceptMap } = await import("./ConceptMap.jsx");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const rows = [
  { id: "a", text: "Heme synthesis", attempts: 5, worked: true, ready: true, state: "ready", accuracy: 1 },
  { id: "b", text: "ALA synthase regulation", attempts: 2, worked: true, state: "struggling", accuracy: 0 },
];
const scope = { lectureId: "L1", blockId: "B", objectives: [{ id: "a" }, { id: "b" }], pages: [{ page: 1, text: "text" }] };
const connection = (id, page) => ({ id, label: `${id} link`, page, practiceState: "unseen", learning: { prerequisiteIds: [] } });

beforeEach(() => { request.mockClear(); });

it("draws the stored map coloured by status; tapping a concept shows it and quizzes it", () => {
  mapState.groups = [
    { objective: { id: "a" }, mapped: true, connections: [connection("a1", 3)] },
    { objective: { id: "b" }, mapped: true, connections: [connection("b1", 3)] },
  ];
  const host = document.createElement("div"), root = createRoot(host);
  const onPractice = vi.fn(), onClose = vi.fn();
  act(() => root.render(<ConceptMap userId="u" rows={rows} scope={scope} onPractice={onPractice} onClose={onClose} />));
  expect(host.querySelectorAll("circle")).toHaveLength(2);
  expect(host.querySelectorAll("line")).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
  const node = [...host.querySelectorAll('g[role="button"]')].find((g) => g.getAttribute("aria-label").includes("ALA synthase"));
  act(() => node.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(host.textContent).toContain("✕ weak");
  expect(host.textContent).toContain("b1 link");
  act(() => [...host.querySelectorAll("button")].find((button) => button.textContent === "Quiz this concept").click());
  expect(onPractice).toHaveBeenCalledWith(["b"]);
  expect(onClose).toHaveBeenCalled();
  act(() => root.unmount());
});

it("without a stored map lists concepts by unit and queues the build in the background", () => {
  mapState.groups = [
    { objective: { id: "a" }, mapped: false, connections: [] },
    { objective: { id: "b" }, mapped: false, connections: [] },
  ];
  const host = document.createElement("div"), root = createRoot(host);
  act(() => root.render(<ConceptMap userId="u" rows={rows} scope={scope} units={[{ title: "Regulation", objectiveIds: ["b"] }]} onClose={() => {}} />));
  expect(host.querySelector("svg")).toBeNull();
  expect(host.textContent).toContain("Regulation");
  expect(host.textContent).toContain("Other objectives");
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ userId: "u", objectives: [{ id: "a" }, { id: "b" }] }));
  act(() => root.unmount());
});
