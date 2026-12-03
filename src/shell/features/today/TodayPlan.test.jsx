// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TodayPlan } from "./TodayPlan.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const fp = (complete) => ({ complete, covered: 0, total: 3 });
const row = (id, number, extra = {}) => ({ id, number, type: "LEC", title: `NB ${number} Topic ${id}`, firstPass: fp(false), ...extra });

it("runs the day in order: Start opens the first pass, then Continue opens the review quiz", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const onStudy = vi.fn(), onReview = vi.fn(), onSkim = vi.fn();
  const review = row("r", 63, { firstPass: fp(true), strength: { accuracy: 0.56 } });
  const queue = [{ row: row("a", 67), kind: "first" }, { row: review, kind: "review" }];
  const render = (done) => act(() => root.render(<TodayPlan queue={queue} cap={6} unscheduled={[row("s", 70)]} doneIds={new Set(done)} onStudy={onStudy} onReview={onReview} onSkim={onSkim} />));
  render([]);
  expect(host.textContent).toContain("0 of 2 done today");
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("▸ Start today")).click());
  expect(onStudy).toHaveBeenCalledWith("a");
  // Studying it today without answering every part leaves the first pass open.
  render(["a"]);
  expect(host.textContent).toContain("0 of 2 done today");
  queue[0] = { row: { ...queue[0].row, firstPass: fp(true) }, kind: "first" };
  render(["a"]);
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("▸ Continue")).click());
  expect(onReview).toHaveBeenCalledWith(review);
  expect(host.textContent).toContain("56%");
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Skim LEC 70").click());
  expect(onSkim).toHaveBeenCalled();
  act(() => root.unmount());
});

it("shows a review as a pass: number, objectives left today, done only when all are right, and passes that won't fit", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const passes = (today) => ({ done: 1, target: 4, weak: true, today });
  const review = (today) => row("r", 74, { firstPass: fp(true), passes: passes(today) });
  const render = (today) => act(() => root.render(<TodayPlan queue={[{ row: review(today), kind: "review" }]} cap={6} passShort={[row("x", 75)]} doneIds={new Set(["r"])} onStudy={() => {}} onReview={() => {}} onSkim={() => {}} />));
  render({ started: true, complete: false, remaining: ["o1", "o2"] });
  expect(host.textContent).toContain("pass 2/4 ⚠ weak · 2 objectives left today");
  expect(host.textContent).toContain("Quiz 2");
  expect(host.textContent).toContain("0 of 1 done today");
  expect(host.textContent).toContain("⚠ No room before the exam for a second pass of: LEC 75");
  render({ started: true, complete: true, remaining: [] });
  expect(host.textContent).toContain("1 of 1 done today");
  act(() => root.unmount());
});

it("shows the BSCE daily set with progress and opens it", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const onBsce = vi.fn();
  act(() => root.render(<TodayPlan queue={[]} cap={6} onStudy={() => {}} onReview={() => {}} onSkim={() => {}}
    bsce={{ count: 20, done: 5, phase: "alongside", nextOther: "2026-12-07" }} onBsce={onBsce} />));
  expect(host.textContent).toContain("BSCE set");
  expect(host.textContent).toContain("5/20 today · misses first · bigger sets after 2026-12-07");
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Continue");
  act(() => button.click());
  expect(onBsce).toHaveBeenCalled();
  act(() => root.render(<TodayPlan queue={[]} cap={6} onStudy={() => {}} onReview={() => {}} onSkim={() => {}}
    bsce={{ count: 20, done: 20, phase: "alongside", nextOther: "2026-12-07" }} onBsce={onBsce} />));
  expect(host.textContent).toContain("✓");
  act(() => root.unmount());
});
