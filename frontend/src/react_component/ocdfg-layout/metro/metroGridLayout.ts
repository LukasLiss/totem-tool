/**
 * Metro map layout of an object-centric DFG on rows and columns. The graph is
 * the same as in the lanes layout (same data filter, same arc classes from
 * arcClasses.ts); the output is the metro map of metroDfgLayout.ts, drawn by
 * MetroDfgSvg. Every rule is part of the construction, nothing is repaired
 * afterwards:
 *
 *  1. Rows. Every activity stands in a row: one below the lowest activity it
 *     follows (forward arcs only, so loops don't count). A type's start stands
 *     one row above its first activity, its end one row below its last.
 *  2. Columns. Each type's main track (the path through the most stations)
 *     is a straight vertical line wherever it can be: its stations are tied
 *     together so their dots of that type line up. Stations tied together
 *     this way form a column group that moves as one. A tie that would put two
 *     stations on top of each other, or run a line through a station, is
 *     dropped, and that arc becomes a detour.
 *  3. Detours. Every other arc leaves its station downwards, turns off in the
 *     gap below it, runs in a lane beside the stations it passes and turns in
 *     above its target. Loops (backwards in the flow) use a lane on the left
 *     of their source's column group, forward detours one on the right. A
 *     lane is only as tall as its arcs: it takes room only in the rows it
 *     passes. A station's lines going the same way share a lane (they are
 *     drawn as one bundle that parts where they part); shorter lanes lie
 *     nearer the stations.
 *  4. Packing. The column groups, each with its lanes, are packed left to
 *     right in the types' order, a group right after the one it branches
 *     from: each as far left as the groups before it allow in the rows it
 *     occupies. Unrelated things keep `METRO.apart` from each other by
 *     construction.
 *  5. Gaps. Lines turning off below a station take the upper slots of the gap
 *     below it, lines turning in the lower slots of the gap above their
 *     target; slots are shared only by lines that don't overlap. Each gap is
 *     as tall as its slots need.
 *
 * Interleaving arcs are not part of the layout; they are laid over it (as
 * curves) or routed like any arc ('normal').
 */
import { classifyArcs, globalFlowOrder } from '../arcClasses';
import { filterGraph } from '../graph';
import type { LabArc, LabGraph, LayoutExtras, Pt } from '../types';
import {
  METRO,
  arrange,
  dedupe,
  estimateText,
  offsetPath,
  toPoly,
  widthScale,
  type Interval,
  type MeasureText,
  type MetroArc,
  type MetroDfgLayout,
  type MetroPort,
  type MetroStation,
  type Opts,
  type Poly,
} from './metroDfgLayout';

type Routed = LabArc & { cls: 'forward' | 'back' };

/** Between unrelated things: lines, lanes, station boxes. */
const GAP = METRO.apart;
/** From a station's edge to the first slot of a gap. */
const LEAD = 12;
/** The least height of a gap between two rows. */
const MIN_GAP = 40;
const MARGIN = 24;

/** Station geometry relative to its box's top left corner. */
interface Geo {
  w: number;
  h: number;
  dotX: Map<string, number>;
  capsuleW: number;
  cardW: number;
}

/**
 * Something occupying room in one band (a row of stations or a gap between
 * rows): band 2r+1 is row r, band 2r the gap above it.
 */
interface Elem {
  band: number;
  l: number;
  r: number;
  owner: string;
  /** For a line's short leg between a dot and its gap: the port. */
  port?: string;
}

interface Lane {
  key: string;
  side: 'left' | 'right';
  root: string;
  arcs: Routed[];
  lo: number;
  hi: number;
  w: number;
  /** Ports of its arcs, whose legs it may run along. */
  ports: Set<string>;
  /** Relative to its column group while packing, absolute after. */
  x: number;
}

const portKey = (node: string, type: string, side: 'in' | 'out') => `${node}|${type}|${side}`;

export function layoutMetroGrid(
  graph: LabGraph,
  options: Opts,
  extras: LayoutExtras = {},
  measure: MeasureText = estimateText,
): MetroDfgLayout {
  const notes: string[] = [];
  const g = filterGraph(graph, options.hiddenTypes, options.variantCoverage, options.arcThreshold);
  if (g.nodes.length === 0) return { width: 0, height: 0, stations: [], arcs: [], hiddenArcs: [], types: [], notes };

  const { typedClass, imMissing } = classifyArcs(g, options, extras);
  if (imMissing) notes.push('Inductive-miner trees are not loaded — using the light cut detection.');
  const { order, index } = globalFlowOrder(g, typedClass);
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  const idx = (id: string) => index.get(id) ?? 0;
  const interleave = (a: LabArc) => typedClass.get(a.id) === 'interleave';

  // --- arc classes for the drawing ---------------------------------------------------
  const selfByNode = new Map<string, LabArc[]>();
  const hiddenArcs: string[] = [];
  const curved: LabArc[] = [];
  const routed: Routed[] = [];
  for (const a of g.arcs) {
    if (a.source === a.target) {
      selfByNode.set(a.source, [...(selfByNode.get(a.source) ?? []), a]);
      continue;
    }
    if (interleave(a) && options.parallelArcs !== 'normal') {
      if (options.parallelArcs === 'hidden') hiddenArcs.push(a.id);
      else curved.push(a);
      continue;
    }
    routed.push({ ...a, cls: idx(a.target) > idx(a.source) ? 'forward' : 'back' });
  }
  const widthOf = widthScale([...routed, ...curved], routed, options.metroWidthScope);
  const arcWidth = new Map(g.arcs.map((a) => [a.id, widthOf(a.type, a.weight)]));
  const width = (a: LabArc) => arcWidth.get(a.id) ?? METRO.minWidth;
  // The layout ignores interleaving arcs, whichever way they are drawn.
  const structural = routed.filter((a) => !interleave(a));
  const main = mainTracks(g, structural, order);

  // --- 1. rows ----------------------------------------------------------------------
  const baseRow = new Map<string, number>();
  const fwdIn = new Map<string, Routed[]>();
  for (const a of structural) if (a.cls === 'forward') fwdIn.set(a.target, [...(fwdIn.get(a.target) ?? []), a]);
  for (const id of order) {
    if (nodeById.get(id)?.kind !== 'activity') continue;
    let r = 0;
    for (const a of fwdIn.get(id) ?? []) {
      if (nodeById.get(a.source)?.kind === 'activity') r = Math.max(r, (baseRow.get(a.source) ?? 0) + 1);
    }
    baseRow.set(id, r);
  }
  const typeRows = new Map<string, number[]>();
  for (const n of g.nodes) {
    if (n.kind !== 'activity') continue;
    for (const t of n.types) typeRows.set(t, [...(typeRows.get(t) ?? []), baseRow.get(n.id)!]);
  }
  for (const n of g.nodes) {
    if (n.kind === 'activity') continue;
    const rows = typeRows.get(n.types[0]) ?? [];
    if (n.kind === 'start') baseRow.set(n.id, rows.length ? Math.min(...rows) - 1 : -1);
    else baseRow.set(n.id, rows.length ? Math.max(...rows) + 1 : 0);
  }
  const terminalNode = (id: string) => nodeById.get(id)!.kind !== 'activity';
  // Longer main tracks first: their stations keep their line where tracks compete.
  const mainLength = new Map<string, number>();
  for (const a of structural) if (main.has(a.id)) mainLength.set(a.type, (mainLength.get(a.type) ?? 0) + 1);

  /** The whole layout for one left-to-right order of the types (dots and column groups). */
  const build = (typeRank: Map<string, number>): MetroDfgLayout => {
    // Terminals may still move a row away from their stations (see below).
    const row = new Map(baseRow);
    const rowOf = (id: string) => row.get(id)!;

    // --- station geometry ---------------------------------------------------------------
    const geo = new Map<string, Geo>();
    for (const n of g.nodes) {
      const types = [...n.types].sort((a, b) => (typeRank.get(a) ?? 0) - (typeRank.get(b) ?? 0));
      const dotX = new Map<string, number>();
      if (n.kind === 'activity') {
        const selfText = (selfByNode.get(n.id) ?? []).map((s) => `↻ ${s.weight.toLocaleString()}`).join('  ');
        const second = [options.showFrequencies ? n.frequency.toLocaleString() : '', selfText].filter(Boolean).join('   ');
        const cardW = Math.max(measure(n.label, 'label'), second ? measure(second, 'small') + 6 : 0) + METRO.cardPadX * 2;
        types.forEach((t, i) => dotX.set(t, METRO.capsulePad + METRO.dotPitch * (i + 0.5)));
        const capsuleW = METRO.capsulePad * 2 + METRO.dotPitch * types.length;
        geo.set(n.id, { w: capsuleW + METRO.cardGap + cardW, h: METRO.stationH, dotX, capsuleW, cardW });
      } else {
        const box = METRO.terminalR * 2 + 4;
        dotX.set(types[0], box / 2);
        const label = n.kind === 'start' ? measure(types[0] ?? '', 'small') + 10 : 0;
        geo.set(n.id, { w: box + label, h: box, dotX, capsuleW: box, cardW: 0 });
      }
    }
    const dx = (node: string, type: string) => geo.get(node)!.dotX.get(type) ?? 0;

    // --- 2. column groups ---------------------------------------------------------------
    // Each station's x relative to its group's root; a group's members and the
    // arcs it keeps straight.
    const rootOf = new Map(g.nodes.map((n) => [n.id, n.id]));
    const off = new Map(g.nodes.map((n) => [n.id, 0]));
    const members = new Map(g.nodes.map((n) => [n.id, [n.id]]));
    const lines = new Map<string, Routed[]>(g.nodes.map((n) => [n.id, []]));
    const straight = new Set<string>();
    /**
     * Can these stations at these offsets, with these straight lines, stand
     * together? Not on top of each other, no line through a station, no two
     * lines of a type beside each other. A line may pass a terminal, and lines
     * of different types may run side by side, at the dots' pitch.
     */
    const fits = (list: string[], at: Map<string, number>, ls: Routed[]) => {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          if (rowOf(a) !== rowOf(b)) continue;
          const la = at.get(a)!;
          const lb = at.get(b)!;
          const room = nodeById.get(a)!.kind === 'end' && nodeById.get(b)!.kind === 'end' ? 0 : GAP;
          if (la < lb + geo.get(b)!.w + room && lb < la + geo.get(a)!.w + room) return false;
        }
      }
      const span = (l: Routed) => {
        const x = at.get(l.source)! + dx(l.source, l.type);
        return { x, hw: width(l) / 2, r0: rowOf(l.source), r1: rowOf(l.target) };
      };
      for (const l of ls) {
        const s = span(l);
        for (const m of list) {
          const r = rowOf(m);
          if (r <= s.r0 || r >= s.r1) continue;
          const left = at.get(m)!;
          const room = terminalNode(m) ? 1 : GAP;
          if (s.x + s.hw > left - room && s.x - s.hw < left + geo.get(m)!.w + room) return false;
        }
      }
      for (let i = 0; i < ls.length; i++) {
        for (let j = i + 1; j < ls.length; j++) {
          const a = span(ls[i]);
          const b = span(ls[j]);
          if (a.r1 <= b.r0 || b.r1 <= a.r0) continue;
          if (ls[i].source === ls[j].source || ls[i].target === ls[j].target) continue;
          const room = ls[i].type === ls[j].type ? GAP : 1;
          if (Math.abs(a.x - b.x) < a.hw + b.hw + room) return false;
        }
      }
      return true;
    };
    /** Ties the arc's target to its source so the arc runs straight; false if it can't. */
    const tie = (a: Routed): boolean => {
      const ru = rootOf.get(a.source)!;
      const rv = rootOf.get(a.target)!;
      const want = off.get(a.source)! + dx(a.source, a.type) - dx(a.target, a.type);
      if (ru === rv) {
        if (Math.abs(off.get(a.target)! - want) > 0.01) return false;
        const ls = [...lines.get(ru)!, a];
        if (!fits(members.get(ru)!, off, ls)) return false;
        lines.set(ru, ls);
        return true;
      }
      const shift = want - off.get(a.target)!;
      const at = new Map(off);
      for (const m of members.get(rv)!) at.set(m, off.get(m)! + shift);
      const list = [...members.get(ru)!, ...members.get(rv)!];
      const ls = [...lines.get(ru)!, ...lines.get(rv)!, a];
      if (!fits(list, at, ls)) return false;
      for (const m of members.get(rv)!) {
        off.set(m, at.get(m)!);
        rootOf.set(m, ru);
      }
      members.set(ru, list);
      lines.set(ru, ls);
      members.delete(rv);
      lines.delete(rv);
      return true;
    };
    // The activities' lines first, the longer tracks before the shorter, then
    // the heavier arcs: a start or end stands in line only where that costs no
    // activity its straight line.
    const terminal = (a: LabArc) => (terminalNode(a.source) || terminalNode(a.target) ? 1 : 0);
    const mainArcs = structural
      .filter((a) => main.has(a.id))
      .sort(
        (a, b) =>
          terminal(a) - terminal(b) ||
          (mainLength.get(b.type) ?? 0) - (mainLength.get(a.type) ?? 0) ||
          width(b) - width(a) ||
          idx(a.source) - idx(b.source) ||
          a.id.localeCompare(b.id),
      );
    for (const a of mainArcs) {
      if (tie(a)) {
        straight.add(a.id);
        continue;
      }
      // A start or end in the way of another: one row further out, and again.
      const t = terminalNode(a.source) ? a.source : terminalNode(a.target) ? a.target : null;
      if (!t || rootOf.get(t) !== t || members.get(t)!.length !== 1) continue;
      const step = nodeById.get(t)!.kind === 'start' ? -1 : 1;
      const home = row.get(t)!;
      let done = false;
      for (let k = 1; k <= 3 && !done; k++) {
        row.set(t, home + step * k);
        done = tie(a);
      }
      if (done) straight.add(a.id);
      else row.set(t, home);
    }
    // Other forward arcs between activities run straight where their stations
    // already stand in line, and tie stations off the main tracks into
    // columns of their own (a branch's chain), heavier arcs first. A main
    // track's group only takes in a branch, never another main track's group.
    const onMain = (root: string) => lines.get(root)!.some((l) => main.has(l.id));
    for (const a of structural
      .filter((x) => x.cls === 'forward' && !main.has(x.id) && !terminalNode(x.source) && !terminalNode(x.target))
      .sort((x, y) => width(y) - width(x) || idx(x.source) - idx(y.source) || x.id.localeCompare(y.id))) {
      const ru = rootOf.get(a.source)!;
      const rv = rootOf.get(a.target)!;
      if (ru !== rv && onMain(ru) && onMain(rv)) continue;
      if (tie(a)) straight.add(a.id);
    }
    {
      const lowest = Math.min(...row.values());
      for (const [id, r] of row) row.set(id, r - lowest);
    }
    const rowCount = Math.max(...row.values()) + 1;

    // --- 3. the groups' order, left to right ---------------------------------------------
    const rootList = [...members.keys()];
    const minRowOf = (root: string) => Math.min(...members.get(root)!.map(rowOf));
    const primary = new Map<string, string>();
    for (const root of rootList) {
      const count = new Map<string, number>();
      for (const a of lines.get(root)!) count.set(a.type, (count.get(a.type) ?? 0) + 1);
      const best = [...count].sort((a, b) => b[1] - a[1] || (typeRank.get(a[0]) ?? 0) - (typeRank.get(b[0]) ?? 0))[0];
      if (best) primary.set(root, best[0]);
    }
    // A group without straight lines branches off the group its heaviest arc
    // comes from (a start: the group its heaviest arc goes to).
    const branchOf = new Map<string, string>();
    const heaviest = (list: Routed[]) => [...list].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))[0];
    for (const root of rootList) {
      if (primary.has(root)) continue;
      const inArc = heaviest(structural.filter((a) => rootOf.get(a.target) === root && rootOf.get(a.source) !== root));
      const outArc = heaviest(structural.filter((a) => rootOf.get(a.source) === root && rootOf.get(a.target) !== root));
      if (inArc) branchOf.set(root, rootOf.get(inArc.source)!);
      else if (outArc) branchOf.set(root, rootOf.get(outArc.target)!);
    }
    const rankOf = (root: string) => {
      const t = primary.get(root) ?? [...nodeById.get(root)!.types].sort((a, b) => (typeRank.get(a) ?? 0) - (typeRank.get(b) ?? 0))[0];
      return typeRank.get(t) ?? 0;
    };
    const byPlace = (a: string, b: string) => minRowOf(a) - minRowOf(b) || idx(a) - idx(b);
    const tracks = rootList.filter((r) => !branchOf.has(r)).sort((a, b) => rankOf(a) - rankOf(b) || byPlace(a, b));
    const sequence: string[] = [];
    const seen = new Set<string>();
    const visit = (root: string) => {
      if (seen.has(root)) return;
      seen.add(root);
      sequence.push(root);
      for (const child of rootList.filter((r) => branchOf.get(r) === root).sort(byPlace)) visit(child);
    };
    for (const root of tracks) visit(root);
    for (const root of [...rootList].sort(byPlace)) visit(root);

    // --- 4. lanes for the detours ---------------------------------------------------------
    // A lane belongs to its source's group, beside which it runs; a forward
    // lane into a group further left belongs to that group, so it doesn't
    // cross the groups between.
    const seqIndex = new Map(sequence.map((r, i) => [r, i]));
    const detours = routed.filter((a) => !straight.has(a.id));
    const lanes = new Map<string, Lane>();
    const laneOf = new Map<string, Lane>();
    for (const a of detours) {
      const side = a.cls === 'back' ? 'left' : 'right';
      const rs = rootOf.get(a.source)!;
      const rt = rootOf.get(a.target)!;
      const root = side === 'right' && seqIndex.get(rt)! < seqIndex.get(rs)! ? rt : rs;
      const key = `${a.source}|${a.type}|${side}|${root}`;
      const b0 = 2 * rowOf(a.source) + 2;
      const b1 = 2 * rowOf(a.target);
      let lane = lanes.get(key);
      if (!lane) {
        lane = { key, side, root, arcs: [], lo: Infinity, hi: -Infinity, w: 0, ports: new Set(), x: 0 };
        lanes.set(key, lane);
      }
      lane.arcs.push(a);
      lane.lo = Math.min(lane.lo, b0, b1);
      lane.hi = Math.max(lane.hi, b0, b1);
      lane.w += width(a);
      lane.ports.add(portKey(a.source, a.type, 'out'));
      lane.ports.add(portKey(a.target, a.type, 'in'));
      laneOf.set(a.id, lane);
    }

    // A group's own elements, relative to its root.
    const portArcs = new Map<string, Routed[]>();
    for (const a of routed) {
      for (const k of [portKey(a.source, a.type, 'out'), portKey(a.target, a.type, 'in')]) portArcs.set(k, [...(portArcs.get(k) ?? []), a]);
    }
    const groupElems = (root: string): Elem[] => {
      const out: Elem[] = [];
      for (const m of members.get(root)!) {
        const r = rowOf(m);
        const left = off.get(m)!;
        out.push({ band: 2 * r + 1, l: left, r: left + geo.get(m)!.w, owner: root });
        // Legs: where a station's detours run between its dot and the gap.
        for (const t of nodeById.get(m)!.types) {
          for (const side of ['in', 'out'] as const) {
            const k = portKey(m, t, side);
            const bent = (portArcs.get(k) ?? []).filter((a) => !straight.has(a.id));
            if (bent.length === 0) continue;
            const x = left + dx(m, t);
            const hw = bent.reduce((s, a) => s + width(a), 0) / 2;
            out.push({ band: side === 'out' ? 2 * r + 2 : 2 * r, l: x - hw, r: x + hw, owner: root, port: k });
          }
        }
      }
      for (const a of lines.get(root)!) {
        const x = off.get(a.source)! + dx(a.source, a.type);
        const hw = width(a) / 2;
        for (let b = 2 * rowOf(a.source) + 2; b <= 2 * rowOf(a.target); b++) out.push({ band: b, l: x - hw, r: x + hw, owner: root });
      }
      return out;
    };

    /** Places a group's lanes beside it: nearest the shortest. Returns all its elements. */
    const composite = (root: string): Elem[] => {
      const elems = groupElems(root);
      const own = [...lanes.values()].filter((l) => l.root === root).sort((a, b) => a.hi - a.lo - (b.hi - b.lo) || a.key.localeCompare(b.key));
      for (const lane of own) {
        const first = lane.arcs[0];
        // The station of the group it runs beside: its source, or its targets.
        const ends = rootOf.get(first.source) === root ? [first.source] : lane.arcs.map((a) => a.target);
        const blocking = elems.filter((e) => e.band >= lane.lo && e.band <= lane.hi && !(e.port && lane.ports.has(e.port)));
        if (lane.side === 'right') {
          let x = Math.max(...ends.map((id) => off.get(id)! + dx(id, first.type)));
          for (const e of blocking) x = Math.max(x, e.r + GAP + lane.w / 2);
          lane.x = x;
        } else {
          let x = Math.min(...ends.map((id) => off.get(id)!)) - GAP - lane.w / 2;
          for (const e of blocking) x = Math.min(x, e.l - GAP - lane.w / 2);
          lane.x = x;
        }
        for (let b = lane.lo; b <= lane.hi; b++) elems.push({ band: b, l: lane.x - lane.w / 2, r: lane.x + lane.w / 2, owner: lane.key });
      }
      return elems;
    };

    // --- 5. packing -------------------------------------------------------------------
    const groupX = new Map<string, number>();
    const rightEdge = new Map<number, number>();
    const placed = new Map<number, Elem[]>();
    const place = (e: Elem) => {
      placed.set(e.band, [...(placed.get(e.band) ?? []), e]);
      rightEdge.set(e.band, Math.max(rightEdge.get(e.band) ?? -Infinity, e.r));
    };
    for (const root of sequence) {
      const elems = composite(root);
      let x = MARGIN - Math.min(...elems.map((e) => e.l));
      // A branch stays right of where it branches off.
      const from = branchOf.get(root);
      if (from && groupX.has(from)) {
        const anchor = Math.min(...members.get(from)!.map((m) => groupX.get(from)! + off.get(m)!));
        const left = Math.min(...members.get(root)!.map((m) => off.get(m)!));
        x = Math.max(x, anchor - left);
      }
      for (const e of elems) x = Math.max(x, (rightEdge.get(e.band) ?? -Infinity) + GAP - e.l);
      groupX.set(root, x);
      for (const e of elems) place({ ...e, l: e.l + x, r: e.r + x });
    }
    const stationX = (id: string) => groupX.get(rootOf.get(id)!)! + off.get(id)!;
    const dotAt = (id: string, type: string) => stationX(id) + dx(id, type);
    for (const lane of lanes.values()) lane.x += groupX.get(lane.root)!;

    // A forward lane into one station runs straight into it where nothing is in the way.
    for (const lane of lanes.values()) {
      if (lane.side !== 'right' || new Set(lane.arcs.map((a) => a.target)).size !== 1) continue;
      const a = lane.arcs[0];
      const x = dotAt(a.target, a.type);
      if (x < dotAt(a.source, a.type) || Math.abs(x - lane.x) < 0.5) continue;
      let free = true;
      for (let b = lane.lo; b <= lane.hi && free; b++) {
        for (const e of placed.get(b) ?? []) {
          if (e.owner === lane.key || (e.port && lane.ports.has(e.port))) continue;
          if (x - lane.w / 2 - GAP < e.r && x + lane.w / 2 + GAP > e.l) {
            free = false;
            break;
          }
        }
      }
      if (!free) continue;
      for (let b = lane.lo; b <= lane.hi; b++) {
        const list = placed.get(b) ?? [];
        const own = list.find((e) => e.owner === lane.key);
        if (own) {
          own.l = x - lane.w / 2;
          own.r = x + lane.w / 2;
        }
      }
      lane.x = x;
    }

    // --- 6. gaps ------------------------------------------------------------------------
    interface Seg {
      key: string;
      l: number;
      r: number;
      w: number;
      y: number;
    }
    const gaps = new Map<number, { off: Map<string, Seg>; on: Map<string, Seg> }>();
    const segOf = new Map<string, { off: Seg | null; on: Seg | null }>();
    const addSeg = (band: number, role: 'off' | 'on', key: string, a: number, b: number, w: number) => {
      let gap = gaps.get(band);
      if (!gap) {
        gap = { off: new Map(), on: new Map() };
        gaps.set(band, gap);
      }
      const list = gap[role];
      const known = list.get(key);
      if (known) {
        known.l = Math.min(known.l, a, b);
        known.r = Math.max(known.r, a, b);
        known.w += w;
        return known;
      }
      const seg = { key, l: Math.min(a, b), r: Math.max(a, b), w, y: 0 };
      list.set(key, seg);
      return seg;
    };
    for (const a of detours) {
      const lane = laneOf.get(a.id)!;
      const xu = dotAt(a.source, a.type);
      const xv = dotAt(a.target, a.type);
      const dir = (from: number) => (lane.x > from ? 'r' : 'l');
      segOf.set(a.id, {
        off: Math.abs(lane.x - xu) > 0.5 ? addSeg(2 * rowOf(a.source) + 2, 'off', `${portKey(a.source, a.type, 'out')}|${dir(xu)}`, xu, lane.x, width(a)) : null,
        on: Math.abs(lane.x - xv) > 0.5 ? addSeg(2 * rowOf(a.target), 'on', `${portKey(a.target, a.type, 'in')}|${dir(xv)}`, lane.x, xv, width(a)) : null,
      });
    }
    /** Slots of one role in a gap: shortest first, nearest the station; returns the slots' heights. */
    const slot = (segs: Seg[]): Array<{ h: number; segs: Seg[] }> => {
      const slots: Array<{ h: number; segs: Seg[] }> = [];
      for (const s of [...segs].sort((a, b) => a.r - a.l - (b.r - b.l) || a.key.localeCompare(b.key))) {
        let k = slots.findIndex((sl) => sl.segs.every((o) => o.r + GAP < s.l || s.r + GAP < o.l));
        if (k < 0) {
          slots.push({ h: 0, segs: [] });
          k = slots.length - 1;
        }
        slots[k].segs.push(s);
        slots[k].h = Math.max(slots[k].h, s.w + GAP);
      }
      return slots;
    };
    const rowH = Array.from({ length: rowCount }, () => 0);
    for (const n of g.nodes) rowH[rowOf(n.id)] = Math.max(rowH[rowOf(n.id)], geo.get(n.id)!.h);
    const bandTop: number[] = [];
    let y = 0;
    for (let b = 0; b <= 2 * rowCount; b++) {
      bandTop.push(y);
      if (b % 2 === 1) {
        y += rowH[(b - 1) / 2];
        continue;
      }
      const gap = gaps.get(b);
      const offSlots = slot([...(gap?.off.values() ?? [])]);
      const onSlots = slot([...(gap?.on.values() ?? [])]);
      const need = offSlots.reduce((s, sl) => s + sl.h, 0) + onSlots.reduce((s, sl) => s + sl.h, 0) + 2 * LEAD;
      const edge = b === 0 || b === 2 * rowCount;
      const h = Math.max(edge ? MARGIN : MIN_GAP, need);
      let at = y + LEAD;
      for (const sl of offSlots) {
        for (const s of sl.segs) s.y = at + sl.h / 2;
        at += sl.h;
      }
      at = y + h - LEAD;
      for (const sl of onSlots) {
        for (const s of sl.segs) s.y = at - sl.h / 2;
        at -= sl.h;
      }
      y += h;
    }
    const height = y;
    const stationY = (id: string) => bandTop[2 * rowOf(id) + 1] + (rowH[rowOf(id)] - geo.get(id)!.h) / 2;

    // --- stations ------------------------------------------------------------------------
    const stations: MetroStation[] = [];
    const portAt = (id: string, type: string, side: 'in' | 'out'): Pt => ({
      x: dotAt(id, type),
      y: stationY(id) + (side === 'out' ? geo.get(id)!.h : 0),
    });
    const dotPt = (id: string, type: string): Pt => {
      const n = nodeById.get(id)!;
      const gm = geo.get(id)!;
      return { x: dotAt(id, type), y: stationY(id) + (n.kind === 'activity' ? gm.h / 2 : gm.h / 2) };
    };
    for (const n of g.nodes) {
      const gm = geo.get(n.id)!;
      const x = stationX(n.id);
      const sy = stationY(n.id);
      const ports: MetroPort[] = [];
      for (const t of n.types) {
        for (const side of ['in', 'out'] as const) {
          const arcs = portArcs.get(portKey(n.id, t, side)) ?? [];
          if (arcs.length === 0) continue;
          const p = portAt(n.id, t, side);
          ports.push({ arcs: arcs.map((a) => a.id), type: t, width: arcs.reduce((s, a) => s + width(a), 0), x: p.x, y: p.y, dot: dotPt(n.id, t) });
        }
      }
      const dots = n.types.map((t) => ({ type: t, ...dotPt(n.id, t) }));
      const isActivity = n.kind === 'activity';
      const cy = sy + gm.h / 2;
      stations.push({
        id: n.id,
        kind: n.kind,
        label: n.label,
        types: n.types,
        frequency: n.frequency,
        x,
        y: sy,
        w: gm.w,
        h: gm.h,
        capsule: isActivity ? { x, y: cy - (METRO.dotR + 3), w: gm.capsuleW, h: (METRO.dotR + 3) * 2 } : { x, y: sy, w: gm.capsuleW, h: gm.h },
        dots,
        ports,
        card: isActivity ? { x: x + gm.capsuleW + METRO.cardGap, y: sy + 2, w: gm.cardW, h: gm.h - 4 } : null,
        selfLoops: (selfByNode.get(n.id) ?? []).map((s) => ({ type: s.type, weight: s.weight, avgLeadTime: s.avgLeadTime })),
      });
    }
    const stationById = new Map(stations.map((s) => [s.id, s]));

    // --- arcs ------------------------------------------------------------------------------
    const arcs: MetroArc[] = [];
    for (const a of routed) {
      const from = portAt(a.source, a.type, 'out');
      const to = portAt(a.target, a.type, 'in');
      let points: Pt[] = [from, to];
      if (!straight.has(a.id)) {
        const lane = laneOf.get(a.id)!;
        const seg = segOf.get(a.id)!;
        points = [from];
        if (seg.off) points.push({ x: from.x, y: seg.off.y }, { x: lane.x, y: seg.off.y });
        else points.push({ x: lane.x, y: from.y });
        if (seg.on) points.push({ x: lane.x, y: seg.on.y }, { x: to.x, y: seg.on.y });
        points.push(to);
      }
      arcs.push({
        id: a.id,
        source: a.source,
        target: a.target,
        type: a.type,
        weight: a.weight,
        avgLeadTime: a.avgLeadTime,
        cls: a.cls,
        detour: !straight.has(a.id),
        width: width(a),
        points: simplify(dedupe(points)),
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
      const ddx = t.x - s.x;
      const ddy = t.y - s.y;
      const len = Math.hypot(ddx, ddy) || 1;
      const bulge = Math.max(14, len * 0.22) * (a.source < a.target ? 1 : -1);
      const nx = (-ddy / len) * bulge;
      const ny = (ddx / len) * bulge;
      arcs.push({
        id: a.id,
        source: a.source,
        target: a.target,
        type: a.type,
        weight: a.weight,
        avgLeadTime: a.avgLeadTime,
        cls: 'interleave',
        detour: false,
        width: Math.min(width(a), 2),
        points: [s, { x: s.x + ddx / 3 + nx, y: s.y + ddy / 3 + ny }, { x: s.x + (2 * ddx) / 3 + nx, y: s.y + (2 * ddy) / 3 + ny }, t],
        curve: true,
        path: null,
      });
    }

    // --- the lines as drawn: side by side where they run together -------------------------
    const arcById = new Map(arcs.map((a) => [a.id, a]));
    const fromSource = new Map<string, Interval[]>();
    const fromTarget = new Map<string, Interval[]>();
    for (const [key, list] of portArcs) {
      const out = key.endsWith('|out');
      const polys: Poly[] = [];
      for (const r of list) {
        const a = arcById.get(r.id);
        if (a && a.points.length >= 2) polys.push(toPoly(a.id, a.width, out ? a.points : [...a.points].reverse()));
      }
      if (polys.length < 2) continue;
      const rec = new Map<string, Interval[]>();
      arrange(polys, 0, rec);
      for (const poly of polys) {
        const ivs = rec.get(poly.id) ?? [];
        if (out) fromSource.set(poly.id, ivs);
        else {
          const total = poly.at[poly.at.length - 1];
          fromTarget.set(poly.id, ivs.map((iv) => ({ from: total - iv.to, to: total - iv.from, o: -iv.o })));
        }
      }
    }
    for (const a of arcs) {
      if (a.curve || a.points.length < 2) continue;
      const src = stationById.get(a.source)?.dots.find((d) => d.type === a.type);
      const tgt = stationById.get(a.target)?.dots.find((d) => d.type === a.type);
      a.path = offsetPath(a.points, fromSource.get(a.id) ?? [], fromTarget.get(a.id) ?? [], src, tgt);
    }

    let right = 0;
    for (const list of placed.values()) for (const e of list) right = Math.max(right, e.r);
    for (const s of stations) right = Math.max(right, s.x + s.w);
    return { width: right + MARGIN, height, stations, arcs, hiddenArcs, types: g.types, notes };
  };

  const meanRow = new Map([...typeRows].map(([t, rows]) => [t, rows.reduce((s, r) => s + r, 0) / rows.length]));
  return build(typeOrder(g.types, g.nodes, meanRow));
}

/**
 * The types' order, left to right: types sharing stations stand next to each
 * other (the order with the least distance between the dots of the types at
 * every station, weighted by how many stations they share). Of equally good
 * orders (each with its mirror image) the one reading with the flow: types
 * whose stations come earlier stand further left. On a tie, the alphabetical.
 */
function typeOrder(types: string[], nodes: LabGraph['nodes'], meanRow: Map<string, number>): Map<string, number> {
  const rankOf = (list: string[]) => new Map(list.map((t, i) => [t, i]));
  if (types.length <= 1) return rankOf(types);
  const shared = new Map<string, number>();
  for (const n of nodes) {
    if (n.kind !== 'activity') continue;
    for (const a of n.types) for (const b of n.types) if (a < b) shared.set(`${a}|${b}`, (shared.get(`${a}|${b}`) ?? 0) + 1);
  }
  const cost = (list: string[]) => {
    let c = 0;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = list[i] < list[j] ? [list[i], list[j]] : [list[j], list[i]];
        c += (shared.get(`${a}|${b}`) ?? 0) * (j - i);
      }
    }
    return c;
  };
  // With the flow: the larger, the more the later types stand on the right.
  const flow = (list: string[]) => list.reduce((s, t, i) => s + i * (meanRow.get(t) ?? 0), 0);
  const better = (a: string[], b: string[]) => {
    const ca = cost(a);
    const cb = cost(b);
    if (ca !== cb) return ca < cb;
    return flow(a) > flow(b) + 1e-9;
  };
  // All orders up to 7 types (in alphabetical order, so the first of equals
  // is the alphabetical one); above that, one type at a time where it fits best.
  let best: string[] = types;
  if (types.length <= 7) {
    const perm = (rest: string[], acc: string[]) => {
      if (rest.length === 0) {
        if (better(acc, best)) best = acc;
        return;
      }
      for (let i = 0; i < rest.length; i++) perm([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, rest[i]]);
    };
    perm(types, []);
  } else {
    let list: string[] = [];
    for (const t of types) {
      let pick: string[] | null = null;
      for (let i = 0; i <= list.length; i++) {
        const cand = [...list.slice(0, i), t, ...list.slice(i)];
        if (!pick || better(cand, pick)) pick = cand;
      }
      list = pick!;
    }
    best = list;
  }
  return rankOf(best);
}

/** How often the drawn lines cross (their tracks, before bundling). */
export function crossings(arcs: MetroArc[]): number {
  const segs: Array<[Pt, Pt, string]> = [];
  for (const a of arcs) {
    if (a.curve) continue;
    for (let i = 0; i + 1 < a.points.length; i++) segs.push([a.points[i], a.points[i + 1], a.id]);
  }
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    const [a, b, ida] = segs[i];
    const av = Math.abs(a.x - b.x) < 0.01;
    for (let j = i + 1; j < segs.length; j++) {
      const [c, d, idb] = segs[j];
      if (ida === idb) continue;
      const cv = Math.abs(c.x - d.x) < 0.01;
      if (av === cv) continue;
      const [v0, v1, h0, h1] = av ? [a, b, c, d] : [c, d, a, b];
      const x = v0.x;
      const y = h0.y;
      const inH = x > Math.min(h0.x, h1.x) + 0.5 && x < Math.max(h0.x, h1.x) - 0.5;
      const inV = y > Math.min(v0.y, v1.y) + 0.5 && y < Math.max(v0.y, v1.y) - 0.5;
      if (inH && inV) n++;
    }
  }
  return n;
}

/** Drops points in the middle of a straight stretch. */
function simplify(points: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    while (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      const cross = (b.x - a.x) * (p.y - b.y) - (b.y - a.y) * (p.x - b.x);
      const dot = (b.x - a.x) * (p.x - b.x) + (b.y - a.y) * (p.y - b.y);
      if (Math.abs(cross) < 0.01 && dot >= 0) out.pop();
      else break;
    }
    out.push(p);
  }
  return out;
}

/**
 * The main track of every type: the path of its forward arcs from its start
 * to its end through the most stations; of equally long ones the heaviest.
 * Where an arc skipping a single station is heavier than the way through it,
 * and that station's lines all run forward between the two, the skip is the main
 * track: the frequent way runs straight, the rarer one branches off through
 * the station and rejoins it (a square). Longer stretches stay in the column.
 */
function mainTracks(g: LabGraph, routed: Routed[], order: string[]): Set<string> {
  const ins = new Map<string, Routed[]>();
  for (const a of routed) {
    if (a.cls !== 'forward') continue;
    ins.set(a.target, [...(ins.get(a.target) ?? []), a]);
  }
  const main = new Set<string>();
  for (const n of g.nodes) {
    if (n.kind !== 'start') continue;
    const type = n.types[0];
    const best = new Map<string, { len: number; w: number; via: Routed | null }>([[n.id, { len: 0, w: 0, via: null }]]);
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
    const path: Routed[] = [];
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
