// Sends one chat request to Ollama Cloud through the same provider code the
// cloud question bank uses (src/server/providerChain.js, bundled into
// functions/lib/questionEngine.cjs) and prints the reply.
//
// The key is never read from code: put OLLAMA_API_KEY in functions/.secret.local
// (the Firebase emulator's local secrets file), then from the repo root run:
//   node scripts/build-functions-engine.mjs && node --env-file=functions/.secret.local functions/scripts/ollama-smoke.mjs
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { ollamaCloudProvider } = require("../lib/questionEngine.cjs");

if (!process.env.OLLAMA_API_KEY) {
  console.error("OLLAMA_API_KEY is not set. Save it in functions/.secret.local and run with --env-file.");
  process.exit(1);
}
const model = process.argv[2] || "glm-5.3-flash";
const provider = ollamaCloudProvider({ model, apiKey: () => process.env.OLLAMA_API_KEY });
try {
  const result = await provider.complete({
    system: "You are a concise medical tutor.",
    prompt: 'In one sentence, what does ALA synthase do? Reply as JSON: {"answer": "..."}',
    maxTokens: 400,
  });
  console.log(`model: ${model}`);
  console.log(`reply: ${result.text}`);
  console.log(`tokens: ${result.inputTokens} in, ${result.outputTokens} out`);
} catch (error) {
  const status = String(error.message).match(/HTTP (\d+)/)?.[1];
  const hint = { 401: "key wrong or missing", 402: "model not in your Ollama plan", 404: "model name wrong", 429: "usage limit reached" }[status];
  console.error(`Request failed: ${error.message}${hint ? ` (${hint})` : ""}`);
  process.exit(1);
}
