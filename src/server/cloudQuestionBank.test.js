import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../shell/features/objectives/quizLaunch.js", () => ({ prepareObjectiveQuiz: vi.fn(), selectExemplarsForBlock: () => [], selectClinicalExamplesForBlock: () => [], readClinicalAnalysesForBlock: () => [] }));
vi.mock("../shell/features/objectives/objectivePartsLoader.js", () => ({ ensureObjectiveParts: vi.fn() }));
vi.mock("../engine/mcq.js", () => ({ locallyValidClinicalQuestions: qs => qs }));
vi.mock("../engine/questionReuse.js", () => ({ hasReusableQuestionReview: (question) => question.reviewed === true }));

import { prepareObjectiveQuiz } from "../shell/features/objectives/quizLaunch.js";
import { bankTarget, nextBankDifficulty, runQuestionBankJob } from "./cloudQuestionBank.js";
import { createChainCall, createRoutingState, callCostUsd } from "./providerChain.js";
import { encodeDocId as encodeKey } from "../idCodec.js";

const userId = "u1";
const input = { lectureId: "lec1", lectureTitle: "Porphyrias", blockId: "b1", objectives: Array.from({ length: 8 }, (_, i) => ({ id: `o${i}`, objective: `Objective ${i}` })), lectureText: "Heme synthesis text", atoms: [] };
const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];
let made = 0;
const question = () => {
  made += 1;
  const w = (k) => words[(made * 7 + k * 5) % words.length] + made.toString(36) + k;
  return { stem: `${w(1)} ${w(2)} ${w(3)} ${w(4)} ${w(5)}`, choices: { A: w(6), B: w(7) }, correct: "A", reviewed: true, orderLevel: "second-order", objectiveIds: ["o1"], generationVersion: "v2" };
};
const providers = { writer: [], reviewer: [] };

afterEach(() => vi.clearAllMocks());

describe("bankTarget", () => {
  it("is about three per objective, between 20 and 80", () => {
    expect(bankTarget([])).toBe(20);
    expect(bankTarget(Array(20).fill({}))).toBe(60);
    expect(bankTarget(Array(50).fill({}))).toBe(80);
  });
});

describe("nextBankDifficulty", () => {
  it("builds medium and hard first, evenly, even for an expert-level lecture", () => {
    expect(nextBankDifficulty({ lectureDifficulty: "expert" })).toBe("medium");
    expect(nextBankDifficulty({ lectureDifficulty: "expert", byDifficulty: { medium: 10 } })).toBe("hard");
    expect(nextBankDifficulty({ lectureDifficulty: "medium", byDifficulty: { medium: 10, hard: 10 } })).toBe("medium");
  });
  it("adds expert rounds only once medium and hard both produced questions", () => {
    expect(nextBankDifficulty({ lectureDifficulty: "expert", byDifficulty: { medium: 10, hard: 10 } })).toBe("expert");
    expect(nextBankDifficulty({ lectureDifficulty: "hard", byDifficulty: { medium: 10, hard: 10 } })).toBe("medium");
  });
  it("rests a level whose last round saved nothing", () => {
    expect(nextBankDifficulty({ lectureDifficulty: "expert", coldLevel: "medium" })).toBe("hard");
  });
});

describe("runQuestionBankJob", () => {
  it("extracts the lecture's concepts once, saves them, and writes at least two questions per concept", async () => {
    const lectureText = `${"Heme synthesis teaching text. ".repeat(30)}\f${"Porphyria teaching text. ".repeat(30)}`;
    const conceptReply = { concepts: Array.from({ length: 15 }, (_, i) => ({ name: `Concept ${words[i % words.length]} ${i}`, teaches: `Teaches idea ${i}`, pages: [1, 2], objectiveIds: i === 0 ? ["o1"] : [] })) };
    const writer = { name: "w", provider: "ollama-cloud", model: "deepseek-v4-pro", complete: vi.fn(async () => ({ text: JSON.stringify(conceptReply), inputTokens: 6000, outputTokens: 1200 })) };
    prepareObjectiveQuiz.mockImplementation(async (args, deps) => {
      const targets = args.objectives.filter((objective) => String(objective.id).startsWith("concept:"));
      if (!targets.length) {
        expect(args.objectives.every(o => ["second-order","third-order"].includes(o._transferOrder))).toBe(true);
        deps.onAccepted(Array.from({ length: args.questionCount }, (_,i) => ({...question(), orderLevel:args.objectives[i%args.objectives.length]._targetOrder, objectiveIds:[args.objectives[i%args.objectives.length].id]})));
        return;
      }
      expect(args.focusNotes).toContain("CONCEPT COVERAGE");
      // Concept rounds target only the uncovered concepts, without the objective-parts gate.
      expect(targets).toHaveLength(args.objectives.length);
      expect(deps.ensureObjectiveParts).toBeUndefined();
      deps.onAccepted(Array.from({ length: args.questionCount }, (_, i) => ({ ...question(), objectiveIds: [targets[i % targets.length]?.id || "o0"] })));
    });
    const docs = new Map();
    const result = await runQuestionBankJob({ userId, input: { ...input, lectureText }, docs, writeDoc: async () => {}, providers: { writer: [writer], reviewer: [writer] }, deadline: Date.now() + 540_000 });
    expect(writer.complete).toHaveBeenCalledTimes(1);
    expect(result).toEqual(expect.objectContaining({ status: "ready", target: 30, concepts: { source: "lecture", built: true, total: 15, covered: 15 } }));
    const saved = docs.get(`users/${userId}/kv/${encodeKey("rxt-lecture-concepts-v1:lec1")}`);
    expect(saved.concepts).toHaveLength(15);
    // Questions written against a concept are filed under its real objectives.
    const bank = docs.get("users/u1/kv/rxt-gen-questions-v2%3Alec1%3A0");
    expect(bank.length).toBeGreaterThanOrEqual(30);
    expect(bank.filter(q=>q.conceptId).every((q) => !(q.objectiveIds || []).some((id) => String(id).startsWith("concept:")))).toBe(true);
    expect(bank.filter((q) => q.conceptId === "c-concept-alpha-0").every((q) => q.objectiveIds.includes("o1"))).toBe(true);
    // A second run reuses the saved list: no new extraction call.
    writer.complete.mockClear();
    await runQuestionBankJob({ userId, input: { ...input, lectureText }, docs, writeDoc: async () => {}, providers: { writer: [writer], reviewer: [writer] }, deadline: Date.now() + 540_000 });
    expect(writer.complete).not.toHaveBeenCalled();
  });

  it("runs rounds until the bank is full and saves in the app's shard format", async () => {
    prepareObjectiveQuiz.mockImplementation(async (args, deps) => { deps.onAccepted(Array.from({ length: args.questionCount }, (_, i) => {
        const o = args.objectives[i % args.objectives.length];
        return { ...question(), objectiveIds: [o.id], orderLevel: o._targetOrder || "second-order" };
      })); });
    const docs = new Map();
    const writes = [];
    const result = await runQuestionBankJob({ userId, input, docs, writeDoc: async (path, value) => { writes.push(path); docs.set(path, value.data); }, providers, deadline: Date.now() + 540_000 });
    expect(result).toEqual(expect.objectContaining({ status: "ready", ready: 24, target: 24, added: 24 }));
    expect(prepareObjectiveQuiz.mock.calls.map(([args]) => args.difficulty)).toEqual(["medium", "hard", "medium"]);
    expect(prepareObjectiveQuiz.mock.calls.every(([args]) => args.allowBoardFacts === true)).toBe(true);
    expect(result.thirdOrder).toBeGreaterThan(0);
    expect(result.secondOrder + result.thirdOrder).toBe(24);
    expect(result.byDifficulty).toEqual({ medium: 14, hard: 10 });
    expect(prepareObjectiveQuiz).toHaveBeenCalledTimes(3);
    expect(writes.some((path) => path === "users/u1/kv/rxt-gen-questions-index-v2")).toBe(true);
    expect(docs.get("users/u1/kv/rxt-gen-questions-v2%3Alec1%3A0")).toHaveLength(24);
    expect(docs.get("users/u1/kv/rxt-gen-questions-v2%3Alec1%3A0")[0].preparedBy).toBe("cloud-bank");
  });

  it("counts questions already in the bank and only fills the gap", async () => {
    prepareObjectiveQuiz.mockImplementation(async (args, deps) => { deps.onAccepted(Array.from({ length: args.questionCount }, (_, i) => {
        const o = args.objectives[i % args.objectives.length];
        return { ...question(), objectiveIds: [o.id], orderLevel: o._targetOrder || "second-order" };
      })); });
    const existing = Array.from({ length: 20 }, question);
    const docs = new Map([
      ["users/u1/kv/rxt-gen-questions-index-v2", { lec1: { parts: 1, generatedAt: "2026-12-01" } }],
      ["users/u1/kv/rxt-gen-questions-v2%3Alec1%3A0", existing],
    ]);
    const result = await runQuestionBankJob({ userId, input, docs, writeDoc: async (path, value) => { docs.set(path, value.data); }, providers, deadline: Date.now() + 540_000 });
    expect(prepareObjectiveQuiz.mock.calls.map(([a])=>a.questionCount)).toEqual([1,3]);
    expect(prepareObjectiveQuiz.mock.calls[0][0].objectives[0]._targetOrder).toBe("third-order");
    expect(result.thirdOrder).toBeGreaterThan(0);
    expect(result.ready).toBe(24);
  });

  it("keeps questions the app saved while the run was working", async () => {
    const indexPath = "users/u1/kv/rxt-gen-questions-index-v2";
    const shard = (id) => `users/u1/kv/rxt-gen-questions-v2%3A${id}%3A0`;
    const live = new Map(); // Firestore; the run itself starts from an older, empty copy
    const transact = (fn) => fn({
      get: async (path) => ({ exists: live.has(path), data: { data: live.get(path) } }),
      set: (path, value) => live.set(path, value.data),
    });
    const fromApp = question(), otherLecture = question();
    prepareObjectiveQuiz.mockImplementation(async (args, deps) => {
      if (!live.size) {
        live.set(shard("lec1"), [fromApp]); live.set(shard("lec2"), [otherLecture]);
        live.set(indexPath, { lec1: { parts: 1 }, lec2: { parts: 1 } });
      }
      deps.onAccepted(Array.from({ length: args.questionCount }, (_, i) => {
        const o = args.objectives[i % args.objectives.length];
        return { ...question(), objectiveIds: [o.id], orderLevel: o._targetOrder || "second-order" };
      }));
    });
    const result = await runQuestionBankJob({ userId, input, docs: new Map(), writeDoc: async (path, value) => { live.set(path, value.data); }, transact, providers, deadline: Date.now() + 540_000 });
    expect(live.get(shard("lec1")).map((q) => q.stem)).toContain(fromApp.stem);
    expect(live.get(shard("lec1")).length).toBe(result.ready);
    expect(live.get(indexPath).lec2).toEqual({ parts: 1 });
  });

  it("returns the reviewer's rejection reasons from each round, tagged by difficulty", async () => {
    prepareObjectiveQuiz.mockImplementation(async (_args, _deps, onProgress) => {
      onProgress({ diagnostics: { rejections: { unsupported_fact: 1 }, rejectionNotes: [{ issues: ["unsupported_fact"], rationale: "Uses a fact the slides lack." }] } });
    });
    const result = await runQuestionBankJob({ userId, input, docs: new Map(), writeDoc: async () => {}, providers, deadline: Date.now() + 540_000 });
    expect(result.rejectionNotes).toHaveLength(3);
    expect(result.rejectionNotes[0]).toEqual({ difficulty: "medium", issues: ["unsupported_fact"], rationale: "Uses a fact the slides lack." });
  });

  it("stops after three rounds that add nothing, without looping", async () => {
    prepareObjectiveQuiz.mockResolvedValue(undefined);
    const result = await runQuestionBankJob({ userId, input, docs: new Map(), writeDoc: async () => {}, providers, deadline: Date.now() + 540_000 });
    expect(prepareObjectiveQuiz).toHaveBeenCalledTimes(3);
    expect(result).toEqual(expect.objectContaining({ status: "short", stopReason: "no-progress", ready: 0 }));
  });

  it("stops when providers are exhausted and reports the error", async () => {
    prepareObjectiveQuiz.mockRejectedValue(Object.assign(new Error("All cloud question providers failed: ollama-cloud HTTP 429"), { questionRouteExhausted: true }));
    const result = await runQuestionBankJob({ userId, input, docs: new Map(), writeDoc: async () => {}, providers, deadline: Date.now() + 540_000 });
    expect(prepareObjectiveQuiz).toHaveBeenCalledTimes(1);
    expect(result).toEqual(expect.objectContaining({ status: "short", stopReason: "providers" }));
    expect(result.error).toMatch(/429/);
  });

  it("does not start a round without enough time left", async () => {
    const result = await runQuestionBankJob({ userId, input, docs: new Map(), writeDoc: async () => {}, providers, deadline: Date.now() + 30_000 });
    expect(prepareObjectiveQuiz).not.toHaveBeenCalled();
    expect(result.status).toBe("partial");
  });

  it("refuses a job without lecture text or objectives", async () => {
    await expect(runQuestionBankJob({ userId, input: { ...input, lectureText: "" }, docs: new Map(), writeDoc: async () => {}, providers, deadline: Date.now() + 540_000 })).rejects.toThrow(/Lecture text/);
    await expect(runQuestionBankJob({ userId, input: { ...input, objectives: [] }, docs: new Map(), writeDoc: async () => {}, providers, deadline: Date.now() + 540_000 })).rejects.toThrow(/objectives/);
  });
});

describe("createChainCall", () => {
  const ok = (name, model, text = '{"ok":true}') => ({ name, provider: name, model, complete: vi.fn(async () => ({ text, inputTokens: 10_000, outputTokens: 1_000 })) });
  const failing = (name, message, retryAfter) => ({ name, provider: name, model: "m", complete: vi.fn(async () => { throw Object.assign(new Error(message), { retryAfter }); }) });

  it("prefers the integration writer only for escalation and falls back on capacity", async () => {
    const primary = ok("primary", "deepseek-v4-pro");
    const integration = { ...failing("integration", "HTTP 429"), tier: "escalation" };
    const call = createChainCall([primary, integration], createRoutingState());
    await call("s","p");
    expect(integration.complete).not.toHaveBeenCalled();
    await call("s","p",{},4000,null,null,{ preferredQuestionTier: "escalation" });
    expect(integration.complete).toHaveBeenCalledTimes(1);
    expect(primary.complete).toHaveBeenCalledTimes(2);
  });

  it("parses JSON from the first provider and records its cost", async () => {
    const state = createRoutingState();
    const call = createChainCall([ok("a", "gemma4:31b")], state);
    await expect(call("sys", "prompt", {}, 4000)).resolves.toEqual({ ok: true });
    expect(state.spentUsd).toBeCloseTo(callCostUsd("gemma4:31b", 10_000, 1_000));
  });

  it("pauses a provider on 429 and goes straight to the backup next time", async () => {
    let clock = 1_000;
    const state = createRoutingState({ now: () => clock });
    const limited = failing("a", "ollama-cloud HTTP 429", "120");
    const backup = ok("b", "claude-sonnet-5");
    const call = createChainCall([limited, backup], state);
    await call("s", "p");
    await call("s", "p");
    expect(limited.complete).toHaveBeenCalledTimes(1);
    expect(backup.complete).toHaveBeenCalledTimes(2);
    clock += 121_000;
    await call("s", "p");
    expect(limited.complete).toHaveBeenCalledTimes(2);
  });

  it("refuses calls once the spending cap is reached", async () => {
    const state = createRoutingState({ spendCapUsd: 0.001 });
    const call = createChainCall([ok("a", "deepseek-v4-pro")], state);
    await call("s", "p");
    await expect(call("s", "p")).rejects.toMatchObject({ code: "SPEND_CAP" });
  });

  it("reports exhaustion when every provider fails", async () => {
    const call = createChainCall([failing("a", "ollama-cloud HTTP 402"), failing("b", "anthropic HTTP 500")], createRoutingState());
    await expect(call("s", "p")).rejects.toMatchObject({ questionRouteExhausted: true, message: expect.stringMatching(/anthropic HTTP 500/) });
  });
});

it("rotates three distinct integration targets and keeps application-only banks short", async () => {
  const attempts = [];
  prepareObjectiveQuiz.mockImplementation(async (args, deps) => {
    if (deps.preserveTargetOrder) attempts.push(args.objectives[0].id);
    deps.onAccepted(Array.from({ length: args.questionCount }, question));
  });
  const result = await runQuestionBankJob({ userId, input: { ...input, reserveOnly: true, target: 20 },
    docs: new Map(), writeDoc: async () => {}, providers, deadline: Date.now() + 540000 });
  expect(new Set(attempts).size).toBe(3);
  expect(result).toMatchObject({ status: "short", thirdOrder: 0, integrationAttempts: 3 });
});

it("recovers a stalled mixed reserve without relabeling any application as integration", async () => {
  const existing = Array.from({length:14},question);
  existing[0].orderLevel = "third-order";
  const docs = new Map([
    ["users/u1/kv/rxt-gen-questions-index-v2",{lec1:{parts:1,generatedAt:"2026-12-01"}}],
    ["users/u1/kv/rxt-gen-questions-v2%3Alec1%3A0", existing],
  ]);
  prepareObjectiveQuiz.mockImplementation(async (args,deps)=>{
    if (args.objectives.some(o=>o._targetOrder==="third-order")) return;
    deps.onAccepted(args.objectives.map(o=>({...question(),objectiveIds:[o.id]})));
  });
  const result = await runQuestionBankJob({userId,input:{...input,reserveOnly:true,target:20},docs,
    writeDoc:async(path,v)=>docs.set(path,v.data),providers,deadline:Date.now()+500000});
  expect(result).toMatchObject({status:"short",secondOrder:19,thirdOrder:1,added:6});
  expect(result.integrationAttempts).toBe(3);
});

it("tops up a 24+1 reserve with batches until eight integrations are verified",async()=>{
 const existing=Array.from({length:25},question);
 existing[0].orderLevel="third-order";
 const docs=new Map([
  ["users/u1/kv/rxt-gen-questions-index-v2",{lec1:{parts:1,generatedAt:"2026-12-01"}}],
  ["users/u1/kv/rxt-gen-questions-v2%3Alec1%3A0",existing],
 ]);
 prepareObjectiveQuiz.mockImplementation(async (args,deps)=>{
  expect(args.objectives.every(o=>o._targetOrder==="third-order")).toBe(true);
  deps.onAccepted(args.objectives.map(o=>({...question(),objectiveIds:[o.id],orderLevel:o._targetOrder})));
 });
 const result=await runQuestionBankJob({userId,input:{...input,reserveOnly:true,target:20},docs,writeDoc:async(path,v)=>docs.set(path,v.data),providers,deadline:Date.now()+500000});
 expect(result).toMatchObject({status:"ready",secondOrder:24,thirdOrder:8,added:7});
 expect(prepareObjectiveQuiz.mock.calls.map(([a])=>a.questionCount)).toEqual([3,3,1]);
});
