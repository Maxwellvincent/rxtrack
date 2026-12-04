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
  expect(host.textContent).toContain("Unit status");
  expect(host.textContent).toContain("Unstudied");
  expect(host.querySelector('[role="dialog"]')).toBeNull();

  await click(host, "Study next section");
  expect(host.querySelector('[role="dialog"]').textContent).toContain("Read · Narcolepsy");
  await click(host, "Next →");
  await click(host, "Write it out");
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
  // Slide 1 (title) and slide 2 (objectives) are skipped as filler: reading starts on slide 3.
  expect(saved.progress[unitId].lastSlide).toBe(4);

  await click(host, "Quiz this unit");
  expect(onQuiz).toHaveBeenCalledWith(5, [{ ...objectives[0], _pageRanges: [[3, 4]] }], expect.stringContaining('"Narcolepsy" (lecture slides 1–4)'));
  await click(host, "Mark unit covered");
  await flush(); await act(async () => render());
  expect(companionStore.read(null, "L62").progress[unitId].coverage).toBe("covered");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain("Covered · quizzed");
  await click(host, "☰ Units");
  expect(host.querySelector('[role="dialog"]').textContent).toContain("✓ Covered");
  act(() => root.unmount());
});

it("recall is a closed-book question set: scored automatically, Done starts the 5/15 min timer and moves on", async () => {
  const recallStore = await import("../../../stores/recallSchedule.js");
  const { recordRecallQuiz } = await import("./companionRecall.js");
  vi.useFakeTimers({ toFake: ["Date"] });
  const T0 = new Date("2026-12-03T10:00:00Z").getTime();
  vi.setSystemTime(T0);
  memory.clear();
  const ai = vi.fn(async () => ({ units: [{ title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }, { title: "Obstructive sleep apnea", start: 5, end: 6, objectiveIds: ["o2"] }] }));
  const onQuiz = vi.fn();
  const mount = async () => {
    const host = document.createElement("div"), root = createRoot(host);
    const render = () => root.render(<LectureCompanion userId={null} lecture={{ id: "L63" }} title="NB 62 Sleep-Wake" text={text} objectives={objectives} planRows={[]} onQuiz={onQuiz} ai={ai} />);
    await act(async () => render()); await flush(); await flush(); await act(async () => render());
    return { host, root, render };
  };
  let { host, root, render } = await mount();
  const unitId = companionStore.read(null, "L63").units[0].id;
  expect(host.querySelector("textarea")).toBeNull();
  await click(host, "Test independent recall");
  expect(onQuiz).toHaveBeenLastCalledWith(4, [{ ...objectives[0], _pageRanges: [[3, 4]] }], expect.stringContaining("Closed-book recall check"), { recallUnitId: unitId, slides: 2 });
  // Not due yet: practice, which starts the schedule.
  await act(async () => recordRecallQuiz({ userId: null, lectureId: "L63", lectureTitle: "NB 62 Sleep-Wake", unitId, slides: 2, correct: 2, total: 4, at: T0 }));
  expect(companionStore.read(null, "L63").progress[unitId].recall).toMatchObject({ step: 0, dueAt: T0 + 5 * 60000 });
  expect(recallStore.read(null).entries[`L63:${unitId}`]).toMatchObject({ unitTitle: "Narcolepsy", dueAt: T0 + 5 * 60000, step: 0, slides: 2 });
  await act(async () => render());
  expect(host.textContent).toContain("⏰ Recall in");
  act(() => root.unmount());

  vi.setSystemTime(T0 + 6 * 60000);
  ({ host, root, render } = await mount());
  expect(host.textContent).toContain("⏰ Recall due · Narcolepsy");
  await click(host, "⏰ Recall due");
  expect(onQuiz.mock.calls.at(-1)[3]).toEqual({ recallUnitId: unitId, slides: 2 });
  await act(async () => recordRecallQuiz({ userId: null, lectureId: "L63", unitId, slides: 2, correct: 3, total: 4, at: T0 + 6 * 60000 }));
  const recall = companionStore.read(null, "L63").progress[unitId].recall;
  expect(recall).toMatchObject({ step: 1, dueAt: T0 + 6 * 60000 + 15 * 60000 });
  expect(recall.history.at(-1)).toMatchObject({ passed: true, mode: "questions", score: 0.75 });

  // Done ✓: covered, timer kept, next section selected.
  await act(async () => render());
  await click(host, "Done ✓");
  await act(async () => render());
  expect(companionStore.read(null, "L63").progress[unitId].coverage).toBe("covered");
  expect(host.textContent).toContain("Current unit: Obstructive sleep apnea");
  act(() => root.unmount());
  vi.useRealTimers();
});

it("retests weaknesses with fresh questions (misconceptions first), opens the mastery dashboard, and launches the lecture mastery exam", async () => {
  memory.clear();
  companionStore.change(null, "L64", () => ({ units: [{ id: "a", title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }, { id: "b", title: "Obstructive sleep apnea", start: 5, end: 6, objectiveIds: ["o2"] }], currentUnitId: "a", source: "ai" }));
  await flush();
  const evidence = { learningJournal: [
    { questionKey: "q1", objectiveIds: ["o2"], correct: false, at: 1, learningContext: { selected: "Central sleep apnea", keyed: "Upper airway collapse" } },
    { questionKey: "q2", objectiveIds: ["o2"], correct: false, at: 2, learningContext: { selected: "Central sleep apnea", keyed: "Upper airway collapse" } }] };
  const planRows = [{ id: "o1", attempts: 3, correct: 1, ready: false, state: "struggling" }, { id: "o2", attempts: 2, correct: 0, ready: false, state: "struggling" }];
  const onQuiz = vi.fn();
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<LectureCompanion userId={null} lecture={{ id: "L64" }} title="NB 62" text={text} objectives={objectives} planRows={planRows} evidence={evidence} onQuiz={onQuiz} ai={vi.fn()} />));
  await flush();
  expect(host.textContent).toContain("⚠ 1 recurring");
  await click(host, "Retest weaknesses · 4 fresh questions");
  expect(onQuiz).toHaveBeenLastCalledWith(4, [{ ...objectives[1], _pageRanges: [[5, 6]] }, { ...objectives[0], _pageRanges: [[1, 4]] }], expect.stringContaining('Picked "Central sleep apnea" on 2 questions'));
  await click(host, "Audit objective coverage");
  await click(host, "Lecture mastery exam · 15 questions");
  expect(onQuiz).toHaveBeenLastCalledWith(15, [objectives[1], objectives[0]], expect.stringContaining("Lecture Mastery Exam (15 questions)"));
  expect(host.textContent).toContain("⚠ Recurring wrong associations · 1");
  expect(host.querySelector('[aria-label="Objective mastery matrix"]').textContent).toContain("Explain OSA");
  expect(host.textContent).toContain("Study this unit");
  act(() => root.unmount());
});

it("ends a unit on ✓ recalled at 5 and 15 min after passing both checks", async () => {
  memory.clear();
  companionStore.change(null, "L65", () => ({ units: [{ id: "a", title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }], currentUnitId: "a", source: "ai",
    progress: { a: { coverage: "covered", recall: { step: 2, done: true, dueAt: null, recalledAt: [5, 15], history: [] } } } }));
  await flush();
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<LectureCompanion userId={null} lecture={{ id: "L65" }} title="NB 62" text={text} objectives={objectives} planRows={[]} onQuiz={vi.fn()} ai={vi.fn()} />));
  await flush();
  expect(host.textContent).toContain("✓ Recalled at 5 and 15 min");
  await click(host, "Audit objective coverage");
  expect(host.textContent).not.toContain("Next recall in");
  act(() => root.unmount());
});

it("shows related lectures on units and can pull related weak spots into a retest", async () => {
  memory.clear();
  companionStore.change(null, "L66", () => ({ units: [{ id: "a", title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }], currentUnitId: "a", source: "ai" }));
  await flush();
  const objs = [{ id: "o1", linkedLecId: "L66", objective: "Explain narcolepsy with hypocretin neuron loss and cataplexy" }];
  const blockObjectives = [...objs, { id: "x1", linkedLecId: "L61", objective: "Hypocretin neurons stabilize wakefulness and block cataplexy" },
    { id: "y1", linkedLecId: "L70", objective: "Anorexia" }, { id: "z1", linkedLecId: "L71", objective: "Bulimia" }, { id: "w1", linkedLecId: "L72", objective: "Schizophrenia" }];
  const onQuiz = vi.fn();
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<LectureCompanion userId={null} lecture={{ id: "L66" }} title="NB 62" text={text} objectives={objs} planRows={[{ id: "o1", attempts: 3, correct: 1, ready: false, state: "struggling" }]}
    evidence={{ objectives: { x1: { attempts: 2, correct: 0 } } }} blockObjectives={blockObjectives} blockLectures={[{ id: "L61", lectureNumber: 61, lectureTitle: "Sleep" }]} onQuiz={onQuiz} ai={vi.fn()} />));
  await flush();
  await click(host, "☰ Units");
  expect(host.textContent).toContain("↔ related in Lecture 61 · Sleep (hypocretin, neuron, cataplexy)");
  await click(host, "✕ Close");
  await click(host, "Audit objective coverage");
  const box = [...host.querySelectorAll('input[type="checkbox"]')].find(b => b.parentElement.textContent.includes("related weak spot"));
  await act(async () => box.click());
  await click(host, "✕ Close");
  await click(host, "Retest weaknesses ·");
  expect(onQuiz.mock.calls.at(-1)[2]).toContain("- Lecture 61 · Sleep: Hypocretin neurons stabilize wakefulness");
  act(() => root.unmount());
});

it("shows learning trends in the mastery dashboard for the lecture and the block", async () => {
  memory.clear();
  const now = Date.now();
  companionStore.change(null, "L67", () => ({ units: [{ id: "a", title: "Narcolepsy", start: 1, end: 3, objectiveIds: ["o1"] }], currentUnitId: "a", source: "ai",
    progress: { a: { coverage: "covered", coveredAt: now - 1000, recall: { step: 1, dueAt: now + 600000, history: [{ at: now - 500, passed: true, step: 0 }] } } } }));
  await flush();
  const evidence = { evidenceJournal: [{ at: now - 2000, objectiveIds: ["o1"], correct: true }, { at: now - 1500, objectiveIds: ["o1"], correct: false, assisted: true }, { at: now - 1000, objectiveIds: ["o9"], correct: false }] };
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<LectureCompanion userId={null} lecture={{ id: "L67" }} title="NB 62" text={text} objectives={objectives} planRows={[]} evidence={evidence}
    blockObjectives={[...objectives.map(o => ({ ...o, linkedLecId: "L67" })), { id: "o9", linkedLecId: "L68", objective: "x" }]} onQuiz={vi.fn()} ai={vi.fn()} />));
  await flush();
  await click(host, "Audit objective coverage");
  const table = () => host.querySelector('[aria-label="Learning trends"]').textContent;
  expect(table()).toContain("100% (1/1)");
  expect(table()).toContain("0% (0/1)");
  expect(table()).toContain("50% of slides");
  await click(host, "Whole block");
  expect(table()).toContain("50% (1/2)");
  act(() => root.unmount());
});

it("keeps the card simple and opens heavier surfaces in a focused sheet that Escape closes", async () => {
  memory.clear();
  companionStore.change(null, "L69", () => ({ units: [{ id: "a", title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }], currentUnitId: "a", source: "ai" }));
  await flush();
  const host = document.createElement("div"), root = createRoot(host);
  document.body.appendChild(host);
  await act(async () => root.render(<LectureCompanion userId={null} lecture={{ id: "L69" }} title="NB 62" text={text} objectives={objectives} planRows={[]} onQuiz={vi.fn()} ai={vi.fn()} />));
  await flush();
  const rows = [...host.querySelectorAll('nav[aria-label="Companion actions"] button')].map(b => b.querySelector(".font-medium")?.textContent);
  expect(rows).toEqual(["Study next section", "Test independent recall", "Generate clinical quiz", "Audit objective coverage", "Retest weaknesses", "Generate targeted Anki cards"]);
  expect(host.textContent).not.toContain("Units · 1");
  const trigger = [...host.querySelectorAll("button")].find(b => b.textContent.includes("Audit objective coverage"));
  trigger.focus();
  await act(async () => trigger.click());
  const dialog = host.querySelector('[role="dialog"]');
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(document.activeElement).toBe(dialog);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  act(() => root.unmount());
  host.remove();
});

it("studies by slide range without AI units: starts on the first teaching slide, steps, and never greys out questions", async () => {
  memory.clear();
  const long = ["Lecture NB 9 Title slide", "Copyright All materials are protected by copyright.", "Recommended Reading Some textbook",
    ...Array.from({ length: 12 }, (_, i) => `Teaching slide ${i + 4}: mechanism content about topic ${i + 4}`), "Questions?"].join("\f");
  const ai = vi.fn(() => new Promise(() => {})); // segmentation never finishes: the card must still work
  const onQuiz = vi.fn();
  const host = document.createElement("div"), root = createRoot(host);
  const render = () => root.render(<LectureCompanion userId={null} lecture={{ id: "L80" }} title="NB 9" text={long} objectives={objectives} planRows={[]} onQuiz={onQuiz} ai={ai} />);
  await act(async () => render()); await flush();
  const val = label => host.querySelector(`input[aria-label="${label}"]`).value;
  expect([val("First slide"), val("Last slide")]).toEqual(["4", "9"]);
  expect(host.textContent).toContain("Skipped 4 slides (title, warnings, reading lists, closing)");
  expect(host.textContent).not.toContain("slides 4–9 · slides 4–9");
  const set = async (label, value) => { const box = host.querySelector(`input[aria-label="${label}"]`); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, value); box.dispatchEvent(new Event("input", { bubbles: true })); }); };
  const submit = () => act(async () => host.querySelector('form[aria-label="Slides you\'re studying"]').requestSubmit());
  await set("First slide", "9"); await set("Last slide", "4");
  await submit();
  expect(host.querySelector('[role="alert"]').textContent).toContain("runs backwards");
  await set("First slide", "1"); await set("Last slide", "6");
  await submit(); await act(async () => render());
  expect([val("First slide"), val("Last slide")]).toEqual(["4", "6"]);
  const quizRow = [...host.querySelectorAll("button")].find(b => b.textContent.includes("Generate clinical quiz"));
  expect(quizRow.disabled).toBe(false);
  await click(host, "Generate clinical quiz");
  expect(onQuiz.mock.calls.at(-1)[1].map(o => o._pageRange)).toEqual([[4, 6], [4, 6]]);
  await click(host, "Study next section");
  expect(host.querySelector('[role="dialog"]').textContent).toContain("Slide 4 · 1 of 3 in this range");
  await click(host, "✕ Close");
  await click(host, "Done ✓"); await act(async () => render());
  expect(companionStore.read(null, "L80").progress["range:4-6"]).toMatchObject({ coverage: "covered", recall: { step: 0 } });
  expect([val("First slide"), val("Last slide")]).toEqual(["7", "9"]);
  await act(async () => host.querySelector('button[aria-label="Previous section"]').click()); await act(async () => render());
  expect([val("First slide"), val("Last slide")]).toEqual(["4", "6"]);
  expect(host.textContent).toContain("✓ Done");
  // Put a wrongly skipped slide back; the choice is saved for the lecture.
  await click(host, "show");
  await click(host, "3 reading lists");
  expect(companionStore.read(null, "L80").unskipped).toEqual([3]);
  await act(async () => render());
  expect(host.textContent).toContain("Skipped 3 slides");
  act(() => root.unmount());
});

