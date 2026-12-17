import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __setCloudBackendForTests,
  resetCloudStores,
} from "./cloudBase.js";
import * as generatedQuestions from "./generatedQuestions.js";

function fakeBackend() {
  const listeners = new Map();
  const writes = [];
  return {
    writes,
    emit(path, data) {
      listeners.get(path)?.next({ exists: () => data !== undefined, data: () => ({ data }) });
    },
    api: {
      doc: (_db, ...segments) => segments.join("/"),
      onSnapshot: (path, next, error) => { listeners.set(path, { next, error }); return () => listeners.delete(path); },
      setDoc: (path, value) => { writes.push({ path, value }); return Promise.resolve(); },
      serverTimestamp: () => "SERVER_TS",
    },
  };
}

let backend;
beforeEach(() => {
  backend = fakeBackend();
  __setCloudBackendForTests(backend.api);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  resetCloudStores();
  __setCloudBackendForTests(null);
  vi.restoreAllMocks();
});

describe("generated question Firestore sharding", () => {
  it("migrates a legacy pool into bounded documents and persists new questions there", async () => {
    const userId = "generated-shard-user";
    generatedQuestions.read(userId);
    backend.emit(`users/${userId}/kv/rxt-gen-questions`, {
      oldLecture: { generatedAt: "2026-01-01", questions: [{ stem: "An existing question", choices: { A: "one", B: "two" }, correct: "A" }] },
    });
    backend.emit(`users/${userId}/kv/rxt-gen-questions-index-v2`, undefined);

    generatedQuestions.addQuestions(userId, "newLecture", [
      { stem: "First distinct question", choices: { A: "one", B: "two" }, correct: "A", explanation: "a".repeat(145_000) },
      { stem: "Second different question", choices: { A: "three", B: "four" }, correct: "B", explanation: "b".repeat(145_000) },
      { stem: "Third unrelated question", choices: { A: "five", B: "six" }, correct: "A", explanation: "c".repeat(145_000) },
    ]);
    await generatedQuestions.flushPendingWrites();

    const shardWrites = backend.writes.filter(({ path }) => path.includes("rxt-gen-questions-v2%3A"));
    expect(shardWrites.length).toBeGreaterThanOrEqual(2);
    expect(shardWrites.every(({ value }) => new TextEncoder().encode(JSON.stringify(value)).length < 1_048_576)).toBe(true);
    expect(backend.writes.some(({ path }) => path.endsWith("/kv/rxt-gen-questions"))).toBe(false);
    expect(generatedQuestions.questionsForLecture(userId, "oldLecture")).toHaveLength(1);
    expect(generatedQuestions.questionsForLecture(userId, "newLecture")).toHaveLength(3);
  });

  it("keeps every lecture and every question: no 30-lecture or 150-question cap", async () => {
    const userId = "no-evict-user";
    generatedQuestions.read(userId);
    backend.emit(`users/${userId}/kv/rxt-gen-questions`, undefined);
    backend.emit(`users/${userId}/kv/rxt-gen-questions-index-v2`, undefined);
    for (let l = 0; l < 35; l += 1) {
      generatedQuestions.addQuestions(userId, `lec${l}`, [{ stem: `Lecture ${l} unique stem about topic ${l * 7919}`, choices: { A: "x", B: "y" }, correct: "A" }]);
    }
    const word = (n) => n.toString(36).replace(/[0-9]/g, (d) => "qwrtyplkjh"[d]);
    const many = Array.from({ length: 170 }, (_, i) => {
      const words = Array.from({ length: 6 }, (_, k) => word((i + 1) * 7919 + k * 104729 + i * k * 31));
      return { stem: words.join(" "), choices: { A: words[0], B: words[1] }, correct: "A" };
    });
    generatedQuestions.addQuestions(userId, "big", many);
    await generatedQuestions.flushPendingWrites();
    const pool = generatedQuestions.read(userId);
    expect(Object.keys(pool)).toHaveLength(36);
    expect(generatedQuestions.questionsForLecture(userId, "lec0")).toHaveLength(1);
    expect(generatedQuestions.questionsForLecture(userId, "big").length).toBeGreaterThan(150);
    const lastIndex = backend.writes.filter(({ path }) => path.endsWith("rxt-gen-questions-index-v2")).at(-1).value.data;
    expect(Object.values(lastIndex).some((entry) => entry.deleted)).toBe(false);
  });

  it("restores a lecture the old cap marked deleted from its surviving shards, then re-indexes it", async () => {
    const userId = "restore-user";
    const q = { id: "q_old", stem: "An evicted question", choices: { A: "one", B: "two" }, correct: "A" };
    generatedQuestions.read(userId);
    backend.emit(`users/${userId}/kv/rxt-gen-questions`, undefined);
    backend.emit(`users/${userId}/kv/rxt-gen-questions-index-v2`, { evicted: { deleted: true, updatedAt: 1 } });
    generatedQuestions.read(userId); // starts listeners on the evicted shards
    backend.emit(`users/${userId}/kv/rxt-gen-questions-v2%3Aevicted%3A0`, [q]);
    backend.emit(`users/${userId}/kv/rxt-gen-questions-v2%3Aevicted%3A1`, undefined);
    expect(generatedQuestions.questionsForLecture(userId, "evicted")).toEqual([q]);

    generatedQuestions.addQuestions(userId, "other", [{ stem: "A new question elsewhere", choices: { A: "x", B: "y" }, correct: "B" }]);
    await generatedQuestions.flushPendingWrites();
    const lastIndex = backend.writes.filter(({ path }) => path.endsWith("rxt-gen-questions-index-v2")).at(-1).value.data;
    expect(lastIndex.evicted).toEqual(expect.objectContaining({ parts: 1 }));
    expect(lastIndex.evicted.deleted).toBeUndefined();
  });

  it("never marks a lecture deleted just because it was missing from the saved value", async () => {
    const userId = "keep-user";
    generatedQuestions.read(userId);
    backend.emit(`users/${userId}/kv/rxt-gen-questions`, undefined);
    backend.emit(`users/${userId}/kv/rxt-gen-questions-index-v2`, { kept: { parts: 1, generatedAt: "2026-01-01" } });
    // The shard has not loaded, so read() cannot include "kept" yet.
    generatedQuestions.addQuestions(userId, "fresh", [{ stem: "Fresh question text", choices: { A: "x", B: "y" }, correct: "A" }]);
    await generatedQuestions.flushPendingWrites();
    const lastIndex = backend.writes.filter(({ path }) => path.endsWith("rxt-gen-questions-index-v2")).at(-1).value.data;
    expect(lastIndex.kept).toEqual({ parts: 1, generatedAt: "2026-01-01" });
  });
});
