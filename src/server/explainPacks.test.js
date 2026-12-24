import { describe, expect, it, vi } from "vitest";
import { buildExplainPacks } from "./explainPacks.js";
import { gradeExplanation } from "./explainGrade.js";
import { EXPLAIN_VERSION } from "../engine/explain.js";
import { conceptSourceVersion } from "../engine/lectureConcepts.js";

const lectureText = Array.from({ length: 6 }, (_, i) => `Topic${i} starts when enzyme${i} fails completely here. Then product${i} builds up inside the cell.`).join("\f");
const concepts = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, name: `Concept ${i}`, pages: [i + 1, i + 1] }));
const draft = (i) => ({ id: `c${i}`, literal: { q: "What?", a: "It fails." }, mechanism: { q: "Why?", a: "It builds up." }, connection: "One leads to the other.", ideas: [
  { text: `Enzyme${i} fails`, kind: "main", big: true, ask: "What fails?", quote: `starts when enzyme${i} fails completely` },
  { text: `Product${i} builds up`, kind: "cause", big: true, ask: "What follows?", quote: `Then product${i} builds up inside the cell` }] });
const idsIn = (prompt) => concepts.filter((c) => prompt.includes(`### CONCEPT ${c.id}:`)).map((c) => Number(c.id.slice(1)));
const writer = () => vi.fn(async (_system, prompt) => ({ concepts: idsIn(prompt).map(draft) }));
const reviewer = (reject = []) => vi.fn(async (_system, prompt) => ({ reviews: idsIn(prompt).map((i) => ({ id: `c${i}`, approved: !reject.includes(i), problem: reject.includes(i) ? "ask gives it away" : "" })) }));

describe("buildExplainPacks", () => {
  it("writes, checks and saves in batches, and retries only what was rejected", async () => {
    let saved = null; const save = vi.fn(async (record) => { saved = structuredClone(record); });
    const first = await buildExplainPacks({ concepts, lectureText, stored: null, callAIJSON: writer(), reviewAIJSON: reviewer([2]), save });
    expect(first).toMatchObject({ status: "short", ready: 5, total: 6, built: 5, rejected: [{ id: "c2", problem: "ask gives it away" }] });
    expect(save).toHaveBeenCalledTimes(1);
    const again = writer();
    expect(await buildExplainPacks({ concepts, lectureText, stored: saved, callAIJSON: again, reviewAIJSON: reviewer(), save })).toMatchObject({ status: "ready", ready: 6, built: 1 });
    expect(idsIn(again.mock.calls[0][1])).toEqual([2]);
    expect(again.mock.calls[0][1]).toContain("An earlier version was rejected: ask gives it away");
    // New writing rules: every concept is written again, and the old prompts stay until then.
    const rewrite = writer();
    await buildExplainPacks({ concepts, lectureText, stored: { ...saved, version: EXPLAIN_VERSION - 1 }, callAIJSON: rewrite, reviewAIJSON: reviewer(), save });
    expect(rewrite.mock.calls.flatMap(([, prompt]) => idsIn(prompt))).toHaveLength(6);
  });
  it("gives up on a concept after four tries and does no work when all are ready", async () => {
    const stored = { version: EXPLAIN_VERSION, sourceVersion: conceptSourceVersion(lectureText), packs: {}, tries: Object.fromEntries(concepts.map((c) => [c.id, 4])) };
    const call = writer(), save = vi.fn();
    expect(await buildExplainPacks({ concepts, lectureText, stored, callAIJSON: call, reviewAIJSON: reviewer(), save })).toMatchObject({ status: "ready", ready: 0, built: 0 });
    expect(call).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  });
  it("keeps prompts whose quotes survive a re-upload, and old concepts' prompts", async () => {
    let saved = null; const save = async (record) => { saved = structuredClone(record); };
    await buildExplainPacks({ concepts, lectureText, stored: null, callAIJSON: writer(), reviewAIJSON: reviewer(), save });
    const call = writer();
    await buildExplainPacks({ concepts: concepts.slice(0, 5), lectureText: `${lectureText}\fNew closing slide`, stored: saved, callAIJSON: call, reviewAIJSON: reviewer(), save });
    expect(call).not.toHaveBeenCalled();
    expect(Object.keys(saved.packs)).toHaveLength(6);
  });
  it("saves the batch that worked when the other one hits the spending cap", async () => {
    let saved = null; const good = writer();
    const capped = Object.assign(new Error("cap"), { questionRouteExhausted: true });
    await expect(buildExplainPacks({ concepts, lectureText, stored: null, callAIJSON: async (system, prompt) => { if (idsIn(prompt).includes(5)) throw capped; return good(system, prompt); }, reviewAIJSON: reviewer(), save: async (record) => { saved = structuredClone(record); } })).rejects.toBe(capped);
    expect(Object.keys(saved.packs)).toEqual(["c0", "c1", "c2"]);
  });
  it("stops starting batches when time is short, and passes the spending cap up", async () => {
    const call = writer();
    expect(await buildExplainPacks({ concepts, lectureText, stored: null, callAIJSON: call, reviewAIJSON: reviewer(), save: async () => {}, now: () => 0, deadline: 1000 })).toMatchObject({ status: "short", built: 0 });
    expect(call).not.toHaveBeenCalled();
    const capped = Object.assign(new Error("cap"), { questionRouteExhausted: true, code: "SPEND_CAP" });
    await expect(buildExplainPacks({ concepts, lectureText, stored: null, callAIJSON: async () => { throw capped; }, reviewAIJSON: reviewer(), save: async () => {} })).rejects.toBe(capped);
  });
});

it("grades a blank answer without a call, and reports a bad reply as an error", async () => {
  const pack = { name: "C", ...draft(0), ideas: draft(0).ideas.map((idea, i) => ({ ...idea, id: `i${i + 1}` })) };
  const complete = vi.fn(async () => ({ text: '{"ideas":[]}', inputTokens: 1000, outputTokens: 10 }));
  const providers = [{ name: "p", provider: "p", model: "deepseek-v4-pro", complete }];
  expect((await gradeExplanation({ pack, attempt: { answers: { recall: "" } }, providers })).grade).toMatchObject({ score: 0, by: "blank" });
  expect(complete).not.toHaveBeenCalled();
  const bad = await gradeExplanation({ pack, attempt: { kind: "check", answers: { recall: "something" } }, providers });
  expect(bad.grade).toBeNull(); expect(bad.error).toMatch(/left out/); expect(bad.spentUsd).toBeGreaterThan(0);
});
