import { describe, expect, it } from 'vitest';
import { graphFocus, sameTarget, stationNeighbours } from '../hoverFocus';
import type { MetroArc, MetroStation } from '../metro/metroDfgLayout';

const station = (id: string, types: string[], kind: MetroStation['kind'] = 'activity') =>
  ({ id, kind, label: id, types }) as MetroStation;
const arc = (source: string, target: string, type: string, weight = 1, cls: MetroArc['cls'] = 'forward') =>
  ({ id: `${type}:${source}>${target}`, source, target, type, weight, cls }) as MetroArc;

// Orders: start → a → b → end; items: a → b, a → c; b ⇄ c run in parallel (items).
const layout = {
  stations: [
    station('o-start', ['order'], 'start'),
    station('a', ['order', 'item']),
    station('b', ['order', 'item']),
    station('c', ['item']),
    station('o-end', ['order'], 'end'),
  ],
  arcs: [
    arc('o-start', 'a', 'order', 10),
    arc('a', 'b', 'order', 10),
    arc('b', 'o-end', 'order', 10),
    arc('a', 'b', 'item', 30),
    arc('a', 'c', 'item', 5),
    arc('b', 'c', 'item', 2, 'interleave'),
    arc('c', 'b', 'item', 1, 'interleave'),
  ],
};
const sorted = (s: Set<string>) => [...s].sort();

describe('graphFocus', () => {
  it('an activity: its lines and the stations at their other ends, with the connecting types only', () => {
    const f = graphFocus(layout, { kind: 'station', id: 'a' });
    expect(sorted(f.arcs)).toEqual(['item:a>b', 'item:a>c', 'order:a>b', 'order:o-start>a']);
    expect(sorted(f.primary)).toEqual(['a']);
    expect(sorted(f.stations.get('a')!)).toEqual(['item', 'order']);
    expect(sorted(f.stations.get('b')!)).toEqual(['item', 'order']);
    expect(sorted(f.stations.get('c')!)).toEqual(['item']);
    expect(sorted(f.stations.get('o-start')!)).toEqual(['order']);
    expect(f.stations.has('o-end')).toBe(false);
  });

  it('one dot: the same for that object type only', () => {
    const f = graphFocus(layout, { kind: 'station', id: 'a', type: 'order' });
    expect(sorted(f.arcs)).toEqual(['order:a>b', 'order:o-start>a']);
    expect(sorted(f.stations.get('a')!)).toEqual(['order']);
    expect(f.stations.has('c')).toBe(false);
  });

  it('a line: the line and both its stations', () => {
    const f = graphFocus(layout, { kind: 'arc', id: 'item:a>c' });
    expect(sorted(f.arcs)).toEqual(['item:a>c']);
    expect(sorted(f.primary)).toEqual(['a', 'c']);
    expect(sorted(f.stations.get('a')!)).toEqual(['item']);
  });

  it('a line between parallel branches: also the line back, which it overlaps', () => {
    const f = graphFocus(layout, { kind: 'arc', id: 'item:b>c' });
    expect(sorted(f.arcs)).toEqual(['item:b>c', 'item:c>b']);
    expect(sorted(f.primary)).toEqual(['b', 'c']);
  });

  it('an object type: its whole route', () => {
    const f = graphFocus(layout, { kind: 'type', type: 'order' });
    expect(sorted(f.arcs)).toEqual(['order:a>b', 'order:b>o-end', 'order:o-start>a']);
    expect(sorted(new Set(f.stations.keys()))).toEqual(['a', 'b', 'o-end', 'o-start']);
    expect(f.primary.size).toBe(0);
  });

  it('compares targets by value', () => {
    expect(sameTarget({ kind: 'station', id: 'a' }, { kind: 'station', id: 'a' })).toBe(true);
    expect(sameTarget({ kind: 'station', id: 'a' }, { kind: 'station', id: 'a', type: 'item' })).toBe(false);
    expect(sameTarget(null, null)).toBe(true);
  });
});

describe('graphFocus on a self loop', () => {
  it('keeps just the loop’s station with its type, and no line', () => {
    const f = graphFocus(layout, { kind: 'loop', id: 'a', type: 'item' });
    expect(f.arcs.size).toBe(0);
    expect([...f.stations]).toEqual([['a', new Set(['item'])]]);
    expect([...f.primary]).toEqual(['a']);
  });
});

describe('stationNeighbours', () => {
  it('lists who comes before and after, heaviest first, types summed, parallel lines left out', () => {
    expect(stationNeighbours(layout, 'b')).toEqual({
      before: [{ id: 'a', weight: 40 }],
      after: [{ id: 'o-end', weight: 10 }],
    });
    expect(stationNeighbours(layout, 'a', 'item')).toEqual({
      before: [],
      after: [
        { id: 'b', weight: 30 },
        { id: 'c', weight: 5 },
      ],
    });
  });
});
