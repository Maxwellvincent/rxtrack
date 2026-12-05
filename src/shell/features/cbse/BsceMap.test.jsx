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
  expect(host.querySelector('section[aria-label="BSCE blueprint map"]')).not.toBeNull();
  const cardio = [...host.querySelectorAll('button[aria-label^="Open "]')].find(button => button.textContent.includes("Cardiovascular"));
  // Weak topics sort their system to the top, and the status carries a symbol.
  expect(host.querySelector('button[aria-label^="Open "]')).toBe(cardio);
  expect(cardio.textContent).toContain("✕ 1 weak");
  // A system card drills in: the grid is replaced by the system's own view.
  await act(async () => cardio.click());
  expect(host.textContent).toContain("Mitral stenosis: diastolic murmur");
  expect(host.querySelector('section[aria-label="BSCE blueprint map"]')).toBeNull();
  expect([...host.querySelectorAll("button")].some(button => button.textContent.includes("All systems"))).toBe(true);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent.startsWith("Practice weak topics")).click());
  expect(onPractice).toHaveBeenCalledWith("Cardiovascular", expect.arrayContaining([expect.objectContaining({ questionId: "a" })]));
});

it("summarizes repeated report categories once, lowest score first", () => {
  expect(reportSummary([{ concept: "Male Reproductive System", reportScore: 40 }, { concept: "14 Male Reproductive System" }, { concept: "Organ structure", reportScore: 20 }]))
    .toBe("Organ structure 20%; Male Reproductive System 40%");
});

it("opens a topic to show the missed question, the pick and the key, and runs an AI review", async () => {
  const pool = [{ questionId: "a", stem: "Opening snap and diastolic rumble: mitral stenosis", choices: { A: "Mitral stenosis", B: "Aortic stenosis" }, correct: "A", sourceFile: "NB ESoft Quiz 10B.txt", sourceKind: "school" }];
  const itemHistory = new Map([[cbseQuestionKey(pool[0]), { correct: false, at: 1, value: "B" }]]);
  const ask = vi.fn().mockResolvedValue("- MS: opening snap");
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<BsceMap pool={pool} itemHistory={itemHistory} onPractice={vi.fn()} ask={ask} />));
  await act(async () => [...host.querySelectorAll('button[aria-label^="Open "]')].find(button => button.textContent.includes("Cardiovascular")).click());
  await act(async () => [...host.querySelectorAll("button[aria-expanded]")].find(button => button.textContent.includes("Mitral stenosis: diastolic murmur")).click());
  expect(host.textContent).toContain("You: B. Aortic stenosis");
  expect(host.textContent).toContain("Key: A. Mitral stenosis");
  expect([...host.querySelectorAll("a")].map(link => link.textContent)).toEqual(expect.arrayContaining(["Bootcamp ↗", "Google ↗"]));
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "AI quick review").click());
  expect(ask.mock.calls[0][1]).toContain("I chose: B. Aortic stenosis");
  expect(host.textContent).toContain("- MS: opening snap");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent.startsWith("My misses")).click());
  expect([...host.querySelectorAll("button[aria-expanded]")].find(button => button.textContent.includes("Valvular disease & murmurs")).textContent).toContain("✕ 1 missed");
});
