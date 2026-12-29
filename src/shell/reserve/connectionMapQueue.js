// Background builds of a lecture's objective connection map, queued when the
// concept map is opened before a map exists. Runs one lecture at a time, off
// the study path: nothing waits on it, and closing the panel does not stop it.
// Like the question reserve it stays off pay-per-call Gemini and off Claude.
import { useSyncExternalStore } from "react";
import { callAIJSON } from "../../aiClient.js";
import { questionPreparationDeps } from "../../questionPreparation.js";
import { prepareObjectiveConnections } from "../../engine/objectiveConnections.js";
import * as relationshipsStore from "../../stores/sourceRelationships.js";

const BATCH = 2;
const queue = [];
const state = new Map(); // lectureId -> "queued" | "building" | "done" | "failed"
const listeners = new Set();
let running = false;
let snapshot = {};

const emit = () => { snapshot = Object.fromEntries(state); listeners.forEach(listener => listener()); };
export const subscribeConnectionMapQueue = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const readConnectionMapQueue = () => snapshot;
export const useConnectionMapQueue = () => useSyncExternalStore(subscribeConnectionMapQueue, readConnectionMapQueue);

/**
 * Queue a map build for these unmapped objectives. `scope` is the lecture
 * view's connection scope ({ blockId, lectureId, objectives, pages }), so the
 * saved map matches the source version the lecture view checks.
 */
export function requestConnectionMap({ userId, scope, objectives, deps = {} }) {
  const lectureId = scope?.lectureId;
  if (!userId || !lectureId || !objectives?.length || !scope.pages?.some(page => page.text?.trim())) return false;
  if (["queued", "building", "done"].includes(state.get(lectureId))) return false;
  state.set(lectureId, "queued");
  queue.push({ userId, scope, objectives, deps });
  emit();
  void drain();
  return true;
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      const lectureId = job.scope.lectureId;
      state.set(lectureId, "building"); emit();
      try {
        const route = job.deps.callAIJSON || (await questionPreparationDeps(callAIJSON, { backgroundReserve:true, excludeBackends: ["ollama-cloud", "gemini-api", "claude"] })).callAIJSON;
        const prepare = job.deps.prepare || prepareObjectiveConnections;
        const save = job.deps.save || relationshipsStore.save;
        let added = 0;
        for (let i = 0; i < job.objectives.length; i += BATCH) {
          const objectives = job.objectives.slice(i, i + BATCH);
          try {
            const bundles = await prepare({ ...job.scope, objectives }, route);
            if (bundles?.length) { await save(job.userId, lectureId, bundles); added += bundles.length; }
          } catch (error) {
            console.warn("Concept map batch:", error?.message || error);
          }
        }
        state.set(lectureId, added ? "done" : "failed");
      } catch (error) {
        console.warn("Concept map:", error?.message || error);
        state.set(lectureId, "failed");
      }
      emit();
    }
  } finally {
    running = false;
  }
}

/** Test helper. */
export function resetConnectionMapQueue() { queue.length = 0; state.clear(); running = false; emit(); }
