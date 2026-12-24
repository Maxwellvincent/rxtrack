import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { gradeExplanationHandler } = require("./explainGrade.js");
const { explain, encodeDocId } = require("./lib/questionEngine.cjs");

const kv = (key) => `users/u1/kv/${encodeDocId(key)}`;
const RECORD = kv("rxt-explain-v1:lec.1"), PACKS = kv("rxt-explain-packs-v1:lec.1"), INDEX = kv("rxt-recall-schedule-v1");
const pack = { name: "AIP", literal: { q: "q", a: "a" }, mechanism: { q: "q", a: "a" }, connection: "c", ideas: [{ id: "i1", text: "one", big: true, ask: "?" }, { id: "i2", text: "two", big: true, ask: "?" }] };
const T0 = Date.parse("2026-12-24T15:00:00Z");

function setup({ spend = 0, marks = "got", reply } = {}) {
  const state = explain.addAttempt(explain.emptyExplain(), "c1", { id: "a1", answers: { literal: "one", mechanism: "two" }, at: T0 });
  const docs = new Map([[RECORD, { data: state }], [PACKS, { data: { packs: { c1: pack } } }],
    [INDEX, { data: { entries: { "L2:u1": { dueAt: 5 }, "lec.1:explain:c1": { unitTitle: "AIP", lectureTitle: "Porphyrias" } } } }], ["questionBankSpend/2026-12-24", { usd: spend }]]);
  const ref = (path) => ({ path, get: async () => ({ data: () => docs.get(path) }), set: async (value) => { docs.set(path, { ...docs.get(path), usd: (docs.get(path)?.usd || 0) + value.usd }); } });
  const db = { doc: ref, runTransaction: (fn) => fn({ get: (r) => r.get(), set: (r, value) => docs.set(r.path, value) }) };
  const text = reply ?? JSON.stringify({ ideas: ["i1", "i2", "connection"].map((id) => ({ id, mark: marks })) });
  const complete = vi.fn(async () => ({ text, inputTokens: 1000, outputTokens: 100 }));
  let time = T0;
  const deps = { db, assertAllowed: () => {}, providers: [{ name: "p", provider: "p", model: "deepseek-v4-pro", complete }], dailyCapUsd: 10, now: () => time, logger: { warn: vi.fn() }, serverTimestamp: () => "TS", increment: (n) => n };
  const call = () => gradeExplanationHandler({ auth: { uid: "u1" }, data: { lectureId: "lec.1", conceptId: "c1", attemptId: "a1" } }, deps);
  return { docs, complete, call, later: (ms) => { time += ms; }, attempt: () => docs.get(RECORD).data.attempts.c1[0] };
}

describe("gradeExplanationHandler", () => {
  it("grades the saved answer, schedules the first check and keeps other index rows", async () => {
    const t = setup();
    expect(await t.call()).toEqual({ status: "graded" });
    expect(t.attempt()).toMatchObject({ status: "graded", score: 100 });
    const { entries } = t.docs.get(INDEX).data;
    expect(entries["L2:u1"]).toEqual({ dueAt: 5 });
    expect(entries["lec.1:explain:c1"]).toMatchObject({ kind: "explain", unitTitle: "AIP", lectureTitle: "Porphyrias", pendingAttemptId: null });
    expect(entries["lec.1:explain:c1"].dueAt).toBeGreaterThan(T0);
    expect(t.docs.get("questionBankSpend/2026-12-24").usd).toBeGreaterThan(0);
  });
  it("applies one grade when two devices ask", async () => {
    const t = setup();
    const results = await Promise.all([t.call(), t.call()]);
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.status).sort()).toEqual(["graded", "running"]);
    expect(await t.call()).toEqual({ status: "graded" });
  });
  it("repairs a row on Today that missed the grade", async () => {
    const t = setup();
    await t.call();
    const good = t.docs.get(INDEX).data.entries["lec.1:explain:c1"];
    t.docs.set(INDEX, { data: { entries: { "lec.1:explain:c1": { ...good, dueAt: null, pendingAttemptId: "a1" } } } });
    expect(await t.call()).toEqual({ status: "graded" });
    expect(t.docs.get(INDEX).data.entries["lec.1:explain:c1"]).toEqual(good);
    expect(t.complete).toHaveBeenCalledTimes(1);
  });
  it("retries a bad reply, then hands it to the learner after three tries", async () => {
    const t = setup({ reply: '{"ideas":[]}' });
    expect(await t.call()).toEqual({ status: "pending" });
    expect(await t.call()).toEqual({ status: "pending" });
    expect(await t.call()).toEqual({ status: "failed" });
    expect(t.attempt()).toMatchObject({ status: "failed", tries: 3 });
    expect(t.docs.get(RECORD).data.cards).toEqual({});
  });
  it("uses no try and no call once the day's cap is reached", async () => {
    const t = setup({ spend: 10 });
    expect(await t.call()).toEqual({ status: "capped" });
    expect(t.attempt()).toMatchObject({ status: "pending", tries: 0 }); expect(t.complete).not.toHaveBeenCalled();
  });
});
