// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import type { DeviationArc } from "@/api/ocdfgConformanceApi";

import { assetToLabGraph, deviatingObjectTypes } from "./modelGraph";

const CONTENT = {
  schema: "ocdfg",
  version: 1,
  object_types: ["item", "package"],
  activities: ["pick item", "pack items", "create package"],
  edges: [
    { source: "__start__:item", target: "pick item", object_type: "item" },
    { source: "pick item", target: "pack items", object_type: "item" },
    { source: "pack items", target: "__end__:item", object_type: "item" },
    {
      source: "__start__:package",
      target: "create package",
      object_type: "package",
    },
    { source: "create package", target: "pack items", object_type: "package" },
    { source: "pack items", target: "__end__:package", object_type: "package" },
  ],
};

function arc(overrides: Partial<DeviationArc> = {}): DeviationArc {
  return {
    object_type: "item",
    source: "pick item",
    target: "pack items",
    kind: "logMove",
    objects: 3,
    events: 5,
    ...overrides,
  };
}

describe("assetToLabGraph", () => {
  it("turns every model edge into an arc and every endpoint into a node", () => {
    const graph = assetToLabGraph(CONTENT);

    expect(graph.arcs).toHaveLength(6);
    expect(graph.types).toEqual(["item", "package"]);
    expect(graph.nodes.map((node) => node.id)).toContain("__start__:item");
    expect(graph.arcs.every((arc) => arc.deviation === undefined)).toBe(true);
  });

  it("marks the start and end pseudo nodes and labels them by object type", () => {
    const graph = assetToLabGraph(CONTENT);
    const start = graph.nodes.find((node) => node.id === "__start__:item");
    const end = graph.nodes.find((node) => node.id === "__end__:package");

    expect(start).toMatchObject({ kind: "start", label: "item" });
    expect(end).toMatchObject({ kind: "end", label: "package" });
  });

  it("gives a shared activity every object type that touches it", () => {
    const graph = assetToLabGraph(CONTENT);
    const shared = graph.nodes.find((node) => node.id === "pack items");
    expect(shared?.types).toEqual(["item", "package"]);
  });

  it("appends deviations as arcs carrying the deviation payload", () => {
    const graph = assetToLabGraph(CONTENT, [
      arc(),
      arc({ kind: "modelMove", skipped_nodes: ["pick item"], events: 0 }),
    ]);

    const deviations = graph.arcs.filter((a) => a.deviation);
    expect(deviations).toHaveLength(2);
    expect(deviations[0].deviation).toMatchObject({
      kind: "logMove",
      objects: 3,
      events: 5,
    });
    expect(deviations[1].deviation?.skippedNodes).toEqual(["pick item"]);
  });

  it("keeps deviation arc ids unique even when they share endpoints and type", () => {
    const graph = assetToLabGraph(CONTENT, [arc(), arc(), arc()]);
    const ids = graph.arcs.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives a node the type of a deviation no model edge provides", () => {
    // A self-loop on an activity the item layer does not otherwise reach:
    // without this the lane layout would drop the arc.
    const graph = assetToLabGraph(CONTENT, [
      arc({
        object_type: "package",
        source: "pick item",
        target: "pick item",
      }),
    ]);
    const node = graph.nodes.find((n) => n.id === "pick item");
    expect(node?.types).toContain("package");
  });

  it("survives a malformed asset instead of throwing", () => {
    expect(assetToLabGraph({}).arcs).toEqual([]);
    expect(assetToLabGraph({ edges: "nope" }).arcs).toEqual([]);
    expect(assetToLabGraph({ edges: [null, { source: "a" }] }).arcs).toEqual([]);
  });

  it("weights model arcs by their object type's object count", () => {
    const graph = assetToLabGraph(CONTENT, [], { item: 40, package: 7 });
    const itemArc = graph.arcs.find((a) => a.type === "item");
    const packageArc = graph.arcs.find((a) => a.type === "package");

    expect(itemArc?.weight).toBe(40);
    expect(packageArc?.weight).toBe(7);
  });
});

describe("deviatingObjectTypes", () => {
  it("lists each type once, sorted", () => {
    expect(
      deviatingObjectTypes([
        arc({ object_type: "package" }),
        arc({ object_type: "item" }),
        arc({ object_type: "item" }),
      ])
    ).toEqual(["item", "package"]);
  });
});
