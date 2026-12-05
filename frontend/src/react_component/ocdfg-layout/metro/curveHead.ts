import type { Pt } from '../types';

/**
 * Where an interleaving arc's arrowhead goes: the last point of its curve
 * outside the target's capsule (which is drawn over the curve's end), and the
 * curve's direction there.
 */
export function curveHead(points: Pt[], capsule: { x: number; y: number; w: number; h: number }): { tip: Pt; ux: number; uy: number } {
  const [p0, p1, p2, p3] = points;
  const at = (t: number): Pt => {
    const u = 1 - t;
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    };
  };
  const margin = 1.5;
  const inside = (p: Pt) =>
    p.x > capsule.x - margin && p.x < capsule.x + capsule.w + margin && p.y > capsule.y - margin && p.y < capsule.y + capsule.h + margin;
  // Walk back from the end to the first point outside, then narrow it down.
  let lo = 1;
  while (lo > 0 && inside(at(lo))) lo -= 0.02;
  lo = Math.max(0, lo);
  let hi = Math.min(1, lo + 0.02);
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (inside(at(mid))) hi = mid;
    else lo = mid;
  }
  const t = lo;
  const u = 1 - t;
  // The curve's tangent at t.
  const dx = 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x);
  const dy = 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y);
  const len = Math.hypot(dx, dy) || 1;
  return { tip: at(t), ux: dx / len, uy: dy / len };
}
