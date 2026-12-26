import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { installDomStorage } from "../stores/testEnv.js";
import { TabBar } from "./TabBar.jsx";
import { Header } from "./Header.jsx";
import { useTheme } from "./useTheme.js";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => installDomStorage());
function mount(ui) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); act(() => root.render(ui));
  return { host, close() { act(() => root.unmount()); host.remove(); } };
}
it("keeps all six workspace destinations with a labeled active state", () => {
  const onChange = vi.fn(); const view = mount(<TabBar active="lectures" onChange={onChange} />);
  expect(view.host.querySelector('[aria-current="page"]').textContent).toBe("Lectures");
  const buttons = [...view.host.querySelectorAll("button")];
  expect(buttons).toHaveLength(6);
  buttons.forEach((b) => act(() => b.click()));
  expect(onChange.mock.calls.flat()).toEqual(["today", "lectures", "objectives", "exam", "progress", "more"]);
  view.close();
});
it("keeps integrations available and closes the tools menu with Escape", () => {
  const onAnki = vi.fn(); const view = mount(<Header onAnki={onAnki} />);
  const trigger = view.host.querySelector('[aria-label="More actions"]');
  act(() => trigger.click()); expect(trigger.getAttribute("aria-expanded")).toBe("true");
  act(() => [...view.host.querySelectorAll("button")].find(b => b.textContent === "Anki sync").click());
  expect(onAnki).toHaveBeenCalledOnce();
  act(() => trigger.click());
  act(() => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })));
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  view.close();
});
it("shows the active lecture in the workspace breadcrumb", () => {
  const view = mount(<Header termName="Term 2" blockName="Diabetes & Metabolism" lectureLabel="LEC 33 · Water-Soluble Vitamins" />);
  expect(view.host.textContent).toContain("Term 2");
  expect(view.host.textContent).toContain("Diabetes & Metabolism");
  expect(view.host.textContent).toContain("LEC 33 · Water-Soluble Vitamins");
  view.close();
});
function ThemeProbe() { const { theme, toggle } = useTheme(); return <button onClick={toggle}>{theme}</button>; }
it("starts light without discarding a saved dark preference", () => {
  let view = mount(<ThemeProbe />); expect(view.host.textContent).toBe("light");
  act(() => view.host.querySelector("button").click()); expect(view.host.textContent).toBe("dark");
  view.close(); view = mount(<ThemeProbe />); expect(view.host.textContent).toBe("dark"); view.close();
});

import { FocusToggle } from "./FocusToggle.jsx";
import { performanceWeek } from "./features/today/PerformanceRail.jsx";
it("toggles a session-only focus state",()=>{
  const view=mount(<FocusToggle />);
  const b=view.host.querySelector("button");
  for (const state of ["true","false"]) {
    act(()=>b.click());
    expect(b.getAttribute("aria-pressed")).toBe(state);
  }
  view.close();
});
it("keeps missing days empty and counts duplicate events once",()=>{
  const ts=new Date(2026,10,7,12).getTime();
  const answer={ts,concept:"test",correct:true,eventId:"a"};
  const week=performanceWeek({studyAnswers:[answer,answer,{...answer,assisted:true,eventId:"coach"},{...answer,eventId:"b",correct:false}]},"demo","2026-11-07");
  expect(week).toHaveLength(7);
  expect(week[5].score).toBeNull();
  expect(week[6]).toMatchObject({total:2,score:50});
});
