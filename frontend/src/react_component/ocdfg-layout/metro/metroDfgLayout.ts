/**
 * The metro map of an object-centric DFG: what its layout (metroGridLayout)
 * produces and its drawing (MetroDfgSvg) draws, and what both share.
 *
 *  - every activity is a station: one dot per object type, the label on a
 *    card beside it; self loops are listed on the card;
 *  - every arc is a track of its type's colour, as wide as its frequency asks
 *    (widthScale); a type's arcs leave a station together at the bottom of its
 *    dot and arrive together at the top; where they share a route they lie
 *    side by side, touching, and part where their routes part (arrange,
 *    offsetPath);
 *  - arcs between parallel branches ('interleave') are drawn as faint curves
 *    between the two stations (or like the others / not at all, following the
 *    `parallelArcs` option).
 */
import type { LabArc, LayoutOptions, MetroWidthScope, NodeKind, Pt } from '../types';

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

export type MeasureText = (text: string, font: 'label' | 'small') => number;

export const METRO = {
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

function roundedPath(points: Pt[], radius: number | number[] = METRO.cornerR): string {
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
