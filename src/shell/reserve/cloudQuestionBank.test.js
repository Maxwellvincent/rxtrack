import { describe, expect, it } from "vitest";
import { bankStatusLabel, cloudBankActive, needsCloudEnqueue, nextUnconfirmedLecture, UNCONFIRMED_PER_DAY } from "./cloudQuestionBank.js";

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

describe("nextUnconfirmedLecture", () => {
  const lec = (id, lectureNumber, extra = {}) => ({ id, blockId: "b", lectureType: "LEC", lectureNumber, confirmation: "unconfirmed", uploadedAt: "x", ...extra });
  const lectures = [
    lec("noNumber", null), lec("dla1", 1, { lectureType: "DLA" }), lec("l2", 2), lec("l1", 1),
    lec("slot", 0, { uploadedAt: undefined }), lec("mine", 0, { confirmation: "confirmed" }), lec("gone", 0, { confirmation: "removed" }), lec("other", 0, { blockId: "x" }),
  ];
  const next = (jobs, extra) => nextUnconfirmedLecture(lectures, { blockId: "b", jobs: new Map(Object.entries(jobs)), now, ...extra })?.id ?? null;
  const done = { status: "ready", ready: 60, target: 60, inputUpdatedAtMs: now - 2 * day };

  it("goes through uploaded unconfirmed lectures in course order", () => {
    expect(next({})).toBe("l1");
    expect(next({ l1: done })).toBe("dla1");
    expect(next({ l1: done, dla1: done })).toBe("l2");
    expect(next({ l1: done, dla1: done, l2: done })).toBe("noNumber");
    expect(next({ l1: done, dla1: done, l2: done, noNumber: done })).toBeNull();
    expect(next({}, { skip: (l) => l.id === "l1" })).toBe("dla1");
  });

  it("waits while any bank is building, and for a day after the spending cap", () => {
    expect(next({ elsewhere: { status: "running" } })).toBeNull();
    expect(next({ elsewhere: { status: "capped", finishedAtMs: now - 1000 } })).toBeNull();
    expect(next({ elsewhere: { status: "capped", finishedAtMs: now - 2 * day } })).toBe("l1");
  });

  it("starts only a few a day", () => {
    const many = Array.from({ length: 10 }, (_, i) => lec(`n${i}`, i + 1));
    const jobs = new Map(many.slice(0, UNCONFIRMED_PER_DAY).map((l) => [l.id, { ...done, inputUpdatedAtMs: now - 1000 }]));
    expect(nextUnconfirmedLecture(many, { blockId: "b", jobs, now })).toBeNull();
    expect(nextUnconfirmedLecture(many, { blockId: "b", jobs, now: now + day }).id).toBe(`n${UNCONFIRMED_PER_DAY}`);
  });
});

it("refreshes a previously full bank once verified stock is consumed, with a cooldown", () => {
  const job = { status: "ready", target: 40, ready: 40, inputUpdatedAtMs: now - day };
  expect(needsCloudEnqueue(job, now, 19)).toBe(true);
  expect(needsCloudEnqueue(job, now, 20)).toBe(false);
  expect(needsCloudEnqueue(job, now + 1, 40, 0)).toBe(true);
  expect(needsCloudEnqueue(job, now + 1, 40, 1)).toBe(true);
  expect(needsCloudEnqueue(job, now + 1, 24, 7)).toBe(true);
  expect(needsCloudEnqueue(job, now + 1, 20, 8)).toBe(false);
  expect(needsCloudEnqueue({ ...job, finishedAtMs: now }, now, 19)).toBe(false);
});

it("does not treat a full single-order bank as complete", () => {
  const job = { status:"short", target:20, ready:20, secondOrder:20, thirdOrder:0, finishedAtMs:now };
  expect(needsCloudEnqueue(job, now)).toBe(false);
  expect(needsCloudEnqueue(job, now + 2 * day)).toBe(true);
  expect(bankStatusLabel(job,20)).toContain("needs third-order");
});
