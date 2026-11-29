// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { PartsLine, PartsProgressLine } from "./PartsLine.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const DAY = 86_400_000, now = 30 * DAY;
const parts = [
  { id: "a", label: "Duration", earned: true, attempts: 2, earnedAt: now - DAY },
  { id: "b", label: "Catatonia", struggling: true, attempts: 1 },
  { id: "c", label: "Mood", covered: true, attempts: 1 },
  { id: "d", label: "Delusional", attempts: 0 },
];

it("shows each part with a symbol and words, and the weekly earned trend", () => {
  const host = document.createElement("div"), root = createRoot(host);
  act(() => root.render(<><PartsLine parts={parts} /><PartsProgressLine objectives={[{ id: "o", _parts: parts }, { id: "single", _parts: [parts[0]] }]} now={now} /></>));
  expect(host.textContent).toContain("Parts 1/4 earned ✓ — ✓ Duration · ✕ Catatonia · ◐ Mood · ○ Delusional");
  expect(host.querySelector("p").getAttribute("aria-label")).toContain("Catatonia missed last time");
  expect(host.textContent).toContain("▲ 1 part earned this week (0 last week) · 1/4 parts earned ✓");
  expect(host.querySelector('[role="status"]').getAttribute("aria-label")).toContain("up from 0 last week");
  act(() => root.unmount());
});
