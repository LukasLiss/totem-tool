/**
 * The metro style draws the same OC-DFG as the lanes style: every node of the
 * filtered graph is a station, every arc a track, a self loop on its
 * station's card, or (only with parallelArcs = 'hidden') listed as hidden.
 */
import ELK from 'elkjs/lib/elk.bundled.js';
import { describe, expect, it } from 'vitest';
import { classifyArcs } from '../arcClasses';
import { filterGraph, fromTraces } from '../graph';
import { layoutMetroDfg, METRO, type LayoutFn } from '../metro/metroDfgLayout';
import { DEFAULT_OPTIONS } from '../options';
import type { LayoutOptions } from '../types';
import { EXAMPLES } from './fixtures';

const elk = new ELK();
const layoutFn: LayoutFn = (g) => elk.layout(g);
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.5;

const MODES: Array<LayoutOptions['parallelArcs']> = ['dimmed', 'normal', 'hidden'];

describe('metro OC-DFG layout keeps the graph', () => {
  for (const ex of EXAMPLES) {
    for (const parallelArcs of MODES) {
      it(`${ex.id} (parallel arcs ${parallelArcs})`, async () => {
        const graph = ex.build();
        const options = { ...DEFAULT_OPTIONS, parallelArcs, mapStyle: 'metro' as const };
        const out = await layoutMetroDfg(graph, options, layoutFn);
        const g = filterGraph(graph, options.hiddenTypes, options.variantCoverage, options.arcThreshold);

        // Nodes: one station each, nothing added.
        expect(out.stations.map((s) => s.id).sort()).toEqual(g.nodes.map((n) => n.id).sort());
        const station = new Map(out.stations.map((s) => [s.id, s]));

        // Arcs: each exactly once, as a track, a self loop or hidden.
        const drawn = out.arcs.map((a) => a.id);
        expect(new Set(drawn).size).toBe(drawn.length);
        const seen = new Map<string, number>();
        for (const id of [...drawn, ...out.hiddenArcs]) seen.set(id, (seen.get(id) ?? 0) + 1);
        const { typedClass } = classifyArcs(g, options);
        for (const a of g.arcs) {
          if (a.source === a.target) {
            const loops = station.get(a.source)!.selfLoops.filter((l) => l.type === a.type);
            expect(loops).toEqual([{ type: a.type, weight: a.weight, avgLeadTime: a.avgLeadTime }]);
            expect(seen.has(a.id)).toBe(false);
            continue;
          }
          expect(seen.get(a.id), a.id).toBe(1);
          if (out.hiddenArcs.includes(a.id)) {
            expect(parallelArcs).toBe('hidden');
            expect(typedClass.get(a.id)).toBe('interleave');
            continue;
          }
          const m = out.arcs.find((x) => x.id === a.id)!;
          expect([m.source, m.target, m.type, m.weight]).toEqual([a.source, a.target, a.type, a.weight]);
          // Interleaving arcs keep their class unless drawn like the others.
          if (parallelArcs !== 'normal') expect(m.cls === 'interleave').toBe(typedClass.get(a.id) === 'interleave');
          // The track runs from the source station to the target station.
          expect(m.points.length).toBeGreaterThanOrEqual(2);
          const first = m.points[0];
          const last = m.points[m.points.length - 1];
          const src = station.get(a.source)!;
          const tgt = station.get(a.target)!;
          if (m.curve) {
            expect(near(first, src.dots.find((d) => d.type === a.type)!)).toBe(true);
            expect(near(last, tgt.dots.find((d) => d.type === a.type)!)).toBe(true);
          } else {
            expect(src.ports.some((p) => p.arcs.includes(a.id) && near(p, first))).toBe(true);
            expect(tgt.ports.some((p) => p.arcs.includes(a.id) && near(p, last))).toBe(true);
          }
        }
        // Nothing drawn that the graph doesn't have.
        const ids = new Set(g.arcs.map((a) => a.id));
        for (const id of [...drawn, ...out.hiddenArcs]) expect(ids.has(id)).toBe(true);
      });
    }
  }
});

describe('metro OC-DFG loops and skips', () => {
  // Customers may place and confirm twice (a loop); orders may skip the reminder.
  const graph = fromTraces({
    customers: [
      [['place order', 'confirm order'], 180],
      [['place order', 'confirm order', 'place order', 'confirm order'], 5],
    ],
    orders: [
      [['place order', 'confirm order', 'pay order'], 118],
      [['place order', 'confirm order', 'payment reminder', 'pay order'], 47],
    ],
  });
  const options = { ...DEFAULT_OPTIONS, mapStyle: 'metro' as const };

  it('puts the end below where a loop leaving its station turns off', async () => {
    const out = await layoutMetroDfg(graph, options, layoutFn);
    const loop = out.arcs.find((a) => a.id === 'confirm order→place order@customers')!;
    const end = out.stations.find((s) => s.id === '__end__:customers')!;
    const confirm = out.stations.find((s) => s.id === 'confirm order')!;
    const dot = confirm.dots.find((d) => d.type === 'customers')!;
    // The loop runs down from the station, then turns off sideways.
    expect(loop.points[1].x).toBeCloseTo(loop.points[0].x);
    const turn = loop.points[1].y;
    expect(turn).toBeGreaterThan(confirm.y + confirm.h);
    expect(end.dots[0].x).toBeCloseTo(dot.x);
    expect(end.y).toBeGreaterThan(turn);
  });

  it('keeps loops sharing a lane side by side after one of them turns off', async () => {
    // From d back to a, b and c: one lane, the loops parting as they reach their targets.
    const lane = fromTraces({
      worker: [
        [['a', 'b', 'c', 'd'], 50],
        [['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd'], 9],
        [['a', 'b', 'c', 'd', 'b', 'c', 'd'], 7],
        [['a', 'b', 'c', 'd', 'c', 'd'], 5],
      ],
    });
    const out = await layoutMetroDfg(lane, options, layoutFn);
    const loops = out.arcs.filter((a) => a.cls === 'back');
    expect(loops).toHaveLength(3);
    const verticals = loops.flatMap((a) =>
      a.path!.points.slice(0, -1).flatMap((p, i) => {
        const q = a.path!.points[i + 1];
        return Math.abs(p.x - q.x) < 0.01 && Math.abs(p.y - q.y) > 1 ? [{ id: a.id, w: a.width, x: p.x, lo: Math.min(p.y, q.y), hi: Math.max(p.y, q.y) }] : [];
      }),
    );
    for (const s of verticals) {
      for (const t of verticals) {
        if (s.id >= t.id || Math.min(s.hi, t.hi) - Math.max(s.lo, t.lo) < 1) continue;
        expect(Math.abs(s.x - t.x), `${s.id} / ${t.id}`).toBeGreaterThanOrEqual((s.w + t.w) / 2 - 0.01);
      }
    }
  });

  it('puts every start above and every end below all stations of its type', async () => {
    const cases = [
      // c only loops back to b: the end can't hang below b.
      fromTraces({ worker: [[['a', 'b'], 40], [['a', 'b', 'c', 'b'], 6]] }),
      // Shipping stations reached from the rest only by interleaving arcs.
      fromTraces({
        worker: [
          [['pick', 'pack', 'send'], 30],
          [['send', 'deliver'], 20],
          [['send', 'fail', 'deliver'], 4],
          [['pick', 'send', 'deliver', 'pick', 'pack'], 3],
        ],
      }),
      ...EXAMPLES.map((ex) => ex.build()),
    ];
    for (const g of cases) {
      const out = await layoutMetroDfg(g, options, layoutFn);
      for (const st of out.stations.filter((s) => s.kind === 'activity')) {
        for (const type of st.types) {
          const start = out.stations.find((s) => s.kind === 'start' && s.types[0] === type)!;
          const end = out.stations.find((s) => s.kind === 'end' && s.types[0] === type)!;
          expect(start.y + start.h, `${type} start above ${st.id}`).toBeLessThanOrEqual(st.y + 0.5);
          expect(end.y, `${type} end below ${st.id}`).toBeGreaterThanOrEqual(st.y + METRO.stationH - 0.5);
        }
      }
    }
  });

  it('never lets two lines of a type share a stretch unless they share a station', async () => {
    // Employees whose lines ELK draws on top of each other (send package and
    // pick item both leading to the end); activities as letters.
    const names: Record<string, string> = {
      C: 'confirm order',
      P: 'pick item',
      S: 'send package',
      K: 'create package',
      R: 'reorder item',
      D: 'package delivered',
      F: 'failed delivery',
      O: 'item out of stock',
    };
    const log = (traces: ReadonlyArray<readonly [string, number]>) =>
      fromTraces({ employees: traces.map(([t, n]) => [[...t].map((c) => names[c]), n] as [string[], number]) });
    const tangled = log([
      ['CCCC', 1],
      ['PPPSKKPKSSPPPPPPSPKSSPPKSKPRKSKSSSPPPKSPSRSSSKPPSSKKSKSPPPPPK', 1],
      ['SCCCC', 1],
      ['SDSFSFDSDSDFFSSSDSSDDDSSDSDSDSDDFFFDDDSFSFSDSD', 1],
      ['SDDSSDDSDSSDDDSDSDFDDSDSDSD', 1],
      ['SFFFDSDDSSFSSSDSDSSDSDSFDSFSD', 1],
    ]);
    // With the interleaving arcs drawn like the others, ELK ran lines of
    // three stations to four down one column.
    const column = log([
      ['D', 1],
      ['SFDSDSFDSF', 1],
      ['KOP', 1],
      ['PSRSK', 1],
      ['PRSKRKSP', 1],
    ]);
    const runs = [tangled, column, graph, ...EXAMPLES.map((ex) => ex.build())].flatMap((g) =>
      (['dimmed', 'normal'] as const).map((parallelArcs) => ({ g, parallelArcs })),
    );
    for (const { g, parallelArcs } of runs) {
      const out = await layoutMetroDfg(g, { ...options, parallelArcs }, layoutFn);
      const lines = out.arcs.filter((a) => !a.curve);
      for (const a of lines) {
        for (const b of lines) {
          if (a.id >= b.id || a.type !== b.type || a.source === b.source || a.target === b.target) continue;
          const pa = a.path!.points;
          const pb = b.path!.points;
          for (let i = 0; i + 1 < pa.length; i++) {
            for (let j = 0; j + 1 < pb.length; j++) {
              const [p, q, r, s] = [pa[i], pa[i + 1], pb[j], pb[j + 1]];
              const near = (a.width + b.width) / 2 + 2;
              const along = (u: 'x' | 'y', v: 'x' | 'y') =>
                Math.abs(p[u] - q[u]) < 0.01 && Math.abs(r[u] - s[u]) < 0.01 && Math.abs(p[u] - r[u]) < near
                  ? Math.min(Math.max(p[v], q[v]), Math.max(r[v], s[v])) - Math.max(Math.min(p[v], q[v]), Math.min(r[v], s[v]))
                  : 0;
              expect(Math.max(along('x', 'y'), along('y', 'x')), `${a.id} / ${b.id}`).toBeLessThanOrEqual(3);
            }
          }
        }
      }
    }
  });

  it('lets the lines into an end join only below all stations of its type', async () => {
    // ELK ran send package's line into the end beside pick item's from above reorder item.
    const early = fromTraces({
      employees: [
        [['pick item'], 2],
        [['send package', 'item out of stock', 'reorder item', 'item out of stock', 'reorder item', 'send package'], 1],
      ],
    });
    for (const g of [early, graph, ...EXAMPLES.map((ex) => ex.build())]) {
      const out = await layoutMetroDfg(g, options, layoutFn);
      const lines = out.arcs.filter((a) => !a.curve && out.stations.find((s) => s.id === a.target)!.kind === 'end');
      for (const a of lines) {
        const lowest = Math.max(...out.stations.filter((s) => s.kind === 'activity' && s.types.includes(a.type)).map((s) => s.y + s.h));
        for (const b of lines) {
          if (b.target !== a.target || b.source === a.source) continue;
          const pa = a.path!.points;
          const pb = b.path!.points;
          for (let i = 0; i + 1 < pa.length; i++) {
            for (let j = 0; j + 1 < pb.length; j++) {
              const [p, q, r, s] = [pa[i], pa[i + 1], pb[j], pb[j + 1]];
              const beside = (u: 'x' | 'y', v: 'x' | 'y') =>
                Math.abs(p[u] - q[u]) < 0.01 && Math.abs(r[u] - s[u]) < 0.01 && Math.abs(p[u] - r[u]) < (a.width + b.width) / 2 + 2
                  ? [Math.max(Math.min(p[v], q[v]), Math.min(r[v], s[v])), Math.min(Math.max(p[v], q[v]), Math.max(r[v], s[v]))]
                  : null;
              const v = beside('x', 'y');
              if (v && v[1] - v[0] > 3) expect(v[0], `${a.id} / ${b.id}`).toBeGreaterThanOrEqual(lowest);
              const h = beside('y', 'x');
              if (h && h[1] - h[0] > 3) expect(p.y, `${a.id} / ${b.id}`).toBeGreaterThanOrEqual(lowest);
            }
          }
        }
      }
    }
  });

  it('runs a heavier skip straight and puts what it passes on a branch, its card inside', async () => {
    // Most orders go from confirm order straight to pay order.
    const out = await layoutMetroDfg(graph, options, layoutFn);
    const skip = out.arcs.find((a) => a.id === 'confirm order→pay order@orders')!;
    expect(skip.points.every((p) => Math.abs(p.x - skip.points[0].x) < 0.5)).toBe(true);
    const reminder = out.stations.find((s) => s.id === 'payment reminder')!;
    const dot = reminder.dots[0].x;
    const track = skip.points[0].x;
    const card = reminder.card!;
    // Between the track and the branch's dot.
    expect(Math.min(card.x, card.x + card.w)).toBeGreaterThan(Math.min(track, dot));
    expect(Math.max(card.x, card.x + card.w)).toBeLessThan(Math.max(track, dot));
  });

  it('routes a rarer skip around the right of the stations it passes', async () => {
    const rare = fromTraces({
      orders: [
        [['place order', 'confirm order', 'payment reminder', 'pay order'], 118],
        [['place order', 'confirm order', 'pay order'], 47],
      ],
    });
    const out = await layoutMetroDfg(rare, options, layoutFn);
    const skip = out.arcs.find((a) => a.id === 'confirm order→pay order@orders')!;
    const reminder = out.stations.find((s) => s.id === 'payment reminder')!;
    expect(skip.cls).toBe('forward');
    expect(Math.max(...skip.points.map((p) => p.x))).toBeGreaterThan(reminder.x + reminder.w);
  });
});
