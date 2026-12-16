/**
 * The main track of every object type, shared by the metro map and the
 * column placement of the lanes style.
 */
import type { LabArc, LabGraph } from './types';

/** An arc between two different nodes, forward or backward in the global flow order. */
export type FlowArc = LabArc & { cls: 'forward' | 'back' };

/**
 * The main track of every type: the path of its forward arcs from its start
 * to its end through the most stations; of equally long ones the heaviest.
 * Where an arc skipping a single station is heavier than the way through it,
 * and that station's lines all run forward between the two, the skip is the main
 * track: the frequent way runs straight, the rarer one branches off through
 * the station and rejoins it (a square). Longer stretches stay in the column.
 */
export function mainTracks(g: LabGraph, routed: FlowArc[], order: string[]): Set<string> {
  const ins = new Map<string, FlowArc[]>();
  for (const a of routed) {
    if (a.cls !== 'forward') continue;
    ins.set(a.target, [...(ins.get(a.target) ?? []), a]);
  }
  const main = new Set<string>();
  for (const n of g.nodes) {
    if (n.kind !== 'start') continue;
    const type = n.types[0];
    const best = new Map<string, { len: number; w: number; via: FlowArc | null }>([[n.id, { len: 0, w: 0, via: null }]]);
    for (const id of order) {
      for (const a of ins.get(id) ?? []) {
        if (a.type !== type) continue;
        const from = best.get(a.source);
        if (!from) continue;
        const cand = { len: from.len + 1, w: from.w + a.weight, via: a };
        const cur = best.get(id);
        if (!cur || cand.len > cur.len || (cand.len === cur.len && cand.w > cur.w)) best.set(id, cand);
      }
    }
    const end = g.nodes.find((e) => e.kind === 'end' && e.types[0] === type);
    const path: FlowArc[] = [];
    for (let at = end ? best.get(end.id) : undefined; at?.via; at = best.get(at.via.source)) path.unshift(at.via);
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i].source;
      const v = path[i].target;
      const w = path[i + 1].target;
      const skip = routed.find((a) => a.cls === 'forward' && a.type === type && a.source === u && a.target === w);
      if (!skip || skip.weight <= path[i].weight) continue;
      // Only an optional step: no loop leaves or enters it, and its lines stay between u and w.
      const local = routed.every(
        (a) => (a.source !== v && a.target !== v) || (a.cls === 'forward' && [u, v, w].includes(a.source) && [u, v, w].includes(a.target)),
      );
      if (local) path.splice(i, 2, skip);
    }
    for (const a of path) main.add(a.id);
  }
  return main;
}
