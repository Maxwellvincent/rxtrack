// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SourceGapLectureList, SourceGapNotice } from "./SourceGapNotice.jsx";
import { WeekCalendar } from "../today/WeekCalendar.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const render = (element) => { const host = document.createElement("div"), root = createRoot(host); act(() => root.render(element)); return { host, root }; };

it("warns on the lecture page and re-extracts with OCR", () => {
  const onReExtract = vi.fn();
  const { host, root } = render(<SourceGapNotice objectives={[{ id: "o", objective: "Use caloric testing" }]} total={21} onReExtract={onReExtract} />);
  expect(host.textContent).toContain("⚠ 1 of 21 objectives can't be quizzed from this lecture's text");
  expect(host.textContent).toContain("Use caloric testing");
  act(() => host.querySelector("button").click());
  expect(onReExtract).toHaveBeenCalled();
  act(() => root.unmount());
});

it("lists blocked lectures on the Coverage tab, or confirms none", () => {
  const onStudyLecture = vi.fn();
  const { host, root } = render(<SourceGapLectureList rows={[{ lecture: { id: "d", lectureType: "DLA", lectureNumber: 19, lectureTitle: "Unconscious patient" }, blocked: [{ id: "o" }], total: 21 }]} onStudyLecture={onStudyLecture} />);
  expect(host.textContent).toContain("⚠ DLA 19");
  expect(host.textContent).toContain("1 of 21 objectives blocked");
  act(() => host.querySelector("button").click());
  expect(onStudyLecture).toHaveBeenCalledWith("d");
  act(() => root.unmount());
  const empty = render(<SourceGapLectureList rows={[]} />);
  expect(empty.host.textContent).toContain("✓ Every lecture");
  act(() => empty.root.unmount());
});

it("marks a blocked first pass with ⚠ in the week calendar", () => {
  const local = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const lecScores = [{ lec: { id: "d", lectureTitle: "Unconscious patient", lectureNumber: 19, lectureType: "DLA" }, availableDate: local("2026-11-25") }];
  const objectives = [{ id: "o1", linkedLecId: "d" }, { id: "o2", linkedLecId: "d" }];
  const sourceGaps = { objectives: { o2: { lectureId: "d", misses: 2, lastMissAt: 1 } } };
  const { host, root } = render(<WeekCalendar lecScores={lecScores} blockId="b" examDate="2026-12-07" objectivesFor={() => objectives} evidence={{}} sourceGaps={sourceGaps} onStudy={() => {}} now={local("2026-11-25").getTime() + 10 * 3600000} />);
  expect(host.textContent).toContain("first pass blocked: 1 objective can't be quizzed from the lecture text");
  expect(host.textContent).toContain("blocked");
  act(() => root.unmount());
});
