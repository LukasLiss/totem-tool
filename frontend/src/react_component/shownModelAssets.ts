/**
 * The models as the discovery views show them, in their canonical asset
 * formats, so "Save to assets" stores what the user sees instead of
 * discovering the model again (the OC-DFG's is `toOcdfgAsset` in
 * ocdfg-layout/graph.ts).
 */
import type { OcpnModelFile } from '@/editors/shared/model-types';

/**
 * The OCPN without the object types the legend hides, as the canvas draws it
 * (OcpnNetCanvas): their places and arcs go, and a transition goes once none
 * of its arcs is left. A transition without any arcs stays, as on the canvas.
 */
export function projectOcpnModel(model: OcpnModelFile, hiddenTypes: readonly string[]): OcpnModelFile {
  if (hiddenTypes.length === 0) return model;
  const hidden = new Set(hiddenTypes);
  const places = model.places.filter((p) => !hidden.has(p.objectType));
  const keptPlaces = new Set(places.map((p) => p.id));
  const allPlaces = new Set(model.places.map((p) => p.id));
  // Every arc joins a place and a transition: it stays with its place.
  const arcs = model.arcs.filter((a) => keptPlaces.has(allPlaces.has(a.source) ? a.source : a.target));
  const withArcs = new Set<string>();
  const withKeptArcs = new Set<string>();
  for (const a of model.arcs) withArcs.add(a.source).add(a.target);
  for (const a of arcs) withKeptArcs.add(a.source).add(a.target);
  const transitions = model.transitions.filter((t) => !withArcs.has(t.id) || withKeptArcs.has(t.id));
  return {
    ...model,
    objectTypes: model.objectTypes.filter((t) => !hidden.has(t.name)),
    places,
    transitions,
    arcs,
  };
}

/** The relations the TOTeM view draws (P, I, D), as pairs [from, to]. */
export type TotemShownRelations = Record<string, string[][]>;

export interface TotemShownCardinality {
  from: string;
  to: string;
  log_cardinality: string | null;
  event_cardinality: string | null;
}

/** The full model the TOTeM view starts from (discovered with τ = 0). */
export interface TotemDiscoveredModel {
  tempgraph?: { nodes?: string[] };
  type_relations?: Array<string[]>;
  all_event_types?: string[];
  object_type_to_event_types?: Record<string, string[]>;
}

const TOTEM_RELATIONS = ['D', 'Di', 'I', 'Ii', 'P'] as const;
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * The TOTeM model at the view's τ, in the canonical `totem` schema: the
 * relations and cardinalities the view derived from the discovered model
 * (TotemMinerVisualizer), the rest of the discovered model unchanged.
 */
export function toTotemAsset(
  discovered: TotemDiscoveredModel,
  nodes: readonly string[],
  relations: TotemShownRelations,
  cardinalities: readonly TotemShownCardinality[],
): Record<string, unknown> {
  const tempgraph: Record<string, unknown> = {
    nodes: [...new Set([...(discovered.tempgraph?.nodes ?? []), ...nodes])].sort(cmp),
  };
  for (const relation of TOTEM_RELATIONS) {
    const pairs = new Map<string, [string, string]>();
    for (const [from, to] of relations[relation] ?? []) pairs.set(`${from}\u0000${to}`, [from, to]);
    tempgraph[relation] = [...pairs.values()].sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]));
  }
  return {
    schema: 'totem',
    version: 1,
    tempgraph,
    cardinalities: cardinalities
      .map((c) => ({
        from: c.from,
        to: c.to,
        // The view's "no cardinality" (null) is the schema's "None".
        log_cardinality: c.log_cardinality ?? 'None',
        event_cardinality: c.event_cardinality ?? 'None',
      }))
      .sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to)),
    type_relations: discovered.type_relations ?? [],
    all_event_types: discovered.all_event_types ?? [],
    object_type_to_event_types: discovered.object_type_to_event_types ?? {},
  };
}
