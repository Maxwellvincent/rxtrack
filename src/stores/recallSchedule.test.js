import { beforeEach, expect, it, vi } from "vitest";
const memory = new Map();
vi.stubGlobal("localStorage", { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: k => memory.delete(k), clear: () => memory.clear(), key: i => [...memory.keys()][i] ?? null, get length() { return memory.size; } });
const store = await import("./recallSchedule.js");
const { recallQueue } = await import("../shell/features/lectures/useRecallDue.js");

beforeEach(() => memory.clear());

it("indexes, removes and prunes unit recall entries", async () => {
  await store.setEntry(null, "L1", "u1", { unitTitle: "Narcolepsy", lectureTitle: "NB 62", dueAt: 100, step: 0, done: false });
  await store.setEntry(null, "L1", "u2", { unitTitle: "OSA", lectureTitle: "NB 62", dueAt: 300, step: 1, done: false });
  await store.setEntry(null, "L2", "u1", { unitTitle: "Stroke", lectureTitle: "NB 63", dueAt: 200, step: 0, done: false });
  expect(Object.keys(store.read(null).entries).sort()).toEqual(["L1:u1", "L1:u2", "L2:u1"]);
  await store.pruneLecture(null, "L1", ["u2"]);
  expect(Object.keys(store.read(null).entries).sort()).toEqual(["L1:u2", "L2:u1"]);
  await store.setEntry(null, "L2", "u1", null);
  expect(Object.keys(store.read(null).entries)).toEqual(["L1:u2"]);
});

it("saves custom intervals and defaults to one check at 15 min", async () => {
  expect(store.settings.read(null).minutes).toEqual([15]);
  await store.settings.save(null, [10, 20]);
  expect(store.settings.read(null).minutes).toEqual([10, 20]);
});

it("keeps explain checks when units change, and offers five of today's after the timed checks", async () => {
  await store.setEntry(null, "L1", "explain:c1", { kind: "explain", dueAt: 100 });
  await store.pruneLecture(null, "L1", []);
  expect(Object.keys(store.read(null).entries)).toEqual(["L1:explain:c1"]);
  const now = new Date(2026, 11, 24, 9).getTime();
  const explain = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`e${i}`, { kind: "explain", dueAt: now + 3600000 }]));
  const q = recallQueue({ ...explain, later: { kind: "explain", dueAt: now + 3 * 86400000 }, unit: { dueAt: now - 1 } }, now);
  expect(q.due.map((e) => e.kind || "unit")).toEqual(["unit", ...Array(5).fill("explain")]);
  expect(q.upcoming).toEqual([]);
});

it("splits checks into due and upcoming, soonest first, skipping finished ones", () => {
  const q = recallQueue({ a: { dueAt: 300 }, b: { dueAt: 100 }, c: { dueAt: 200 }, d: { dueAt: null, done: true } }, 200);
  expect(q.due.map(e => e.dueAt)).toEqual([100, 200]);
  expect(q.upcoming.map(e => e.dueAt)).toEqual([300]);
});
