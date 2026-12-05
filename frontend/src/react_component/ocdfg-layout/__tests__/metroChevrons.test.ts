/** Chevrons along the detours: in station rows chosen once for the whole map, so level across it. */
import { describe, expect, it } from 'vitest';
import { bundleChevrons, chevronRows, stationRows } from '../metro/chevrons';
import type { MetroArc } from '../metro/metroDfgLayout';
import type { Pt } from '../types';

const arc = (id: string, points: Pt[], opts: Partial<MetroArc> = {}): MetroArc => ({
  id,
  source: `${id}-s`,
  target: `${id}-t`,
  type: 'employees',
  weight: 1,
  cls: 'back',
  detour: true,
  width: 2,
  points,
  curve: false,
  path: null,
  ...opts,
});
/** A loop out to a lane at x, running down from y0 to y1. */
const lane = (id: string, x: number, y0 = 20, y1 = 400) =>
  arc(id, [
    { x: 0, y: y0 - 20 },
    { x: 0, y: y0 },
    { x, y: y0 },
    { x, y: y1 },
    { x: 0, y: y1 },
    { x: 0, y: y1 + 20 },
  ]);
/** Station rows with their middles at 100, 200 and 300. */
const stations = [100, 200, 300].map((y) => ({ y: y - 18, h: 36 }));

describe('chevrons', () => {
  it('find the station rows and choose them at least 120 apart', () => {
    const rows = stationRows([...stations, { y: 190, h: 14 }]);
    expect(rows).toEqual([100, 200, 300]);
    expect(chevronRows(rows)).toEqual([100, 300]);
  });

  it('sit in the chosen rows, level across lanes', () => {
    const marks = bundleChevrons([lane('a', 100), lane('b', 200, 60, 380)], stations);
    expect(marks.filter((m) => m.x === 100).map((m) => m.y)).toEqual([100, 300]);
    expect(marks.filter((m) => m.x === 200).map((m) => m.y)).toEqual([100, 300]);
  });

  it('use the nearest station row when passing no chosen one', () => {
    expect(bundleChevrons([lane('a', 100, 150, 260)], stations).map((m) => m.y)).toEqual([200]);
  });

  it('leave out a stretch within one gap between rows', () => {
    expect(bundleChevrons([lane('a', 100, 120, 180)], stations)).toEqual([]);
  });

  it('keep a bundle as one chevron', () => {
    const marks = bundleChevrons([lane('a', 100), lane('b', 102)], stations);
    expect(marks).toHaveLength(2);
    for (const m of marks) expect(m.width).toBeCloseTo(4);
  });
});
