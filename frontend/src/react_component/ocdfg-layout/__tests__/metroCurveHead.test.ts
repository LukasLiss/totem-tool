/** The interleaving arcs' arrowhead: visible beside the target's capsule, on the curve, pointing along it. */
import { describe, expect, it } from 'vitest';
import { curveHead } from '../metro/curveHead';

describe('curve arrowhead', () => {
  const capsule = { x: 90, y: 190, w: 40, h: 20 };
  const to = { x: 110, y: 200 };
  const cases = [
    { name: 'from above, bulging left', points: [{ x: 110, y: 0 }, { x: 40, y: 66 }, { x: 40, y: 133 }, to] },
    { name: 'from below, bulging right', points: [{ x: 110, y: 400 }, { x: 180, y: 333 }, { x: 180, y: 266 }, to] },
    { name: 'from the side', points: [{ x: 400, y: 200 }, { x: 300, y: 160 }, { x: 200, y: 160 }, to] },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const { tip, ux, uy } = curveHead(c.points, capsule);
      const inside = tip.x > capsule.x && tip.x < capsule.x + capsule.w && tip.y > capsule.y && tip.y < capsule.y + capsule.h;
      expect(inside).toBe(false);
      // Just outside the capsule, not somewhere along the way.
      const dx = Math.max(capsule.x - tip.x, 0, tip.x - (capsule.x + capsule.w));
      const dy = Math.max(capsule.y - tip.y, 0, tip.y - (capsule.y + capsule.h));
      expect(Math.hypot(dx, dy)).toBeLessThan(3);
      // Pointing on towards the target.
      expect(ux * (to.x - tip.x) + uy * (to.y - tip.y)).toBeGreaterThan(0);
      expect(Math.hypot(ux, uy)).toBeCloseTo(1);
    });
  }
});
