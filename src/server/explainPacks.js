// Writes the "explain it in your own words" prompts for a lecture's concepts,
// inside the cloud question bank job (same providers and spending cap). Each
// batch is written, checked against the slides in code, then reviewed by a
// second call. Finished packs are saved as they come, so a run that stops early
// loses nothing.
import { EXPLAIN_VERSION, PACK_REVIEW_SYSTEM, PACK_SYSTEM, normalizePacks, packPrompt, packReviewPrompt, packStillValid } from "../engine/explain.js";
import { conceptSourceVersion } from "../engine/lectureConcepts.js";

const BATCH = 3;
const PARALLEL = 2;
const MAX_TRIES = 4;
const WRITE_MS = 120_000;
const REVIEW_MS = 60_000;

/**
 * @param {object} args.stored  the lecture's saved record, or null
 * @param {(record: object) => Promise<void>} args.save
 * @returns {{ status: "ready"|"short", ready: number, total: number, built: number, rejected: object[] }}
 */
export async function buildExplainPacks({ concepts = [], lectureText = "", title, stored, callAIJSON, reviewAIJSON, save, deadline = Infinity, now = () => Date.now(), log = () => {} }) {
  const sourceVersion = conceptSourceVersion(lectureText);
  const sameText = stored?.version === EXPLAIN_VERSION && stored.sourceVersion === sourceVersion;
  // Packs of concepts that no longer exist are kept: a memory check may still need them.
  const packs = { ...(stored?.packs || {}) }, tries = sameText ? { ...(stored.tries || {}) } : {}, problems = sameText ? { ...(stored.problems || {}) } : {};
  const usable = (concept) => packs[concept.id] && stored.version === EXPLAIN_VERSION && (sameText || packStillValid(packs[concept.id], lectureText));
  const todo = concepts.filter((concept) => !usable(concept) && (tries[concept.id] || 0) < MAX_TRIES);
  const done = new Set(concepts.filter(usable).map((concept) => concept.id));
  const rejected = [];
  let built = 0, changed = !sameText;
  const record = () => ({ version: EXPLAIN_VERSION, sourceVersion, packs, tries, problems, builtAt: now() });

  // One batch: write, check the quotes in code, then a second call reviews what is left.
  const runBatch = async (batch) => {
    const signal = (ms) => AbortSignal.timeout(Math.min(ms, Math.max(1, deadline - now())));
    const turnedDown = {};
    const drafts = normalizePacks(await callAIJSON(PACK_SYSTEM, packPrompt({ title, concepts: batch, lectureText, problems }), null, 5000, undefined, 0.2, { signal: signal(WRITE_MS) }), { concepts: batch, lectureText, problems: turnedDown });
    const reply = Object.keys(drafts).length ? await reviewAIJSON(PACK_REVIEW_SYSTEM, packReviewPrompt({ concepts: batch, packs: drafts, lectureText }), null, 1500, undefined, 0, { signal: signal(REVIEW_MS) }) : null;
    return { drafts, turnedDown, reviews: Array.isArray(reply?.reviews) ? reply.reviews : [] };
  };

  for (let start = 0; start < todo.length; start += BATCH * PARALLEL) {
    if (deadline - now() < WRITE_MS + REVIEW_MS) break;
    const batches = Array.from({ length: PARALLEL }, (_, index) => todo.slice(start + index * BATCH, start + (index + 1) * BATCH)).filter((batch) => batch.length);
    const results = await Promise.allSettled(batches.map(runBatch));
    results.forEach((result, index) => {
      if (result.status === "rejected") { log("explain prompts: batch failed", result.reason?.message || String(result.reason)); return; }
      const { drafts, reviews, turnedDown } = result.value;
      for (const concept of batches[index]) {
        tries[concept.id] = (tries[concept.id] || 0) + 1;
        const review = reviews.find((row) => row?.id === concept.id);
        if (drafts[concept.id] && review?.approved === true) { packs[concept.id] = drafts[concept.id]; done.add(concept.id); built += 1; delete problems[concept.id]; }
        else {
          problems[concept.id] = drafts[concept.id] ? String(review?.problem || "not reviewed").slice(0, 200) : turnedDown[concept.id] || "no usable reply";
          rejected.push({ id: concept.id, problem: problems[concept.id] });
        }
      }
      changed = true;
    });
    if (changed) { await save(record()); changed = false; }
    const stopped = results.find((result) => result.reason?.questionRouteExhausted);
    if (stopped) throw stopped.reason;
  }
  if (changed) await save(record());
  const waiting = concepts.some((concept) => !done.has(concept.id) && (tries[concept.id] || 0) < MAX_TRIES);
  return { status: waiting ? "short" : "ready", ready: done.size, total: concepts.length, built, rejected };
}
