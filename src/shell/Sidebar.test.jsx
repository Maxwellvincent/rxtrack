import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { installDomStorage } from "../stores/testEnv.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const cloud = vi.hoisted(() => ({ terms: [] }));
vi.mock("../stores/terms.js", async () => {
  const { notifyStoreChanged, subscribeToStore } = await import("../stores/base.js");
  return {
    key: "rxt-terms", read: () => cloud.terms, isHydrated: () => true, readError: () => null,
    subscribe: (cb) => subscribeToStore("rxt-terms", cb),
    writeAwait: async (_u, v) => { cloud.terms = v; notifyStoreChanged("rxt-terms"); },
  };
});
vi.mock("./hooks/useObjectives.js", () => ({ useObjectives: () => ({ data: {} }) }));
const { Sidebar } = await import("./Sidebar.jsx");

beforeEach(() => {
  installDomStorage();
  localStorage.setItem("rxt-sidebar-collapsed", "0");
  cloud.terms = [
    { id: "t2", name: "Term 2", blocks: [{ id: "er", name: "Endo" }, { id: "dm", name: "Diabetes" }] },
    { id: "c", name: "Comprehensive", blocks: [{ id: "cb", name: "CBSE" }] },
    { id: "t3", name: "Term 3", blocks: [{ id: "b3", name: "BPM 3" }] },
  ];
});

async function open() {
  const host = document.createElement("div");
  await act(async () => { createRoot(host).render(<Sidebar userId="u1" activeBlockId="b3" onSelectBlock={vi.fn()} />); });
  const button = (text) => [...host.querySelectorAll("button")].find((b) => b.textContent.includes(text));
  const order = (...names) => names.sort((a, b) => host.textContent.indexOf(a) - host.textContent.indexOf(b));
  const fire = (el, type, init = {}) => act(async () => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { setData() {} } }, init);
    el.dispatchEvent(event);
  });
  return { host, button, order, fire };
}

it("puts Term 3 under Term 2, and a dragged term or block where it is dropped", async () => {
  const { button, order, fire } = await open();
  expect(order("Comprehensive", "Term 3", "Term 2")).toEqual(["Term 2", "Term 3", "Comprehensive"]);

  await fire(button("Comprehensive"), "dragstart");
  await fire(button("Term 2"), "dragover");
  await fire(button("Term 2"), "drop");
  expect(order("Comprehensive", "Term 3", "Term 2")).toEqual(["Comprehensive", "Term 2", "Term 3"]);

  await fire(button("Diabetes"), "dragstart");
  await fire(button("Endo"), "drop");
  expect(order("Endo", "Diabetes")).toEqual(["Diabetes", "Endo"]);
});

it("moves a row with Alt+arrow", async () => {
  const { button, order } = await open();
  await act(async () => { button("Endo").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })); });
  expect(order("Endo", "Diabetes")).toEqual(["Diabetes", "Endo"]);
});

it("keeps block actions hidden until Manage is opened, and folds away after one", async () => {
  const { host, button } = await open();
  expect(button("Delete this block")).toBeUndefined();
  await act(async () => button("Manage").click());
  for (const name of ["New term or block", "Set up sub-blocks", "Rename this block", "Delete this block"]) expect(button(name)).toBeTruthy();
  await act(async () => button("Rename this block").click());
  expect(host.querySelector('[role="dialog"]')).toBeTruthy();
  expect(button("Delete this block")).toBeUndefined();
});
