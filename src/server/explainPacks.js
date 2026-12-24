// Writes the "explain it in your own words" prompts for a lecture's concepts,
// inside the cloud question bank job (same providers and spending cap). Each
// batch is written, checked against the slides in code, then reviewed by a
// second call. Finished packs are saved as they come, so a run that stops early
// loses nothing.
import { EXPLAIN_VERSION, PACK_REVIEW_SYSTEM, PACK_SYSTEM, normalizePacks, packPrompt, packReviewPrompt, packStillValid } from "../engine/explain.js";
import { conceptSourceVersion } from "../engine/lectureConcepts.js";

const BATCH = 4;
const MAX_TRIES = 4;
const BATCH_RESERVE_MS = 150_000;

/**
 * @param {object} args.stored  the lecture's saved record, or null
 * @param {(record: object) => Promise<void>} args.save
 * @returns {{ status: "ready"|"short", ready: number, total: number, built: number, rejected: object[] }}
 */
export async function buildExplainPacks({ concepts = [], lectureText = "", title, stored, callAIJSON, reviewAIJSON, save, deadline = Infinity, now = () => Date.now(), log = () => {} }) {
  const sourceVersion = conceptSourceVersion(lectureText);
  const sameText = stored?.version === EXPLAIN_VERSION && stored.sourceVersion === sourceVersion;
  // Packs of concepts that no longer exist are kept: a memory check may still need them.
  const packs = { ...(stored?.packs || {}) }, tries = sameText ? { ...(stored.tries || {}) } : {};
  const usable = (concept) => packs[concept.id] && (sameText || packStillValid(packs[concept.id], lectureText));
  const todo = concepts.filter((concept) => !usable(concept) && (tries[concept.id] || 0) < MAX_TRIES);
  const done = new Set(concepts.filter(usable).map((concept) => concept.id));
  const rejected = [];
  let built = 0, changed = !sameText;
  const record = () => ({ version: EXPLAIN_VERSION, sourceVersion, packs, tries, builtAt: now() });

  for (let start = 0; start < todo.length; start += BATCH) {
    if (deadline - now() < BATCH_RESERVE_MS) break;
    const batch = todo.slice(start, start + BATCH);
    const signal = AbortSignal.timeout(Math.min(140_000, Math.max(1, deadline - now())));
    let drafts, reviews;
    try {
      drafts = normalizePacks(await callAIJSON(PACK_SYSTEM, packPrompt({ title, concepts: batch, lectureText }), null, 6000, undefined, 0.2, { signal }), { concepts: batch, lectureText });
      reviews = Object.keys(drafts).length ? (await reviewAIJSON(PACK_REVIEW_SYSTEM, packReviewPrompt({ concepts: batch, packs: drafts, lectureText }), null, 1500, undefined, 0, { signal }))?.reviews : [];
    } catch (error) {
      if (error?.questionRouteExhausted) throw error;
      log("explain prompts: batch failed", error?.message || String(error));
      continue;
    }
    for (const concept of batch) {
      tries[concept.id] = (tries[concept.id] || 0) + 1;
      const review = (Array.isArray(reviews) ? reviews : []).find((row) => row?.id === concept.id);
      if (drafts[concept.id] && review?.approved === true) { packs[concept.id] = drafts[concept.id]; done.add(concept.id); built += 1; }
      else rejected.push({ id: concept.id, problem: drafts[concept.id] ? String(review?.problem || "not reviewed").slice(0, 200) : "quotes or big ideas missing" });
    }
    changed = true;
    await save(record());
    changed = false;
  }
  if (changed) await save(record());
  const waiting = concepts.some((concept) => !done.has(concept.id) && (tries[concept.id] || 0) < MAX_TRIES);
  return { status: waiting ? "short" : "ready", ready: done.size, total: concepts.length, built, rejected };
}
