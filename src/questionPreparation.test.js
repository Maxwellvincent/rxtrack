import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("./llmBridge.js", () => ({ questionPreparationCapabilities: vi.fn() }));
import { withQuestionAIRouting } from "./engine/mcq.js";
import { questionPreparationCapabilities } from "./llmBridge.js";
import { questionPreparationDeps, questionPreparationStatus, questionPreparationBudget, resetQuestionProviderLimit, QUESTION_PREPARATION_BUDGET_MS, QUESTION_PREPARATION_POLICY } from "./questionPreparation.js";

beforeEach(() => { resetQuestionProviderLimit(); questionPreparationCapabilities.mockResolvedValue({ writer: "ollama-cloud", reviewer: "codex" }); });
afterEach(() => { vi.useRealTimers(); });
it("bounds background time by the number of missing questions", () => {
  expect(questionPreparationBudget(5)).toBe(600000);
  expect(questionPreparationBudget(15)).toBe(675000);
  expect(questionPreparationBudget(20)).toBe(900000);
  expect(questionPreparationBudget(200)).toBe(900000);
  expect(questionPreparationBudget(NaN)).toBe(600000);
  expect(questionPreparationBudget(15, true)).toBe(2700000);
  expect(questionPreparationBudget(20, true)).toBe(3600000);
  expect(questionPreparationBudget(200, true)).toBe(3600000);
});
describe("question preparation routing", () => {
  it("fails promptly instead of silently using local Ollama when the route is unavailable", async () => {
    questionPreparationCapabilities.mockResolvedValue(null);
    const call = vi.fn();
    await expect(questionPreparationDeps(call)).rejects.toThrow("provider route is unavailable");
    expect(call).not.toHaveBeenCalled();
  });
  it("uses Codex for both independent calls while preserving strict routing", async () => {
    const call = vi.fn().mockResolvedValue({});
    const deps = await questionPreparationDeps(call);
    await deps.callAIJSON("system", "draft", {}, 8000, undefined, undefined, { timeoutMs: 1234 });
    await deps.reviewAIJSON("system", "review", {}, 8000, undefined, undefined, { timeoutMs: 987 });
    expect(call.mock.calls.every(args => args[6].bridgeBackend === "codex" && args[6].bridgeOnly && args[6].bridgeBackendOnly)).toBe(true);
    expect(deps.reviewBatchSize).toBe(5);
    expect(deps.prepareBatchSize).toBe(5);
    expect(deps.prepareConcurrency).toBe(3);
    expect(deps.releaseVerifiedFirst).toBe(true);
    expect(deps.parallelIndependentReview).toBe(true);
    expect(deps.blindSourceReview).toBe(false);
    expect(QUESTION_PREPARATION_POLICY.blindSourceReview).toBe(false);
    expect(deps.maxPreparationMs).toBe(QUESTION_PREPARATION_BUDGET_MS);
    expect(QUESTION_PREPARATION_BUDGET_MS).toBe(600000);
  });
  it("switches drafts and subsequent reviews after a real usage limit", async () => {
    const call = vi.fn().mockRejectedValueOnce(new Error("You've hit your usage limit. Try again in 2 hours")).mockResolvedValue({ ready: true });
    const deps = await questionPreparationDeps(call);
    await deps.callAIJSON("system", "draft");
    await deps.reviewAIJSON("system", "review");
    expect(call.mock.calls.map(args => args[6].bridgeBackend)).toEqual(["codex", "ollama-cloud", "ollama-cloud"]);
    expect(call.mock.calls.slice(1).every(args => args[6].bridgeModelTier === "routine")).toBe(true);
  });
  it("falls through on any provider failure without disguising it as a usage limit", async () => {
    for (const message of ["network failure", "timeout", "invalid JSON"]) {
      const call = vi.fn().mockRejectedValueOnce(new Error(message)).mockResolvedValue({questions:[]});
      const deps = await questionPreparationDeps(call);
      await deps.callAIJSON("system", "draft");
      expect(call.mock.calls.map(args=>args[6].bridgeBackend)).toEqual(["codex","ollama-cloud"]);
    }
    const contentFailure = vi.fn().mockRejectedValue(new Error("source review failed"));
    const deps = await questionPreparationDeps(contentFailure);
    // Any provider error moves on to the next route; the last error surfaces once all fail.
    await expect(deps.callAIJSON("system", "draft")).rejects.toThrow("source review failed");
    expect(contentFailure.mock.calls.map(args=>args[6].bridgeBackend)).toEqual(["codex","ollama-cloud"]);
  });
  it("preserves the original deadline when switching providers and rechecks Codex later", async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const call = vi.fn().mockImplementationOnce(async () => { vi.setSystemTime(1400); throw new Error("Rate limit reached; retry in 2 seconds"); }).mockResolvedValue({});
    const deps = await questionPreparationDeps(call);
    await deps.callAIJSON("system", "draft", {}, 1000, undefined, undefined, { timeoutMs: 1000 });
    expect(call.mock.calls[1][6].timeoutMs).toBe(600);
    vi.setSystemTime(3500);
    await deps.callAIJSON("system", "next draft");
    expect(call.mock.calls[2][6].bridgeBackend).toBe("codex");
  });
});
it("retries one empty cloud reply inside the original deadline", async () => {
  const call = vi.fn().mockRejectedValueOnce(new Error("You've hit your usage limit"))
    .mockRejectedValueOnce(new Error("bridge 502: all backends failed | ollama-cloud: empty reply"))
    .mockResolvedValue({ questions: [] });
  const deps = await questionPreparationDeps(call);
  await deps.callAIJSON("system", "draft", {}, 1000, undefined, undefined, { timeoutMs: 10000 });
  expect(call.mock.calls.map(args => args[6].bridgeBackend)).toEqual(["codex", "ollama-cloud", "ollama-cloud"]);
  const next = await questionPreparationDeps(call);
  expect(next.prepareConcurrency).toBe(3);
});

it("shows active writing and independent review without counting them as ready", () => {
  expect(questionPreparationStatus({ diagnostics: { calls: [
    { stage: "draft", status: "running" }, { stage: "review", status: "running" },
    { stage: "draft", status: "complete" },
  ] } })).toBe("Writing 1 batch · Checking 1 batch");
});
it("bounds repeated empty preparation rounds", async () => {
  const deps = await questionPreparationDeps(vi.fn());
  expect(deps.maxEmptyRounds).toBe(2);
  expect(deps.integrationAlternative).toBe(true);
});

it("does not repeat a fallback already exhausted by the preparation route",async()=>{
 const call=vi.fn().mockRejectedValueOnce(new Error("Codex usage limit reached")).mockRejectedValue(new Error("Ollama Cloud HTTP 429"));
 const deps=await questionPreparationDeps(call);
 await expect(withQuestionAIRouting(deps.callAIJSON)("system","draft")).rejects.toThrow("Codex usage limit reached. Ollama Cloud HTTP 429");
 expect(call).toHaveBeenCalledTimes(2);
});

it("never sends a draft, review or repair to local Ollama when remote limits are exhausted", async () => {
  questionPreparationCapabilities.mockResolvedValue({writer:"codex",reviewer:"codex",fallbackWriter:"ollama-cloud",localWriter:"ollama"});
  const call = vi.fn().mockRejectedValueOnce(new Error("Codex usage limit reached")).mockRejectedValue(new Error("Ollama Cloud HTTP 429"));
  const deps = await questionPreparationDeps(call);
  for(const request of [deps.callAIJSON,deps.reviewAIJSON,deps.repairAIJSON]) await expect(request("system","item")).rejects.toThrow();
  expect(call.mock.calls.map(a=>a[6].bridgeBackend)).toEqual(["codex","ollama-cloud"]);
  expect(deps.localFallbackAvailable).toBe(false);
});

it("declines a local-only route", async () => {
  questionPreparationCapabilities.mockResolvedValue({writer:"ollama",reviewer:"ollama",localWriter:"ollama"});
  await expect(questionPreparationDeps(vi.fn())).rejects.toThrow("provider route is unavailable");
});

it("shows when local Ollama is processing questions", () => {
  expect(questionPreparationStatus({ diagnostics: { calls: [{ stage: "draft", status: "running", provider: "ollama" }] } }))
    .toBe("Local Ollama · Writing 1 batch");
});

it("shows when DeepSeek is processing questions", () => {
  expect(questionPreparationStatus({ diagnostics: { calls: [{ stage: "review", status: "running", provider: "ollama-cloud", model: "deepseek-v4-pro" }] } }))
    .toBe("DeepSeek · Checking 1 batch");
});

it("tries Codex first, then quality and escalation if unavailable", async () => {
  questionPreparationCapabilities.mockResolvedValue({
    writer: "codex", reviewer: "codex", fallbackWriter: "ollama-cloud", localWriter: "ollama",
    cloudTiers: [
      { tier: "routine", model: "gemma4:31b" },
      { tier: "escalation", model: "kimi-k3" },
      { tier: "quality", model: "deepseek-v4-pro" },
    ],
  });
  const call = vi.fn()
    .mockRejectedValueOnce(new Error("Codex usage limit reached"))
    .mockRejectedValueOnce(new Error("DeepSeek HTTP 429"))
    .mockResolvedValue({ questions: [] });
  const deps = await questionPreparationDeps(call);
  await deps.callAIJSON("system", "draft");
  expect(call.mock.calls.map(args => args[6].bridgeModelTier)).toEqual([
    undefined, "quality", "escalation",
  ]);
});

it("honors an explicit Codex opt-out", async () => {
  questionPreparationCapabilities.mockResolvedValue({
    writer: "codex", reviewer: "codex", fallbackWriter: "ollama-cloud", localWriter: "ollama",
    cloudTiers: [{ tier: "routine", model: "gemma4:31b" }, { tier: "quality", model: "deepseek-v4-pro" }],
  });
  const call = vi.fn().mockRejectedValueOnce(new Error("DeepSeek HTTP 429")).mockResolvedValue({ questions: [] });
  const deps = await questionPreparationDeps(call, { allowCodexFallback: false });
  await deps.callAIJSON("system", "draft");
  expect(call.mock.calls.map(args => [args[6].bridgeBackend, args[6].bridgeModelTier])).toEqual([
    ["ollama-cloud", "quality"], ["ollama-cloud", "routine"],
  ]);
});

it("tries Kimi before local when the routine cloud tier is limited", async () => {
  questionPreparationCapabilities.mockResolvedValue({ writer: 'codex', reviewer: 'codex', fallbackWriter: 'ollama-cloud', localWriter: 'ollama', cloudTiers: [{tier:'routine',model:'gemma4:31b'},{tier:'escalation',model:'kimi-k3'}] });
  const call = vi.fn().mockRejectedValueOnce(new Error('Codex usage limit reached'))
    .mockRejectedValueOnce(new Error('HTTP 429'))
    .mockResolvedValue({questions:[]});
  const deps = await questionPreparationDeps(call);
  await deps.callAIJSON('system','draft');
  await deps.reviewAIJSON('system','review');
  expect(call.mock.calls.map(args=>[args[6].bridgeBackend,args[6].bridgeModelTier])).toEqual([
    ['codex',undefined],['ollama-cloud','escalation'],['ollama-cloud','routine'],['ollama-cloud','routine'],
  ]);
});
it("uses advertised OpenRouter then OpenAI question fallbacks before local Ollama", async () => {
  questionPreparationCapabilities.mockResolvedValue({
    writer: "codex", reviewer: "codex", fallbackWriter: "ollama-cloud", localWriter: "ollama",
    fallbackWriters: ["ollama-cloud", "openrouter", "openai", "ollama"],
  });
  const call = vi.fn()
    .mockRejectedValueOnce(new Error("Codex usage limit reached"))
    .mockRejectedValueOnce(new Error("Ollama Cloud HTTP 429"))
    .mockRejectedValueOnce(new Error("OpenRouter HTTP 429"))
    .mockResolvedValue({ questions: [] });
  const deps = await questionPreparationDeps(call);
  await deps.callAIJSON("system", "draft");
  await deps.reviewAIJSON("system", "review");
  expect(call.mock.calls.map(args => args[6].bridgeBackend)).toEqual([
    "codex", "ollama-cloud", "openrouter", "openai", "openai",
  ]);
});
it('returns to Codex automatically when the bridge confirms a successful request started after the recorded limit',async()=>{
 vi.useFakeTimers();vi.setSystemTime(1000);
 questionPreparationCapabilities.mockResolvedValue({writer:'codex',reviewer:'codex',fallbackWriter:'ollama-cloud',localWriter:'ollama'});
 const call=vi.fn().mockRejectedValueOnce(new Error('Codex usage limit reached; try again in 2 hours')).mockRejectedValueOnce(new Error('Ollama Cloud HTTP 429')).mockResolvedValue({});
 const first=await questionPreparationDeps(call);await expect(first.callAIJSON('system','draft')).rejects.toThrow();
 vi.setSystemTime(2000);
 questionPreparationCapabilities.mockResolvedValue({writer:'codex',reviewer:'codex',fallbackWriter:'ollama-cloud',localWriter:'ollama',codexReadyAt:1500});
 const recovered=await questionPreparationDeps(call);await recovered.callAIJSON('system','new draft');
 expect(call.mock.calls.at(-1)[6].bridgeBackend).toBe('codex');
});
it('does not treat a pre-limit successful request as recovery',async()=>{
 vi.useFakeTimers();vi.setSystemTime(1000);
 questionPreparationCapabilities.mockResolvedValue({writer:'codex',reviewer:'codex',fallbackWriter:'ollama-cloud',localWriter:'ollama',codexReadyAt:900});
 const call=vi.fn().mockRejectedValueOnce(new Error('Codex usage limit reached')).mockRejectedValueOnce(new Error('Ollama Cloud HTTP 429')).mockResolvedValue({});
 const first=await questionPreparationDeps(call);await expect(first.callAIJSON('system','draft')).rejects.toThrow();
 const next=await questionPreparationDeps(call);await expect(next.callAIJSON('system','new draft')).rejects.toThrow();
 expect(call.mock.calls.at(-1)[6].bridgeBackend).toBe('ollama-cloud');
});
it('uses the configured integration tier for third-order requests while retaining quality fallback',async()=>{
 questionPreparationCapabilities.mockResolvedValue({writer:'codex',reviewer:'codex',fallbackWriter:'ollama-cloud',localWriter:'ollama',cloudTiers:[{tier:'quality',model:'deepseek'},{tier:'escalation',model:'kimi'}]});
 const call=vi.fn().mockRejectedValueOnce(new Error('HTTP 429')).mockResolvedValue({questions:[]});
 const deps=await questionPreparationDeps(call,{allowCodexFallback:false});
 await deps.callAIJSON('system','third-order',{},2000,undefined,undefined,{preferredQuestionTier:'escalation'});
 expect(call.mock.calls.map(args=>args[6].bridgeModelTier)).toEqual(['escalation','quality']);
});
it('does not require an integration tier when only the quality tier is configured',async()=>{
 questionPreparationCapabilities.mockResolvedValue({writer:'codex',reviewer:'codex',fallbackWriter:'ollama-cloud',cloudTiers:[{tier:'quality',model:'deepseek'}]});
 const call=vi.fn().mockResolvedValue({questions:[]});const deps=await questionPreparationDeps(call,{allowCodexFallback:false});
 await deps.callAIJSON('system','third-order',{},2000,undefined,undefined,{preferredQuestionTier:'escalation'});
 expect(call.mock.calls[0][6].bridgeModelTier).toBe('quality');
});

it("uses Codex first even with funded cloud tiers", async () => {
  questionPreparationCapabilities.mockResolvedValue({ writer: "codex", reviewer: "codex", fallbackWriter: "ollama-cloud", geminiWriter: "gemini-api", geminiModel: "gemini-3-flash-preview", fallbackWriters: ["ollama-cloud", "gemini-api"], cloudTiers: [{ tier: "quality" }] });
  const backends = [];
  const callAIJSON = vi.fn(async (...args) => {
    const backend = args[6]?.bridgeBackend;
    backends.push(backend);
    if (backend === "ollama-cloud") throw Object.assign(new Error("ollama-cloud HTTP 429"), { status: 429 });
    return { questions: [{ stem: "ok" }] };
  });
  const deps = await questionPreparationDeps(callAIJSON);
  const result = await deps.callAIJSON("system", "prompt", {}, 1000, null, 0, {});
  expect(result.questions[0].stem).toBe("ok");
  expect(backends).toEqual(["codex"]);
  expect(deps.localFallbackAvailable).toBe(false);
});
it("falls back to the Claude CLI when Codex, Ollama Cloud and Gemini are all limited", async () => {
  questionPreparationCapabilities.mockResolvedValue({
    writer: "codex", reviewer: "codex", fallbackWriter: "ollama-cloud", geminiWriter: "gemini-api",
    fallbackWriters: ["ollama-cloud", "gemini-api", "claude"], cloudTiers: [{ tier: "routine" }],
  });
  const call = vi.fn()
    .mockRejectedValueOnce(new Error("Codex usage limit reached"))
    .mockRejectedValueOnce(new Error("ollama-cloud HTTP 429"))
    .mockRejectedValueOnce(new Error("gemini-api HTTP 402 prepayment credits are depleted"))
    .mockResolvedValue({ questions: [] });
  const deps = await questionPreparationDeps(call);
  await deps.callAIJSON("system", "draft");
  expect(call.mock.calls.map(args => args[6].bridgeBackend).at(-1)).toBe("claude");
});

it("changes cloud writers for repair without changing the independent review tier", async () => {
  questionPreparationCapabilities.mockResolvedValue({writer: "codex", reviewer: "codex", fallbackWriter: "ollama-cloud",
    cloudTiers: [{tier: "quality"}, {tier: "escalation"}]});
  const call = vi.fn().mockResolvedValue({});
  const deps = await questionPreparationDeps(call,{allowCodexFallback:false});
  const args = ["system", "question", {}, 1000, undefined, undefined, {preferredQuestionTier:"escalation"}];
  await deps.callAIJSON(...args);
  await deps.repairAIJSON(...args);
  await deps.reviewAIJSON(...args);
  expect(call.mock.calls.map(c => c[6].bridgeModelTier)).toEqual(["escalation","quality","escalation"]);
});

it("keeps background requests off Ollama Cloud during a Codex limit", async () => {
  questionPreparationCapabilities.mockResolvedValue({ writer:"codex", reviewer:"codex", fallbackWriter:"ollama-cloud", cloudTiers:[{tier:"quality"}] });
  const call = vi.fn().mockRejectedValue(new Error("Codex usage limit reached"));
  const deps = await questionPreparationDeps(call, {excludeBackends:["ollama-cloud"]});
  await expect(deps.callAIJSON("system","draft")).rejects.toThrow();
  expect(call.mock.calls.map(args=>args[6].bridgeBackend)).toEqual(["codex"]);
});

it("marks only automatic calls for the shared bridge allowance",async()=>{
  const call=vi.fn().mockResolvedValue({questions:[]});
  for(const backgroundReserve of [true,false]){
    const deps=await questionPreparationDeps(call,{backgroundReserve});
    await deps.callAIJSON("system","draft");
    await deps.reviewAIJSON("system","review");
  }
  expect(call.mock.calls.map(args=>!!args[6].backgroundReserve)).toEqual([true,true,false,false]);
});
