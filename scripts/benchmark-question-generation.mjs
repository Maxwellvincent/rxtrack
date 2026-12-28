#!/usr/bin/env node
import { createBenchmarkReportWriter, benchmarkRequestSignal } from "./lib/benchmarkReport.js";
// Runs the real draft/audit/repair engine against a private lecture fixture.
// Does not save questions or learner progress into the app.
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// Use the same JSON/JSX module loading as the app. Native Node imports cannot
// load the complete preparation graph (including lecture JSON and UI helpers).
const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  server: { middlewareMode: true, hmr: false }, appType: "custom",
  optimizeDeps: { noDiscovery: true, include: [] },
});
let questionPreparationDeps, generateMcqs, auditGeneratedQuestions, parseBridgeJSON, prepareObjectiveQuiz, preparationPolicy, localPreparationPolicy, questionPreparationBudget, createRequestGate, localQuestionSystem, decodeLocalQuestionWire;
try {
  ({ decodeLocalQuestionWire } = await server.ssrLoadModule("/src/engine/localQuestionWire.js"));
  ({ LOCAL_QUESTION_SYSTEM: localQuestionSystem } = await server.ssrLoadModule("/src/engine/lectureQuestionContext.js"));
  ({ generateMcqs, auditGeneratedQuestions } = await server.ssrLoadModule("/src/engine/mcq.js"));
  ({ parseBridgeJSON } = await server.ssrLoadModule("/src/llmBridge.js"));
  if (process.argv.includes("--prepare")) ({ prepareObjectiveQuiz } = await server.ssrLoadModule("/src/shell/features/objectives/quizLaunch.js"));
  ({ questionPreparationDeps, QUESTION_PREPARATION_POLICY: preparationPolicy, LOCAL_QUESTION_PREPARATION_POLICY: localPreparationPolicy, questionPreparationBudget } = await server.ssrLoadModule("/src/questionPreparation.js"));
  ({ createRequestGate } = await server.ssrLoadModule("/src/requestConcurrency.js"));
} finally {
  await server.close();
}

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const fixture = option("--fixture", "");
if (!fixture) throw new Error("Use --fixture <private generation config JSON> --output <report JSON>");
const cfg = JSON.parse(await readFile(fixture, "utf8"));
const output = option("--output", "/tmp/rxtrack-generation-benchmark.json");
const bridgeUrl = option("--bridge-url", "http://127.0.0.1:4319").replace(/\/$/, "");
// Stay local unless the caller deliberately opts into the bridge (whose
// configured fallback may send content to an external subscription provider).
const direct = !process.argv.includes("--bridge");
const saveReport = createBenchmarkReportWriter(output);
const calls = [];
const started = performance.now();
const defaultBudget = process.argv.includes("--production-policy") ? questionPreparationBudget(Number(option("--count", cfg.count)), option("--backend", "codex") === "ollama") - 5000 : 240000;
const budget = Number(option("--budget-ms", String(defaultBudget)));
const providerRequest = async (system, prompt, fallback, maxTokens, _provider, _temperature, options = {}) => {
  if (option("--backend", "codex") === "ollama") {
    system = localQuestionSystem;
    prompt = options.localPrompt || prompt;
    options.onPromptSelected?.(prompt);
    if (Number(options.localMaxTokens)>0) maxTokens=Math.min(maxTokens,options.localMaxTokens);
  }
  const stage = /Independently (?:audit|solve)/.test(prompt) ? "review" : /Repair (?:every|only)/.test(prompt) ? "repair" : "draft";
  const timing = { stage, promptChars: prompt.length, maxTokens };
  calls.push(timing);
  const start = performance.now();
  console.log(JSON.stringify({ event: "started", ...timing }));
  try {
    const remaining = budget - (performance.now() - started);
    if (remaining <= 0) throw new Error("Benchmark preparation time budget exhausted");
    const request = direct ? {
      model: option("--model", "qwen2.5:7b"),
      prompt: `${system}\n\nReply with ONLY valid JSON. No markdown fence, no commentary.\n\n${prompt}`,
      format: "json", stream: false, think: false, keep_alive: "10m",
      options: { num_ctx: 8192, temperature: 0.35, num_predict: maxTokens },
    } : { system, prompt, json: true, maxTokens, timeoutMs: Math.max(1, Math.ceil(remaining)), backend: option("--backend", options.bridgeBackend || "codex"), backendOnly: process.argv.includes("--backend") || options.bridgeBackendOnly, modelTier: options.bridgeModelTier || (option("--backend", "") === "ollama-cloud" ? options.preferredQuestionTier || "quality" : undefined), purpose: "lecture-questions" };
    const response = await fetch(direct ? "http://localhost:11434/api/generate" : `${bridgeUrl}/complete`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      signal: benchmarkRequestSignal(remaining, options),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      throw new Error(failure?.error?.message || (typeof failure?.error === "string" ? failure.error : `Provider HTTP ${response.status}`));
    }
    const body = await response.json();
    const raw = direct ? body.response : body.text;
    Object.assign(timing, {
      backend: direct ? request.model : body.backend, model: direct ? request.model : body.model, tier: request.modelTier, responseChars: raw?.length || 0,
      promptTokens: body.prompt_eval_count, outputTokens: body.eval_count,
      promptSeconds: body.prompt_eval_duration / 1e9, outputSeconds: body.eval_duration / 1e9,
      doneReason: body.done_reason,
    });
    const result = parseBridgeJSON(raw);
    timing.result = result;
    if (!result) throw new Error("Malformed JSON response");
    return result;
  } catch (error) {
    timing.error = error.message;
    throw error;
  } finally {
    timing.seconds = Math.round((performance.now() - start) / 100) / 10;
    console.log(JSON.stringify({ event: "finished", ...timing, result: undefined }));
    await saveReport({ calls, elapsedSeconds: (performance.now() - started) / 1000 });
  }
};
// Match healthy production's shared provider ceiling, including draft/review overlap.
const requestGate = createRequestGate(direct ? 1 : 3);
const callAIJSON = (...params) => requestGate(() => providerRequest(...params), params[6]?.signal);
const reviewFile = option("--review-only", "");
const draft = reviewFile ? JSON.parse(await readFile(reviewFile, "utf8")) : null;
const questions = draft?.calls?.filter(call=>call.stage==="draft")
  .flatMap(call=>decodeLocalQuestionWire(call.result)?.questions || []);
const cachedReviewFile = option("--repair-from", "");
const cachedReviews = cachedReviewFile ? JSON.parse(await readFile(cachedReviewFile, "utf8")).calls.filter(call => call.stage === "review") : [];
let cachedIndex = 0;
const reviewAIJSON = cachedReviewFile ? (...params) => {
  if (cachedIndex < cachedReviews.length) return Promise.resolve(cachedReviews[cachedIndex++].result);
  return callAIJSON(...params);
} : callAIJSON;
const resumeFile = option("--resume-from", "");
const resumed = resumeFile ? JSON.parse(await readFile(resumeFile, "utf8")) : null;
const initialQuestions = resumed?.result?.questions || [];
const prepare = process.argv.includes("--prepare");
const requested = Number(option("--count", cfg.count));
let result;
const routed = process.argv.includes("--routed");
if (routed && (direct || !prepare || process.argv.includes("--backend") || process.argv.includes("--bridge-url"))) {
  throw new Error("--routed requires --bridge --prepare with the default local bridge and no pinned backend");
}
if (routed) {
  // The CLI has no browser account. Keep provider cooldowns in memory for this run.
  const cache = new Map();
  Object.defineProperty(globalThis, "localStorage", {configurable:true,value:{
    getItem:key=>cache.get(key)??null,setItem:(key,value)=>cache.set(key,String(value)),removeItem:key=>cache.delete(key),
  }});
}
const route = routed ? await questionPreparationDeps(providerRequest,{excludeBackends:["gemini-api","claude","openrouter","openai"]}) : null;
if (prepare) {
  result = initialQuestions.length >= requested ? { questions: [], incomplete: false } : await prepareObjectiveQuiz({
    lectureTitle: cfg.subject, lectureIdHint: "benchmark-private", blockId: "benchmark-private",
    lectures: [{ id: "benchmark-private", blockId: "benchmark-private", lectureTitle: cfg.subject, chunks: [{ markdown: cfg.lectureText }] }],
    objectives: cfg.objectives, atoms: cfg.atoms || [], exemplars: cfg.examples || [],
    questionCount: Math.max(0, requested - initialQuestions.length), plannedCount: requested, initialQuestions, avoidQuestions: [...(cfg.avoidQuestions || []), ...initialQuestions], avoidStems: [...(cfg.avoidQuestions || []).map(q=>q.stem), ...initialQuestions.map(q => q.stem)], generationVersion: "v2", difficulty: cfg.difficulty || "medium",
    evidenceModel: cfg.evidenceModel || {}, clinicalCorrelateLibrary: cfg.clinicalCorrelateLibrary || [],
  }, {
    ...(process.argv.includes("--production-policy") ? preparationPolicy : {}),
    ...(option("--backend", "codex") === "ollama" ? localPreparationPolicy : {}),
    isLocalPreparation: () => option("--backend", "codex") === "ollama",
    callAIJSON, reviewAIJSON: callAIJSON, repairAIJSON: route?.callAIJSON || callAIJSON, ...route, maxPreparationMs: budget,
    ...(process.argv.includes("--max-attempts") || !process.argv.includes("--production-policy") ? { maxPrepareAttempts: Number(option("--max-attempts", "1")) } : {}),
    skipRepair: !process.argv.includes("--allow-repair"),
    ...(process.argv.includes("--concurrency") ? { prepareConcurrency: Number(option("--concurrency", "1")) } : {}),
  }, progress => console.log(JSON.stringify({ event: "progress", ...progress })));
} else {
  result = reviewFile
    ? await auditGeneratedQuestions(questions || [], { ...cfg, promptProfile: "compact" }, { callAIJSON, reviewAIJSON, skipRepair: !process.argv.includes("--allow-repair") })
    : await generateMcqs(cfg, { ...(process.argv.includes("--production-policy") ? preparationPolicy : {}), callAIJSON, reviewAIJSON:callAIJSON });
}
if (prepare && initialQuestions.length) {
  result.questions = [...initialQuestions, ...(result.questions || [])];
  result.incomplete = result.questions.length < requested;
}
const report = { requested, resumedCount: initialQuestions.length, accepted: result.questions?.length || 0, elapsedSeconds: (performance.now() - started) / 1000, result, calls };
await saveReport(report, { final: true });
console.log(JSON.stringify({ requested: report.requested, accepted: report.accepted, seconds: Math.round(report.elapsedSeconds), error: result.error, output }));
