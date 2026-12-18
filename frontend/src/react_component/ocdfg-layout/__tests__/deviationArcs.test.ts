// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { filterGraph, fromTraces } from "../graph";
import { computeLayout } from "../layout";
import { DEFAULT_OPTIONS } from "../options";
import type { LabArc, LabGraph } from "../types";

function graph(arcs: LabArc[]): LabGraph {
  const ids = new Set<string>();
  arcs.forEach((arc) => {
    ids.add(arc.source);
    ids.add(arc.target);
  });
  return {
    nodes: [...ids].map((id) => ({
      id,
      label: id,
      kind: id.startsWith("__start__:")
        ? ("start" as const)
        : id.startsWith("__end__:")
          ? ("end" as const)
          : ("activity" as const),
      types: [...new Set(arcs.filter((a) => a.source === id || a.target === id).map((a) => a.type))],
      frequency: 1,
    })),
    arcs,
    types: [...new Set(arcs.map((a) => a.type))],
  };
}

const MODEL: LabArc[] = [
  { id: "s→a", source: "__start__:item", target: "a", type: "item", weight: 10 },
  { id: "a→b", source: "a", target: "b", type: "item", weight: 10 },
  { id: "b→e", source: "b", target: "__end__:item", type: "item", weight: 10 },
];

describe("deviation arcs through the layout pipeline", () => {
  it("reaches the routed arcs with its payload intact", () => {
    const deviation: LabArc = {
      id: "dev-0",
      source: "a",
      target: "b",
      type: "item",
      weight: 2,
      deviation: { kind: "logMove", objects: 2, events: 3 },
    };
    const result = computeLayout(graph([...MODEL, deviation]), DEFAULT_OPTIONS);
    const routed = result.arcs.find((a) => a.id === "dev-0");

    expect(routed?.deviation).toEqual({
      kind: "logMove",
      objects: 2,
      events: 3,
    });
  });

  it("carries a model move's skipped nodes through", () => {
    const deviation: LabArc = {
      id: "dev-skip",
      source: "__start__:item",
      target: "b",
      type: "item",
      weight: 1,
      deviation: { kind: "modelMove", objects: 1, events: 0, skippedNodes: ["a"] },
    };
    const result = computeLayout(graph([...MODEL, deviation]), DEFAULT_OPTIONS);
    expect(
      result.arcs.find((a) => a.id === "dev-skip")?.deviation?.skippedNodes
    ).toEqual(["a"]);
  });

  it("reaches a self loop, which is how a repeated activity is drawn", () => {
    const deviation: LabArc = {
      id: "dev-self",
      source: "a",
      target: "a",
      type: "item",
      weight: 1,
      deviation: { kind: "logMove", objects: 1, events: 1 },
    };
    const result = computeLayout(graph([...MODEL, deviation]), DEFAULT_OPTIONS);
    const loop = result.selfLoops.find((l) => l.node === "a");

    expect(loop?.deviation?.kind).toBe("logMove");
  });

  it("leaves ordinary model arcs without a deviation", () => {
    const result = computeLayout(graph(MODEL), DEFAULT_OPTIONS);
    expect(result.arcs.every((a) => a.deviation === undefined)).toBe(true);
  });
});

describe("deviation arcs and two-way lines (columns)", () => {
  // pick and pack in either order: pick→pack and pack→pick are parallel arcs
  // of one type, which the columns draw as one line with a head at each end.
  const parallel = fromTraces({
    order: [
      [["place", "pick", "pack", "ship"], 5],
      [["place", "pack", "pick", "ship"], 3],
    ],
  });
  const columns = { ...DEFAULT_OPTIONS, crossPlacement: "columns" as const };

  it("never pairs a deviation with the model arc going the other way", () => {
    const paired = computeLayout(parallel, columns).arcs.filter((a) => a.twoWay);
    expect(paired.length).toBe(2);

    // The lighter arc of the pair, the one that was hidden, becomes a log move.
    const hiddenId = paired.find((a) => !a.twoWay!.drawn)!.id;
    const withDeviation: LabGraph = {
      ...parallel,
      arcs: parallel.arcs.map((a) =>
        a.id === hiddenId ? { ...a, deviation: { kind: "logMove" as const, objects: 3, events: 3 } } : a,
      ),
    };
    const arcs = computeLayout(withDeviation, columns).arcs;

    expect(arcs.some((a) => a.twoWay)).toBe(false);
    expect(arcs.find((a) => a.id === hiddenId)?.deviation?.kind).toBe("logMove");
  });
});

describe("filterGraph and deviations", () => {
  const deviation: LabArc = {
    id: "dev-rare",
    source: "a",
    target: "b",
    type: "item",
    weight: 1,
    variantRank: 999,
    deviation: { kind: "logMove", objects: 1, events: 1 },
  };

  it("never hides a deviation behind the weight slider", () => {
    const filtered = filterGraph(graph([...MODEL, deviation]), [], 1, 0.9);
    expect(filtered.arcs.some((a) => a.id === "dev-rare")).toBe(true);
  });

  it("never hides a deviation behind the variant coverage slider", () => {
    const source = graph([...MODEL, deviation]);
    source.variantCounts = { item: 1000 };
    const filtered = filterGraph(source, [], 0.1, 0);
    expect(filtered.arcs.some((a) => a.id === "dev-rare")).toBe(true);
  });

  it("still hides a deviation whose object type is hidden", () => {
    const filtered = filterGraph(graph([...MODEL, deviation]), ["item"], 1, 0);
    expect(filtered.arcs).toEqual([]);
  });
});

describe("deviations survive the layout options that hide arcs", () => {
  const parallel = fromTraces({
    order: [
      [["place", "pick", "pack", "ship"], 5],
      [["place", "pack", "pick", "ship"], 3],
    ],
  });
  const interleaveId = computeLayout(parallel, DEFAULT_OPTIONS).arcs.find((a) => a.cls === "interleave")!.id;
  const withModelMove: LabGraph = {
    ...parallel,
    arcs: parallel.arcs.map((a) =>
      a.id === interleaveId
        ? { ...a, deviation: { kind: "modelMove" as const, objects: 3, events: 0, skippedNodes: ["check"] } }
        : a,
    ),
  };

  it("keeps a deviation between parallel branches when parallel arcs are hidden", () => {
    const hidden = { ...DEFAULT_OPTIONS, parallelArcs: "hidden" as const };
    // The model's parallel arcs go ...
    expect(computeLayout(parallel, hidden).arcs.some((a) => a.id === interleaveId)).toBe(false);
    // ... the deviation stays.
    const kept = computeLayout(withModelMove, hidden).arcs.find((a) => a.id === interleaveId);
    expect(kept?.deviation?.kind).toBe("modelMove");
  });

  const loop: LabArc = {
    id: "dev-loop",
    source: "a",
    target: "a",
    type: "item",
    weight: 4,
    deviation: { kind: "logMove", objects: 4, events: 6, activities: ["a"] },
  };
  const modelLoop: LabArc = { id: "a→a", source: "b", target: "b", type: "item", weight: 7 };

  it.each(["hidden", "badge"] as const)(
    "draws a deviating self loop as a corner ring under selfLoopStyle '%s', the model's loops as asked",
    (style) => {
      const result = computeLayout(graph([...MODEL, loop, modelLoop]), { ...DEFAULT_OPTIONS, selfLoopStyle: style });
      const dev = result.selfLoops.find((s) => s.node === "a");
      expect(dev?.style).toBe("cornerRing");
      expect(dev?.deviation?.kind).toBe("logMove");
      expect(dev?.points.length).toBeGreaterThan(0);
      const model = result.selfLoops.find((s) => s.node === "b");
      if (style === "hidden") expect(model).toBeUndefined();
      else expect(model?.style).toBe("badge");
    },
  );

  it("leaves the other self loop styles alone", () => {
    const result = computeLayout(graph([...MODEL, loop]), DEFAULT_OPTIONS);
    expect(result.selfLoops.find((s) => s.node === "a")?.style).toBe(DEFAULT_OPTIONS.selfLoopStyle);
  });
});
