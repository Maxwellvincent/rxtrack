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

it("saves custom intervals and defaults to 5 min, 15 min, 1 d …", async () => {
  expect(store.settings.read(null).minutes).toEqual([5, 15, 1440, 4320, 10080, 20160]);
  await store.settings.save(null, [10, 20]);
  expect(store.settings.read(null).minutes).toEqual([10, 20]);
});

it("splits checks into due and upcoming, soonest first, skipping finished ones", () => {
  const q = recallQueue({ a: { dueAt: 300 }, b: { dueAt: 100 }, c: { dueAt: 200 }, d: { dueAt: null, done: true } }, 200);
  expect(q.due.map(e => e.dueAt)).toEqual([100, 200]);
  expect(q.upcoming.map(e => e.dueAt)).toEqual([300]);
});
