import { describe, expect, it } from "vitest";
import { conceptGroups, conceptMapModel, ringLayout, MAX_LINKS_PER_NODE } from "./conceptMap.js";

const concept = (id, status = "unseen", code = "") => ({ id, code, text: `Objective ${id}`, status });
const group = (id, pages, extra = {}) => ({ objective: { id }, mapped: pages.length > 0, connections: pages.map((page, index) => ({ id: `${id}-c${index}`, label: `${id} link ${index}`, page, practiceState: "unseen", learning: { prerequisiteIds: index ? [`${id}-c0`] : [] }, ...extra })) });

describe("conceptMapModel", () => {
  it("places every objective and links objectives taught on the same page", () => {
    const model = conceptMapModel({
      concepts: [concept("a", "solid"), concept("b", "weak"), concept("c")],
      map: [group("a", [2, 3]), group("b", [3]), group("c", [])],
    });
    expect(model.mapped).toBe(true);
    expect(model.nodes.map((node) => [node.id, node.index, node.status])).toEqual([["a", 1, "solid"], ["b", 2, "weak"], ["c", 3, "unseen"]]);
    expect(model.edges).toEqual([{ from: "a", to: "b", pages: [3] }]);
    expect(model.nodes[0].connections[1]).toMatchObject({ label: "a link 1", buildsOn: ["a link 0"] });
  });

  it("keeps the picture readable by capping links per objective", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const model = conceptMapModel({ concepts: ids.map((id) => concept(id)), map: ids.map((id) => group(id, [1])) });
    const degree = (id) => model.edges.filter((edge) => edge.from === id || edge.to === id).length;
    expect(Math.min(...ids.map(degree))).toBeGreaterThan(0);
    expect(model.edges.length).toBeLessThan(15);
    expect(ids.every((id) => degree(id) <= MAX_LINKS_PER_NODE)).toBe(true);
  });

  it("reports no map when nothing is stored", () => {
    expect(conceptMapModel({ concepts: [concept("a")], map: [] })).toMatchObject({ mapped: false, edges: [] });
  });
});

describe("ringLayout", () => {
  it("centres one node and rings the rest inside the box", () => {
    expect(ringLayout(1)).toEqual([{ x: 180, y: 180 }]);
    const ring = ringLayout(4);
    expect(ring[0]).toEqual({ x: 180, y: 34 });
    expect(ring.every((point) => point.x >= 0 && point.x <= 360 && point.y >= 0 && point.y <= 360)).toBe(true);
  });
});

describe("conceptGroups", () => {
  const concepts = [concept("a", "weak", "BIOC.1.1"), concept("b", "solid", "BIOC.1.2"), concept("c", "shaky", "BIOC.2.1")];
  it("groups by Lecture Companion unit when units exist", () => {
    expect(conceptGroups(concepts, [{ title: "Heme", objectiveIds: ["a", "c"] }])).toEqual([
      { title: "Heme", concepts: [concepts[0], concepts[2]] },
      { title: "Other objectives", concepts: [concepts[1]] },
    ]);
  });
  it("falls back to code prefixes, then one group", () => {
    expect(conceptGroups(concepts).map((item) => item.title)).toEqual(["BIOC.1", "BIOC.2"]);
    expect(conceptGroups([concept("x")]).map((item) => item.title)).toEqual(["Main concepts"]);
  });
});
