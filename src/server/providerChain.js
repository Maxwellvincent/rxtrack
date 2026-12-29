// Server-side AI routing for the cloud question bank. Keys never leave the
// Cloud Function: each provider is a function that receives them from Firebase
// secrets. A provider that answers 429/402/usage-limit is paused (honouring
// Retry-After when given) and the next one in the chain is tried, so one
// exhausted plan never hammers the API or stalls the whole job.
import { capacityKind, retryAfterMs } from "../providerCapacity.js";
import { parseBridgeJSON } from "../llmBridge.js";

// USD per million tokens. Same figures the Mac llm-bridge uses for its cost log.
export const MODEL_PRICES = [
  [/deepseek-v4-pro/i, { input: 1.32, output: 3.96 }],
  [/gemma4/i, { input: 0.14, output: 0.40 }],
  [/kimi-k3/i, { input: 0.95, output: 4.0 }],
  [/haiku/i, { input: 1, output: 5 }],
  [/sonnet/i, { input: 3, output: 15 }],
  [/claude|opus/i, { input: 5, output: 25 }],
];
const DEFAULT_PRICE = { input: 3, output: 15 };
export function callCostUsd(model, inputTokens = 0, outputTokens = 0) {
  const price = MODEL_PRICES.find(([pattern]) => pattern.test(String(model || "")))?.[1] || DEFAULT_PRICE;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}
const estimateTokens = (text) => Math.ceil(String(text || "").length / 4);
const DEFAULT_CAPACITY_PAUSE_MS = 10 * 60_000;

/** One HTTP call to Ollama Cloud's chat API (same request shape as the Mac bridge). */
export function ollamaCloudProvider({ model, apiKey, url = "https://ollama.com/api/chat", fetchImpl = fetch }) {
  return {
    name: `ollama-cloud:${model}`,
    provider: "ollama-cloud",
    model,
    async complete({ system, prompt, maxTokens, temperature, signal }) {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${String(apiKey() || "").trim()}` },
        body: JSON.stringify({
          model, stream: false, think: false, format: "json",
          messages: [{ role: "system", content: system || "" }, { role: "user", content: prompt || "" }],
          options: { temperature: temperature ?? 0.35, num_predict: Math.max(1000, Number(maxTokens) || 8000) },
        }),
        signal,
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
        const error = new Error(`ollama-cloud HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        error.retryAfter = response.headers?.get?.("retry-after");
        throw error;
      }
      const payload = await response.json();
      const text = payload?.message?.content || "";
      if (!text.trim()) throw new Error("ollama-cloud empty reply");
      return { text, inputTokens: Number(payload.prompt_eval_count) || estimateTokens(system) + estimateTokens(prompt), outputTokens: Number(payload.eval_count) || estimateTokens(text) };
    },
  };
}

/** Anthropic Messages API, used only as the backup when Ollama Cloud is unavailable. */
export function anthropicProvider({ model, apiKey, baseUrl = "https://api.anthropic.com", fetchImpl = fetch }) {
  return {
    name: `anthropic:${model}`,
    provider: "anthropic",
    model,
    async complete({ system, prompt, maxTokens, temperature, signal }) {
      const response = await fetchImpl(`${baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": String(apiKey() || "").trim(), "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model, max_tokens: Math.max(1000, Number(maxTokens) || 8000), temperature: temperature ?? 0.35,
          system: `${system || ""}\nReturn only valid JSON.`, messages: [{ role: "user", content: prompt || "" }],
        }),
        signal,
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
        const error = new Error(`anthropic HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        error.retryAfter = response.headers?.get?.("retry-after");
        throw error;
      }
      const payload = await response.json();
      const text = (payload?.content || []).filter((part) => part.type === "text").map((part) => part.text).join("");
      if (!text.trim()) throw new Error("anthropic empty reply");
      return { text, inputTokens: Number(payload?.usage?.input_tokens) || estimateTokens(prompt), outputTokens: Number(payload?.usage?.output_tokens) || estimateTokens(text) };
    },
  };
}

/**
 * Shared state for every chain in one job: provider pauses and money spent.
 * `spendCapUsd` is what this job may still spend; a call is refused once reached.
 */
export function createRoutingState({ spendCapUsd = Infinity, now = () => Date.now() } = {}) {
  return { pausedUntil: new Map(), spentUsd: 0, calls: 0, spendCapUsd, now, failures: {} };
}

export class SpendCapReached extends Error {
  constructor(spent, cap) {
    super(`Daily question-bank spending cap reached ($${spent.toFixed(2)} of $${cap.toFixed(2)}).`);
    this.code = "SPEND_CAP"; this.questionRouteExhausted = true;
  }
}

/**
 * A callAIJSON-compatible function (system, prompt, fallback, maxTokens,
 * provider, temperature, options) that tries each provider in order.
 */
export function createChainCall(providers, state) {
  return async (system, prompt, _fallback, maxTokens, _explicitProvider, temperature, options = {}) => {
    let lastError = null;
    const failures = [];
    const route = options.preferredQuestionTier === "escalation"
      ? [...providers].sort((a,b) => Number(b.tier === "escalation") - Number(a.tier === "escalation"))
      : providers;
    for (const provider of route) {
      if (state.spentUsd >= state.spendCapUsd) throw new SpendCapReached(state.spentUsd, state.spendCapUsd);
      if ((state.pausedUntil.get(provider.name) || 0) > state.now()) continue;
      options.signal?.throwIfAborted?.();
      try {
        options.onProviderEvent?.({ provider: provider.provider, model: provider.model });
        const result = await provider.complete({ system, prompt, maxTokens, temperature, signal: options.signal });
        state.calls += 1;
        state.spentUsd += callCostUsd(provider.model, result.inputTokens, result.outputTokens);
        return parseBridgeJSON(result.text);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        lastError = error;
        failures.push(`${provider.name}: ${String(error?.message || error).slice(0, 240)}`);
        const kind = capacityKind(error);
        state.failures[kind || "error"] = (state.failures[kind || "error"] || 0) + 1;
        if (kind) state.pausedUntil.set(provider.name, state.now() + (error.retryAfter ? retryAfterMs(error.retryAfter, state.now()) : DEFAULT_CAPACITY_PAUSE_MS));
      }
    }
    const error = new Error(`All cloud question providers failed${failures.length ? `: ${failures.join(" | ")}` : lastError ? `: ${lastError.message}` : " (all paused for capacity)"}`);
    error.questionRouteExhausted = true;
    throw error;
  };
}
