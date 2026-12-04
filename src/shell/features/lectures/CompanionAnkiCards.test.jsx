// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CompanionAnkiCards } from "./CompanionAnkiCards.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const click = (host, label) => act(async () => { [...host.querySelectorAll("button")].find(b => b.textContent.includes(label)).click(); });

const units = [{ id: "u1", title: "Narcolepsy", start: 1, end: 2, objectiveIds: ["o1"] }];
const objectives = [{ id: "o1", code: "X.0175", objective: "Describe narcolepsy" }];
const progress = { u1: { reconstruction: { result: { missing: [{ point: "orexin loss", slide: 2 }], incorrect: [], incomplete: [] } } } };
const pages = [{ n: 1, text: "Narcolepsy" }, { n: 2, text: "Loss of hypocretin (orexin) neurons" }];

it("previews cards, unchecks ones already in Anki, and adds only after approval", async () => {
  const ai = vi.fn(async () => ({ cards: [{ targetId: "u1:m0", text: "Narcolepsy type 1 = loss of {{c1::orexin}} neurons", extra: "Orexin keeps you awake." }, { targetId: "u1:m0", text: "Narcolepsy: hypocretin is made in the {{c1::lateral hypothalamus}}", extra: "" }] }));
  const ankiClient = { ping: vi.fn(async () => 6), getDeckNames: vi.fn(async () => ["AnKing::Proper Learning::Term 2::NB 3::Week-16::NB Lecture-62: Sleep-Wake Disorders"]), notesInfo: vi.fn(async () => [{ fields: { Text: { value: "Narcolepsy: hypocretin is made in the lateral hypothalamus" } } }]),
    invoke: vi.fn(async (action) => action === "findNotes" ? [1] : action === "addNotes" ? [111] : null) };
  const onAdded = vi.fn();
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<CompanionAnkiCards userId={null} lectureTitle="NB 62 Sleep-Wake" units={units} progress={progress} objectives={objectives} evidence={{}} misconceptions={[]} pages={pages} ai={ai} ankiClient={ankiClient} onAdded={onAdded} />));
  expect(host.textContent).toContain("Weak spots: 1 missed fact");
  expect(ankiClient.invoke).not.toHaveBeenCalled();
  await click(host, "Write cards for 1 weak spot"); await flush();
  expect(host.textContent).toContain("✓ Anki connected · deck AnKing::Proper Learning::Term 2::NB 3::Week-16::NB Lecture-62: Sleep-Wake Disorders::Companion");
  expect(host.textContent).toContain("⧉ already in your Anki");
  const boxes = host.querySelectorAll('input[type="checkbox"]');
  expect([...boxes].map(b => b.checked)).toEqual([true, false]);
  expect(ankiClient.invoke.mock.calls.map(c => c[0])).toEqual(["findNotes"]);
  await click(host, "Add 1 card to Anki"); await flush();
  const add = ankiClient.invoke.mock.calls.find(c => c[0] === "addNotes")[1].notes;
  expect(add).toHaveLength(1);
  expect(add[0].tags).toEqual(expect.arrayContaining(["PL_Companion", "PL_Obj::0175", "PL_Unit::Narcolepsy", "PL_Err::T", "PL_Priority::medium"]));
  expect(onAdded).toHaveBeenCalledWith(["Narcolepsy type 1 = loss of {{c1::orexin}} neurons"]);
  expect(host.textContent).toContain("✓ Added 1 card");
  act(() => root.unmount());
});

it("offers only the download when Anki can't be reached", async () => {
  const ai = vi.fn(async () => ({ cards: [{ targetId: "u1:m0", text: "Loss of {{c1::orexin}} neurons", extra: "" }] }));
  const ankiClient = { ping: vi.fn(async () => { throw new Error("no"); }), invoke: vi.fn() };
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<CompanionAnkiCards userId={null} lectureTitle="NB 62" units={units} progress={progress} objectives={objectives} evidence={{}} misconceptions={[]} pages={pages} ai={ai} ankiClient={ankiClient} />));
  await click(host, "Write cards"); await flush();
  expect(host.textContent).toContain("⚠ Anki not reachable");
  expect([...host.querySelectorAll("button")].some(b => b.textContent.includes("Add"))).toBe(false);
  expect(host.textContent).toContain("Download 1 for Anki import");
  act(() => root.unmount());
});
