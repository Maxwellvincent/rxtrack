// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RecallDueStrip } from "./RecallDueBanner.jsx";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("shows due checks as buttons, else the next check within the hour, else nothing", () => {
  const host = document.createElement("div"), root = createRoot(host);
  const onOpen = vi.fn();
  const due = [{ lectureId: "L1", unitId: "u1", unitTitle: "Narcolepsy", lectureTitle: "NB 62", dueAt: 100 }];
  act(() => root.render(<RecallDueStrip due={due} upcoming={[]} now={200} onOpen={onOpen} />));
  expect(host.querySelector('[role="alert"]').textContent).toContain("⏰ Recall due");
  act(() => host.querySelector("button").click());
  expect(onOpen).toHaveBeenCalledWith(due[0]);
  act(() => root.render(<RecallDueStrip due={[]} upcoming={[{ ...due[0], dueAt: 200 + 4 * 60000 }]} now={200} onOpen={onOpen} />));
  expect(host.textContent).toContain("⏱ Next recall: Narcolepsy (NB 62) in 4:00");
  act(() => root.render(<RecallDueStrip due={[]} upcoming={[{ ...due[0], dueAt: 200 + 2 * 3600000 }]} now={200} onOpen={onOpen} />));
  expect(host.textContent).toBe("");
  act(() => root.unmount());
});
