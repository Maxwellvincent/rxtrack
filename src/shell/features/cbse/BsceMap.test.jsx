// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BsceMap, reportSummary } from "./BsceMap.jsx";
import { cbseQuestionKey } from "./cbsePrep.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
afterEach(() => { if (root) act(() => root.unmount()); document.body.innerHTML = ""; });

it("shows systems with symbol-labelled statuses and launches a system's missed questions", async () => {
  const pool = [
    { questionId: "a", stem: "Opening snap and diastolic rumble: mitral stenosis", choices: { A: "Mitral stenosis", B: "Other" }, correct: "A", sourceFile: "NB IMCQ 2.pptx", sourceKind: "school" },
    { questionId: "b", stem: "Rheumatic mitral stenosis with an opening snap", choices: { A: "Mitral stenosis", B: "Other" }, correct: "A", sourceFile: "NB ESoft Quiz 3.pdf", sourceKind: "school" },
  ];
  const itemHistory = new Map(pool.map(question => [cbseQuestionKey(question), { correct: false, at: 1 }]));
  const onPractice = vi.fn();
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<BsceMap pool={pool} itemHistory={itemHistory} onPractice={onPractice} />));
  expect(host.textContent).toContain("BSCE blueprint map");
  const cardio = [...host.querySelectorAll("button[aria-expanded]")].find(button => button.textContent.includes("Cardiovascular"));
  // Weak topics sort their system to the top, and the status carries a symbol.
  expect(host.querySelector("button[aria-expanded]")).toBe(cardio);
  expect(cardio.textContent).toContain("✕ 1 weak");
  await act(async () => cardio.click());
  expect(host.textContent).toContain("Mitral stenosis: diastolic murmur");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent.startsWith("Practice Cardiovascular")).click());
  expect(onPractice).toHaveBeenCalledWith("Cardiovascular", expect.arrayContaining([expect.objectContaining({ questionId: "a" })]));
});

it("summarizes repeated report categories once, lowest score first", () => {
  expect(reportSummary([{ concept: "Male Reproductive System", reportScore: 40 }, { concept: "14 Male Reproductive System" }, { concept: "Organ structure", reportScore: 20 }]))
    .toBe("Organ structure 20%; Male Reproductive System 40%");
});
