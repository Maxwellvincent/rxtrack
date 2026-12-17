import { describe, expect, it } from "vitest";
import { bankStatusLabel, cloudBankActive, needsCloudEnqueue } from "./cloudQuestionBank.js";

const now = Date.parse("2026-12-17T12:00:00Z");
const day = 24 * 60 * 60_000;

describe("needsCloudEnqueue", () => {
  it("sends a lecture that has never been sent", () => {
    expect(needsCloudEnqueue(null, now)).toBe(true);
  });
  it("leaves a queued, running or full bank alone", () => {
    expect(needsCloudEnqueue({ status: "queued" }, now)).toBe(false);
    expect(needsCloudEnqueue({ status: "running" }, now)).toBe(false);
    expect(needsCloudEnqueue({ status: "ready", ready: 60, target: 60, inputUpdatedAtMs: now - 30 * day }, now)).toBe(false);
  });
  it("resends a short bank only when its snapshot is over three days old", () => {
    expect(needsCloudEnqueue({ status: "short", ready: 10, target: 60, inputUpdatedAtMs: now - day }, now)).toBe(false);
    expect(needsCloudEnqueue({ status: "short", ready: 10, target: 60, inputUpdatedAtMs: now - 4 * day }, now)).toBe(true);
  });
});

describe("bankStatusLabel", () => {
  it("shows ready of target and what the cloud is doing", () => {
    expect(bankStatusLabel(null, 5)).toBeNull();
    expect(bankStatusLabel({ status: "running", target: 60 }, 12)).toBe("Bank: 12/60 ready · building in the cloud");
    expect(bankStatusLabel({ status: "ready", target: 60 }, 61)).toBe("Bank: 60/60 ready");
    expect(bankStatusLabel({ status: "capped", target: 60 }, 30)).toMatch(/spending cap/);
    expect(bankStatusLabel({ status: "short", target: 60 }, 30)).toBe("Bank: 30/60 ready · topping up overnight");
  });
  it("counts answered questions as used, so ready can fall below target after studying", () => {
    expect(bankStatusLabel({ status: "ready", target: 60 }, 45)).toBe("Bank: 45/60 ready");
  });
});

describe("cloudBankActive", () => {
  it("is true only while queued or running", () => {
    expect(["queued", "running", "ready", "short", undefined].map((status) => cloudBankActive({ status }))).toEqual([true, true, false, false, false]);
  });
});
