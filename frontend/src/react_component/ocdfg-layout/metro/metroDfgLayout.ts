/**
 * Metro map layout of an object-centric DFG.
 *
 * The graph is the same as in the lanes layout (same data filter, same arc
 * classes from arcClasses.ts); only the drawing differs:
 *
 *  - every activity is a station: one dot per object type, the label on a
 *    card beside it;
 *  - every arc is a track of its type's colour, as wide as its frequency asks;
 *    a type's arcs leave a station together at the bottom of its dot and
 *    arrive together at the top; where they share a route they lie side by
 *    side, touching, and part where their routes part: the line going on
 *    straight stays on the route, the others curve off beside it;
 *  - a type's end reached from one station only, as the last step of its main
 *    track, stands right below that station's dot;
 *  - tracks enter a station only at the top and leave it only at the bottom;
 *    arcs pointing backwards in the flow (loops) too: they run down out of
 *    their station, around the side and into the earlier station from above;
 *    a type's end below a station its loops leave stands below where they
 *    turn off, so they run beside the line into the end first;
 *  - skips (arcs between two stations of their type's main track, passing
 *    the ones between) run around the right of the stations they pass, beyond
 *    their cards, leaving the left to the loops;
 *  - arcs between parallel branches ('interleave') are drawn faint and dashed
 *    straight between the two stations (or like the others / not at all,
 *    following the `parallelArcs` option), and kept out of the layering so the
 *    branches can stand side by side;
 *  - self loops are listed on the station's card.
 *
 * Each type has a main track: the path from its start to its end through the
 * most stations (the heavier on a tie). Its arcs hold the middle slot of their
 * stations and ELK keeps them straight, so the main track runs as one vertical
 * line through the stations and skips go around them (drawn by us, not ELK). The types' dots stand
 * in the same left-to-right order at every station, the order in which the
 * types' stations lie, so the lines don't cross at the stations.
 *
 * ELK's layered algorithm places the stations and routes the tracks
 * orthogonally; arcs sharing a port share their route until they part. A
 * second pass orders the types' dots by the first pass's positions, which
 * removes most crossings at the stations. The stations are handed to ELK in
 * the flow order, so its cycle breaking turns exactly the loops around.
 */
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs/lib/elk-api';
import { classifyArcs, globalFlowOrder } from '../arcClasses';
import { filterGraph } from '../graph';
import type { LabArc, LabGraph, LayoutExtras, LayoutOptions, MetroWidthScope, NodeKind, Pt } from '../types';

export type MetroArcClass = 'forward' | 'back' | 'interleave';

export interface MetroPort {
  /** The arcs meeting here: all of a type's arriving (top) or leaving (bottom) arcs. */
  arcs: string[];
  type: string;
  /** Width of the line between the port and the dot. */
  width: number;
  /** Where the arc's track ends on the station's outline. */
  x: number;
  y: number;
  /** The dot of the arc's type the slot leads to. */
  dot: Pt;
}

export interface MetroStation {
  id: string;
  kind: NodeKind;
  label: string;
  types: string[];
  frequency: number;
  /** Bounding box of the whole station (capsule and card). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The capsule holding the dots (for start/end: the terminal circle's box). */
  capsule: { x: number; y: number; w: number; h: number };
  dots: Array<{ type: string } & Pt>;
  ports: MetroPort[];
  /** The label card (activities only). */
  card: { x: number; y: number; w: number; h: number } | null;
  selfLoops: Array<{ type: string; weight: number; avgLeadTime?: number | null }>;
}

export interface MetroArc {
  id: string;
  source: string;
  target: string;
  type: string;
  weight: number;
  avgLeadTime?: number | null;
  cls: MetroArcClass;
  /** Drawn around the stations in a lane of its own: loops, and skips over stations of its main track. */
  detour: boolean;
  width: number;
  /**
   * The track from source to target: an orthogonal polyline from the source's
   * port to the target's, or for interleaving arcs drawn faint the four
   * points of a cubic curve.
   */
  points: Pt[];
  curve: boolean;
  /**
   * The line as drawn: the track moved beside the arcs it runs together
   * with, on from the ports into the dots; a corner radius per point.
   */
  path: { points: Pt[]; radii: number[] } | null;
}

export interface MetroDfgLayout {
  width: number;
  height: number;
  stations: MetroStation[];
  arcs: MetroArc[];
  /** Arcs of the graph that are not drawn (interleaving arcs set to hidden). */
  hiddenArcs: string[];
  types: string[];
  notes: string[];
}

export type LayoutFn = (graph: ElkNode, signal?: AbortSignal) => Promise<ElkNode>;
export type MeasureText = (text: string, font: 'label' | 'small') => number;

export const METRO = {
  slot: 8,
  /**
   * Between lines that don't belong together (different stations at both
   * ends): clearly more than nothing, so they don't read as one bundle (whose
   * lines touch) even zoomed out.
   */
  apart: 16,
  /** Distance between the dots of a station (room for a line to pass a start terminal). */
  dotPitch: 18,
  capsulePad: 7,
  stationH: 36,
  dotR: 4.5,
  cardGap: 8,
  cardPadX: 8,
  terminalR: 7,
  /** A line's width before a bundle is narrowed (see widthScale). */
  minWidth: 0.7,
  maxWidth: 4,
  /** The widest a bundle of one type's lines at a dot may get: less than the dots' pitch. */
  bundleMax: 12,
  /** The thinnest a line gets when bundles are narrowed. */
  hairline: 0.5,
  cornerR: 10,
  /** Extra height of a station with a type's end below it. */
  endDrop: 30,
};

/** Rough text width without a canvas (tests). */
export const estimateText: MeasureText = (text, font) => text.length * (font === 'label' ? 6.4 : 5.6);

export type Opts = Pick<
  LayoutOptions,
  | 'blockDetection'
  | 'blockNoise'
  | 'flowMethod'
  | 'parallelArcs'
  | 'hiddenTypes'
  | 'variantCoverage'
  | 'arcThreshold'
  | 'showFrequencies'
  | 'metroWidthScope'
>;

type Side = 'in' | 'out';
interface PortSpec {
  id: string;
  node: string;
  arcs: string[];
  type: string;
  side: Side;
}

/**
 * Width of an arc: the square root of its weight relative to the heaviest
 * arc of its type (scope 'type') or of the whole map ('map'). Lines meeting
 * at a dot lie side by side as one bundle: where the widest bundle of the map
 * would be wider than `METRO.bundleMax`, every line is narrowed by the same
 * factor (down to a hairline), so widths stay comparable across the map.
 * `bundled`: the arcs drawn as lines into their dots (not curves, not self loops).
 */
export function widthScale(
  arcs: LabArc[],
  bundled: LabArc[] = arcs,
  scope: MetroWidthScope = 'type',
): (type: string, weight: number) => number {
  const max = new Map<string, number>();
  let maxAll = 0;
  for (const a of arcs) {
    max.set(a.type, Math.max(max.get(a.type) ?? 0, a.weight));
    maxAll = Math.max(maxAll, a.weight);
  }
  const base = (type: string, weight: number) =>
    METRO.minWidth + (METRO.maxWidth - METRO.minWidth) * Math.sqrt(Math.max(0, weight) / ((scope === 'map' ? maxAll : max.get(type)) || 1));
  const bundle = new Map<string, number>();
  for (const a of bundled) {
    if (a.source === a.target) continue;
    for (const k of [`${a.source}|${a.type}|out`, `${a.target}|${a.type}|in`]) bundle.set(k, (bundle.get(k) ?? 0) + base(a.type, a.weight));
  }
  let widest = 0;
  for (const w of bundle.values()) widest = Math.max(widest, w);
  const factor = widest > METRO.bundleMax ? METRO.bundleMax / widest : 1;
  return (type, weight) => Math.max(METRO.hairline, base(type, weight) * factor);
}

export async function layoutMetroDfg(
  graph: LabGraph,
  options: Opts,
  layout: LayoutFn,
  extras: LayoutExtras = {},
  measure: MeasureText = estimateText,
  signal?: AbortSignal,
): Promise<MetroDfgLayout> {
  const notes: string[] = [];
  const g = filterGraph(graph, options.hiddenTypes, options.variantCoverage, options.arcThreshold);
  if (g.nodes.length === 0) return { width: 0, height: 0, stations: [], arcs: [], hiddenArcs: [], types: [], notes };

  const { typedClass, imMissing } = classifyArcs(g, options, extras);
  if (imMissing) notes.push('Inductive-miner trees are not loaded — using the light cut detection.');
  const { order, index } = globalFlowOrder(g, typedClass);
  const typeOrder = g.types;
  // Replaced after the first pass by where the types' stations lie.
  let typeRank = new Map(typeOrder.map((t, i) => [t, i]));

  // --- arc classes for the drawing --------------------------------------------
  const selfArcs = g.arcs.filter((a) => a.source === a.target);
  const hiddenArcs: string[] = [];
  const curved: LabArc[] = [];
  const routed: Array<LabArc & { cls: 'forward' | 'back' }> = [];
  for (const a of g.arcs) {
    if (a.source === a.target) continue;
    if (typedClass.get(a.id) === 'interleave' && options.parallelArcs !== 'normal') {
      if (options.parallelArcs === 'hidden') hiddenArcs.push(a.id);
      else curved.push(a);
      continue;
    }
    const forward = (index.get(a.target) ?? 0) > (index.get(a.source) ?? 0);
    routed.push({ ...a, cls: forward ? 'forward' : 'back' });
  }
  const widthOf = widthScale([...routed, ...curved], routed, options.metroWidthScope);
  /** Each arc's own width; lines of several arcs are as wide as theirs together. */
  const arcWidth = new Map(g.arcs.map((a) => [a.id, widthOf(a.type, a.weight)]));
  const { main: mainArcs, branchFrom } = mainTracks(g, routed, order);
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));

  // Ends reached from one station only, as the last step of the type's main
  // track: drawn right below that station's dot, as part of the station, so
  // the line runs straight down into them. Only if every other station of the
  // type leads there along the flow: the end stands below all of them.
  const attachedEnd = new Map<string, LabArc & { cls: 'forward' | 'back' }>();
  const endsBelow = new Map<string, string[]>();
  const leadsTo = (target: string) => {
    const seen = new Set([target]);
    const todo = [target];
    while (todo.length) {
      const at = todo.pop()!;
      for (const a of routed) {
        if (a.cls === 'forward' && a.target === at && !seen.has(a.source)) {
          seen.add(a.source);
          todo.push(a.source);
        }
      }
    }
    return seen;
  };
  for (const n of g.nodes) {
    if (n.kind !== 'end') continue;
    const ins = routed.filter((a) => a.target === n.id);
    if (ins.length !== 1 || !mainArcs.has(ins[0].id) || nodeById.get(ins[0].source)?.kind !== 'activity') continue;
    const above = leadsTo(ins[0].source);
    if (g.nodes.some((s) => s.kind === 'activity' && s.types.includes(n.types[0]) && !above.has(s.id))) continue;
    attachedEnd.set(n.id, ins[0]);
    endsBelow.set(ins[0].source, [...(endsBelow.get(ins[0].source) ?? []), n.id]);
  }

  // --- ports per node -----------------------------------------------------------
  // One port per station, type and side, at the dot: arriving at the top,
  // leaving at the bottom, loops as well.
  const portsOf = new Map<string, PortSpec[]>(g.nodes.map((n) => [n.id, []]));
  const portById = new Map<string, PortSpec>();
  const sharedPort = (node: string, type: string, side: 'in' | 'out') => `${node}|${type}|${side}`;
  const addPort = (node: string, id: string, arc: string, type: string, side: Side) => {
    const known = portById.get(id);
    if (known) {
      known.arcs.push(arc);
      return;
    }
    const p: PortSpec = { id, node, arcs: [arc], type, side };
    portById.set(id, p);
    portsOf.get(node)!.push(p);
  };
  for (const a of routed) {
    if (attachedEnd.has(a.target)) continue;
    addPort(a.source, sharedPort(a.source, a.type, 'out'), a.id, a.type, 'out');
    addPort(a.target, sharedPort(a.target, a.type, 'in'), a.id, a.type, 'in');
  }
  // ELK runs lines that are linked through shared ports (a chain of them: a
  // station's lines, those sharing a station with them, ...) on one line
  // wherever they lie side by side, however far: the lines into an end, long
  // ones, would join far up and seem to run on to wherever the lines they
  // touch go. So in ELK each line into an end has a port of its own at both
  // stations (where the shared one is): it is linked to nothing, runs apart
  // from the others and joins them right above the end, where nothing else
  // leaves or joins. The drawing still bundles them per shared port.
  // Lines into a station can run together far up just the same; `apart`
  // gives each of them but the main line its own port at its target too,
  // so only a station's own lines run together. That can cost a main line
  // its straightness, so it is laid out both ways (see the passes below).
  const ownPorts = new Set(routed.filter((a) => nodeById.get(a.target)!.kind === 'end').map((a) => a.id));
  const ownIn = new Set(routed.filter((a) => !mainArcs.has(a.id)).map((a) => a.id));
  const elkPort = (port: string, arc: string, side: Side, apart: boolean) =>
    ownPorts.has(arc) || (apart && side === 'in' && ownIn.has(arc)) ? `${port}|${arc}` : port;
  const portWidth = (p: PortSpec) => p.arcs.reduce((sum, id) => sum + (arcWidth.get(id) ?? 0), 0);
  // Loops are drawn here (see "room for the loops"); ELK gets them only for
  // placing the stations.
  const loops = routed.filter((a) => a.cls === 'back' && !attachedEnd.has(a.target));
  // Skips: forward arcs from a station of their type's main track to a later
  // one, passing the stations between. Drawn here too, around the right of
  // those stations (beyond their cards), so the left stays free for the loops;
  // ELK doesn't get them, so it keeps no room for them.
  const onMain = new Set<string>();
  for (const a of routed) {
    if (!mainArcs.has(a.id)) continue;
    onMain.add(`${a.source}|${a.type}`);
    onMain.add(`${a.target}|${a.type}`);
  }
  const skips = routed.filter(
    (a) =>
      a.cls === 'forward' &&
      !mainArcs.has(a.id) &&
      !attachedEnd.has(a.target) &&
      onMain.has(`${a.source}|${a.type}`) &&
      onMain.has(`${a.target}|${a.type}`),
  );
  const skipIds = new Set(skips.map((a) => a.id));
  const detours = [...loops, ...skips];
  const elkArcs = routed.filter((a) => !attachedEnd.has(a.target) && !skipIds.has(a.id));
  // An end below a station that a loop of its type leaves stands lower: the
  // line runs on down past where the loop turns off, then into the end.
  const loopIds = new Set(loops.map((a) => a.id));
  const endAfterLoop = new Map<string, string>();
  for (const [endId, arc] of attachedEnd) {
    if (loops.some((a) => a.source === arc.source && a.type === arc.type)) endAfterLoop.set(endId, sharedPort(arc.source, arc.type, 'out'));
  }

  // A type's start stands above all its stations and its end below them: an
  // invisible edge from the start to every station of the type the forward
  // arcs don't already lead to from it, and from every station that doesn't
  // already lead to the end, to the end (or to the station it stands below).
  const orderLinks: Array<{ id: string; from: string; to: string; type: string }> = [];
  {
    const fwd = elkArcs.filter((a) => a.cls === 'forward');
    const reach = (from: string, dir: 'down' | 'up') => {
      const seen = new Set([from]);
      const todo = [from];
      while (todo.length) {
        const at = todo.pop()!;
        for (const a of fwd) {
          const [u, v] = dir === 'down' ? [a.source, a.target] : [a.target, a.source];
          if (u === at && !seen.has(v)) {
            seen.add(v);
            todo.push(v);
          }
        }
      }
      return seen;
    };
    for (const type of g.types) {
      const start = g.nodes.find((n) => n.kind === 'start' && n.types[0] === type);
      const end = g.nodes.find((n) => n.kind === 'end' && n.types[0] === type);
      const stations = g.nodes.filter((n) => n.kind === 'activity' && n.types.includes(type)).map((n) => n.id);
      if (start) {
        const below = reach(start.id, 'down');
        for (const s of stations) if (!below.has(s)) orderLinks.push({ id: `order|${start.id}|${s}`, from: start.id, to: s, type });
      }
      const last = end ? (attachedEnd.get(end.id)?.source ?? end.id) : undefined;
      if (last) {
        const above = reach(last, 'up');
        for (const s of stations) if (s !== last && !above.has(s)) orderLinks.push({ id: `order|${s}|${last}`, from: s, to: last, type });
      }
    }
  }

  // Start terminals feeding the same station stand one above the other (the
  // leftmost line's highest), so every line runs straight down past the
  // terminals below it, whose labels lie to their right.
  const firstStation = new Map<string, string>();
  for (const n of g.nodes) {
    if (n.kind !== 'start') continue;
    const outs = routed.filter((a) => a.source === n.id);
    const first = outs.find((a) => mainArcs.has(a.id)) ?? outs.reduce<LabArc | null>((b, a) => (!b || a.weight > b.weight ? a : b), null);
    if (first) firstStation.set(n.id, first.target);
  }

  const selfByNode = new Map<string, LabArc[]>();
  for (const a of selfArcs) selfByNode.set(a.source, [...(selfByNode.get(a.source) ?? []), a]);

  // Stations on a branch to the right of their main track: the card on the
  // left of the dots, inside the square the branch makes with the track
  // (on a branch to the left it is there anyway). Found once laid out.
  let mirrored = new Set<string>();

  /** Station geometry for a given order of its ports (relative to its corner). */
  const geometry = (nodeId: string, ports: PortSpec[]) => {
    const node = nodeById.get(nodeId)!;
    const types = [...node.types].sort((a, b) => (typeRank.get(a) ?? 0) - (typeRank.get(b) ?? 0));
    const isActivity = node.kind === 'activity';
    const pad = isActivity ? METRO.capsulePad : 0;
    let cardW = 0;
    if (isActivity) {
      const selfText = (selfByNode.get(nodeId) ?? []).map((s) => `↻ ${s.weight.toLocaleString()}`).join('  ');
      const second = [options.showFrequencies ? node.frequency.toLocaleString() : '', selfText].filter(Boolean).join('   ');
      cardW = Math.max(measure(node.label, 'label'), second ? measure(second, 'small') + 6 : 0) + METRO.cardPadX * 2;
    } else if (node.kind === 'start') {
      cardW = measure(node.types[0] ?? '', 'small') + 10;
    }
    // Where the capsule starts: after the card if that is on the left.
    const capsuleX = isActivity && mirrored.has(nodeId) ? cardW + METRO.cardGap : 0;
    let x = capsuleX + pad;
    const dotX = new Map<string, number>();
    const pos = new Map<string, Pt>();
    // `top`: the station itself; below it the ends standing under its dots.
    const top = isActivity ? METRO.stationH : METRO.terminalR * 2 + 4;
    const h = top + ((endsBelow.get(nodeId) ?? []).some((e) => !endAfterLoop.has(e)) ? METRO.endDrop : 0);
    // Terminals: the circle alone (a start's label is an ELK label beside it).
    const step = isActivity ? METRO.dotPitch : METRO.terminalR * 2 + 4;
    for (const type of types) {
      const dx = x + step / 2;
      dotX.set(type, dx);
      for (const p of ports) {
        if (p.type !== type) continue;
        pos.set(p.id, { x: dx, y: p.side === 'in' ? 0 : h });
      }
      x += step;
    }
    const capsuleW = x + pad - capsuleX;
    const w = capsuleW + (isActivity ? METRO.cardGap + cardW : 0);
    // The card's left edge.
    const cardX = capsuleX > 0 ? 0 : capsuleW + METRO.cardGap;
    return { w, h, top, capsuleX, capsuleW, cardX, cardW, dotX, pos };
  };

  const buildElk = (portOrder: Map<string, PortSpec[]>, placement: Record<string, string>, apart: boolean) => {
    const geo = new Map<string, ReturnType<typeof geometry>>();
    // The model order (ELK breaks cycles by it): the flow order, with the start
    // terminals in the types' left-to-right order, so their chains (below) run
    // with it, the leftmost line's start highest.
    const typeOfStart = (id: string) => typeRank.get(nodeById.get(id)!.types[0]) ?? 0;
    const starts = order.filter((id) => nodeById.get(id)!.kind === 'start').sort((a, b) => typeOfStart(a) - typeOfStart(b));
    const modelOrder = [...starts, ...order.filter((id) => nodeById.get(id)!.kind !== 'start' && !attachedEnd.has(id))];
    const children: ElkNode[] = modelOrder.map((id) => {
      const ports = portOrder.get(id) ?? [];
      const gm = geometry(id, ports);
      geo.set(id, gm);
      const node = nodeById.get(id)!;
      const elkPorts: ElkPort[] = ports.flatMap((p) => {
        const at = gm.pos.get(p.id)!;
        const side = p.side === 'in' ? 'NORTH' : 'SOUTH';
        // A line into an end has ports of its own (see ownPorts).
        const ids = [...new Set(p.arcs.map((arc) => elkPort(p.id, arc, p.side, apart)))];
        return ids.map((pid) => ({ id: pid, x: at.x, y: at.y, width: 0, height: 0, layoutOptions: { 'elk.port.side': side } }));
      });
      // Ports for the invisible edges keeping a type's start above and its end below its stations.
      for (const link of orderLinks) {
        for (const side of ['out', 'in'] as const) {
          if ((side === 'out' ? link.from : link.to) !== id) continue;
          const dx = gm.dotX.get(link.type) ?? gm.w / 2;
          elkPorts.push({
            id: `${link.id}|${side}`,
            x: dx,
            y: side === 'out' ? gm.h : 0,
            width: 0,
            height: 0,
            layoutOptions: { 'elk.port.side': side === 'out' ? 'SOUTH' : 'NORTH' },
          });
        }
      }
      if (node.kind === 'start') {
        // Ports for the chain of start terminals (see firstStation).
        const dx = gm.dotX.values().next().value ?? gm.w / 2;
        elkPorts.push(
          { id: `${id}|chain|in`, x: dx, y: 0, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'NORTH' } },
          { id: `${id}|chain|out`, x: dx, y: gm.h, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'SOUTH' } },
        );
      }
      return {
        id,
        width: gm.w,
        height: gm.h,
        ports: elkPorts,
        layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
        // The start's label to the right of its circle, kept clear by ELK.
        ...(node.kind === 'start'
          ? { labels: [{ text: node.types[0] ?? '', width: gm.cardW, height: 12, layoutOptions: { 'elk.nodeLabels.placement': 'OUTSIDE V_CENTER H_RIGHT' } }] }
          : {}),
      };
    });
    // Invisible edges chaining the start terminals of a station, leftmost first.
    const chains: ElkExtendedEdge[] = [];
    const byStation = new Map<string, string[]>();
    for (const [start, station] of firstStation) byStation.set(station, [...(byStation.get(station) ?? []), start]);
    for (const group of byStation.values()) {
      const sorted = [...group].sort((a, b) => typeOfStart(a) - typeOfStart(b));
      for (let i = 0; i + 1 < sorted.length; i++) {
        chains.push({
          id: `chain|${sorted[i]}|${sorted[i + 1]}`,
          sources: [`${sorted[i]}|chain|out`],
          targets: [`${sorted[i + 1]}|chain|in`],
          layoutOptions: { 'elk.layered.priority.straightness': '0' },
        });
      }
    }
    // From the bottom of the source to the top of the target, loops as well
    // (ELK turns them around: cycle breaking by the model order, the flow order).
    const edges: ElkExtendedEdge[] = elkArcs.map((a) => ({
      id: a.id,
      sources: [elkPort(sharedPort(a.source, a.type, 'out'), a.id, 'out', apart)],
      targets: [elkPort(sharedPort(a.target, a.type, 'in'), a.id, 'in', apart)],
      ...(mainArcs.has(a.id) ? { layoutOptions: MAIN_ARC_OPTIONS } : {}),
    }));
    edges.push(...chains);
    for (const link of orderLinks) {
      edges.push({
        id: link.id,
        sources: [`${link.id}|out`],
        targets: [`${link.id}|in`],
        layoutOptions: { 'elk.layered.priority.straightness': '0' },
      });
    }
    const root: ElkNode = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'DOWN',
        'elk.edgeRouting': 'ORTHOGONAL',
        ...placement,
        'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
        'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.thoroughness': '30',
        'elk.spacing.nodeNode': '28',
        // Generous room between the rows: lines split and merge on the
        // verticals above and below the stations, loops join them there.
        'elk.layered.spacing.nodeNodeBetweenLayers': '56',
        'elk.spacing.edgeEdge': String(METRO.apart),
        'elk.spacing.edgeNode': '9',
        'elk.layered.spacing.edgeEdgeBetweenLayers': String(METRO.apart),
        'elk.layered.spacing.edgeNodeBetweenLayers': '24',
        'elk.spacing.labelNode': '5',
        'elk.layered.mergeEdges': 'false',
        'elk.padding': '[top=20,left=20,bottom=20,right=20]',
      },
      children,
      edges,
    };
    return { root, geo };
  };

  // Pass 1 with the types' dots in the graph's type order; pass 2 with them
  // ordered by the first pass's positions, in each of the placements, with
  // the lines into a station apart and not (see ownIn): the one with the
  // straightest tracks either way, the one with the lines apart unless that
  // leaves fewer tracks straight.
  const portOrder = portsOf;
  let first = buildElk(portOrder, PLACEMENTS[0], false);
  let out = await layout(first.root, signal);
  {
    // The types' dots in the order their stations lie (mean x of their dots).
    const sum = new Map<string, { x: number; n: number }>();
    for (const c of out.children ?? []) {
      const gm = first.geo.get(c.id);
      if (!gm) continue;
      for (const [type, dx] of gm.dotX) {
        const e = sum.get(type) ?? { x: 0, n: 0 };
        e.x += (c.x ?? 0) + dx;
        e.n += 1;
        sum.set(type, e);
      }
    }
    const meanX = (t: string) => {
      const e = sum.get(t);
      return e ? e.x / e.n : 0;
    };
    typeRank = new Map([...typeOrder].sort((a, b) => meanX(a) - meanX(b) || typeRank.get(a)! - typeRank.get(b)!).map((t, i) => [t, i]));
    const runs = await Promise.all(
      [true, false].flatMap((apart) =>
        PLACEMENTS.map(async (placement) => {
          const built = buildElk(portOrder, placement, apart);
          return { built, out: await layout(built.root, signal), placement, apart };
        }),
      ),
    );
    const cls = new Map(routed.map((a) => [a.id, a]));
    const pick = (apart: boolean) => {
      let best: { run: (typeof runs)[number]; straight: number; score: number } | null = null;
      for (const [i, run] of runs.entries()) {
        if (i < PLACEMENTS.length !== apart) continue;
        const s = straightness(run.out, cls);
        if (!best || s.score > best.score + 1e-9) best = { run, ...s };
      }
      return best!;
    };
    const apart = pick(true);
    const together = pick(false);
    const chosen = apart.straight >= together.straight - 1e-9 ? apart : together;
    first = chosen.run.built;
    out = chosen.run.out;
    // The stations on a branch right of their track (see mirrored): laid out
    // again with their cards on the left, kept if they still lie there.
    const right = (run: { built: typeof first; out: ElkNode }) => {
      const at = new Map((run.out.children ?? []).map((c) => [c.id, c]));
      const dotAt = (id: string, type: string) => {
        const c = at.get(id);
        const dx = run.built.geo.get(id)?.dotX.get(type);
        return c && dx !== undefined ? (c.x ?? 0) + dx : undefined;
      };
      return new Set(
        g.nodes
          .filter((n) => n.kind === 'activity')
          .filter((n) =>
            n.types.every((type) => {
              const from = branchFrom.get(`${n.id}|${type}`);
              const x0 = from && dotAt(from, type);
              const x1 = dotAt(n.id, type);
              return x0 !== undefined && x1 !== undefined && x1 > x0 + 1;
            }),
          )
          .map((n) => n.id),
      );
    };
    const toMirror = right(chosen.run);
    if (toMirror.size > 0) {
      mirrored = toMirror;
      const built = buildElk(portOrder, chosen.run.placement, chosen.run.apart);
      const again = { built, out: await layout(built.root, signal) };
      const still = right(again);
      if ([...toMirror].every((id) => still.has(id))) {
        first = again.built;
        out = again.out;
      } else mirrored = new Set();
    }
  }

  // A start terminal ELK left a pixel or two beside its main line moves onto it.
  {
    const edges = (out.edges ?? []) as ElkExtendedEdge[];
    for (const e of edges) {
      const a = routed.find((r) => r.id === e.id);
      const c = a && mainArcs.has(a.id) && nodeById.get(a.source)!.kind === 'start' ? out.children?.find((n) => n.id === a.source) : undefined;
      const sec = e.sections ?? [];
      if (!c || sec.length !== 1) continue;
      const { startPoint: s0, endPoint: s1 } = sec[0];
      const dx = s1.x - s0.x;
      // Only a jog: a straight drop with one small step sideways.
      if (Math.abs(dx) < 0.01 || Math.abs(dx) > 2 || (sec[0].bendPoints ?? []).some((p) => p.x !== s0.x && p.x !== s1.x)) continue;
      c.x = (c.x ?? 0) + dx;
      sec[0].bendPoints = undefined;
      // The start's other arcs leave from the same port.
      const port = sharedPort(c.id, a!.type, 'out');
      for (const o of edges) {
        if (!o.sources.includes(port)) continue;
        for (const os of o.sections ?? []) {
          if (Math.abs(os.startPoint.x - s0.x) > 0.01 || Math.abs(os.startPoint.y - s0.y) > 0.01) continue;
          const next = os.bendPoints?.[0] ?? os.endPoint;
          // The first stretch down from the port moves with it.
          if (os.bendPoints?.length && Math.abs(next.x - s0.x) < 0.01) os.bendPoints[0] = { ...next, x: next.x + dx };
          os.startPoint = { ...os.startPoint, x: os.startPoint.x + dx };
        }
      }
    }
  }

  // --- room for the loops -------------------------------------------------------
  // A loop leaves its station at the bottom, runs down beside the type's other
  // lines, turns off to a lane of its own beside the stations, runs back up and
  // joins the lines into its target from above, running beside them into the
  // dot. The room for it is made by inserting strips into ELK's drawing: a
  // horizontal strip right below the source and right above the target (for
  // the turns), a vertical one beside the stations (for the lane). A strip
  // never cuts through a station: everything beyond it moves on as a whole,
  // lines crossing it get longer.
  const boxes = (out.children ?? []).map((c) => {
    const gm = first.geo.get(c.id)!;
    const label = nodeById.get(c.id)!.kind === 'start' ? gm.cardW + 5 : 0;
    return { x: c.x ?? 0, y: c.y ?? 0, w: gm.w + label, h: gm.h };
  });
  const boxOf = new Map((out.children ?? []).map((c, i) => [c.id, boxes[i]]));
  /** The nearest line at or beyond `v` (in direction `dir`) that runs past every station. */
  const cut = (v: number, dir: 1 | -1, axis: 'x' | 'y') => {
    let at = v + dir * 0.37;
    for (;;) {
      const hit = boxes.find((b) => (axis === 'x' ? b.x < at && at < b.x + b.w : b.y < at && at < b.y + b.h));
      if (!hit) return at;
      at = dir > 0 ? (axis === 'x' ? hit.x + hit.w : hit.y + hit.h) + 0.37 : (axis === 'x' ? hit.x : hit.y) - 0.37;
    }
  };
  const rawPort = (id: string): Pt => {
    const p = portById.get(id)!;
    const b = boxOf.get(p.node)!;
    const at = first.geo.get(p.node)!.pos.get(id)!;
    return { x: b.x + at.x, y: b.y + at.y };
  };
  interface Strip {
    axis: 'x' | 'y';
    at: number;
    /** Horizontal strips: the ports whose loops turn in it; vertical ones: the loops' lanes. */
    items: string[];
    side: 'below' | 'above' | 'left' | 'right';
    start: number;
    size: number;
    /** Horizontal strips: how much farther from the station than the first a port's loops or skips turn (`port|kind`). */
    rows: Map<string, number>;
  }
  const strips = new Map<string, Strip>();
  const strip = (axis: 'x' | 'y', at: number, side: Strip['side']) => {
    const key = `${side}|${Math.round(at)}`;
    let s = strips.get(key);
    if (!s) strips.set(key, (s = { axis, at, items: [], side, start: 0, size: 0, rows: new Map() }));
    return s;
  };
  const kindOf = (a: LabArc) => (skipIds.has(a.id) ? 'skip' : 'loop');
  /**
   * A detour's turns: off its station's line (`out`) and back onto its target's
   * (`in`), each in a strip, in the row of a port (`outKey`, `inKey`).
   */
  interface Plan {
    out: Strip;
    outKey: string;
    in: Strip;
    inKey: string;
    lane: Strip;
  }
  const loopPlan = new Map<string, Plan>();
  // The stations of each type's main track, in order.
  const mainNext = new Map<string, string>();
  const mainPrev = new Map<string, string>();
  for (const a of routed) {
    if (!mainArcs.has(a.id)) continue;
    mainNext.set(`${a.source}|${a.type}`, a.target);
    mainPrev.set(`${a.target}|${a.type}`, a.source);
  }
  /** Whether ELK drew an arc as one straight vertical line. */
  const straightDown = (id: string | undefined) => {
    const e = id ? ((out.edges ?? []) as ElkExtendedEdge[]).find((x) => x.id === id) : undefined;
    const pts = (e?.sections ?? []).flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]);
    return pts.length >= 2 && pts.every((p) => Math.abs(p.x - pts[0].x) < 0.5);
  };
  // Which skips run along their track: from their station to the first one
  // they pass (`start`), from the last one they pass to their target (`end`).
  // Where a skip would arrive along a stretch of track another one leaves
  // along, the two would lie side by side there, though neither goes where
  // the other comes from: on such a stretch the leaving ones turn off right
  // below their station and the arriving ones join right above their target
  // (crossing once, plainly).
  const hug = new Map<string, { first: string; last: string; start: boolean; end: boolean }>();
  {
    const leaving = new Set<string>();
    const arriving = new Set<string>();
    for (const a of skips) {
      const first = mainNext.get(`${a.source}|${a.type}`);
      const last = mainPrev.get(`${a.target}|${a.type}`);
      const firstArc = routed.find((r) => mainArcs.has(r.id) && r.source === a.source && r.target === first && r.type === a.type);
      const lastArc = routed.find((r) => mainArcs.has(r.id) && r.source === last && r.target === a.target && r.type === a.type);
      if (!first || !last || !boxOf.has(first) || !boxOf.has(last) || !straightDown(firstArc?.id) || !straightDown(lastArc?.id)) continue;
      hug.set(a.id, { first, last, start: true, end: true });
      leaving.add(firstArc!.id);
      arriving.add(lastArc!.id);
    }
    for (const a of skips) {
      const h = hug.get(a.id);
      if (!h) continue;
      const firstArc = routed.find((r) => mainArcs.has(r.id) && r.source === a.source && r.target === h.first && r.type === a.type)!;
      const lastArc = routed.find((r) => mainArcs.has(r.id) && r.source === h.last && r.target === a.target && r.type === a.type)!;
      if (arriving.has(firstArc.id)) h.start = false;
      if (leaving.has(lastArc.id)) h.end = false;
    }
  }
  for (const a of [...detours].sort((p, q) => q.weight - p.weight)) {
    const outId = sharedPort(a.source, a.type, 'out');
    const inId = sharedPort(a.target, a.type, 'in');
    const sp = rawPort(outId);
    const tp = rawPort(inId);
    const s = boxOf.get(a.source)!;
    const t = boxOf.get(a.target)!;
    let toLeft: boolean;
    let left = 0;
    let right: number;
    let turnOff = { strip: strip('y', cut(sp.y, 1, 'y'), 'below'), key: outId };
    let turnIn = { strip: strip('y', cut(tp.y, -1, 'y'), 'above'), key: inId };
    if (skipIds.has(a.id)) {
      // A skip runs along its main track to just above the first station it
      // passes, around the right of the stations it passes, beyond their
      // cards, and back onto the track right below the last one; if the
      // track runs straight there (else from its station to its target).
      const h = hug.get(a.id);
      let from = sp.y;
      let to = tp.y;
      if (h?.start) {
        const firstIn = sharedPort(h.first, a.type, 'in');
        turnOff = { strip: strip('y', cut(rawPort(firstIn).y, -1, 'y'), 'above'), key: firstIn };
        from = boxOf.get(h.first)!.y;
      }
      if (h?.end) {
        const lastOut = sharedPort(h.last, a.type, 'out');
        turnIn = { strip: strip('y', cut(rawPort(lastOut).y, 1, 'y'), 'below'), key: lastOut };
        to = boxOf.get(h.last)!.y + boxOf.get(h.last)!.h;
      }
      const lo = Math.min(sp.x, tp.x);
      const hi = Math.max(sp.x, tp.x);
      let edge = hi;
      for (const b of boxes) {
        if (b.y < to && b.y + b.h > from && b.x <= hi && b.x + b.w >= lo) edge = Math.max(edge, b.x + b.w);
      }
      right = cut(edge, 1, 'x');
      toLeft = false;
    } else {
      // A loop's lane on the side with the shorter way round (the cards stand on the right).
      left = cut(Math.min(s.x, t.x), -1, 'x');
      right = cut(Math.max(s.x + s.w, t.x + t.w), 1, 'x');
      toLeft = Math.min(sp.x, tp.x) - left <= right - Math.max(sp.x, tp.x);
    }
    // A station's loops on one side share a lane: one line as wide as they are
    // together, parting as they reach their targets.
    const lane = toLeft ? strip('x', left, 'left') : strip('x', right, 'right');
    if (!lane.items.includes(outId)) lane.items.push(outId);
    if (!turnOff.strip.items.includes(turnOff.key)) turnOff.strip.items.push(turnOff.key);
    if (!turnIn.strip.items.includes(turnIn.key)) turnIn.strip.items.push(turnIn.key);
    loopPlan.set(a.id, { out: turnOff.strip, outKey: turnOff.key, in: turnIn.strip, inKey: turnIn.key, lane });
  }
  const LEAD = 26;
  const TRACK = METRO.apart;
  const LANE_GAP = METRO.apart;
  /** From where a loop turns off to the centre of the end below it. */
  const END_AFTER = 22;
  /** The loops and skips sharing a station's lane, and how far up or down they reach together. */
  const laneLoops = (s: Strip, port: string) => detours.filter((a) => loopPlan.get(a.id)!.lane === s && sharedPort(a.source, a.type, 'out') === port);
  const laneWidth = (s: Strip, port: string) => laneLoops(s, port).reduce((sum, a) => sum + arcWidth.get(a.id)!, 0);
  const laneSpan = (s: Strip, port: string) =>
    Math.max(...laneLoops(s, port).map((a) => Math.abs(rawPort(port).y - rawPort(sharedPort(a.target, a.type, 'in')).y)));
  /** Between a port's loops turning off and its skips turning off (or, above a station, joining). */
  const STAGE = 14;
  const deferredPorts = new Set(endAfterLoop.values());
  for (const s of strips.values()) {
    if (s.axis === 'y') {
      // A row per port and kind: leaving a station the loops part first, the
      // skips a little later (the other lines later still, where ELK bends
      // them); arriving the other way round, the loops joining last.
      const below = s.side === 'below';
      let at = 0;
      // Lines turning off the track and lines joining it get rows of their
      // own, so they never run along the same stretch: above a station the
      // joining ones nearer it, below a station the ones turning off.
      const groups = below
        ? ([['loop', 'off'], ['loop', 'on'], ['skip', 'off'], ['skip', 'on']] as const)
        : ([['loop', 'on'], ['loop', 'off'], ['skip', 'on'], ['skip', 'off']] as const);
      let last: string | null = null;
      for (const [kind, role] of groups) {
        for (const port of s.items) {
          const used = detours.some((a) => {
            const p = loopPlan.get(a.id)!;
            return kindOf(a) === kind && (role === 'off' ? p.out === s && p.outKey === port : p.in === s && p.inKey === port);
          });
          if (!used) continue;
          if (last !== null) at += last === `${kind}|${role}` ? TRACK : STAGE;
          s.rows.set(`${port}|${kind}|${role}`, at);
          last = `${kind}|${role}`;
        }
      }
      s.size = LEAD + at + 6;
      // Room for an end below where its station's loops turn off.
      for (const port of s.items) {
        const row = s.rows.get(`${port}|loop|off`);
        if (below && row !== undefined && deferredPorts.has(port)) s.size = Math.max(s.size, LEAD + row + END_AFTER + METRO.terminalR + 12);
      }
    } else {
      // The shorter lanes nearer the stations, so the lanes nest.
      s.items.sort((p, q) => laneSpan(s, p) - laneSpan(s, q));
      s.size = s.items.reduce((sum, port) => sum + laneWidth(s, port) + LANE_GAP, LANE_GAP);
    }
  }
  const ordered = [...strips.values()].sort((p, q) => p.at - q.at);
  const shift = (axis: 'x' | 'y', v: number) => ordered.reduce((sum, s) => (s.axis === axis && s.at < v ? sum + s.size : sum), 0);
  const mapX = (x: number) => x + shift('x', x);
  const mapY = (y: number) => y + shift('y', y);
  {
    // Where a strip starts once inserted (strips at the same place one after the other).
    const used = new Map<string, number>();
    for (const s of ordered) {
      const key = `${s.axis}|${s.at}`;
      const before = used.get(key) ?? 0;
      s.start = (s.axis === 'x' ? mapX(s.at) : mapY(s.at)) + before;
      used.set(key, before + s.size);
    }
  }
  const mapPt = (p: Pt): Pt => ({ x: mapX(p.x), y: mapY(p.y) });

  // --- geometry out -------------------------------------------------------------
  const portAbs = new Map<string, Pt>();
  const stations: MetroStation[] = [];
  const endStations: MetroStation[] = [];
  /** Tracks of the arcs into ends below their station. */
  const endTracks = new Map<string, Pt[]>();
  for (const c of out.children ?? []) {
    const node = nodeById.get(c.id)!;
    const gm = first.geo.get(c.id)!;
    const x = mapX(c.x ?? 0);
    const y = mapY(c.y ?? 0);
    const cy = y + gm.top / 2;
    const dots = [...gm.dotX].map(([type, dx]) => ({ type, x: x + dx, y: cy }));
    const dotOf = new Map(dots.map((d) => [d.type, d]));
    const ports: MetroPort[] = [];
    for (const p of portOrder.get(c.id) ?? []) {
      const at = gm.pos.get(p.id)!;
      const pt = { x: x + at.x, y: y + at.y };
      portAbs.set(p.id, pt);
      ports.push({ arcs: p.arcs, type: p.type, width: portWidth(p), x: pt.x, y: pt.y, dot: dotOf.get(p.type) ?? pt });
    }
    for (const endId of endsBelow.get(c.id) ?? []) {
      const end = nodeById.get(endId)!;
      const arc = attachedEnd.get(endId)!;
      const type = end.types[0];
      const dot = dotOf.get(type)!;
      const box = METRO.terminalR + 2;
      let ecy = y + gm.top + 8 + METRO.terminalR;
      let from = { x: dot.x, y: y + gm.top };
      const after = endAfterLoop.get(endId);
      const turns = after ? ordered.find((s) => s.side === 'below' && s.items.includes(after)) : undefined;
      if (after && turns) {
        // Below where the loops leaving the same port turn off.
        ecy = turns.start + LEAD + (turns.rows.get(`${after}|loop|off`) ?? 0) + END_AFTER;
        from = { x: dot.x, y: y + gm.h };
      }
      const to = { x: dot.x, y: ecy - box };
      endTracks.set(arc.id, [from, to]);
      const width = arcWidth.get(arc.id)!;
      ports.push({ arcs: [arc.id], type, width, x: from.x, y: from.y, dot });
      endStations.push({
        id: end.id,
        kind: 'end',
        label: end.label,
        types: end.types,
        frequency: end.frequency,
        x: dot.x - box,
        y: ecy - box,
        w: 2 * box,
        h: 2 * box,
        capsule: { x: dot.x - box, y: ecy - box, w: 2 * box, h: 2 * box },
        dots: [{ type, x: dot.x, y: ecy }],
        ports: [{ arcs: [arc.id], type, width, x: to.x, y: to.y, dot: { x: dot.x, y: ecy } }],
        card: null,
        selfLoops: [],
      });
    }
    const isActivity = node.kind === 'activity';
    stations.push({
      id: node.id,
      kind: node.kind,
      label: node.label,
      types: node.types,
      frequency: node.frequency,
      x,
      y,
      w: gm.w,
      h: gm.h,
      capsule: isActivity
        ? { x: x + gm.capsuleX, y: cy - (METRO.dotR + 3), w: gm.capsuleW, h: (METRO.dotR + 3) * 2 }
        : { x, y, w: gm.capsuleW, h: gm.h },
      dots,
      ports,
      card: isActivity ? { x: x + gm.cardX, y: y + 2, w: gm.cardW, h: gm.top - 4 } : null,
      selfLoops: (selfByNode.get(node.id) ?? []).map((s) => ({ type: s.type, weight: s.weight, avgLeadTime: s.avgLeadTime })),
    });
  }
  stations.push(...endStations);
  const stationById = new Map(stations.map((s) => [s.id, s]));

  const arcs: MetroArc[] = [];
  const elkEdges = new Map((out.edges ?? []).map((e) => [e.id, e as ElkExtendedEdge]));
  for (const a of routed) {
    const e = elkEdges.get(a.id);
    let points: Pt[] = [...(endTracks.get(a.id) ?? [])];
    for (const s of e?.sections ?? []) points.push(...[s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map(mapPt));
    const plan = loopPlan.get(a.id);
    if (plan) {
      const sp = portAbs.get(sharedPort(a.source, a.type, 'out'))!;
      const tp = portAbs.get(sharedPort(a.target, a.type, 'in'))!;
      const kind = kindOf(a);
      // Rows count away from the station: down in a strip below it, up in one above.
      const turnY = (s: Strip, key: string, role: 'off' | 'on') => {
        const row = s.rows.get(`${key}|${kind}|${role}`)!;
        return s.side === 'below' ? s.start + LEAD + row : s.start + s.size - LEAD - row;
      };
      const y1 = turnY(plan.out, plan.outKey, 'off');
      const y2 = turnY(plan.in, plan.inKey, 'on');
      const port = sharedPort(a.source, a.type, 'out');
      const k = plan.lane.items.indexOf(port);
      const before = plan.lane.items.slice(0, k).reduce((sum, p) => sum + laneWidth(plan.lane, p) + LANE_GAP, LANE_GAP);
      const off = before + laneWidth(plan.lane, port) / 2;
      const lx = plan.lane.side === 'left' ? plan.lane.start + plan.lane.size - off : plan.lane.start + off;
      points = [sp, { x: sp.x, y: y1 }, { x: lx, y: y1 }, { x: lx, y: y2 }, { x: tp.x, y: y2 }, tp];
    }
    if (points.length < 2) {
      // Fall back to a straight line between the slots.
      const from = portAbs.get(sharedPort(a.source, a.type, 'out'));
      const to = portAbs.get(sharedPort(a.target, a.type, 'in'));
      points = from && to ? [from, to] : [];
    }
    arcs.push({
      id: a.id,
      source: a.source,
      target: a.target,
      type: a.type,
      weight: a.weight,
      avgLeadTime: a.avgLeadTime,
      cls: a.cls,
      detour: !!plan,
      width: arcWidth.get(a.id)!,
      points: dedupe(points),
      curve: false,
      path: null,
    });
  }
  // Interleaving arcs: a curve between the type's dots; a→b and b→a bulge to
  // opposite sides so both stay visible.
  for (const a of curved) {
    const s = stationById.get(a.source)?.dots.find((d) => d.type === a.type);
    const t = stationById.get(a.target)?.dots.find((d) => d.type === a.type);
    if (!s || !t) continue;
    const dx = t.x - s.x;
    const dy = t.y - s.y;
    const len = Math.hypot(dx, dy) || 1;
    const bulge = Math.max(14, len * 0.22) * (a.source < a.target ? 1 : -1);
    const nx = (-dy / len) * bulge;
    const ny = (dx / len) * bulge;
    arcs.push({
      id: a.id,
      source: a.source,
      target: a.target,
      type: a.type,
      weight: a.weight,
      avgLeadTime: a.avgLeadTime,
      cls: 'interleave',
      detour: false,
      width: Math.min(arcWidth.get(a.id)!, 2),
      points: [s, { x: s.x + dx / 3 + nx, y: s.y + dy / 3 + ny }, { x: s.x + (2 * dx) / 3 + nx, y: s.y + (2 * dy) / 3 + ny }, t],
      curve: true,
      path: null,
    });
  }

  separateUnrelated(arcs.filter((a) => !a.curve));

  // --- the lines as drawn ------------------------------------------------------
  // Where the arcs of a port run together they lie side by side (see arrange):
  // the offsets along each arc from its source's port and from its target's.
  const arcById = new Map(arcs.map((a) => [a.id, a]));
  const fromSource = new Map<string, Interval[]>();
  const fromTarget = new Map<string, Interval[]>();
  for (const p of portById.values()) {
    const polys: Poly[] = [];
    for (const id of p.arcs) {
      const a = arcById.get(id);
      if (a && a.points.length >= 2) polys.push(toPoly(id, a.width, p.side === 'out' ? a.points : [...a.points].reverse()));
    }
    if (polys.length === 0) continue;
    // Under a station with the type's end below it, the other lines pass beside
    // the end; loops alone run beside the line into the end until they turn off.
    const end = p.side === 'out' ? (endsBelow.get(p.node) ?? []).find((id) => nodeById.get(id)!.types[0] === p.type) : undefined;
    if (end) {
      const endArc = arcById.get(attachedEnd.get(end)!.id);
      if (endArc && endAfterLoop.has(end) && p.arcs.every((id) => loopIds.has(id))) polys.push(toPoly(endArc.id, endArc.width, endArc.points));
      else {
        const s0 = polys[0].pts[0];
        polys.push(toPoly(GHOST, 2 * METRO.terminalR + 6, [s0, { x: s0.x, y: s0.y + 1e5 }]));
      }
    }
    if (polys.length < 2) continue;
    const rec = new Map<string, Interval[]>();
    arrange(polys, 0, rec);
    for (const poly of polys) {
      if (poly.id === GHOST) continue;
      const list = rec.get(poly.id) ?? [];
      if (p.side === 'out') fromSource.set(poly.id, list);
      else {
        const total = poly.at[poly.at.length - 1];
        fromTarget.set(poly.id, list.map((iv) => ({ from: total - iv.to, to: total - iv.from, o: -iv.o })));
      }
    }
  }
  for (const a of arcs) {
    if (a.curve || a.points.length < 2) continue;
    const src = stationById.get(a.source)?.dots.find((d) => d.type === a.type);
    const tgt = stationById.get(a.target)?.dots.find((d) => d.type === a.type);
    a.path = offsetPath(a.points, fromSource.get(a.id) ?? [], fromTarget.get(a.id) ?? [], src, tgt);
  }

  const grown = (axis: 'x' | 'y') => ordered.reduce((sum, s) => (s.axis === axis ? sum + s.size : sum), 0);
  return { width: (out.width ?? 0) + grown('x'), height: (out.height ?? 0) + grown('y'), stations, arcs, hiddenArcs, types: typeOrder, notes };
}

/**
 * The node placements tried: Brandes–Köpf honours the main arcs'
 * straightness priority (network simplex does not); which of its four
 * alignments keeps the most tracks straight depends on the graph.
 */
const PLACEMENTS: Array<Record<string, string>> = ['RIGHTUP', 'LEFTUP', 'RIGHTDOWN', 'LEFTDOWN'].map((alignment) => ({
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.layered.nodePlacement.bk.fixedAlignment': alignment,
  'elk.layered.nodePlacement.favorStraightEdges': 'true',
}));

/**
 * Share of the forward arcs' weight running as one straight vertical line;
 * as the score less a little for every bend, so of equally straight layouts
 * the calmer wins.
 */
function straightness(out: ElkNode, arcs: Map<string, LabArc & { cls: 'forward' | 'back' }>): { straight: number; score: number } {
  let straight = 0;
  let bends = 0;
  let total = 0;
  for (const e of (out.edges ?? []) as ElkExtendedEdge[]) {
    const a = arcs.get(e.id);
    if (!a || a.cls !== 'forward') continue;
    const pts: Pt[] = [];
    for (const s of e.sections ?? []) pts.push(s.startPoint, ...(s.bendPoints ?? []), s.endPoint);
    if (pts.length < 2) continue;
    total += a.weight;
    if (pts.every((p) => Math.abs(p.x - pts[0].x) < 0.5)) straight += a.weight;
    bends += (dedupe(pts).length - 2) * a.weight;
  }
  return total ? { straight: straight / total, score: (straight - 0.01 * bends) / total } : { straight: 0, score: 0 };
}

/** ELK's priorities for main-track arcs: straight and short. */
const MAIN_ARC_OPTIONS = {
  'elk.layered.priority.straightness': '1000',
  'elk.layered.priority.shortness': '10',
  'elk.layered.priority.direction': '10',
};

/**
 * The main track of every type: the path of its forward arcs from its start
 * to its end through the most stations; of equally long ones the heaviest.
 * Forward arcs follow the flow order, so the paths are found in one sweep
 * along it. Where an arc skipping some of its stations is heavier than the
 * way through them, and those stations are only passed (their lines, of any
 * type, run between the stations of that stretch), the skip is the main
 * track: the frequent way runs straight down, the rarer one branches off
 * through those stations and rejoins it.
 */
function mainTracks(
  g: LabGraph,
  routed: Array<LabArc & { cls: 'forward' | 'back' }>,
  order: string[],
): { main: Set<string>; branchFrom: Map<string, string> } {
  const ins = new Map<string, LabArc[]>();
  for (const a of routed) {
    if (a.cls !== 'forward') continue;
    ins.set(a.target, [...(ins.get(a.target) ?? []), a]);
  }
  const main = new Set<string>();
  /** The stations a heavier skip passes (`station|type`): the station the branch leaves the track at. */
  const branchFrom = new Map<string, string>();
  for (const n of g.nodes) {
    if (n.kind !== 'start') continue;
    const type = n.types[0];
    // Longest path (stations, then weight) from the start to every node.
    const best = new Map<string, { len: number; w: number; via: LabArc | null }>([[n.id, { len: 0, w: 0, via: null }]]);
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
    const path: LabArc[] = [];
    for (let at = end ? best.get(end.id) : undefined; at?.via; at = best.get(at.via.source)) path.unshift(at.via);
    // The heavier skips over stations only passed.
    for (let i = 0; i < path.length; i++) {
      const u = path[i].source;
      let swap: { arc: LabArc; j: number } | null = null;
      for (let j = i + 1; j < path.length; j++) {
        const v = path[j].target;
        const arc = routed.find((a) => a.cls === 'forward' && a.type === type && a.source === u && a.target === v);
        if (!arc || arc.weight <= path[i].weight || (swap && arc.weight <= swap.arc.weight)) continue;
        const stretch = new Set(path.slice(i, j + 1).map((a) => a.source).concat(v));
        const passed = new Set(path.slice(i + 1, j + 1).map((a) => a.source));
        const local = routed.every((a) => !(passed.has(a.source) || passed.has(a.target)) || (stretch.has(a.source) && stretch.has(a.target)));
        if (local) swap = { arc, j };
      }
      if (swap) {
        for (const a of path.slice(i + 1, swap.j + 1)) branchFrom.set(`${a.source}|${type}`, u);
        path.splice(i, swap.j - i + 1, swap.arc);
      }
    }
    for (const a of path) main.add(a.id);
  }
  return { main, branchFrom };
}

// --- lines that don't belong together -----------------------------------------------

/** Lines sharing a station at either end may run together; the others may not. */
const related = (a: MetroArc, b: MetroArc) => (a.source === b.source || a.target === b.target) && a.type === b.type;

/**
 * How much of two lines runs on (or right beside) the same stretch, though
 * they share no station: there a reader could change from one to the other.
 */
function overlap(a: MetroArc, b: MetroArc): number {
  if (related(a, b)) return 0;
  const near = (a.width + b.width) / 2 + METRO.apart * 0.75;
  let sum = 0;
  for (let i = 0; i + 1 < a.points.length; i++) {
    const p = a.points[i];
    const q = a.points[i + 1];
    for (let j = 0; j + 1 < b.points.length; j++) {
      const r = b.points[j];
      const s = b.points[j + 1];
      const along = (u: 'x' | 'y', v: 'x' | 'y') =>
        Math.abs(p[u] - q[u]) < 0.01 && Math.abs(r[u] - s[u]) < 0.01 && Math.abs(p[u] - r[u]) < near
          ? Math.max(0, Math.min(Math.max(p[v], q[v]), Math.max(r[v], s[v])) - Math.max(Math.min(p[v], q[v]), Math.min(r[v], s[v])))
          : 0;
      sum += along('x', 'y') + along('y', 'x');
    }
  }
  return sum;
}

/**
 * ELK draws the lines sharing a port as one branching line, at one height
 * between two rows of stations, and joins those sharing a port with one of
 * them too: lines from two stations into a common end, say, make all the
 * lines of both stations one, so a line seems to run on into a station it
 * never reaches. This moves such a stretch, across or along (with the
 * stretches of the other lines leaving its port lying on it), to the free
 * place nearest it, between the stretches either side of it, where
 * unrelated lines lie on top of (or right beside) each other the least;
 * detours stay put.
 */
function separateUnrelated(arcs: MetroArc[]): void {
  const step = METRO.apart;
  const total = (moved: Set<MetroArc>) => {
    let sum = 0;
    for (const a of moved) for (const b of arcs) if (b !== a && !(moved.has(b) && b.id < a.id)) sum += overlap(a, b);
    return sum;
  };
  const stuck = new Set<string>();
  for (let round = 0; round < 60; round++) {
    // The worst pair of unrelated lines on the same stretch, across or along.
    // `u` is the coordinate the stretch keeps (y across, x along).
    let worst: { a: MetroArc; i: number; u: 'x' | 'y'; len: number } | null = null;
    for (const a of arcs) {
      if (a.detour) continue;
      for (let i = 1; i + 2 < a.points.length; i++) {
        const p = a.points[i];
        const q = a.points[i + 1];
        const u = Math.abs(p.y - q.y) < 0.01 ? 'y' : Math.abs(p.x - q.x) < 0.01 ? 'x' : null;
        if (!u || stuck.has(`${a.id}|${i}`)) continue;
        for (const b of arcs) {
          if (b === a || related(a, b)) continue;
          const len = overlap({ ...a, points: [p, q] }, b);
          if (len > 1 && (!worst || len > worst.len)) worst = { a, i, u, len };
        }
      }
    }
    if (!worst) break;
    const u = worst.u;
    // The stretch and those of its port's lines lying on it, moved together.
    // (ELK joins every line sharing a port with another, a chain through
    // their stations; lines sharing only their target may well run apart.)
    const at0 = worst.a.points[worst.i][u];
    const group = new Map<MetroArc, number>();
    for (const c of arcs) {
      if (c.detour || c.source !== worst.a.source || c.type !== worst.a.type) continue;
      for (let i = 1; i + 2 < c.points.length; i++) {
        if (Math.abs(c.points[i][u] - at0) < 0.01 && Math.abs(c.points[i + 1][u] - at0) < 0.01) group.set(c, i);
      }
    }
    // Moved to the best free place: between the far ends of the stretches
    // either side of it (so those keep their direction), clear of the
    // corners. Whether anything was better.
    const shift = (group: Map<MetroArc, number>) => {
      let lo = -Infinity;
      let hi = Infinity;
      for (const [c, i] of group) {
        for (const n of [c.points[i - 1][u], c.points[i + 2][u]]) {
          if (n < at0) lo = Math.max(lo, n + METRO.cornerR + 2);
          else hi = Math.min(hi, n - METRO.cornerR - 2);
        }
      }
      const moved = new Set(group.keys());
      const place = (v: number) => {
        for (const [c, i] of group) {
          c.points[i] = { ...c.points[i], [u]: v };
          c.points[i + 1] = { ...c.points[i + 1], [u]: v };
        }
      };
      let best = { v: at0, score: total(moved) };
      for (let k = 1; k <= 6; k++) {
        for (const v of [at0 - k * step, at0 + k * step]) {
          if (v < lo || v > hi) continue;
          place(v);
          const score = total(moved);
          if (score < best.score - 1) best = { v, score };
        }
      }
      place(best.v);
      return best.v !== at0;
    };
    // If the port's lines find no better place together (another of them
    // turning soon), the line alone: lines of one station may part.
    if (shift(group)) continue;
    if (group.size > 1 && shift(new Map([[worst.a, worst.i]]))) continue;
    for (const [c, i] of group) stuck.add(`${c.id}|${i}`);
  }
  // A line arriving down the column other lines leave their station by,
  // before they have turned away (whichever lies higher, one of two lines
  // crossing between two columns does): it comes down beside the column,
  // crosses them plainly and steps into it only once they are gone. A
  // detour, coming from its lane, turns in lower instead.
  for (const a of arcs) {
    const n = a.points.length;
    if (n < 4) continue;
    const h = a.points[n - 3];
    const p = a.points[n - 2];
    const q = a.points[n - 1];
    if (Math.abs(p.x - q.x) > 0.01 || Math.abs(h.y - p.y) > 0.01 || Math.abs(h.x - p.x) < 0.01) continue;
    const leaving = arcs.filter((b) => {
      if (b === a || related(a, b) || b.points.length < 3) return false;
      const [s, t] = b.points;
      return Math.abs(s.x - p.x) < (a.width + b.width) / 2 + 1 && Math.abs(t.x - s.x) < 0.01 && t.y > p.y + 1 && s.y < q.y;
    });
    if (leaving.length === 0) continue;
    const gone = Math.max(...leaving.map((b) => b.points[1].y)) + METRO.apart;
    if (gone > q.y - METRO.cornerR - 2) continue;
    const old = a.points;
    const before = arcs.reduce((s, b) => s + overlap(a, b), 0);
    if (a.detour) {
      a.points = [...old.slice(0, n - 3), { x: h.x, y: gone }, { x: p.x, y: gone }, q];
      if (arcs.reduce((s, b) => s + overlap(a, b), 0) >= before) a.points = old;
      continue;
    }
    // Beside all the lines leaving there, on the side it comes from.
    const side = Math.sign(h.x - p.x);
    const column = arcs.filter((b) => b.points.length >= 2 && Math.abs(b.points[0].x - p.x) < 0.01 && b.source === leaving[0].source);
    const x = p.x + side * (column.reduce((s, b) => s + b.width, 0) / 2 + METRO.apart);
    if ((h.x - x) * side < METRO.cornerR) continue;
    a.points = [...old.slice(0, n - 2), { x, y: p.y }, { x, y: gone }, { x: p.x, y: gone }, q];
    if (arcs.reduce((s, b) => s + overlap(a, b), 0) >= before) a.points = old;
  }
}

// --- shared runs of tracks ---------------------------------------------------------

export interface Poly {
  id: string;
  /** Line width of the arc. */
  width: number;
  pts: Pt[];
  /** Length along the polyline at each point. */
  at: number[];
}

const EPS = 0.01;

export function toPoly(id: string, width: number, pts: Pt[]): Poly {
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return { id, width, pts, at };
}

/** Direction of the polyline just after length `len`; null at its end. */
function dirAfter(p: Poly, len: number): Pt | null {
  for (let i = 0; i + 1 < p.pts.length; i++) {
    if (len < p.at[i + 1] - EPS) {
      const l = p.at[i + 1] - p.at[i] || 1;
      return { x: (p.pts[i + 1].x - p.pts[i].x) / l, y: (p.pts[i + 1].y - p.pts[i].y) / l };
    }
  }
  return null;
}

function nextBreak(p: Poly, len: number): number {
  for (const a of p.at) if (a > len + EPS) return a;
  return p.at[p.at.length - 1];
}

const sameDir = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3;

/** The point at a length along the polyline. */
function pointAt(p: Poly, len: number): Pt {
  for (let i = 0; i + 1 < p.pts.length; i++) {
    if (len <= p.at[i + 1] + EPS) {
      const l = p.at[i + 1] - p.at[i] || 1;
      const t = Math.min(1, Math.max(0, (len - p.at[i]) / l));
      return { x: p.pts[i].x + (p.pts[i + 1].x - p.pts[i].x) * t, y: p.pts[i].y + (p.pts[i + 1].y - p.pts[i].y) * t };
    }
  }
  return p.pts[p.pts.length - 1];
}

/** How far polylines starting together run together from `from` on. */
function sharedLength(polys: Poly[], from: number): number {
  let len = from;
  for (;;) {
    const d0 = dirAfter(polys[0], len);
    if (!d0) return len;
    for (const p of polys) {
      const d = dirAfter(p, len);
      if (!d || !sameDir(d, d0)) return len;
    }
    len = Math.min(...polys.map((p) => nextBreak(p, len)));
  }
}

/** A stretch along an arc (lengths from its port) and its offset sideways. */
export interface Interval {
  from: number;
  to: number;
  /** To the left of the direction of travel, in px. */
  o: number;
}

/** A line standing for a type's end below its station, which the others pass. */
const GHOST = '\u0000end';

/**
 * Side-by-side offsets of polylines running together from `from` (all start
 * at one point): as long as they run the same way they lie next to each other,
 * touching. Where they part, the bundle going on straight keeps its place on
 * the route; the bundles turning left lie to its left, those turning right to
 * its right, each in the order it keeps around its corner, so no line crosses
 * another. Records each line's offset per stretch in `rec`; returns the
 * offsets at `from`.
 */
export function arrange(polys: Poly[], from: number, rec: Map<string, Interval[]>): Map<string, number> {
  if (polys.length === 1) return new Map([[polys[0].id, 0]]);
  const len = sharedLength(polys, from);
  // Straight, left and right as seen where they part (the shared stretch may turn corners).
  const d = dirAfter(polys[0], len > from + EPS ? len - 0.05 : from) ?? { x: 0, y: 1 };
  const straight: Poly[] = [];
  const left: Poly[] = [];
  const right: Poly[] = [];
  const ended: Poly[] = [];
  for (const p of polys) {
    const e = dirAfter(p, len);
    if (!e) ended.push(p);
    else if (sameDir(e, d)) straight.push(p);
    else if (d.x * e.y - d.y * e.x < 0) left.push(p);
    else right.push(p);
  }
  // A group as large as the bundle cannot part any further.
  const sub = (grp: Poly[]) =>
    grp.length === 0 ? new Map<string, number>() : grp.length === polys.length ? new Map(grp.map((p) => [p.id, 0])) : arrange(grp, len, rec);
  const onStraight = sub(straight);
  const onLeft = sub(left);
  const onRight = sub(right);
  const pos = new Map<string, number>();
  let leftEdge: number;
  let rightEdge: number;
  if (straight.length) {
    leftEdge = -Infinity;
    rightEdge = Infinity;
    for (const p of straight) {
      const o = onStraight.get(p.id) ?? 0;
      pos.set(p.id, o);
      leftEdge = Math.max(leftEdge, o + p.width / 2);
      rightEdge = Math.min(rightEdge, o - p.width / 2);
    }
  } else {
    const sum = (list: Poly[]) => list.reduce((s, p) => s + p.width, 0);
    leftEdge = rightEdge = (sum(right) + sum(ended) - sum(left)) / 2;
  }
  // Left stays left around a corner: nearest the straight bundle goes the line
  // that will be rightmost after the turn.
  for (const p of [...left].sort((a, b) => (onLeft.get(a.id) ?? 0) - (onLeft.get(b.id) ?? 0))) {
    pos.set(p.id, leftEdge + p.width / 2);
    leftEdge += p.width;
  }
  for (const p of [...right].sort((a, b) => (onRight.get(b.id) ?? 0) - (onRight.get(a.id) ?? 0))) {
    pos.set(p.id, rightEdge - p.width / 2);
    rightEdge -= p.width;
  }
  for (const p of ended) {
    pos.set(p.id, rightEdge - p.width / 2);
    rightEdge -= p.width;
  }
  if (len > from + EPS) {
    for (const p of polys) rec.set(p.id, [...(rec.get(p.id) ?? []), { from, to: len, o: pos.get(p.id) ?? 0 }]);
  }
  return pos;
}

/**
 * An arc's line as drawn: its track moved sideways where it runs beside
 * others (offsets from its source's port first, then from its target's),
 * with mitred corners whose radii keep parallel lines concentric, and run on
 * vertically into the source's and the target's dot.
 */
export function offsetPath(points: Pt[], fromSource: Interval[], fromTarget: Interval[], from?: Pt, to?: Pt): { points: Pt[]; radii: number[] } {
  const poly = toPoly('', 0, points);
  const total = poly.at[poly.at.length - 1];
  const cuts = new Set<number>(poly.at);
  for (const iv of [...fromSource, ...fromTarget]) {
    cuts.add(iv.from);
    cuts.add(iv.to);
  }
  const sorted = [...cuts].filter((c) => c >= -EPS && c <= total + EPS).sort((a, b) => a - b);
  const offsetAt = (len: number) => {
    const hit = (list: Interval[]) => list.find((iv) => len > iv.from + EPS && len < iv.to - EPS);
    return (hit(fromSource) ?? hit(fromTarget))?.o ?? 0;
  };
  type Piece = { a: Pt; b: Pt; d: Pt; o: number };
  const pieces: Piece[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const l0 = sorted[i];
    const l1 = sorted[i + 1];
    if (l1 - l0 < EPS) continue;
    const a = pointAt(poly, l0);
    const b = pointAt(poly, l1);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const d = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    const o = offsetAt((l0 + l1) / 2);
    const last = pieces[pieces.length - 1];
    if (last && sameDir(last.d, d) && Math.abs(last.o - o) < 0.01) last.b = b;
    else pieces.push({ a, b, d, o });
  }
  if (pieces.length === 0) return { points, radii: points.map(() => METRO.cornerR) };
  const leftOf = (d: Pt) => ({ x: d.y, y: -d.x });
  const shift = (p: Pt, d: Pt, o: number) => ({ x: p.x + leftOf(d).x * o, y: p.y + leftOf(d).y * o });
  const out: Pt[] = [];
  const radii: number[] = [];
  const push = (p: Pt, r: number) => {
    out.push(p);
    radii.push(r);
  };
  const first = pieces[0];
  const start = shift(first.a, first.d, first.o);
  if (from) push({ x: start.x, y: from.y }, 0);
  push(start, 0);
  for (let k = 1; k < pieces.length; k++) {
    const p = pieces[k - 1];
    const c = pieces[k];
    if (!sameDir(p.d, c.d)) {
      const l1 = leftOf(p.d);
      const l2 = leftOf(c.d);
      const corner = { x: c.a.x + l1.x * p.o + l2.x * c.o, y: c.a.y + l1.y * p.o + l2.y * c.o };
      // Lines on the inside of the turn curve tighter, so parallel ones stay parallel.
      const turnsLeft = p.d.x * c.d.y - p.d.y * c.d.x < 0;
      const inside = ((turnsLeft ? 1 : -1) * (p.o + c.o)) / 2;
      push(corner, Math.max(2, METRO.cornerR - inside));
    } else {
      // A step sideways on a straight stretch.
      const lp = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);
      const lc = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
      const t = Math.min(4, lp / 2, lc / 2);
      push(shift({ x: p.b.x - p.d.x * t, y: p.b.y - p.d.y * t }, p.d, p.o), 3);
      push(shift({ x: c.a.x + c.d.x * t, y: c.a.y + c.d.y * t }, c.d, c.o), 3);
    }
  }
  const lastPiece = pieces[pieces.length - 1];
  const end = shift(lastPiece.b, lastPiece.d, lastPiece.o);
  push(end, 0);
  if (to) push({ x: end.x, y: to.y }, 0);
  return { points: dedupe(out), radii: dedupeRadii(out, radii) };
}

/** The radii of the points dedupe keeps. */
function dedupeRadii(points: Pt[], radii: number[]): number[] {
  const out: number[] = [];
  let last: Pt | null = null;
  points.forEach((p, i) => {
    if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) out.push(radii[i]);
    last = p;
  });
  return out;
}

export function dedupe(points: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) out.push({ x: p.x, y: p.y });
  }
  return out;
}

/**
 * Polyline with rounded corners as an SVG path: one radius for all corners or
 * one per point (0: a sharp corner); it shrinks on short segments.
 */
/**
 * An arc's SVG path as drawn: its line (beside the lines it shares a stretch
 * with, into its dots) with rounded corners, or an interleaving arc's curve.
 * a→b and b→a share one curve: both are written from the same end, so their
 * dashes coincide.
 */
export function metroArcD(arc: MetroArc): string {
  if (arc.curve) {
    const cp = arc.source > arc.target ? [...arc.points].reverse() : arc.points;
    return `M${cp[0].x},${cp[0].y} C${cp[1].x},${cp[1].y} ${cp[2].x},${cp[2].y} ${cp[3].x},${cp[3].y}`;
  }
  return roundedPath(arc.path?.points ?? arc.points, arc.path?.radii);
}

export function roundedPath(points: Pt[], radius: number | number[] = METRO.cornerR): string {
  if (points.length === 0) return '';
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1];
    const c = points[i];
    const n = points[i + 1];
    const inLen = Math.hypot(c.x - p.x, c.y - p.y);
    const outLen = Math.hypot(n.x - c.x, n.y - c.y);
    const r = Math.min(Array.isArray(radius) ? (radius[i] ?? METRO.cornerR) : radius, inLen / 2, outLen / 2);
    if (r < 0.5) {
      d += ` L${c.x},${c.y}`;
      continue;
    }
    const a = { x: c.x - ((c.x - p.x) / inLen) * r, y: c.y - ((c.y - p.y) / inLen) * r };
    const b = { x: c.x + ((n.x - c.x) / outLen) * r, y: c.y + ((n.y - c.y) / outLen) * r };
    d += ` L${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L${last.x},${last.y}`;
}
