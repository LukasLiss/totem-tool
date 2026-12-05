/**
 * The structural analysis of an OC-DFG that every layout style shares:
 *
 *  1. Main flow per object type: an order of the type's nodes (see flow.ts),
 *     optionally derived from its block structure (blocks.ts). Arcs pointing
 *     backwards are loops ('back'), arcs between parallel branches
 *     'interleave', all others 'forward'.
 *  2. Global flow order: the forward arcs of all types form one graph; a
 *     weighted feedback arc set orders all nodes, the arcs agreeing with it
 *     form the DAG the layers are built from.
 *
 * Both steps only classify and order; no arc or node is added or removed.
 */
import { blockPaths, detectBlocks, fromProcessTree, isInterleave, linearize, orderFlowers } from './blocks';
import { bfsOrder, dfsOrder, greedyFasOrder, springRankOrder, type WArc } from './flow';
import type { Block, LabGraph, LayoutExtras, LayoutOptions } from './types';

export type TypedArcClass = 'forward' | 'back' | 'interleave';

export interface ArcClassification {
  /** Block structure per object type (null without block detection). */
  blocks: Map<string, Block | null>;
  /** Class of every non-self arc, by arc id, within its own object type. */
  typedClass: Map<string, TypedArcClass>;
  /** Inductive-miner trees were asked for but are not loaded. */
  imMissing: boolean;
}

/** Step 1: the main flow of every object type and the class of its arcs. */
export function classifyArcs(
  g: LabGraph,
  opts: Pick<LayoutOptions, 'blockDetection' | 'blockNoise' | 'flowMethod'>,
  extras: LayoutExtras = {},
): ArcClassification {
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  const startOf = new Map<string, string>();
  const endOf = new Map<string, string>();
  for (const n of g.nodes) {
    if (n.kind === 'start') startOf.set(n.types[0], n.id);
    if (n.kind === 'end') endOf.set(n.types[0], n.id);
  }
  const arcs = g.arcs.filter((a) => a.source !== a.target);

  const blocks = new Map<string, Block | null>();
  const typedClass = new Map<string, TypedArcClass>();
  let imMissing = false;
  for (const t of g.types) {
    const tArcs = arcs.filter((a) => a.type === t);
    const acts = g.nodes.filter((n) => n.kind === 'activity' && n.types.includes(t)).map((n) => n.id);
    const actSet = new Set(acts);
    const actArcs = tArcs.filter((a) => actSet.has(a.source) && actSet.has(a.target));
    const starts = new Map<string, number>();
    const ends = new Map<string, number>();
    for (const a of tArcs) {
      if (nodeById.get(a.source)?.kind === 'start') starts.set(a.target, (starts.get(a.target) ?? 0) + a.weight);
      if (nodeById.get(a.target)?.kind === 'end') ends.set(a.source, (ends.get(a.source) ?? 0) + a.weight);
    }
    let block: Block | null = null;
    if (acts.length > 0 && opts.blockDetection !== 'none') {
      const tree = opts.blockDetection === 'im' ? extras.imTrees?.[t] : undefined;
      const sub = { acts, arcs: actArcs.map((a) => ({ s: a.source, t: a.target, w: a.weight })), starts, ends };
      if (tree) block = orderFlowers(fromProcessTree(tree, actSet), sub);
      else {
        if (opts.blockDetection === 'im') imMissing = true;
        block = detectBlocks(sub, opts.blockNoise);
      }
    }
    blocks.set(t, block);

    const interleave = new Set<string>();
    if (block) {
      const paths = blockPaths(block);
      for (const a of actArcs) if (isInterleave(paths, a.source, a.target)) interleave.add(a.id);
    }
    const first = startOf.has(t) ? [startOf.get(t)!] : [];
    const last = endOf.has(t) ? [endOf.get(t)!] : [];
    const nodes = [...first, ...acts, ...last];
    const flowArcs: WArc[] = tArcs.filter((a) => !interleave.has(a.id)).map((a) => ({ s: a.source, t: a.target, w: a.weight }));
    const input = { nodes, arcs: flowArcs, first, last };
    let order: string[];
    const method = opts.flowMethod === 'blocks' && !block ? 'greedyFas' : opts.flowMethod;
    if (method === 'blocks') order = [...first, ...linearize(block!), ...last];
    else if (method === 'dfs') order = dfsOrder(input);
    else if (method === 'springRank') order = springRankOrder(input);
    else if (method === 'bfs') order = bfsOrder(input);
    else order = greedyFasOrder(input);
    const idx = new Map(order.map((n, i) => [n, i]));
    for (const a of tArcs) {
      if (interleave.has(a.id)) typedClass.set(a.id, 'interleave');
      else typedClass.set(a.id, (idx.get(a.target) ?? 0) > (idx.get(a.source) ?? 0) ? 'forward' : 'back');
    }
  }
  return { blocks, typedClass, imMissing };
}

export interface GlobalFlowOrder {
  /** All nodes, start nodes first and end nodes last. */
  order: string[];
  /** Index of every node in `order`. */
  index: Map<string, number>;
  /** The aggregated forward arcs that agree with the order (acyclic). */
  dag: WArc[];
}

/** Step 2: one order of all nodes from the forward arcs of all types. */
export function globalFlowOrder(g: LabGraph, typedClass: Map<string, TypedArcClass>): GlobalFlowOrder {
  const agg = new Map<string, WArc>();
  for (const a of g.arcs) {
    if (a.source === a.target) continue;
    if (typedClass.get(a.id) !== 'forward') continue;
    const k = `${a.source}\u0001${a.target}`;
    const e = agg.get(k);
    if (e) e.w += a.weight;
    else agg.set(k, { s: a.source, t: a.target, w: a.weight });
  }
  const startIds = g.nodes.filter((n) => n.kind === 'start').map((n) => n.id);
  const endIds = g.nodes.filter((n) => n.kind === 'end').map((n) => n.id);
  const order = greedyFasOrder({
    nodes: g.nodes.map((n) => n.id),
    arcs: [...agg.values()],
    first: startIds,
    last: endIds,
  });
  const index = new Map(order.map((n, i) => [n, i]));
  const dag = [...agg.values()].filter((a) => index.get(a.t)! > index.get(a.s)!);
  return { order, index, dag };
}
