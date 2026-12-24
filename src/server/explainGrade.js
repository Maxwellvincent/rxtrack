// Grades one written explanation. One call reads all of a concept's answers
// together, so an idea explained in any of them counts.
import { GRADE_SYSTEM, answerText, blankGrade, gradePrompt, normalizeGrade } from "../engine/explain.js";
import { createChainCall, createRoutingState } from "./providerChain.js";

const GRADE_TIMEOUT_MS = 80_000;

/** @returns {Promise<{ grade: object|null, error: string|null, spentUsd: number, calls: number }>} */
export async function gradeExplanation({ pack, attempt, providers, spendCapUsd = Infinity }) {
  if (!answerText(attempt.answers).trim()) return { grade: blankGrade(pack), error: null, spentUsd: 0, calls: 0 };
  const state = createRoutingState({ spendCapUsd });
  const call = createChainCall(providers, state);
  try {
    const raw = await call(GRADE_SYSTEM, gradePrompt({ pack, attempt }), null, 1500, undefined, 0, { signal: AbortSignal.timeout(GRADE_TIMEOUT_MS) });
    return { grade: normalizeGrade(raw, { pack, attempt }), error: null, spentUsd: state.spentUsd, calls: state.calls };
  } catch (error) {
    return { grade: null, error: String(error?.message || error).slice(0, 300), spentUsd: state.spentUsd, calls: state.calls };
  }
}
