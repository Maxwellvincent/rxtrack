// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("../../reserve/questionReserve.js", async (original) => ({ ...await original(), instantQuestionCount: pool => pool.length }));
const ready = { L1: 2, L2: 12 };
vi.mock("../../hooks/useStoreResource.js", () => ({ useStoreResource: () => ({ data: {L1:{questions:Array(ready.L1)},L2:{questions:Array(ready.L2)}}, loading: false, error: null }) }));
vi.mock("../../reserve/useQuestionReserveBuilder.js", () => ({

  useReserveStatus: () => ({ running: null, lastAdded: null }),
}));
vi.mock("../lectures/useRecallDue.js", () => ({ useRecallDue: () => ({ due: [], upcoming: [], now: 0 }) }));

const { DoThisNext } = await import("./DoThisNext.jsx");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const row = (id, number, title) => ({ id, type: "DLA", number, title, lec: { id }, firstPass: { total: 4, complete: false }, firstPassLeft: { questions: 10 } });

it("offers the first plan item whose questions are ready and starts it on tap", () => {
  const queue = [{ row: row("L1", 1, "Heme"), kind: "first" }, { row: row("L2", 2, "Porphyrias"), kind: "first" }];
  const onRun = vi.fn();
  const host = document.createElement("div"), root = createRoot(host);
  act(() => root.render(<DoThisNext userId="u" queue={queue} doneIds={new Set()} priorityIds={["L1", "L2"]} objectivesFor={() => []} onRun={onRun} />));
  const button = host.querySelector("button");
  expect(button.textContent).toContain("First pass · DLA 2 Porphyrias (10 q)");
  expect(host.textContent).toContain("⚡ 1 of 2 upcoming lectures ready");
  expect(host.textContent).toContain("skipped 1 item still being prepared");
  act(() => button.click());
  expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ kind: "first", lectureId: "L2" }));
  act(() => root.unmount());
});

it("says so instead of waiting when nothing is ready yet", () => {
  const host = document.createElement("div"), root = createRoot(host);
  act(() => root.render(<DoThisNext userId="u" queue={[{ row: row("L1", 1, "Heme"), kind: "first" }]} doneIds={new Set()} priorityIds={["L1"]} objectivesFor={() => []} onRun={() => {}} />));
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("still being prepared in the background");
  act(() => root.unmount());
});
