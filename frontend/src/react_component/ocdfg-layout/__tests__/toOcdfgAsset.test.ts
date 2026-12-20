import { describe, expect, it } from "vitest";

import { fromBackendDfg, subgraph, toOcdfgAsset } from "../graph";

// order: start → place → complete → end (weights 5, 5, 5); item: start → pick → end (weight 1).
const backend = {
  nodes: [
    { id: "__start__:order", role: "start", object_type: "order" },
    { id: "__end__:order", role: "end", object_type: "order" },
    { id: "__start__:item", role: "start", object_type: "item" },
    { id: "__end__:item", role: "end", object_type: "item" },
    { id: "place order", types: ["order"] },
    { id: "complete order", types: ["order"] },
    { id: "pick item", types: ["item"] },
  ],
  links: [
    { source: "__start__:order", target: "place order", key: "order", weight: 5 },
    { source: "place order", target: "complete order", key: "order", weight: 5 },
    { source: "complete order", target: "__end__:order", key: "order", weight: 5 },
    { source: "__start__:item", target: "pick item", key: "item", weight: 1 },
    { source: "pick item", target: "__end__:item", key: "item", weight: 1 },
  ],
};

describe("toOcdfgAsset", () => {
  it("stores the full graph in the canonical ocdfg schema", () => {
    const asset = toOcdfgAsset(fromBackendDfg(backend));
    expect(asset.schema).toBe("ocdfg");
    expect(asset.version).toBe(1);
    expect(asset.object_types).toEqual(["item", "order"]);
    expect(asset.activities).toEqual(["complete order", "pick item", "place order"]);
    expect(asset.edges).toContainEqual({ source: "__start__:order", target: "place order", object_type: "order" });
    expect(asset.edges).toHaveLength(5);
  });

  it("stores only what the view shows: a hidden type or a weight cut-off drops its arcs and activities", () => {
    const full = fromBackendDfg(backend);
    for (const shown of [subgraph(full, (a) => a.type !== "item"), subgraph(full, (a) => a.weight >= 2)]) {
      const asset = toOcdfgAsset(shown);
      expect(asset.object_types).toEqual(["order"]);
      expect(asset.activities).toEqual(["complete order", "place order"]);
      expect(asset.edges.every((e) => e.object_type === "order")).toBe(true);
      expect(asset.edges).toHaveLength(3);
    }
  });
});
