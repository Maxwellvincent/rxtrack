// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const memory = new Map();
vi.stubGlobal("localStorage", { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: k => memory.delete(k), clear: () => memory.clear(), key: i => [...memory.keys()][i] ?? null, get length() { return memory.size; } });
const { LectureCompanion } = await import("./LectureCompanion.jsx");
const explainStore = await import("../../../stores/explain.js");
const recallStore = await import("../../../stores/recallSchedule.js");
const { waitingGrades, missedAfterLearned } = await import("../../reserve/explainGrading.js");
const { applyGrade, latestAttempt, selfGrade } = await import("../../../engine/explain.js");

const text = ["Sleep-Wake Disorders", "Objectives", "Narcolepsy: orexin loss", "Cataplexy with emotion", "OSA: airway collapse", "OSA: CPAP"].join("\f");
const concepts = [{ id: "c-narc", name: "Narcolepsy", pages: [3, 4], objectiveIds: ["o1"] }, { id: "c-osa", name: "OSA", pages: [5, 6], objectiveIds: ["o2"] }];
const pack = { name: "Narcolepsy", literal: { q: "What is lost?", a: "Orexin neurons." }, mechanism: { q: "Why does REM intrude?", a: "Orexin no longer steadies sleep." }, connection: "Loss of orexin lets REM break in.",
  ideas: [{ id: "i1", text: "Orexin is lost", big: true, ask: "Which signal goes?", slide: 3 }, { id: "i2", text: "REM intrudes", big: true, ask: "What follows?", slide: 4 }, { id: "i3", text: "Emotion triggers it", big: false, slide: 4 }] };
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 5)); });
const button = (host, label) => [...host.querySelectorAll("button")].find(b => b.textContent.includes(label));
const click = async (host, label) => { await act(async () => button(host, label).click()); await flush(); };
const type = (host, index, value) => act(async () => {
  const el = host.querySelectorAll("textarea")[index];
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
async function mount(props = {}) {
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  await act(async () => root.render(<LectureCompanion userId={null} lecture={{ id: "L1" }} title="Sleep" text={text} objectives={[{ id: "o1", objective: "Explain narcolepsy" }, { id: "o2", objective: "Explain OSA" }]}
    planRows={[]} onQuiz={vi.fn()} ai={vi.fn()} lectureConcepts={concepts} {...props} />));
  await flush(); await flush();
  return { host, root, close: () => { act(() => root.unmount()); host.remove(); } };
}
const savePacks = () => explainStore.packs.update(null, "L1", () => ({ packs: { "c-narc": pack } }));
const record = () => explainStore.answers.read(null, "L1");
beforeEach(() => { memory.clear(); });

it("works as before when a lecture has no prompts", async () => {
  const { host, close } = await mount();
  expect(host.textContent).not.toContain("Explain in your own words");
  await click(host, "Done ✓");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  close();
});

it("offers at most three concepts after one Done", async () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, name: `Concept ${i}`, pages: [3, 4], objectiveIds: [] }));
  await explainStore.packs.update(null, "L1", () => ({ packs: Object.fromEntries(many.map(c => [c.id, pack])) }));
  const { host, close } = await mount({ lectureConcepts: many });
  await click(host, "Done ✓");
  expect(host.textContent).toContain("concept 1 of 3");
  close();
});

it("asks three short answers after Done, keeps the draft across a reload, and shows models only at the end", async () => {
  await savePacks();
  let view = await mount();
  await click(view.host, "Done ✓");
  expect(view.host.textContent).toContain("What is lost?");
  await type(view.host, 0, "orexin cells");
  await click(view.host, "Next");
  await type(view.host, 0, "REM is unstable");
  expect(view.host.textContent).not.toContain("Orexin neurons.");
  view.close();

  view = await mount();
  await click(view.host, "Explain in your own words");
  await act(async () => [...view.host.querySelectorAll('[role="dialog"] li button')].find(b => b.textContent === "Explain").click());
  expect(view.host.querySelector("textarea").value).toBe("REM is unstable");
  await click(view.host, "Next");
  expect(view.host.querySelectorAll("textarea")).toHaveLength(3); // two big ideas and how they fit
  await type(view.host, 0, "orexin");
  await click(view.host, "Finish");
  expect(view.host.textContent).toContain("Orexin neurons.");
  expect(view.host.textContent).toContain("You wrote: orexin cells");
  expect(view.host.textContent).not.toContain("(slide 3)"); // this lecture has no real slide numbers
  expect(view.host.textContent).toContain("Saved. Grading runs in the background");
  expect(latestAttempt(record(), "c-narc")).toMatchObject({ status: "pending", kind: "answers", answers: { literal: "orexin cells", ideas: { i1: "orexin" } } });
  expect([...memory.keys()].some(key => key.startsWith("rxt-explain-draft"))).toBe(false);
  const entry = recallStore.read(null).entries["L1:explain:c-narc"];
  expect(entry).toMatchObject({ kind: "explain", unitTitle: "Narcolepsy", lectureTitle: "Sleep", dueAt: null });
  expect(waitingGrades(recallStore.read(null).entries, entry.pendingAt + 60000)).toEqual([]);
  expect(waitingGrades(recallStore.read(null).entries, entry.pendingAt + 180000)).toEqual([{ lectureId: "L1", conceptId: "c-narc", attemptId: entry.pendingAttemptId }]);

  // The grade arrives while the sheet is open.
  await act(async () => explainStore.answers.update(null, "L1", s => applyGrade(s, "c-narc", entry.pendingAttemptId, { ...selfGrade(pack, { i1: "got", i2: "got", connection: "partly" }), mixups: [{ said: "REM is unstable", fix: "Wake is unstable." }] }, Date.now())));
  await flush();
  expect(view.host.textContent).toContain("83% of the big ideas");
  expect(view.host.textContent).toContain("Mix-up to fix");
  expect(view.host.textContent).toContain("Next memory check");
  view.close();
});

it("keeps the answer on screen when it can't be saved", async () => {
  await savePacks();
  const { host, close } = await mount();
  await click(host, "Done ✓");
  await click(host, "I don't know"); await click(host, "I don't know");
  await type(host, 2, "they connect");
  const fail = vi.spyOn(explainStore.answers, "update").mockRejectedValueOnce(new Error("offline"));
  await click(host, "Finish");
  expect(host.querySelector('[role="alert"]').textContent).toContain("Couldn't save");
  expect(host.querySelectorAll("textarea")[2].value).toBe("they connect");
  fail.mockRestore();
  await click(host, "Finish");
  expect(latestAttempt(record(), "c-narc").answers.connection).toBe("they connect");
  close();
});

it("opens a due check from Today as one prompt, and lets the learner mark it when grading failed", async () => {
  await savePacks();
  const onRecallOpened = vi.fn();
  const { host, close } = await mount({ openRecallUnitId: "explain:c-narc", onRecallOpened });
  expect(onRecallOpened).toHaveBeenCalled();
  expect(host.querySelectorAll("textarea")).toHaveLength(1);
  await type(host, 0, "orexin loss lets REM in");
  await click(host, "Finish");
  const { id } = latestAttempt(record(), "c-narc");
  await act(async () => explainStore.answers.update(null, "L1", s => ({ ...s, attempts: { "c-narc": s.attempts["c-narc"].map(a => ({ ...a, status: "failed" })) } })));
  await flush();
  expect(button(host, "Save my marks").disabled).toBe(true);
  for (const group of host.querySelectorAll('[role="group"]')) await act(async () => group.querySelectorAll("button")[0].click());
  await click(host, "Save my marks");
  expect(latestAttempt(record(), "c-narc")).toMatchObject({ id, status: "graded", score: 100, by: "self" });
  expect(recallStore.read(null).entries["L1:explain:c-narc"].dueAt).toBeGreaterThan(Date.now());
  close();
});

it("finds a learned concept whose question was missed later", () => {
  const entries = { a: { kind: "explain", lectureId: "L1", unitId: "explain:c-narc", done: true, learnedAt: 1000 }, b: { kind: "explain", lectureId: "L2", unitId: "explain:c-x", done: true, learnedAt: 1000 } };
  const question = (conceptId, at, lastCorrect = false) => ({ conceptId, lastCorrect, lastAnsweredAt: new Date(at).toISOString() });
  const conceptsFor = vi.fn(() => concepts);
  const run = (rows) => missedAfterLearned(entries, { questionsFor: id => (id === "L1" ? rows : []), conceptsFor });
  expect(run([question("c-narc", 500), question("c-osa", 5000), question("c-narc", 5000, true)])).toEqual([]);
  expect(run([question("c-narc", 5000)])).toEqual([{ lectureId: "L1", conceptId: "c-narc", at: 5000 }]);
  expect(conceptsFor).not.toHaveBeenCalledWith("L2");
});

it("trusts slide numbers only when every stored chunk is one numbered slide", async () => {
  const { chunksAreSlides } = await import("./lectureStudy.js");
  expect(chunksAreSlides([{ pageNumber: 1 }, { pageNumber: 2 }])).toBe(true);
  expect(chunksAreSlides([{ markdown: "a" }, { markdown: "b" }])).toBe(false);
  expect(chunksAreSlides([{ markdown: "title" }, { pageNumber: 1 }])).toBe(false);
  expect(chunksAreSlides([])).toBe(false);
});
