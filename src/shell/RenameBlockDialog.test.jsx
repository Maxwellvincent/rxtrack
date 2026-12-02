// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RenameBlockDialog } from "./RenameBlockDialog.jsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
afterEach(() => { if (root) act(() => root.unmount()); document.body.innerHTML = ""; });

it("saves the new name to the term list and keeps the block id", async () => {
  let saved = null;
  const terms = { read: () => [{ id: "t", name: "Comprehensive", blocks: [{ id: "cbse-prep", name: "CBSE Prep" }] }], writeAwait: vi.fn(async (_u, value) => { saved = value; }) };
  const onRenamed = vi.fn();
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<RenameBlockDialog userId="u" blockId="cbse-prep" currentName="CBSE Prep" onRenamed={onRenamed} deps={{ terms }} />));
  const input = host.querySelector('input[aria-label="Block name"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(input, "BSCE Prep"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => host.querySelector("form").requestSubmit());
  expect(saved[0].blocks[0]).toEqual({ id: "cbse-prep", name: "BSCE Prep" });
  expect(onRenamed).toHaveBeenCalledWith("BSCE Prep");
});
