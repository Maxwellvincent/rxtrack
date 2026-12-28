import { LOCAL_QUESTION_SYSTEM } from './engine/lectureQuestionContext.js';
import { createRequestGate } from "./requestConcurrency.js";
import { questionPreparationCapabilities } from "./llmBridge.js";
import { capacityKind } from "./providerCapacity.js";

export const QUESTION_PREPARATION_BUDGET_MS = 600_000;
export function questionPreparationBudget(count, allowLocalFallback = false) {
  const requested = Math.max(1, Math.floor(Number(count) || 1));
  const perQuestion = allowLocalFallback ? 180_000 : 45_000;
  const ceiling = allowLocalFallback ? 3_600_000 : 900_000;
  return Math.max(QUESTION_PREPARATION_BUDGET_MS, Math.min(ceiling, requested * perQuestion));
}
export const QUESTION_PREPARATION_POLICY = Object.freeze({
  prepareConcurrency: 3,
  prepareBatchSize: 5,
  reviewBatchSize: 5,
  starterBatchSize: 5,
  parallelIndependentReview: true,
  releaseVerifiedFirst: true,
  // Keep the key-hidden solve and the source/objective audit as separate
  // independent calls. The combined one-call review requires a full rewritten
  // rationale for every option and repeatedly rejected entire sound batches
  // when one compact field was missing, leaving Weak Concepts at 0/5. The
  // standard path still fails closed on key mismatch, unsupported evidence,
  // ambiguity, objective mismatch, or insufficient reasoning, and can repair a
  // rejected draft before the next refill.
  blindSourceReview: false,
  prepareSpareCandidates: 0,
  continueAfterEmptyRounds: true,
  maxEmptyRounds: 2,
  integrationAlternative: true,
  focusedRefill: true,
});
export const LOCAL_QUESTION_PREPARATION_POLICY = Object.freeze({
  prepareConcurrency: 1,
  prepareBatchSize: 3,
  starterBatchSize: 3,
  reviewBatchSize: 3,
  prepareSpareCandidates: 0,
  parallelIndependentReview: false,
});

const LIMIT_KEY = "rxt_codex_lecture_limit_until";
const LIMIT_AT_KEY = "rxt_codex_lecture_limit_at";
const RECHECK_MS = 15 * 60_000;
let limitedUntil = 0;
let limitedAt = 0;
const cloudLimitErrors = new Map();
// Remote reasoning providers can safely prepare separate lecture slots in parallel.
// Local Ollama retains its own single-flight gate below.
const preparationRequestGate=createRequestGate(3);
const localRequestGate=createRequestGate(1);

export function isCodexUsageLimit(error) {
  return /(?:hit|reached|exceeded|exhausted).{0,40}(?:usage|rate|quota|limit)|(?:usage|rate)[ -]?limit|quota.{0,30}(?:exceeded|exhausted)|resource_exhausted/i.test(String(error?.message || error));
}

export function isRetryableQuestionProviderFailure(error) {
  return Boolean(capacityKind(error)) || /(?:timeout|timed out|deadline|network|connection|disconnected|unavailable|empty reply|returned no text|not valid or repairable json|invalid json|bridge 5\d\d|local bridge did not complete)/i.test(String(error?.message || error));
}

function limitDeadline() {
  try { return Math.max(limitedUntil, Number(localStorage.getItem(LIMIT_KEY)) || 0); }
  catch { return limitedUntil; }
}

function recordLimit(error) {
  const match = String(error?.message || error).match(/(?:retry|try again|reset)\s+(?:after|in)\s+(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i);
  const unit = match?.[2]?.toLowerCase();
  const delay = match ? Number(match[1]) * (unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1000) : RECHECK_MS;
  limitedAt = Date.now();
  limitedUntil = limitedAt + Math.max(1000, delay);
  try { localStorage.setItem(LIMIT_KEY, String(limitedUntil)); localStorage.setItem(LIMIT_AT_KEY,String(limitedAt)); } catch { /* memory fallback */ }
}

export function resetQuestionProviderLimit() {
  limitedUntil = 0;limitedAt = 0;
  cloudLimitErrors.clear();
  try { localStorage.removeItem(LIMIT_KEY);localStorage.removeItem(LIMIT_AT_KEY); } catch { /* optional storage */ }
}

// Codex writes and independently reviews by default. A genuine usage-limit
// response switches both requests together. Local Ollama remains available when
// both subscription and cloud capacity are exhausted; all reviews still run.
export async function questionPreparationDeps(callAIJSON, { allowCodexFallback = true, excludeBackends = [] } = {}) {
  // Background reserve building passes ["gemini-api"] so it never spends
  // pay-per-call credit; quizzes the learner starts keep the full chain.
  const excluded = new Set(excludeBackends);
  const capability = await questionPreparationCapabilities();
  let recordedAt=limitedAt;
  try {recordedAt=Math.max(recordedAt,Number(localStorage.getItem(LIMIT_AT_KEY)) || 0);}catch{/* optional local storage */}
  const readyAt=Number(capability?.codexReadyAt) || 0;
  if(limitDeadline()>Date.now() && readyAt>recordedAt && (recordedAt || readyAt>Date.now()-60000))resetQuestionProviderLimit();
  const cloudAvailable = capability?.writer === "ollama-cloud" || capability?.fallbackWriter === "ollama-cloud";
  const advertisedCloudTiers = [...new Set((capability?.cloudTiers || [{ tier: "routine" }])
    .map(entry => entry.tier).filter(tier => ["routine", "escalation", "quality"].includes(tier)))];
  // Difficult lecture-question work benefits from the dedicated reasoning model.
  // Keep the cheaper routine model and the escalation model as capacity fallbacks.
  const cloudTiers = ["quality", "routine", "escalation"].filter(tier => advertisedCloudTiers.includes(tier));
  const remoteFallbacks = [...new Set(capability?.fallbackWriters || [])]
    .filter(provider => ["claude", "openrouter", "openai"].includes(provider) && !excluded.has(provider));
  // Gemini (fast, paid) is tried after Ollama Cloud and before Codex, which
  // averages ~50 seconds a call and shares the development quota.
  const geminiAvailable = !excluded.has("gemini-api") && (capability?.geminiWriter === "gemini-api" || (capability?.fallbackWriters || []).includes("gemini-api"));
  const localAvailable = capability?.localWriter === "ollama" || capability?.writer === "ollama";
  const codexAvailable = capability?.writer === "codex" || capability?.reviewer === "codex";
  if ((!cloudAvailable && !localAvailable && !codexAvailable && !geminiAvailable) || !["codex", "ollama-cloud", "ollama"].includes(capability?.reviewer)) {
    throw new Error("Lecture question provider route is unavailable. Check the bridge connection and available models, then reload RXTrack.");
  }
  const gate=preparationRequestGate;
  const routed = async (...params) => {
    const options = params[6] || {};
    const primaryCloudTier = options.preferredQuestionTier === "escalation" && cloudTiers.includes("escalation") ? "escalation" : "quality";
    const requestCloudTiers = [primaryCloudTier,...cloudTiers.filter(tier=>tier!==primaryCloudTier)].filter(tier=>cloudTiers.includes(tier));
    const deadline = options.timeoutMs ? Date.now() + Number(options.timeoutMs) : null;
    const call = (backend, tier = "routine") => (backend === "ollama" ? localRequestGate : gate)(() => {
      options.signal?.throwIfAborted();
      const remaining = deadline === null ? null : deadline - Date.now();
      if (remaining !== null && remaining <= 0) throw new Error("Question preparation deadline exceeded before provider fallback");
      const args = [...params];
      const selectedPrompt = backend === 'ollama' && options.localPrompt ? options.localPrompt : args[1];
      args[1] = selectedPrompt;
      if (backend === 'ollama') args[0] = LOCAL_QUESTION_SYSTEM;
      options.onPromptSelected?.(selectedPrompt);
      if (backend === 'ollama' && Number(options.localMaxTokens)>0) args[3]=Math.min(Number(args[3]) || 8000,Number(options.localMaxTokens));
      const { localPrompt: _localPrompt, onPromptSelected: _onPromptSelected, localMaxTokens: _localMaxTokens, ...transportOptions } = options;
      args[6] = {
        ...transportOptions,
        ...(remaining === null ? {} : { timeoutMs: remaining }),
        bridgeBackend: backend,
        bridgeBackendOnly: true,
        bridgeOnly: true,
        bridgePurpose: "lecture-questions",
        ...(backend === "ollama-cloud" ? { bridgeModelTier: tier } : {}),
      };
      const model = backend === "ollama-cloud" ? capability?.cloudTiers?.find(entry => entry.tier === tier)?.model
        : backend === "gemini-api" ? capability?.geminiModel : capability?.localModel;
      options.onProviderEvent?.({ provider: backend, ...(backend !== "codex" && model ? { model } : {}) });
      return callAIJSON(...args);
    }, options.signal);
    const exhausted = error => {
      const failure=error instanceof Error ? error : new Error(String(error));
      failure.questionRouteExhausted=true;
      return failure;
    };
    let geminiTried = false;
    const geminiCall = async () => {
      geminiTried = true;
      const paused = cloudLimitErrors.get("gemini-api");
      if (paused && Date.now() < paused.retryAt) throw paused;
      try {
        const result = await call("gemini-api");
        cloudLimitErrors.delete("gemini-api");
        return result;
      } catch (error) {
        options.signal?.throwIfAborted();
        if (capacityKind(error)) cloudLimitErrors.set("gemini-api", Object.assign(error instanceof Error ? error : new Error(String(error)), {
          retryAt: Math.max(Number(error?.retryAt) || 0, Date.now() + RECHECK_MS),
        }));
        throw error;
      }
    };
    const fallbackCall = async () => {
      let lastError = null;
      if (geminiAvailable && !geminiTried) {
        try { return await geminiCall(); }
        catch (error) { lastError = error; }
      }
      for (const tier of cloudAvailable ? requestCloudTiers : []) {
        const paused = cloudLimitErrors.get(tier);
        if (paused && Date.now() < paused.retryAt) { lastError = paused; continue; }
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const result = await call("ollama-cloud", tier);
            cloudLimitErrors.delete(tier);
            return result;
          }
          catch (error) {
            options.signal?.throwIfAborted();
            if (capacityKind(error)) {
              lastError = Object.assign(error instanceof Error ? error : new Error(String(error)), {
                retryAt: Math.max(Number(error?.retryAt) || 0, Date.now() + RECHECK_MS),
              });
              cloudLimitErrors.set(tier, lastError);
              break;
            }
            lastError = error;
            if (attempt || !/empty reply|returned no text|not valid or repairable json|invalid json/i.test(String(error?.message || error))) break;
          }
        }
      }
      for (const provider of remoteFallbacks) {
        const paused = cloudLimitErrors.get(provider);
        if (paused && Date.now() < paused.retryAt) { lastError = paused; continue; }
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const result = await call(provider);
            cloudLimitErrors.delete(provider);
            return result;
          } catch (error) {
            options.signal?.throwIfAborted();
            lastError = error;
            if (capacityKind(error)) {
              lastError = Object.assign(error instanceof Error ? error : new Error(String(error)), {
                retryAt: Math.max(Number(error?.retryAt) || 0, Date.now() + RECHECK_MS),
              });
              cloudLimitErrors.set(provider, lastError);
              break;
            }
            if (attempt || !/empty reply|returned no text|not valid or repairable json|invalid json/i.test(String(error?.message || error))) break;
          }
        }
      }
      if (localAvailable) return call("ollama").catch(error => { throw exhausted(error); });
      throw exhausted(lastError || [...cloudLimitErrors.values()].at(-1) || new Error("No fallback question model is available."));
    };
    // Integration requests prefer the configured escalation tier; other requests
    // keep DeepSeek quality as primary when the user's
    // Ollama Cloud plan advertises it. Codex remains a strong fallback; local
    // Ollama is last, rather than slowing every request merely by being installed.
    if (cloudAvailable && cloudTiers.includes(primaryCloudTier) && !(cloudLimitErrors.get(primaryCloudTier)?.retryAt > Date.now())) {
      try { return await call("ollama-cloud", primaryCloudTier); }
      catch (error) {
        options.signal?.throwIfAborted();
        if (capacityKind(error)) cloudLimitErrors.set(primaryCloudTier, Object.assign(error instanceof Error ? error : new Error(String(error)), {
          retryAt: Math.max(Number(error?.retryAt) || 0, Date.now() + RECHECK_MS),
        }));
        // Any other provider failure (HTTP 4xx/5xx, unknown model, bad
        // reply) falls through to the next route; only a cancel stops here.
      }
    }
    // Exam preparation can explicitly isolate the user's Codex development
    // quota. With Ollama Cloud configured, stay on its named tiers and then
    // local Ollama instead of silently consuming Codex after a cloud failure.
    if (geminiAvailable) {
      try { return await geminiCall(); }
      catch (error) { options.signal?.throwIfAborted(); }
    }
    if (cloudAvailable && !allowCodexFallback) return fallbackCall();
    if (!codexAvailable || Date.now() < limitDeadline()) return fallbackCall();
    try { return await call("codex"); }
    catch (error) {
      options.signal?.throwIfAborted();
      const usageLimited = isCodexUsageLimit(error);
      if (usageLimited) recordLimit(error);
      try { return await fallbackCall(); }
      catch(cloudError){
        if (usageLimited && !/^Codex usage limit reached\./i.test(cloudError.message)) cloudError.message=`Codex usage limit reached. ${cloudError.message}`;
        throw cloudError;
      }
    }
  };
  return {
    ...QUESTION_PREPARATION_POLICY,
    callAIJSON: routed, reviewAIJSON: routed,
    // Give rejected drafts a different writer when both capable tiers exist.
    // Keep the original review route, provider cooldowns and shared deadline.
    repairAIJSON: (...params) => {
      if (cloudAvailable && cloudTiers.includes("quality") && cloudTiers.includes("escalation")) {
        const options = params[6] || {};
        params[6] = { ...options, preferredQuestionTier: options.preferredQuestionTier === "escalation" ? "quality" : "escalation" };
      }
      return routed(...params);
    },
    localFallbackAvailable: localAvailable,
    preparationPolicy: () => localAvailable
      && (!codexAvailable || Date.now() < limitDeadline())
      && (!cloudAvailable || cloudTiers.every(tier => cloudLimitErrors.has(tier)))
      && remoteFallbacks.every(provider => cloudLimitErrors.has(provider))
      ? LOCAL_QUESTION_PREPARATION_POLICY : QUESTION_PREPARATION_POLICY,
    isLocalPreparation: () => localAvailable
      && (!codexAvailable || Date.now() < limitDeadline())
      && (!cloudAvailable || cloudTiers.every(tier => cloudLimitErrors.has(tier)))
      && remoteFallbacks.every(provider => cloudLimitErrors.has(provider)),
    ...(!cloudAvailable && (Date.now() < limitDeadline() || !codexAvailable) ? LOCAL_QUESTION_PREPARATION_POLICY : {}),
    // Allow reviewed replacement waves to finish in the background. Smaller
    // batches reduce per-call output and release verified questions sooner.
    // This is a shared ceiling, not a fresh timeout for each request.
    maxPreparationMs: QUESTION_PREPARATION_BUDGET_MS,
  };
}

// Counts refer only to independently accepted items; active calls are not ready questions.
export function questionPreparationStatus(progress) {
  const calls = progress?.diagnostics?.calls || [];
  const running = calls.filter(call => call.status === "running");
  const drafts = running.filter(call => call.stage === "draft").length;
  const reviews = running.length - drafts;
  const stages = [drafts ? `Writing ${drafts} batch${drafts === 1 ? "" : "es"}` : "", reviews ? `Checking ${reviews} batch${reviews === 1 ? "" : "es"}` : ""].filter(Boolean);
  const activity = stages.join(" · ") || "Preparing remaining questions";
  if (running.some(call => call.provider === "ollama")) return `Local Ollama · ${activity}`;
  if (running.some(call => call.provider === "gemini-api")) return `Gemini · ${activity}`;
  if (running.some(call => call.provider === "ollama-cloud" && /^deepseek/i.test(call.model || ""))) return `DeepSeek · ${activity}`;
  if (running.some(call => call.provider === "ollama-cloud" && /^kimi/i.test(call.model || ""))) return `Kimi · ${activity}`;
  return activity;
}
