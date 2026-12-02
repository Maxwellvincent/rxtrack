// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WeekCalendar } from "./WeekCalendar.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const local = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };

it("lists the week's lectures by day, opens one, and pages to last week", () => {
  const host = document.createElement("div"), root = createRoot(host), onStudy = vi.fn();
  const lecScores = [
    { lec: { id: "a", lectureTitle: "Brainstem", lectureNumber: 59 }, availableDate: local("2026-11-23") },
    { lec: { id: "c", lectureTitle: "Thalamus", lectureNumber: 61 }, availableDate: local("2026-11-18") },
  ];
  act(() => root.render(<WeekCalendar lecScores={lecScores} blockId="b" examDate="2026-12-01" objectivesFor={() => []} onStudy={onStudy} now={local("2026-11-25").getTime()} />));
  expect(host.textContent).toContain("Brainstem");
  expect(host.textContent).not.toContain("Thalamus");
  expect(host.querySelector('[aria-current="date"]').textContent).toContain("Today");
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Brainstem")).click());
  expect(onStudy).toHaveBeenCalledWith("a");
  act(() => host.querySelector('[aria-label="Previous week"]').click());
  expect(host.textContent).toContain("Thalamus");
  expect(host.textContent).toContain("This week");
  act(() => root.unmount());
});

it("shows today's frozen plan with done items checked and a done/planned count", () => {
  const host = document.createElement("div"), root = createRoot(host), onStudy = vi.fn(), onReview = vi.fn();
  const row = (id, title, number, extra = {}) => ({ id, title, type: "LEC", number, firstPass: { complete: false, covered: 1, total: 4 }, ...extra });
  const todayQueue = [
    { row: row("a", "Sleep", 61), kind: "first" },
    { row: row("b", "Consciousness", 63, { firstPass: { complete: true, covered: 4, total: 4 } }), kind: "first" },
    { row: row("c", "Obsessive", 57), kind: "review" },
  ];
  const render = (doneIds) => act(() => root.render(<WeekCalendar lecScores={[]} blockId="b" examDate="2026-12-01" objectivesFor={() => []} onStudy={onStudy} onReview={onReview} now={local("2026-11-25").getTime() + 9 * 3600000} todayQueue={todayQueue} doneIds={doneIds} />));
  render(new Set());
  const today = () => host.querySelector('[aria-current="date"]');
  expect(today().textContent).toContain("1/3 done");
  expect(today().textContent).toContain("First pass complete · done today");
  act(() => [...today().querySelectorAll("button")].find((b) => b.textContent.includes("Continue")).click());
  expect(onStudy).toHaveBeenCalledWith("a");
  render(new Set(["a", "c"]));
  // "a" was studied today but its first pass is still open: not done, not struck through.
  expect(today().textContent).toContain("2/3 done");
  todayQueue[0] = { row: { ...todayQueue[0].row, firstPass: { complete: true, covered: 4, total: 4 } }, kind: "first" };
  render(new Set(["a", "c"]));
  expect(today().textContent).toContain("✓ 3/3 done");
  expect(today().textContent).toContain("Today's plan is done");
  act(() => root.unmount());
});

it("shows a past weekend day with the lectures studied on it", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const lecScores = [{ lec: { id: "a", lectureTitle: "Brainstem", lectureNumber: 59 }, availableDate: local("2026-11-23") }];
  // Saturday Nov 28 study session; viewed on Sunday Nov 29.
  const evidence = { evidenceJournal: [
    { at: local("2026-11-28").getTime() + 11 * 3600000, lectureId: "a", correct: true },
    { at: local("2026-11-28").getTime() + 12 * 3600000, lectureId: "a", correct: false },
  ] };
  act(() => root.render(<WeekCalendar lecScores={lecScores} blockId="b" examDate="2026-12-07" objectivesFor={() => []} evidence={evidence} now={local("2026-11-29").getTime() + 10 * 3600000} />));
  const sat = [...host.querySelectorAll("li")].find((li) => li.textContent.startsWith("Sat"));
  expect(sat).toBeTruthy();
  expect(sat.textContent).toContain("Studied");
  expect(sat.textContent).toContain("2 Qs · 50%");
  expect(sat.textContent).toContain("studied: 2 questions answered, 1 correct");
  act(() => root.unmount());
});

it("a lecture studied today outside the plan takes a not-started slot and counts toward today", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const lecScores = [
    { lec: { id: "a", lectureTitle: "Sleep", lectureNumber: 61 }, availableDate: local("2026-11-25") },
    { lec: { id: "z", lectureTitle: "Last lecture", lectureNumber: 70 }, availableDate: local("2026-12-04") },
  ];
  const row = (id, title, number) => ({ id, title, type: "LEC", number, firstPass: { complete: false, covered: 0, total: 4 } });
  const todayQueue = [{ row: row("a", "Sleep", 61), kind: "first" }, { row: row("b", "Wake", 62), kind: "first" }];
  const at = local("2026-11-29").getTime() + 10 * 3600000;
  const evidence = { evidenceJournal: [{ at, lectureId: "z", correct: true }, { at: at + 60000, lectureId: "z", correct: true }] };
  act(() => root.render(<WeekCalendar lecScores={lecScores} blockId="b" examDate="2026-12-07" objectivesFor={() => []} evidence={evidence} todayQueue={todayQueue} doneIds={new Set(["z"])} now={at + 3600000} />));
  const today = host.querySelector('[aria-current="date"]');
  expect(today.textContent).toContain("1/2 done");
  expect(today.textContent).not.toContain("extra");
  expect(today.textContent).toContain("Studied today");
  expect(today.textContent).toContain("Last lecture");
  expect(today.textContent).toContain("↪ Carried over to the next plan: LEC 62");
  act(() => root.unmount());
});
