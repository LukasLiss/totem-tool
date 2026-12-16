/**
 * Which line the pointer is on. Each line has a wide invisible hover band (so
 * thin lines are easy to catch), but in a bundle the bands overlap and the
 * browser hands the event to the line drawn last, not to the one under the
 * pointer. So the band only says "a line is near"; which one is decided here,
 * by the distance from the pointer to each line as drawn (its edge, so a wide
 * line counts as hit anywhere on it).
 * Pure, so it can be tested without the DOM.
 */
import type { Pt } from '../types';
import type { MetroArc } from './metroDfgLayout';

export interface ArcShape {
  arc: MetroArc;
  /** The line as drawn, as a polyline (a curve sampled). */
  line: Pt[];
  box: { x0: number; y0: number; x1: number; y1: number };
}

/** Points a cubic curve is sampled with. */
const CURVE_STEPS = 24;

export function arcShapes(arcs: MetroArc[]): ArcShape[] {
  return arcs
    .filter((a) => a.points.length >= 2)
    .map((arc) => {
      const line = arc.curve && arc.points.length === 4 ? sampleCubic(arc.points) : (arc.path?.points ?? arc.points);
      const xs = line.map((p) => p.x);
      const ys = line.map((p) => p.y);
      return { arc, line, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
    });
}

/** The line nearest to `p`, if one is within `reach` of it (beyond its edge). */
export function nearestArc(shapes: ArcShape[], p: Pt, reach: number): MetroArc | null {
  let best: MetroArc | null = null;
  let bestD = Infinity;
  for (const s of shapes) {
    const pad = reach + s.arc.width / 2;
    if (p.x < s.box.x0 - pad || p.x > s.box.x1 + pad || p.y < s.box.y0 - pad || p.y > s.box.y1 + pad) continue;
    let d = Infinity;
    for (let i = 1; i < s.line.length; i++) d = Math.min(d, segmentDistance(p, s.line[i - 1], s.line[i]));
    // To the edge: anywhere on a wide line is on it.
    d = Math.max(0, d - s.arc.width / 2);
    if (d <= reach && d < bestD) {
      best = s.arc;
      bestD = d;
    }
  }
  return best;
}

function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The cubic curve through its four points, as a polyline. */
export function sampleCubic([p0, p1, p2, p3]: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= CURVE_STEPS; i++) {
    const t = i / CURVE_STEPS;
    const u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}
