import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { installDomStorage } from "../stores/testEnv.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const saved = vi.hoisted(() => ({ lectures: [], stores: {}, ok: true }));
vi.mock("../firebaseData.js", () => ({ saveLectureToCloud: async (_u, l) => { saved.lectures.push(l); return { saved: saved.ok }; } }));
const cloud = (name, empty) => ({ read: () => empty, isHydrated: () => true, readError: () => null, write: async (_u, v) => { saved.stores[name] = v; } });
vi.mock("../stores/terms.js", () => cloud("terms", []));
vi.mock("../stores/examDates.js", () => cloud("examDates", {}));
// No open page reads assessments, so nothing has started loading them yet.
vi.mock("../stores/assessments.js", () => {
  let started = false;
  return { ...cloud("assessments", {}), read: () => { started = true; return {}; }, isHydrated: () => started };
});

const lecturesStore = await import("../stores/lectures.js");
const { ScheduleImportModal } = await import("./ScheduleImportModal.jsx");
const ICS = `BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART:20270111T080000
SUMMARY:BPM3 Lecture 01
END:VEVENT
END:VCALENDAR`;

beforeEach(() => { installDomStorage(); Object.assign(saved, { lectures: [], stores: {}, ok: true }); });

async function importCalendar() {
  const host = document.createElement("div");
  await act(async () => { createRoot(host).render(<ScheduleImportModal userId="u1" onClose={() => {}} />); });
  const input = host.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { value: [{ name: "t3.ics", text: async () => ICS }] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
  expect(host.textContent).toContain("under Term 3");
  await act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Confirm")).click(); });
  return host;
}

it("saves a calendar's lecture slots to the cloud as well as the local cache", async () => {
  const host = await importCalendar();
  expect(host.textContent).toContain("✓ Imported");
  expect(saved.lectures).toMatchObject([{ lectureNumber: 1, lectureDate: "2027-01-11" }]);
  expect(lecturesStore.read("u1")).toHaveLength(1);
  expect(saved.stores.terms[0]).toMatchObject({ name: "Term 3", blocks: [{ name: "BPM 3" }] });
});

it("writes nothing else when the lecture slots cannot be saved", async () => {
  saved.ok = false;
  const host = await importCalendar();
  expect(host.textContent).toContain("could not be saved");
  expect(saved.stores).toEqual({});
  expect(lecturesStore.read("u1")).toHaveLength(0);
});
