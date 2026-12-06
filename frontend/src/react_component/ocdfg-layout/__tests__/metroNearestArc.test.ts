import { describe, expect, it } from 'vitest';
import { arcShapes, nearestArc } from '../metro/nearestArc';
import type { MetroArc } from '../metro/metroDfgLayout';

const line = (id: string, x: number, width = 2) =>
  ({ id, width, curve: false, points: [{ x, y: 0 }, { x, y: 100 }], path: null }) as unknown as MetroArc;

describe('nearestArc', () => {
  // A bundle: three touching vertical lines, 2 px wide, at x = 10, 12, 14.
  const shapes = arcShapes([line('a', 10), line('b', 12), line('c', 14)]);

  it('picks the line under the pointer, not the one drawn last', () => {
    expect(nearestArc(shapes, { x: 10.2, y: 50 }, 6)?.id).toBe('a');
    expect(nearestArc(shapes, { x: 12, y: 50 }, 6)?.id).toBe('b');
    expect(nearestArc(shapes, { x: 13.8, y: 50 }, 6)?.id).toBe('c');
  });

  it('beside the bundle: the closest line; out of reach: none', () => {
    expect(nearestArc(shapes, { x: 4, y: 50 }, 6)?.id).toBe('a');
    expect(nearestArc(shapes, { x: 30, y: 50 }, 6)).toBeNull();
  });

  it('a wide line is hit anywhere on it', () => {
    const wide = arcShapes([line('w', 0, 10), line('n', 7, 1)]);
    expect(nearestArc(wide, { x: 4.5, y: 50 }, 6)?.id).toBe('w');
  });

  it('follows a curve', () => {
    const curve = {
      id: 'k',
      width: 1,
      curve: true,
      points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }, { x: 0, y: 100 }],
      path: null,
    } as unknown as MetroArc;
    const s = arcShapes([curve, line('v', 0)]);
    // The curve bulges to x = 37.5 at mid-height; the straight line stays at 0.
    expect(nearestArc(s, { x: 36, y: 50 }, 6)?.id).toBe('k');
  });
});
