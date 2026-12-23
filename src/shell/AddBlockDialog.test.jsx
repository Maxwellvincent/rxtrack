// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AddBlockDialog } from "./AddBlockDialog.jsx";
import { addBlockToTerms } from "./logic/addBlock.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
afterEach(() => { if (root) act(() => root.unmount()); document.body.innerHTML = ""; });

const T2 = { id: "t2", name: "Term 2", blocks: [{ id: "b", name: "BPM 2" }] };

async function open(terms, onAdded = vi.fn()) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<AddBlockDialog userId="u" onAdded={onAdded} deps={{ terms, wait: { timeoutMs: 0, pollMs: 0 } }} />));
  const type = (label, value) => act(async () => {
    const input = host.querySelector(`[aria-label="${label}"]`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await type("Term name", "Term 3");
  await type("Block name", "BPM 3");
  await act(async () => host.querySelector("form").requestSubmit());
  return { host, onAdded };
}

it("creates a term with its first block and leaves the others alone", async () => {
  const terms = { read: () => [T2], isHydrated: () => true, writeAwait: vi.fn(async () => {}) };
  const { onAdded } = await open(terms);
  const saved = terms.writeAwait.mock.calls[0][1];
  expect(saved[0]).toEqual(T2);
  expect(saved[1]).toMatchObject({ name: "Term 3", blocks: [{ name: "BPM 3", status: "upcoming" }] });
  expect(onAdded).toHaveBeenCalledWith(saved[1].blocks[0].id);
});

it("does not save over a term list that has not loaded", async () => {
  const terms = { read: () => [], isHydrated: () => false, writeAwait: vi.fn() };
  const { host } = await open(terms);
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(terms.writeAwait).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]').textContent).toContain("could not be loaded");
});

it("adds to an existing term by id or by name, and refuses a duplicate block", () => {
  expect(addBlockToTerms([T2], { termId: "t2", blockName: "Neuro" }).terms[0].blocks.map((b) => b.name)).toEqual(["BPM 2", "Neuro"]);
  expect(addBlockToTerms([T2], { termName: " term 2 ", blockName: "Neuro" }).terms).toHaveLength(1);
  expect(() => addBlockToTerms([T2], { termId: "t2", blockName: "bpm 2" })).toThrow("already has");
});
