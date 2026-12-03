// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LectureCompanion } from "./LectureCompanion.jsx";
import * as companionStore from "../../../stores/lectureCompanion.js";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const memory = new Map();
vi.stubGlobal("localStorage", { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: k => memory.delete(k), clear: () => memory.clear(), key: i => [...memory.keys()][i] ?? null, get length() { return memory.size; } });

const text = ["Sleep-Wake Disorders", "Objectives", "Narcolepsy: orexin loss", "Cataplexy with emotion", "OSA: airway collapse", "OSA: CPAP"].join("\f");
const objectives = [{ id: "o1", objective: "Explain narcolepsy" }, { id: "o2", objective: "Explain OSA" }];
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const click = (host, label) => act(async () => { [...host.querySelectorAll("button")].find(b => b.textContent.includes(label)).click(); });



it("segments the lecture, walks read → rebuild → check, and launches a unit quiz scoped to its objectives", async () => {
  const ai = vi.fn(async (system) => system.includes("conceptual study units")
    ? { units: [{ title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }, { title: "Obstructive sleep apnea", start: 5, end: 6, objectiveIds: ["o2"], framework: "pathology" }] }
    : { correct: ["orexin loss"], missing: [{ point: "cataplexy", slide: 4 }], incorrect: [], incomplete: [], unsupported: [], summary: "Half there." });
  const onQuiz = vi.fn();
  const host = document.createElement("div"), root = createRoot(host);
  const render = () => root.render(<LectureCompanion userId={null} lecture={{ id: "L62" }} title="NB 62 Sleep-Wake" text={text} objectives={objectives}
    planRows={[{ id: "o1", attempts: 0 }]} onQuiz={onQuiz} ai={ai} />);
  await act(async () => render());
  await flush(); await flush();
  expect(companionStore.read(null, "L62").units.map(u => u.title)).toEqual(["Narcolepsy", "Obstructive sleep apnea"]);
  await act(async () => render());
  expect(host.textContent).toContain("Current unit: Narcolepsy");
  expect(host.textContent).toContain("○ Unstudied");

  await click(host, 'Study "Narcolepsy"');
  expect(host.textContent).toContain("Read · Narcolepsy");
  await click(host, "Next →");
  await click(host, "Close slides");
  const box = host.querySelector('textarea[aria-label="Your reconstruction"]');
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, "Narcolepsy is loss of orexin neurons in the hypothalamus causing sleep attacks."); box.dispatchEvent(new Event("input", { bubbles: true })); });
  await click(host, "Check against the slides");
  await flush();
  await act(async () => render());
  expect(host.textContent).toContain("✓ Correct · 1");
  expect(host.textContent).toContain("○ Missing · 1");
  expect(host.textContent).toContain("50% of checked points right");
  const saved = companionStore.read(null, "L62");
  const unitId = saved.units[0].id;
  expect(saved.progress[unitId].coverage).toBe("in_progress");
  expect(saved.progress[unitId].lastSlide).toBe(2);

  await click(host, "Quiz this unit");
  expect(onQuiz).toHaveBeenCalledWith(5, [{ ...objectives[0], _pageRange: [1, 4] }], expect.stringContaining('"Narcolepsy" (lecture slides 1–4)'));
  await click(host, "Mark unit covered");
  await flush(); await act(async () => render());
  expect(companionStore.read(null, "L62").progress[unitId].coverage).toBe("covered");
  expect(host.textContent).toContain("✓ Covered");
  act(() => root.unmount());
});
