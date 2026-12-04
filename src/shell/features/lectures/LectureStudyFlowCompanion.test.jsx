// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
const memory = new Map([["rxt-lecture-workspace-last", "companion"]]);
vi.stubGlobal("localStorage", { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: k => memory.delete(k), clear: () => memory.clear(), key: i => [...memory.keys()][i] ?? null, get length() { return memory.size; } });
const { LectureStudyFlow } = await import("./LectureStudyFlow.jsx");
const companionStore = await import("../../../stores/lectureCompanion.js");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

it("mounts the whole lecture screen on the Companion tab as one simple card whose rows open a sheet", async () => {
  companionStore.change(null, "L90", () => ({ units: [{ id: "a", title: "Narcolepsy", start: 1, end: 3, objectiveIds: [] }, { id: "b", title: "Obstructive sleep apnea", start: 4, end: 6, objectiveIds: [] }], currentUnitId: "a", source: "ai" }));
  const chunks = ["Sleep-Wake Disorders overview of the lecture", "Objectives for the session", "Narcolepsy: orexin neuron loss", "Cataplexy with strong emotion", "OSA: upper airway collapse", "OSA: CPAP treatment"].map((text, i) => ({ id: `c${i}`, text }));
  const lecture = { id: "L90", lectureNumber: 62, lectureTitle: "Sleep-Wake Disorders", blockId: "B1", chunks };
  const host = document.createElement("div"), root = createRoot(host);
  document.body.appendChild(host);
  await act(async () => root.render(<LectureStudyFlow lecture={lecture} blockId="B1" blockName="NB 3" userId={null} onClose={() => {}} />));
  await flush(); await flush();
  const card = host.querySelector('section[aria-label="Lecture Companion"]');
  expect(card).not.toBeNull();
  expect(card.textContent).toContain("Active lecture");
  expect(card.textContent).toContain("Current unit: Narcolepsy");
  expect(card.textContent).toContain("Slide position");
  const rows = [...card.querySelectorAll('nav[aria-label="Companion actions"] button')].map(b => b.querySelector(".font-medium")?.textContent);
  expect(rows).toEqual(["Study next section", "Test independent recall", "Generate clinical quiz", "Audit objective coverage", "Retest weaknesses", "Generate targeted Anki cards"]);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  // The slide control is on the card, filler slide 1 (title) is skipped, and questions are never greyed out.
  expect(card.querySelector('form[aria-label="Slides you\'re studying"]')).not.toBeNull();
  expect(card.textContent).toContain("Skipped");
  for (const label of ["Test independent recall", "Generate clinical quiz"]) expect([...card.querySelectorAll("button")].find(b => b.textContent.includes(label)).disabled).toBe(false);
  // Study next section only selects slides (no in-app reader); heavier surfaces still open in a sheet.
  await act(async () => [...card.querySelectorAll("button")].find(b => b.textContent.includes("Study next section")).click());
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => [...card.querySelectorAll("button")].find(b => b.textContent.includes("Audit objective coverage")).click());
  expect(host.querySelector('[role="dialog"]').textContent).toContain("Objective coverage & mastery");
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  act(() => root.unmount());
  host.remove();
});
