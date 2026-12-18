/**
 * Turning a stored OC-DFG asset plus a conformance result into the graph the
 * existing OC-DFG canvas already knows how to lay out and draw.
 *
 * `LabGraph` is the seam: the analysis-side renderer
 * (`react_component/ocdfg-layout/`) is a bespoke SVG pipeline, not React
 * Flow, and its 1570-line layout engine is what makes an OC-DFG readable. We
 * feed it the *model* instead of a discovered graph, and append the deviation
 * arcs carrying `deviation`, which `ArcShape` styles dotted or cased (solid with a dark outline).
 */
import type { DeviationArc } from "@/api/ocdfgConformanceApi";
import type { LabArc, LabGraph, LabNode } from "@/react_component/ocdfg-layout/types";

const START_PREFIX = "__start__:";
const END_PREFIX = "__end__:";

/** The canonical `schema: "ocdfg"` document the editor and discovery write. */
export interface OcdfgAssetContent {
  object_types?: unknown;
  activities?: unknown;
  edges?: unknown;
}

interface AssetEdge {
  source: string;
  target: string;
  object_type: string;
}

function readEdges(content: OcdfgAssetContent): AssetEdge[] {
  if (!Array.isArray(content.edges)) return [];
  return content.edges.flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return [];
    const edge = raw as Record<string, unknown>;
    const source = typeof edge.source === "string" ? edge.source : null;
    const target = typeof edge.target === "string" ? edge.target : null;
    const objectType =
      typeof edge.object_type === "string" ? edge.object_type : null;
    if (!source || !target || !objectType) return [];
    return [{ source, target, object_type: objectType }];
  });
}

function nodeKind(id: string): LabNode["kind"] {
  if (id.startsWith(START_PREFIX)) return "start";
  if (id.startsWith(END_PREFIX)) return "end";
  return "activity";
}

function nodeLabel(id: string): string {
  if (id.startsWith(START_PREFIX)) return id.slice(START_PREFIX.length);
  if (id.startsWith(END_PREFIX)) return id.slice(END_PREFIX.length);
  return id;
}

/**
 * Build the graph to draw.
 *
 * Model edges become ordinary arcs; every deviation becomes an extra arc
 * carrying `deviation`. Weights are object counts so the arc widths stay
 * comparable with the deviation labels, which also count objects.
 */
export function assetToLabGraph(
  content: OcdfgAssetContent,
  deviations: DeviationArc[] = [],
  objectCounts: Record<string, number> = {}
): LabGraph {
  const edges = readEdges(content);
  const typesAtNode = new Map<string, Set<string>>();
  const touch = (id: string, type: string) => {
    const set = typesAtNode.get(id) ?? new Set<string>();
    set.add(type);
    typesAtNode.set(id, set);
  };

  for (const edge of edges) {
    touch(edge.source, edge.object_type);
    touch(edge.target, edge.object_type);
  }
  // A deviation can point at a node no model edge of that type touches — a
  // self-loop on a shared activity, say — so the node must still carry the
  // type or the lane layout drops the arc.
  for (const arc of deviations) {
    touch(arc.source, arc.object_type);
    touch(arc.target, arc.object_type);
  }

  const nodes: LabNode[] = [...typesAtNode.entries()]
    .map(([id, types]) => ({
      id,
      label: nodeLabel(id),
      kind: nodeKind(id),
      types: [...types].sort((a, b) => a.localeCompare(b)),
      frequency: 0,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));

  const modelArcs: LabArc[] = edges.map((edge) => ({
    id: `${edge.source}→${edge.target}@${edge.object_type}`,
    source: edge.source,
    target: edge.target,
    type: edge.object_type,
    weight: objectCounts[edge.object_type] ?? 1,
  }));

  const deviationArcs: LabArc[] = deviations.map((arc, index) => ({
    // Model and deviation arcs can share endpoints and type, so the id needs
    // the kind and an index to stay unique.
    id: `dev-${index}:${arc.source}→${arc.target}@${arc.object_type}:${arc.kind}`,
    source: arc.source,
    target: arc.target,
    type: arc.object_type,
    weight: Math.max(1, arc.objects),
    deviation: {
      kind: arc.kind,
      objects: arc.objects,
      events: arc.events,
      skippedNodes: arc.skipped_nodes,
      activities: arc.activities,
    },
  }));

  const types = [...new Set([...modelArcs, ...deviationArcs].map((a) => a.type))]
    .sort((a, b) => a.localeCompare(b));

  return { nodes, arcs: [...modelArcs, ...deviationArcs], types };
}

/** Object types that actually carry at least one deviation. */
export function deviatingObjectTypes(deviations: DeviationArc[]): string[] {
  return [...new Set(deviations.map((arc) => arc.object_type))].sort((a, b) =>
    a.localeCompare(b)
  );
}
