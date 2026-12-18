/**
 * The rows-and-columns metro layout draws the same OC-DFG as the other
 * styles (every node a station, every arc exactly once) and keeps its rules:
 * straight main tracks, loops on the left, forward detours on the right,
 * starts above and ends below their types' stations, no line through a
 * station, no two lines of a type along each other unless they share a station.
 */
import { describe, expect, it } from 'vitest';
import { classifyArcs } from '../arcClasses';
import { filterGraph, fromTraces } from '../graph';
import { METRO, type MetroArc, type MetroDfgLayout } from '../metro/metroDfgLayout';
import { bundleChevrons, chevronMarks, chevronRows, stationRows } from '../metro/chevrons';
import { layoutMetroGrid } from '../metro/metroGridLayout';
import { DEFAULT_OPTIONS } from '../options';
import type { LabGraph, LayoutOptions, Pt } from '../types';
import { EXAMPLES } from './fixtures';

const near = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) < 0.5;
const options = { ...DEFAULT_OPTIONS, mapStyle: 'metro' as const };
const MODES: Array<LayoutOptions['parallelArcs']> = ['dimmed', 'normal', 'hidden'];

// Order management with letters for the warehousing activities.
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
const employees = (traces: ReadonlyArray<readonly [string, number]>) =>
  traces.map(([t, n]) => [[...t].map((c) => names[c]), n] as [string[], number]);

const orderManagement = fromTraces({
  customers: [
    [['place order', 'confirm order'], 180],
    [['place order', 'confirm order', 'place order', 'confirm order'], 5],
  ],
  orders: [
    [['place order', 'confirm order', 'pay order'], 118],
    [['place order', 'confirm order', 'payment reminder', 'pay order'], 47],
  ],
  employees: employees([
    ['C', 20],
    ['PKSD', 40],
    ['POKSD', 6],
    ['PORKSD', 9],
    ['PKSFSD', 5],
    ['PKPKSD', 4],
    ['PORPKSD', 3],
    ['PKSDP', 2],
  ]),
  packages: [
    [['create package', 'send package', 'package delivered'], 40],
    [['create package', 'send package', 'failed delivery', 'send package', 'package delivered'], 6],
  ],
});

const warehouse = fromTraces({
  employees: employees([
    ['PKSD', 30],
    ['PORKSD', 12],
    ['PORPORKSD', 5],
    ['PKPKSD', 6],
    ['PKSFSD', 4],
    ['PORKPKSD', 3],
  ]),
});

const tangled = fromTraces({
  employees: employees([
    ['CCCC', 1],
    ['PPPSKKPKSSPPPPPPSPKSSPPKSKPRKSKSSSPPPKSPSRSSSKPPSSKKSKSPPPPPK', 1],
    ['SCCCC', 1],
    ['SDSFSFDSDSDFFSSSDSSDDDSSDSDSDSDDFFFDDDSFSFSDSD', 1],
    ['SDDSSDDSDSSDDDSDSDFDDSDSDSD', 1],
    ['SFFFDSDDSSFSSSDSDSSDSDSFDSFSD', 1],
  ]),
});

const CASES: Array<{ id: string; graph: LabGraph }> = [
  { id: 'order management', graph: orderManagement },
  { id: 'warehouse', graph: warehouse },
  { id: 'tangled', graph: tangled },
  { id: 'end after loop', graph: fromTraces({ worker: [[['a', 'b'], 40], [['a', 'b', 'c', 'b'], 6]] }) },
  ...EXAMPLES.map((ex) => ({ id: ex.id, graph: ex.build() })),
];

const run = (graph: LabGraph, parallelArcs: LayoutOptions['parallelArcs'] = 'dimmed') => layoutMetroGrid(graph, { ...options, parallelArcs });

/** The drawn segments of the arcs' lines. */
function segments(arcs: MetroArc[]) {
  return arcs.flatMap((a) => {
    const pts = a.path?.points ?? a.points;
    return pts.slice(0, -1).map((p, i) => ({ arc: a, p, q: pts[i + 1] }));
  });
}

describe('rows-and-columns metro layout keeps the graph', () => {
  for (const c of CASES) {
    for (const parallelArcs of MODES) {
      it(`${c.id} (parallel arcs ${parallelArcs})`, () => {
        const opts = { ...options, parallelArcs };
        const out = layoutMetroGrid(c.graph, opts);
        const g = filterGraph(c.graph, opts.hiddenTypes, opts.variantCoverage, opts.arcThreshold);
        expect(out.stations.map((s) => s.id).sort()).toEqual(g.nodes.map((n) => n.id).sort());
        const station = new Map(out.stations.map((s) => [s.id, s]));
        const drawn = out.arcs.map((a) => a.id);
        expect(new Set(drawn).size).toBe(drawn.length);
        const seen = new Map<string, number>();
        for (const id of [...drawn, ...out.hiddenArcs]) seen.set(id, (seen.get(id) ?? 0) + 1);
        const { typedClass } = classifyArcs(g, opts);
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
          if (parallelArcs !== 'normal') expect(m.cls === 'interleave').toBe(typedClass.get(a.id) === 'interleave');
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
        const ids = new Set(g.arcs.map((a) => a.id));
        for (const id of [...drawn, ...out.hiddenArcs]) expect(ids.has(id)).toBe(true);
      });
    }
  }

  it('gives the same map for the same graph', () => {
    expect(JSON.stringify(run(orderManagement))).toBe(JSON.stringify(run(orderManagement)));
  });
});

describe('rows-and-columns metro layout rules', () => {
  const dotOf = (out: MetroDfgLayout, id: string, type: string) => out.stations.find((s) => s.id === id)!.dots.find((d) => d.type === type)!;

  it('runs a chain of activities as one straight column, a retry beside it', () => {
    const chain = ['pick item', 'item out of stock', 'reorder item', 'create package', 'send package', 'package delivered'];
    for (const g of [warehouse, orderManagement]) {
      const out = run(g);
      const dots = chain.map((id) => dotOf(out, id, 'employees'));
      for (const d of dots) expect(d.x).toBeCloseTo(dots[0].x);
      for (let i = 1; i < dots.length; i++) expect(dots[i].y).toBeGreaterThan(dots[i - 1].y);
      // Failed delivery only ever leads back to send package: a branch on the right.
      expect(dotOf(out, 'failed delivery', 'employees').x).toBeGreaterThan(dots[0].x);
    }
  });

  it('puts loops on the left of their stations and forward detours on the right', () => {
    for (const c of CASES) {
      const out = run(c.graph);
      for (const a of out.arcs) {
        if (!a.detour || a.curve) continue;
        // A loop runs on the left of the station it leaves.
        if (a.cls === 'back') expect(Math.min(...a.points.map((p) => p.x)), `${c.id}: ${a.id}`).toBeLessThan(a.points[0].x);
      }
    }
    const out = run(warehouse);
    const skip = out.arcs.find((a) => a.id === 'pick item→create package@employees')!;
    const reorder = out.stations.find((s) => s.id === 'reorder item')!;
    expect(Math.max(...skip.points.map((p) => p.x))).toBeGreaterThan(reorder.x + reorder.w);
  });

  it('puts every start above and every end below all stations of its type', () => {
    for (const c of CASES) {
      const out = run(c.graph);
      for (const st of out.stations.filter((s) => s.kind === 'activity')) {
        for (const type of st.types) {
          const start = out.stations.find((s) => s.kind === 'start' && s.types[0] === type)!;
          const end = out.stations.find((s) => s.kind === 'end' && s.types[0] === type)!;
          expect(start.y + start.h, `${c.id}: ${type} start above ${st.id}`).toBeLessThanOrEqual(st.y + 0.5);
          expect(end.y, `${c.id}: ${type} end below ${st.id}`).toBeGreaterThanOrEqual(st.y + METRO.stationH - 0.5);
        }
      }
    }
  });

  it('runs no line through a station it does not stop at', () => {
    for (const c of CASES) {
      for (const parallelArcs of ['dimmed', 'normal'] as const) {
        const out = run(c.graph, parallelArcs);
        for (const { arc, p, q } of segments(out.arcs.filter((a) => !a.curve))) {
          for (const st of out.stations) {
            if (st.id === arc.source || st.id === arc.target) continue;
            // The capsule and the card, without their rounded margin.
            for (const box of [st.capsule, st.card].filter((b): b is NonNullable<typeof b> => !!b)) {
              const hw = arc.width / 2;
              const x0 = Math.min(p.x, q.x) - hw;
              const x1 = Math.max(p.x, q.x) + hw;
              const y0 = Math.min(p.y, q.y) - hw;
              const y1 = Math.max(p.y, q.y) + hw;
              const hit = x1 > box.x + 1 && x0 < box.x + box.w - 1 && y1 > box.y + 1 && y0 < box.y + box.h - 1;
              expect(hit, `${c.id} (${parallelArcs}): ${arc.id} through ${st.id}`).toBe(false);
            }
          }
        }
      }
    }
  });

  it('never lets two lines of a type share a stretch unless they share a station', () => {
    for (const c of CASES) {
      for (const parallelArcs of ['dimmed', 'normal'] as const) {
        const out = run(c.graph, parallelArcs);
        const lines = out.arcs.filter((a) => !a.curve);
        for (const a of lines) {
          for (const b of lines) {
            if (a.id >= b.id || a.type !== b.type || a.source === b.source || a.target === b.target) continue;
            const pa = a.path!.points;
            const pb = b.path!.points;
            for (let i = 0; i + 1 < pa.length; i++) {
              for (let j = 0; j + 1 < pb.length; j++) {
                const [p, q, r, s] = [pa[i], pa[i + 1], pb[j], pb[j + 1]];
                const gap = (a.width + b.width) / 2 + 2;
                const along = (u: 'x' | 'y', v: 'x' | 'y') =>
                  Math.abs(p[u] - q[u]) < 0.01 && Math.abs(r[u] - s[u]) < 0.01 && Math.abs(p[u] - r[u]) < gap
                    ? Math.min(Math.max(p[v], q[v]), Math.max(r[v], s[v])) - Math.max(Math.min(p[v], q[v]), Math.min(r[v], s[v]))
                    : 0;
                expect(Math.max(along('x', 'y'), along('y', 'x')), `${c.id} (${parallelArcs}): ${a.id} / ${b.id}`).toBeLessThanOrEqual(3);
              }
            }
          }
        }
      }
    }
  });

  it('lets the lines into an end join only below all stations of its type', () => {
    for (const c of CASES) {
      const out = run(c.graph);
      const intoEnd = out.arcs.filter((a) => !a.curve && out.stations.find((s) => s.id === a.target)!.kind === 'end');
      for (const a of intoEnd) {
        const lowest = Math.max(...out.stations.filter((s) => s.kind === 'activity' && s.types.includes(a.type)).map((s) => s.y + s.h));
        for (const b of intoEnd) {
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
              if (v && v[1] - v[0] > 3) expect(v[0], `${c.id}: ${a.id} / ${b.id}`).toBeGreaterThanOrEqual(lowest);
              const h = beside('y', 'x');
              if (h && h[1] - h[0] > 3) expect(p.y, `${c.id}: ${a.id} / ${b.id}`).toBeGreaterThanOrEqual(lowest);
            }
          }
        }
      }
    }
  });

  it('orders the types with the flow and keeps types sharing stations together', () => {
    const out = run(orderManagement);
    const at = (id: string) => out.stations.find((s) => s.id === id)!;
    const x = (id: string, t: string) => at(id).dots.find((d) => d.type === t)!.x;
    expect(x('confirm order', 'customers')).toBeLessThan(x('confirm order', 'orders'));
    expect(x('confirm order', 'orders')).toBeLessThan(x('confirm order', 'employees'));
    expect(x('send package', 'employees')).toBeLessThan(x('send package', 'packages'));
  });

  it('runs a heavier skip over a single optional step straight; the step branches off', () => {
    const out = run(orderManagement);
    const skip = out.arcs.find((a) => a.id === 'confirm order→pay order@orders')!;
    expect(skip.detour).toBe(false);
    expect(skip.points.every((p) => Math.abs(p.x - skip.points[0].x) < 0.5)).toBe(true);
    const reminder = out.stations.find((s) => s.id === 'payment reminder')!;
    expect(reminder.x).toBeGreaterThan(skip.points[0].x);
  });

  it("doesn't move one type's columns when another type is hidden", () => {
    const all = run(orderManagement);
    const without = layoutMetroGrid(orderManagement, { ...options, hiddenTypes: ['packages'] });
    const rel = (out: MetroDfgLayout, id: string) => {
      const pick = dotOf(out, 'pick item', 'employees');
      const d = dotOf(out, id, 'employees');
      return { x: d.x - pick.x, below: d.y > pick.y };
    };
    for (const id of ['item out of stock', 'reorder item', 'create package', 'package delivered']) {
      expect(rel(without, id).x, id).toBeCloseTo(rel(all, id).x);
      expect(rel(without, id).below).toBe(true);
    }
  });
});

describe('line widths', () => {
  for (const c of CASES) {
    it(`${c.id}: no bundle at a dot wider than the limit`, () => {
      for (const metroWidthScope of ['type', 'map'] as const) {
        const out = layoutMetroGrid(c.graph, { ...options, metroWidthScope });
        const width = new Map(out.arcs.map((a) => [a.id, a.width]));
        for (const st of out.stations) {
          for (const p of st.ports) {
            const ws = p.arcs.map((id) => width.get(id)!);
            // Only lines narrowed all the way to a hairline may go over it.
            const floor = ws.filter((w) => w <= METRO.hairline + 1e-9).length * METRO.hairline;
            expect(p.width, `${c.id} (${metroWidthScope}): ${st.id} ${p.type}`).toBeLessThanOrEqual(METRO.bundleMax + floor + 1e-6);
          }
        }
      }
    });

    it(`${c.id}: one scale for the whole map, or one per type`, () => {
      const lines = (scope: 'type' | 'map') =>
        layoutMetroGrid(c.graph, { ...options, metroWidthScope: scope }).arcs.filter((a) => a.cls !== 'interleave');
      const heavierNotThinner = (arcs: MetroArc[], sameType: boolean) => {
        for (const a of arcs) {
          for (const b of arcs) {
            if (sameType && a.type !== b.type) continue;
            if (a.weight > b.weight) expect(a.width, `${a.id} vs ${b.id}`).toBeGreaterThanOrEqual(b.width - 1e-9);
          }
        }
      };
      heavierNotThinner(lines('map'), false);
      heavierNotThinner(lines('type'), true);
    });
  }
});

describe('chevrons on the map', () => {
  it('sit where no line crosses', () => {
    for (const c of CASES) {
      const out = run(c.graph);
      const across = out.arcs
        .filter((a) => !a.curve)
        .flatMap((a) => {
          const pts = a.path!.points;
          return pts.slice(0, -1).map((p, i) => ({ p, q: pts[i + 1], w: a.width }));
        })
        .filter(({ p, q }) => Math.abs(p.y - q.y) < 0.01 && Math.abs(p.x - q.x) > 0.5);
      for (const m of bundleChevrons(out.arcs, out.stations)) {
        for (const { p, q, w } of across) {
          const over = m.x > Math.min(p.x, q.x) && m.x < Math.max(p.x, q.x);
          expect(over && Math.abs(p.y - m.y) < 6 + w / 2, `${c.id}: chevron at ${m.x},${m.y}`).toBe(false);
        }
      }
    }
  });

  it('give every loop at least one', () => {
    for (const c of CASES) {
      const out = run(c.graph);
      const rows = stationRows(out.stations);
      for (const a of out.arcs.filter((x) => x.detour && x.cls === 'back')) {
        expect(chevronMarks(a.path!.points, chevronRows(rows), rows).length, `${c.id}: ${a.id}`).toBeGreaterThan(0);
      }
    }
  });
});
