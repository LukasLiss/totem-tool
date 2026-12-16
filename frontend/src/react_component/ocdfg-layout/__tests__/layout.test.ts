import { describe, expect, it } from 'vitest';
import { describeBlock, detectBlocks, fromProcessTree, linearize, orderFlowers } from '../blocks';
import { EXAMPLES } from './fixtures';
import { greedyFasOrder, dfsOrder, springRankOrder, bfsOrder } from '../flow';
import { filterGraph, fromBackendDfg, fromTraces } from '../graph';
import { computeLayout } from '../layout';
import { centerOut, orderLanes } from '../lanes';
import { ASPECTS, DEFAULT_OPTIONS, PRESETS, randomOptions, withDefaults } from '../options';
import type { LabGraph, LayoutOptions } from '../types';

function subOf(graph: LabGraph, type: string) {
  const acts = graph.nodes.filter((n) => n.kind === 'activity' && n.types.includes(type)).map((n) => n.id);
  const set = new Set(acts);
  const arcs = graph.arcs
    .filter((a) => a.type === type && set.has(a.source) && set.has(a.target) && a.source !== a.target)
    .map((a) => ({ s: a.source, t: a.target, w: a.weight }));
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  for (const a of graph.arcs) {
    if (a.type !== type) continue;
    if (a.source.startsWith('__start__')) starts.set(a.target, (starts.get(a.target) ?? 0) + a.weight);
    if (a.target.startsWith('__end__')) ends.set(a.source, (ends.get(a.source) ?? 0) + a.weight);
  }
  return { acts, arcs, starts, ends };
}

/** Deterministic pseudo random numbers for reproducible option sampling. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe('flow orders', () => {
  const input = {
    nodes: ['S', 'a', 'b', 'c', 'E'],
    arcs: [
      { s: 'S', t: 'a', w: 10 },
      { s: 'a', t: 'b', w: 10 },
      { s: 'b', t: 'c', w: 10 },
      { s: 'c', t: 'b', w: 2 },
      { s: 'c', t: 'E', w: 10 },
    ],
    first: ['S'],
    last: ['E'],
  };
  it.each([
    ['greedyFas', greedyFasOrder],
    ['dfs', dfsOrder],
    ['springRank', springRankOrder],
    ['bfs', bfsOrder],
  ])('%s keeps the main flow forward and the light loop backward', (_name, fn) => {
    const order = fn(input);
    expect(order).toEqual(['S', 'a', 'b', 'c', 'E']);
  });
});

describe('light block detection', () => {
  it('finds sequence, choice and a redo loop', () => {
    const g = fromTraces({
      x: [
        [['a', 'b', 'd'], 5],
        [['a', 'c', 'd'], 4],
        [['a', 'c', 'e', 'c', 'd'], 2],
      ],
    });
    const block = detectBlocks(subOf(g, 'x'));
    // The c-branch carries more objects (6 vs 5), so it is the main branch.
    expect(describeBlock(block)).toBe('→(a, ×(↺(c, e), b), d)');
  });

  it('finds parallel branches', () => {
    const g = fromTraces({
      x: [
        [['a', 'b', 'c', 'd'], 5],
        [['a', 'c', 'b', 'd'], 5],
      ],
    });
    expect(describeBlock(detectBlocks(subOf(g, 'x')))).toBe('→(a, ∧(b, c), d)');
  });

  it('finds a loop with a silent redo', () => {
    const g = fromTraces({
      x: [
        [['a', 'b', 'c'], 5],
        [['a', 'b', 'c', 'a', 'b', 'c'], 2],
      ],
    });
    expect(describeBlock(detectBlocks(subOf(g, 'x')))).toBe('↺(→(a, b, c), τ)');
  });

  it('ignores noise arcs with the IMf threshold', () => {
    const g = fromTraces({
      x: [
        [['a', 'b', 'c'], 100],
        [['a', 'c', 'b'], 1],
      ],
    });
    expect(describeBlock(detectBlocks(subOf(g, 'x'), 0))).not.toBe('→(a, b, c)');
    expect(describeBlock(detectBlocks(subOf(g, 'x'), 0.1))).toBe('→(a, b, c)');
  });

  it('imports inductive-miner trees and prunes missing activities', () => {
    const tree = {
      operator: 'sequence' as const,
      label: null,
      children: [
        { operator: null, label: 'a', children: [] },
        {
          operator: 'loop' as const,
          label: null,
          children: [
            { operator: null, label: null, children: [] },
            { operator: null, label: 'b', children: [] },
            { operator: null, label: 'c', children: [] },
          ],
        },
        { operator: null, label: 'gone', children: [] },
      ],
    };
    const block = fromProcessTree(tree, new Set(['a', 'b', 'c', 'extra']));
    expect(describeBlock(block)).toBe('→(→(a, ✿(b, c)), extra)');
    expect(linearize(block)).toEqual(['a', 'b', 'c', 'extra']);
  });
});

describe('inductive-miner flowers', () => {
  it('orders flower activities along the DFG', () => {
    const g = fromTraces({ x: [[['a', 'b', 'c'], 10], [['a', 'c', 'b', 'c'], 1]] });
    const tree = {
      operator: 'loop' as const,
      label: null,
      children: [
        { operator: null, label: null, children: [] },
        { operator: null, label: 'c', children: [] },
        { operator: null, label: 'b', children: [] },
        { operator: null, label: 'a', children: [] },
      ],
    };
    const block = orderFlowers(fromProcessTree(tree, new Set(['a', 'b', 'c'])), subOf(g, 'x'));
    expect(linearize(block)).toEqual(['a', 'b', 'c']);
  });
});

describe('lane orders', () => {
  it('centre-out puts the best in the middle', () => {
    expect(centerOut(['a', 'b', 'c', 'd', 'e'], (t) => ({ a: 5, b: 4, c: 3, d: 2, e: 1 })[t]!)).toEqual([
      'd',
      'b',
      'a',
      'c',
      'e',
    ]);
  });

  it('keeps types sharing activities next to each other', () => {
    const g = fromTraces({
      a: [[['x', 'y'], 1]],
      b: [[['p', 'q'], 1]],
      c: [[['x', 'p'], 1]],
    });
    const typeActivities = new Map<string, Map<string, number>>();
    const activityTypes = new Map<string, string[]>();
    for (const n of g.nodes) {
      if (n.kind !== 'activity') continue;
      activityTypes.set(n.id, n.types);
      n.types.forEach((t) => {
        const m = typeActivities.get(t) ?? new Map();
        m.set(n.id, 1);
        typeActivities.set(t, m);
      });
    }
    const { order } = orderLanes('similarity', {
      types: g.types,
      typeActivities,
      activityTypes,
      arcs: [],
      terminalType: new Map(),
      objects: new Map(),
      rankSpan: new Map(),
    });
    expect(order[1]).toBe('c');
  });
});

describe('graph conversion', () => {
  it('reads the backend payload', () => {
    const g = fromBackendDfg({
      nodes: [
        { id: '__start__:o', role: 'start', object_type: 'o', types: ['o'] },
        { id: 'A', label: 'A', types: ['o'], metrics: { frequency: 3 } },
        { id: '__end__:o', role: 'end', object_type: 'o', types: ['o'] },
      ],
      links: [
        { source: '__start__:o', target: 'A', key: 'o', weight: 3, variant_rank: 1 },
        { source: 'A', target: '__end__:o', key: 'o', weight: 3, variant_rank: 1 },
      ],
    });
    expect(g.types).toEqual(['o']);
    expect(g.nodes.map((n) => n.kind)).toEqual(['start', 'activity', 'end']);
    expect(g.arcs).toHaveLength(2);
  });

  it('filters by variant coverage and hidden types', () => {
    const g = EXAMPLES[0].build();
    const filtered = filterGraph(g, ['customer'], 0.3);
    expect(filtered.types).not.toContain('customer');
    expect(filtered.arcs.length).toBeLessThan(g.arcs.length);
  });
});

describe('computeLayout', () => {
  it.each(EXAMPLES.map((e) => [e.id, e]))('lays out %s without overlapping nodes', (_id, example) => {
    const result = computeLayout(example.build(), DEFAULT_OPTIONS);
    expect(result.nodes.length).toBeGreaterThan(0);
    // No two nodes overlap.
    for (let i = 0; i < result.nodes.length; i++) {
      for (let j = i + 1; j < result.nodes.length; j++) {
        const a = result.nodes[i];
        const b = result.nodes[j];
        const overlapX = Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 0.5;
        const overlapY = Math.abs(a.y - b.y) < (a.height + b.height) / 2 - 0.5;
        expect(overlapX && overlapY, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
    for (const arc of result.arcs) {
      for (const p of arc.points) {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      }
    }
  });

  it.each(['TB', 'LR', 'BT', 'RL'] as const)('keeps every lane title clear of the nodes (%s)', (direction) => {
    for (const example of EXAMPLES) {
      for (const rankGap of [24, DEFAULT_OPTIONS.rankGap]) {
        const result = computeLayout(example.build(), { ...DEFAULT_OPTIONS, direction, rankGap });
        for (const lane of result.lanes) {
          const { x, y, anchor, width, height } = lane.label;
          const left = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2;
          const box = { left, right: left + width, top: y - height / 2, bottom: y + height / 2 };
          for (const n of result.nodes) {
            const hit =
              box.left < n.x + n.width / 2 &&
              box.right > n.x - n.width / 2 &&
              box.top < n.y + n.height / 2 &&
              box.bottom > n.y - n.height / 2;
            expect(hit, `${example.id} ${direction} gap ${rankGap}: title ${lane.type} covers ${n.id}`).toBe(false);
          }
          // The title lies inside its lane band.
          expect(box.left >= lane.x - 0.5 && box.right <= lane.x + lane.width + 0.5, `${lane.type} inside its band`).toBe(true);
        }
      }
    }
  });

  it('routes main flows downwards and loops back up', () => {
    const result = computeLayout(EXAMPLES[2].build(), DEFAULT_OPTIONS);
    const y = new Map(result.nodes.map((n) => [n.id, n.y]));
    expect(y.get('open')!).toBeLessThan(y.get('triage')!);
    expect(y.get('work')!).toBeLessThan(y.get('test')!);
    expect(y.get('test')!).toBeLessThan(y.get('close')!);
    const testToWork = result.arcs.find((a) => a.source === 'test' && a.target === 'work');
    expect(testToWork?.cls).toBe('back');
  });

  it('every aspect value runs on every example', () => {
    for (const example of EXAMPLES) {
      const graph = example.build();
      for (const aspect of ASPECTS) {
        for (const choice of aspect.choices) {
          const opts = { ...DEFAULT_OPTIONS, [aspect.key]: choice.value } as LayoutOptions;
          const result = computeLayout(graph, opts);
          expect(result.nodes.length, `${example.id} ${aspect.key}=${choice.value}`).toBeGreaterThan(0);
          for (const arc of result.arcs) {
            expect(arc.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), `${example.id} ${aspect.key}=${choice.value} ${arc.id}`).toBe(true);
          }
        }
      }
    }
  });

  it('random combinations and presets run', () => {
    const random = rng(42);
    for (let i = 0; i < 60; i++) {
      const example = EXAMPLES[i % EXAMPLES.length];
      const opts = randomOptions(DEFAULT_OPTIONS, random);
      opts.mergePoints = random() > 0.5;
      const result = computeLayout(example.build(), opts);
      expect(result.nodes.length).toBeGreaterThan(0);
    }
    for (const preset of PRESETS) {
      for (const example of EXAMPLES) {
        expect(computeLayout(example.build(), withDefaults(preset.options)).nodes.length).toBeGreaterThan(0);
      }
    }
  });

  // On strict lanes ("Lanes & blocks"), the defaults these routings were made for.
  const strictLanes = withDefaults(PRESETS.find((p) => p.id === 'lanes')!.options);
  it.each(['bezier', 'orthogonal', 'octilinear', 'polyline', 'spline'] as const)(
    'never draws arcs on top of each other with %s routing',
    (edgeStyle) => {
      for (const example of EXAMPLES) {
        const result = computeLayout(example.build(), { ...strictLanes, edgeStyle });
        expect(result.metrics.overlaps, example.id).toBe(0);
      }
    },
  );

  it('keeps arcs out of nodes and avoids overlapping lines with the default options', () => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), DEFAULT_OPTIONS);
      expect(result.metrics.overlaps, example.id).toBe(0);
      expect(result.metrics.nodeHits, example.id).toBe(0);
    }
  });
});

describe('column placement', () => {
  const clean = withDefaults(PRESETS.find((p) => p.id === 'clean')!.options);
  const directions = ['TB', 'LR'] as const;

  it.each(directions)('places nodes without overlaps and keeps arcs out of nodes (%s)', (direction) => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), { ...clean, direction });
      for (let i = 0; i < result.nodes.length; i++) {
        for (let j = i + 1; j < result.nodes.length; j++) {
          const a = result.nodes[i];
          const b = result.nodes[j];
          const overlapX = Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 0.5;
          const overlapY = Math.abs(a.y - b.y) < (a.height + b.height) / 2 - 0.5;
          expect(overlapX && overlapY, `${example.id}: ${a.id} overlaps ${b.id}`).toBe(false);
        }
      }
      expect(result.metrics.nodeHits, example.id).toBe(0);
    }
  });

  it('puts every activity in the lane of one of its types', () => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), clean);
      const lane = new Map(result.lanes.map((l) => [l.type, l]));
      for (const n of result.nodes) {
        const inside = n.types.some((t) => {
          const l = lane.get(t)!;
          return n.x - n.width / 2 >= l.x - 0.5 && n.x + n.width / 2 <= l.x + l.width + 0.5;
        });
        expect(inside, `${example.id}: ${n.id} outside the lanes of ${n.types.join(', ')}`).toBe(true);
      }
    }
  });

  it('draws an arc between two activities of one column, with nothing between them, as a straight line', () => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), clean);
      const node = new Map(result.nodes.map((n) => [n.id, n]));
      let straight = 0;
      for (const arc of result.arcs) {
        const s = node.get(arc.source)!;
        const t = node.get(arc.target)!;
        if (arc.cls !== 'forward' || s.kind !== 'activity' || t.kind !== 'activity' || Math.abs(s.x - t.x) > 0.5) continue;
        const between = result.nodes.some(
          (n) => n !== s && n !== t && Math.abs(n.x - s.x) < n.width / 2 && n.y > s.y && n.y < t.y,
        );
        if (between) continue;
        const x0 = arc.points[0].x;
        expect(arc.points.every((p) => Math.abs(p.x - x0) < 0.01), `${example.id}: ${arc.id}`).toBe(true);
        straight++;
      }
      expect(straight, example.id).toBeGreaterThan(0);
    }
  });

  it.each(['bezier', 'orthogonal', 'polyline'] as const)('turns every forward arc at most twice (%s)', (edgeStyle) => {
    // A turn: a stretch where the line moves sideways, between vertical runs.
    const turns = (pts: Array<{ x: number; y: number }>) => {
      let n = 0;
      let sideways = false;
      for (let i = 1; i < pts.length; i++) {
        // Repeated points and sub-pixel steps (where two rounded corners meet) say nothing about the direction.
        if (Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) < 0.5) continue;
        const dx = Math.abs(pts[i].x - pts[i - 1].x);
        const now = dx > 0.3 && dx > 0.15 * Math.abs(pts[i].y - pts[i - 1].y);
        if (now && !sideways) n++;
        sideways = now;
      }
      return n;
    };
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), { ...clean, edgeStyle });
      for (const arc of result.arcs) {
        if (arc.cls !== 'forward') continue;
        expect(turns(arc.points), `${example.id}: ${arc.id}`).toBeLessThanOrEqual(2);
      }
    }
  });

  it("lets every arc entering an activity from above end in its type's stretch of the stripe", () => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), clean);
      const node = new Map(result.nodes.map((n) => [n.id, n]));
      for (const arc of result.arcs) {
        const t = node.get(arc.target)!;
        const end = arc.points[arc.points.length - 1];
        if (t.kind !== 'activity' || Math.abs(end.y - (t.y - t.height / 2)) > 0.5) continue; // not on the top side
        const band = t.typeBands!.find((b) => b.type === arc.type)!;
        const at = end.x - t.x;
        expect(at >= band.from - 0.5 && at <= band.to + 0.5, `${example.id}: ${arc.id} at ${at.toFixed(1)}, band ${band.from.toFixed(1)}…${band.to.toFixed(1)}`).toBe(true);
      }
    }
  });

  it('leads no dashed parallel arc through another node', () => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), clean);
      for (const arc of result.arcs) {
        if (arc.cls !== 'interleave') continue;
        for (const n of result.nodes) {
          if (n.id === arc.source || n.id === arc.target) continue;
          const inside = arc.points.some((p) => Math.abs(p.x - n.x) < n.width / 2 && Math.abs(p.y - n.y) < n.height / 2);
          expect(inside, `${example.id}: ${arc.id} through ${n.id}`).toBe(false);
        }
      }
    }
  });

  it('splits the stripe into equal stretches, in lane order', () => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), clean);
      for (const n of result.nodes) {
        if (n.kind !== 'activity') continue;
        const bands = n.typeBands!;
        const seg = n.width / bands.length;
        bands.forEach((b, i) => {
          expect(b.from, `${example.id}: ${n.id}`).toBeCloseTo(-n.width / 2 + i * seg, 6);
          expect(b.to, `${example.id}: ${n.id}`).toBeCloseTo(-n.width / 2 + (i + 1) * seg, 6);
          if (i > 0) expect(result.laneOrder.indexOf(b.type)).toBeGreaterThan(result.laneOrder.indexOf(bands[i - 1].type));
        });
      }
    }
  });

  it('puts a self loop on the side of its type in the stripe', () => {
    for (const example of EXAMPLES) {
      const result = computeLayout(example.build(), clean);
      const node = new Map(result.nodes.map((n) => [n.id, n]));
      for (const loop of result.selfLoops) {
        const n = node.get(loop.node)!;
        const b = n.typeBands?.find((x) => x.type === loop.type);
        if (!b || Math.abs(b.from + b.to) < 1) continue; // middle stretch
        expect(Math.sign(loop.center.x - n.x), `${example.id}: ${loop.node} ${loop.type}`).toBe(Math.sign(b.from + b.to));
      }
    }
  });

  it('aligns more activities in columns than the strict lanes', () => {
    for (const example of EXAMPLES) {
      const columns = (opts: LayoutOptions) =>
        new Set(computeLayout(example.build(), opts).nodes.filter((n) => n.kind === 'activity').map((n) => Math.round(n.x))).size;
      expect(columns(clean), example.id).toBeLessThanOrEqual(columns(DEFAULT_OPTIONS));
    }
  });
});
