// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { EsoftChecklist } from "./EsoftChecklist.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("groups quizzes by term with ✓/◐/○ status and starts practice or a missed-only redo", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const q = (n) => ({ questionId: `q${n}`, sourceQuestionNumber: n });
  const rows = [
    { id: "FTM ESoft Quiz 1", term: "Term 1", block: "FTM", questions: [q(1), q(2)], total: 2, answered: 2, correct: 1, missed: 1, accuracy: 0.5, status: "done" },
    { id: "BPM2 ESOFT QUIZ 1", term: "Term 2", block: "BPM2", questions: [q(3)], total: 1, answered: 0, correct: 0, missed: 0, accuracy: null, status: "new" },
  ];
  const onPractice = vi.fn();
  act(() => root.render(<EsoftChecklist rows={rows} onPractice={onPractice} missedOf={(row) => row.missed ? [row.questions[1]] : []} />));
  expect(host.textContent).toContain("1/2 quizzes fully answered");
  expect(host.textContent).toContain("Term 1 · 1/1 done");
  expect(host.textContent).toContain("✓");
  expect(host.textContent).toContain("○");
  expect(host.textContent).toContain("all answered · 2/2 · 50% right");
  const redo = [...host.querySelectorAll("button")].find((b) => b.textContent === "Redo 1 missed");
  act(() => redo.click());
  expect(onPractice).toHaveBeenCalledWith(rows[0], [rows[0].questions[1]], true);
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Start").click());
  expect(onPractice).toHaveBeenLastCalledWith(rows[1], rows[1].questions);
  act(() => root.unmount());
});

it("offers filing only for unfiled quizzes: a block dropdown plus the name's guess", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const blocks = [{ id: "ftm", name: "FTM", termName: "Term 1" }, { id: "nb2", name: "NB 2", termName: "Term 2" }];
  const rows = [
    { id: "FTM ESoft Quiz 1", term: "Term 1", blockId: "ftm", questions: [], total: 1, answered: 0, accuracy: null, status: "new" },
    { id: "NB ESOFT 2", term: "Unassigned term", blockId: null, questions: [], total: 1, answered: 0, accuracy: null, status: "new" },
  ];
  const onFile = vi.fn();
  act(() => root.render(<EsoftChecklist rows={rows} onPractice={vi.fn()} missedOf={() => []} blocks={blocks} onFile={onFile} guessOf={(row) => row.blockId ? blocks[0] : blocks[1]} />));
  expect(host.querySelector('select[aria-label="Filed under for FTM ESoft Quiz 1"]')).toBeNull();
  const unfiled = host.querySelector('select[aria-label="Filed under for NB ESOFT 2"]');
  expect(unfiled.value).toBe("");
  expect([...unfiled.querySelectorAll("optgroup")].map((g) => g.label)).toEqual(["Term 1", "Term 2"]);
  expect(host.textContent).toContain("⚠ Not filed");
  expect(host.textContent).not.toContain("File under FTM?");
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "File under NB 2?").click());
  expect(onFile).toHaveBeenCalledWith(rows[1], "nb2");
  act(() => { unfiled.value = "ftm"; unfiled.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(onFile).toHaveBeenLastCalledWith(rows[1], "ftm");
  act(() => root.unmount());
});
