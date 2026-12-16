// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import LanesCanvas from '../LanesCanvas';
import { fromTraces } from '../graph';
import { lanesAnimationEffects } from '../lanesFlashes';
import { computeLayout } from '../layout';
import { DEFAULT_OPTIONS } from '../options';
import { flashLines, flashTimes, litFlashes } from '../terminalFlashes';
import { decodeFlows, type FlowsPayload } from '../tokenAnimation';

afterEach(cleanup);

// Orders: a → b; o0 starts at a (0) and ends at b (9), o1 starts at a (2) and ends at b (3).
const graph = fromTraces({ order: [[['a', 'b'], 2]] });
const tokens = decodeFlows({
  activities: ['a', 'b'],
  object_types: ['order'],
  objects: { type: [0, 0], variant_rank: null },
  flows: { object: [0, 1], source: [0, 0], target: [1, 1], start: [0, 2], duration: [9, 1] },
  starts: { object: [0, 1], activity: [0, 0], time: [0, 2] },
  ends: { object: [1, 0], activity: [1, 1], time: [3, 9] },
  total_objects: 2,
} satisfies FlowsPayload);

describe('terminalFlashes', () => {
  const result = computeLayout(graph, DEFAULT_OPTIONS);
  const lines = flashLines(result.nodes, result.arcs);

  it('finds the lines from start places and into end places', () => {
    expect(lines.map((l) => [l.kind, l.activity, l.terminal]).sort()).toEqual([
      ['end', 'b', '__end__:order'],
      ['start', 'a', '__start__:order'],
    ]);
  });

  it('collects when objects started and ended along them, and lights a place as its most lit line', () => {
    const data = flashTimes(lines, tokens);
    const byKind = Object.fromEntries(data.map((d) => [d.line.kind, [...d.times]]));
    expect(byKind).toEqual({ start: [0, 2], end: [3, 9] });
    const lit = litFlashes(data, 3, 4, () => 1);
    expect(lit.places.get('__start__:order')).toBeCloseTo(0.75);
    expect(lit.places.get('__end__:order')).toBe(1);
    // Faded with the tokens.
    expect(litFlashes(data, 3, 4, () => 0.5).places.get('__end__:order')).toBe(0.5);
  });

  it('only counts the objects shown', () => {
    const data = flashTimes(lines, tokens, (o) => o === 0);
    expect(Object.fromEntries(data.map((d) => [d.line.kind, [...d.times]]))).toEqual({ start: [0], end: [9] });
  });
});

describe('lanesAnimationEffects', () => {
  it('flashes copies of the drawn start line and start place, at the flash strength', () => {
    const result = computeLayout(graph, DEFAULT_OPTIONS);
    const below = createRef<SVGGElement>();
    const above = createRef<SVGGElement>();
    const view = render(
      <LanesCanvas result={result} options={DEFAULT_OPTIONS} colors={{ order: '#2563EB' }} tokenLayerRef={below} pulseLayerRef={above} dimArcs />,
    );
    // Dimmed while animating, like the arcs.
    const start = view.container.querySelector('[data-node-id="__start__:order"]')!;
    expect(Number(start.getAttribute('opacity'))).toBeLessThan(1);

    const frame = lanesAnimationEffects(result, above).prepare(tokens);
    frame.draw(below.current, 3, 4, () => 1);
    // The start line (o1 started at 2) and the end line (o1 ended at 3), copies of the drawn arcs.
    const lines = [...below.current!.children];
    expect(lines.map((c) => Number(c.getAttribute('opacity'))).sort()).toEqual([0.75, 1]);
    expect(lines.every((c) => c.querySelector('path'))).toBe(true);
    const places = [...above.current!.children].map((c) => Number(c.getAttribute('opacity')));
    expect(places.sort()).toEqual([0.75, 1]);
    // The copies carry no ids, so the canvas' own elements stay the only ones.
    expect(view.container.querySelectorAll('[data-node-id="__start__:order"]')).toHaveLength(1);

    frame.clear();
    expect(above.current!.children).toHaveLength(0);
  });
});
