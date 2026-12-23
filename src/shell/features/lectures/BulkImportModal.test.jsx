import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { beforeEach, expect, it } from "vitest";
import { installDomStorage } from "../../../stores/testEnv.js";
import { BulkImportModal } from "./BulkImportModal.jsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => installDomStorage());

it("spots an earlier term's decks and lets the learner say otherwise", async () => {
  const host = document.createElement("div");
  await act(async () => { createRoot(host).render(<BulkImportModal blockId="b" termId="t" userId="u1" />); });
  expect(host.textContent).not.toContain("Where are these from?");

  const input = host.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { value: [new File(["x"], "2026-06-09_Lecture 03_Micro I Bacteriology_students.pdf")] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });

  const [official, prior] = host.querySelectorAll('input[name="lecture-source"]');
  expect(prior.checked).toBe(true);
  expect(host.querySelector('[aria-label="Name for this source"]').value).toBe("Jun 2026 term");
  expect(host.textContent).toContain("Micro I Bacteriology");

  await act(async () => { official.click(); });
  expect(official.checked).toBe(true);
  expect(host.querySelector('[aria-label="Name for this source"]')).toBeNull();
});

it("asks which term when a file only carries this year's tag", async () => {
  const host = document.createElement("div");
  await act(async () => { createRoot(host).render(<BulkImportModal blockId="b" termId="t" userId="u1" />); });
  const input = host.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { value: [new File(["x"], `DLA - Communication and Empathy (${new Date().getFullYear()}).pdf`)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  const importButton = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Import"));
  expect(importButton.disabled).toBe(true);
  await act(async () => { host.querySelectorAll('input[name="lecture-source"]')[1].click(); });
  expect(importButton.disabled).toBe(false);
});
