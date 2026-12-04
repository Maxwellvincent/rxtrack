// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CompanionExport } from "./CompanionExport.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const memory = new Map();
vi.stubGlobal("localStorage", { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: k => memory.delete(k), clear: () => memory.clear(), key: () => null, get length() { return memory.size; } });
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const click = (host, label) => act(async () => { [...host.querySelectorAll("button")].find(b => b.textContent.includes(label)).click(); });

it("asks before the first vault write, then writes the note and leaves existing task files alone", async () => {
  const units = [{ id: "u1", title: "Narcolepsy", start: 1, end: 4, objectiveIds: ["o1"] }];
  const progress = { u1: { reconstruction: { score: 0.5, result: { missing: [{ point: "orexin", slide: 2 }, { point: "cataplexy", slide: 3 }], incorrect: [], incomplete: [] } } } };
  const calls = [];
  const fetchImpl = vi.fn(async (url, init) => { calls.push([init.method, decodeURIComponent(url)]); return { ok: init.method === "GET" ? decodeURIComponent(url).includes("orexin") : true, status: 200 }; });
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<CompanionExport lecture={{ id: "L1" }} title="NB 62 Sleep-Wake" termName="Term 2" blockName="NB 3" units={units} progress={progress}
    objectives={[{ id: "o1", objective: "Narcolepsy" }]} planRows={[]} evidence={{}} misconceptions={[]} intervals={[5, 15]} fetchImpl={fetchImpl} />));
  expect(host.textContent).toContain("Knowledge Bank/(C) Objective Maps/Term 2/NB 3/(C) NB 3 Lec 62 — Companion.md");
  expect(host.textContent).toContain("2 tasks in System/TaskNotes/Tasks/");
  const key = host.querySelector('input[aria-label="Obsidian REST API key"]');
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(key, "k123"); key.dispatchEvent(new Event("input", { bubbles: true })); });
  await click(host, "Write 3 files to the vault");
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alertdialog"]').textContent).toContain("First write into your vault");
  await click(host, "Yes, write them"); await flush();
  expect(calls.filter(c => c[0] === "PUT").map(c => c[1].split("/vault/")[1])).toEqual([
    "Knowledge Bank/(C) Objective Maps/Term 2/NB 3/(C) NB 3 Lec 62 — Companion.md", expect.stringContaining("cataplexy")]);
  expect(host.textContent).toContain("✓ Wrote 2 files to the vault · kept 1 existing task as they are");
  expect(JSON.parse(memory.get("rxt-obsidian-write-approved-v1"))).toBe(true);
  await click(host, "Write 3 files to the vault"); await flush();
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  act(() => root.unmount());
});
