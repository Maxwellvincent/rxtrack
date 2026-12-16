import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../aiClient.js", () => ({ callAIJSON: vi.fn() }));
vi.mock("../../questionPreparation.js", () => ({ questionPreparationDeps: vi.fn() }));
vi.mock("../../stores/sourceRelationships.js", () => ({ save: vi.fn() }));

const { readConnectionMapQueue, requestConnectionMap, resetConnectionMapQueue } = await import("./connectionMapQueue.js");

const scope = { lectureId: "L1", blockId: "B", objectives: [], pages: [{ page: 1, text: "source text" }] };
const objectives = [{ id: "a" }, { id: "b" }, { id: "c" }];

beforeEach(() => resetConnectionMapQueue());

it("builds an unmapped lecture once, two objectives per batch, and saves what was reviewed", async () => {
  const prepare = vi.fn(async ({ objectives: batch }) => batch.map((objective) => ({ id: objective.id })));
  const save = vi.fn(async () => {});
  const deps = { callAIJSON: vi.fn(), prepare, save };
  expect(requestConnectionMap({ userId: "u", scope, objectives, deps })).toBe(true);
  expect(requestConnectionMap({ userId: "u", scope, objectives, deps })).toBe(false);
  await vi.waitFor(() => expect(readConnectionMapQueue().L1).toBe("done"));
  expect(prepare.mock.calls.map(([cfg]) => cfg.objectives.map((o) => o.id))).toEqual([["a", "b"], ["c"]]);
  expect(save).toHaveBeenCalledTimes(2);
});

it("skips lectures without source text and marks a build that saves nothing as failed", async () => {
  expect(requestConnectionMap({ userId: "u", scope: { ...scope, pages: [] }, objectives })).toBe(false);
  const deps = { callAIJSON: vi.fn(), prepare: vi.fn(async () => { throw new Error("route down"); }), save: vi.fn() };
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  requestConnectionMap({ userId: "u", scope, objectives, deps });
  await vi.waitFor(() => expect(readConnectionMapQueue().L1).toBe("failed"));
  expect(deps.save).not.toHaveBeenCalled();
  warn.mockRestore();
});
