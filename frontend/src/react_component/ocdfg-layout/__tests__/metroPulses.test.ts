import { describe, expect, it } from 'vitest';
import { metroPulseData } from '../metro/metroPulses';
import { openAt, pulseAt } from '../terminalFlashes';
import type { MetroArc, MetroDfgLayout, MetroStation } from '../metro/metroDfgLayout';
import { decodeFlows, type FlowsPayload } from '../tokenAnimation';

const times = (...t: number[]) => Float64Array.from(t);

describe('pulseAt', () => {
  it('is lit at an event and fades out over the window, the latest event counting', () => {
    expect(pulseAt(times(10), 9, 4)).toBe(0);
    expect(pulseAt(times(10), 10, 4)).toBe(1);
    expect(pulseAt(times(10), 11, 4)).toBe(0.75);
    expect(pulseAt(times(10), 14, 4)).toBe(0);
    // Busy: lit again by each event.
    expect(pulseAt(times(10, 12, 13), 13.5, 4)).toBe(0.875);
    expect(pulseAt(times(), 13, 4)).toBe(0);
    expect(pulseAt(times(10), 10, 0)).toBe(0);
  });
});

describe('openAt', () => {
  it('counts the intervals holding a moment', () => {
    const from = times(0, 5, 6);
    const to = times(8, 10, 20);
    expect(openAt(from, to, -1)).toBe(0);
    expect(openAt(from, to, 6)).toBe(3);
    expect(openAt(from, to, 9)).toBe(2);
    expect(openAt(from, to, 20)).toBe(0);
  });
});

describe('metroPulseData', () => {
  const station = (id: string, kind: MetroStation['kind'], types: string[], selfLoops: MetroStation['selfLoops'] = []) =>
    ({ id, kind, types, selfLoops, dots: types.map((type, i) => ({ type, x: i * 10, y: 0 })) }) as unknown as MetroStation;
  const arc = (source: string, target: string, type: string) => ({ id: `${source}→${target}@${type}`, source, target, type }) as MetroArc;
  const layout = {
    stations: [
      station('s-order', 'start', ['order']),
      station('e-order', 'end', ['order']),
      station('a', 'activity', ['order'], [{ type: 'order', weight: 2 }]),
      station('b', 'activity', ['order']),
    ],
    arcs: [arc('s-order', 'a', 'order'), arc('a', 'b', 'order'), arc('b', 'e-order', 'order')],
  } as unknown as MetroDfgLayout;
  // Three orders: o0 a(0) → a(5) → b(9); o1 a(2) → b(3); o2 only b(7), whose start the map doesn't draw.
  const tokens = decodeFlows({
    activities: ['a', 'b'],
    object_types: ['order'],
    objects: { type: [0, 0, 0], variant_rank: null },
    flows: { object: [1, 0, 0], source: [0, 0, 0], target: [1, 0, 1], start: [2, 0, 5], duration: [1, 5, 4] },
    starts: { object: [0, 1, 2], activity: [0, 0, 1], time: [0, 2, 7] },
    ends: { object: [1, 2, 0], activity: [1, 1, 1], time: [3, 7, 9] },
    total_objects: 2,
  } satisfies FlowsPayload);

  it('collects the starts and ends per line and place, leaving out those the map has no line for', () => {
    const data = metroPulseData(layout, tokens);
    const byArc = Object.fromEntries(data.arcs.map((a) => [a.arc.id, [a.terminal.id, ...a.times]]));
    expect(byArc).toEqual({ 's-order→a@order': ['s-order', 0, 2], 'b→e-order@order': ['e-order', 3, 7, 9] });
  });

  it('collects the self loops’ spans, for the count', () => {
    const [loop] = metroPulseData(layout, tokens).loops;
    expect(loop).toMatchObject({ station: 'a', type: 'order' });
    expect(openAt(loop.from, loop.to, 3)).toBe(1);
    expect(openAt(loop.from, loop.to, 5)).toBe(0);
  });

  it('only counts the objects shown', () => {
    const data = metroPulseData(layout, tokens, (o) => o !== 0);
    expect(data.loops[0].from).toHaveLength(0);
    expect([...data.arcs.find((a) => a.arc.id === 's-order→a@order')!.times]).toEqual([2]);
  });
});

describe('decodeFlows: first and last events', () => {
  it('sorts them and spans the timeline over them, also without any step', () => {
    const tokens = decodeFlows({
      activities: ['a'],
      object_types: ['t'],
      objects: { type: [0, 0], variant_rank: null },
      flows: { object: [], source: [], target: [], start: [], duration: [] },
      starts: { object: [1, 0], activity: [0, 0], time: [40, 10] },
      ends: { object: [1, 0], activity: [0, 0], time: [40, 10] },
      total_objects: 0,
    });
    expect([...tokens.starts.time]).toEqual([10, 40]);
    expect([...tokens.starts.object]).toEqual([0, 1]);
    expect(tokens.timeline).toEqual({ start: 10, end: 40 });
  });

  it('has none for an older response', () => {
    const tokens = decodeFlows({
      activities: ['a', 'b'],
      object_types: ['t'],
      objects: { type: [0], variant_rank: null },
      flows: { object: [0], source: [0], target: [1], start: [5], duration: [10] },
      total_objects: 1,
    });
    expect(tokens.starts.count).toBe(0);
    expect(tokens.timeline).toEqual({ start: 5, end: 15 });
    expect(tokens.arcSource).toEqual(['a']);
    expect(tokens.arcTarget).toEqual(['b']);
  });
});
