// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import LanesCanvas from '../LanesCanvas';
import { MODEL_MOVE_CASING, readableOnWhite, toGrey, vivid } from '../deviationColors';
import { fromTraces } from '../graph';
import { computeLayout } from '../layout';
import { DEFAULT_OPTIONS } from '../options';
import type { LabArc, LabGraph, LayoutOptions } from '../types';

// order: place → pay → ship; item: place → pick → ship.
const model = fromTraces({
  order: [[['place', 'pay', 'ship'], 5]],
  item: [[['place', 'pick', 'ship'], 8]],
});
const colors = { order: '#2563EB', item: '#84CC16' };

const logMove: LabArc = {
  id: 'dev-log',
  source: 'place',
  target: 'ship',
  type: 'item',
  weight: 3,
  deviation: { kind: 'logMove', objects: 3, events: 4, activities: ['repack'] },
};
const modelMove: LabArc = {
  id: 'dev-model',
  source: 'place',
  target: 'ship',
  type: 'order',
  weight: 2,
  deviation: { kind: 'modelMove', objects: 2, events: 0, skippedNodes: ['pay'] },
};
const withDeviations: LabGraph = { ...model, arcs: [...model.arcs, logMove, modelMove] };

function setup(graph: LabGraph, options: LayoutOptions = DEFAULT_OPTIONS, emphasis?: 'none' | 'greyscale') {
  const result = computeLayout(graph, options);
  const view = render(
    <LanesCanvas result={result} options={options} colors={colors} {...(emphasis ? { deviationEmphasis: emphasis } : {})} />,
  );
  const q = (sel: string) => view.container.querySelector(sel);
  const arc = (id: string) => q(`[data-arc-id="${CSS.escape(id)}"]`)!;
  /** The visible line of an arc: its stroke that is neither the hit area nor a casing. */
  const line = (id: string) =>
    [...arc(id).querySelectorAll('path')].find(
      (p) => p.getAttribute('stroke') !== 'transparent' && !p.hasAttribute('data-model-move-casing') && p.getAttribute('fill') === 'none',
    )!;
  return { view, q, arc, line, result };
}

afterEach(cleanup);

describe("deviationEmphasis 'none' (the discovery views)", () => {
  it('draws as without the prop: type colours, arc opacity, no deviation layer', () => {
    // useId differs per mount; everything else must match.
    const html = (el: Element) => el.innerHTML.replace(/_r_[0-9a-z]+_/g, 'ID');
    const plain = html(setup(model).view.container);
    cleanup();
    const { view, arc, line, q } = setup(model, DEFAULT_OPTIONS, 'none');
    expect(html(view.container)).toBe(plain);
    expect(line('pay→ship@order').getAttribute('stroke')).toBe(colors.order);
    expect(Number(arc('pay→ship@order').getAttribute('opacity'))).toBe(DEFAULT_OPTIONS.arcOpacity);
    expect(q('[data-testid="ocdfg-deviation-layer"]')).toBeNull();
    const title = view.getByTestId('lane-title-item').querySelector('text')!;
    expect(title.getAttribute('fill')).toBe(colors.item);
    expect(title.getAttribute('opacity')).toBe('0.8');
  });
});

describe("deviationEmphasis 'greyscale' (the conformance view)", () => {
  it('greys the model, brightens the deviations and keeps them out of the faded layer', () => {
    const { arc, line, q } = setup(withDeviations, DEFAULT_OPTIONS, 'greyscale');
    expect(line('pay→ship@order').getAttribute('stroke')).toBe(toGrey(colors.order));
    expect(line('dev-log').getAttribute('stroke')).toBe(vivid(colors.item));
    expect(arc('dev-log').getAttribute('opacity')).toBe('1');
    const layer = q('[data-testid="ocdfg-deviation-layer"]')!;
    expect(layer.contains(arc('dev-log'))).toBe(true);
    expect(q('[data-testid="ocdfg-arc-layer"]')!.contains(arc('dev-log'))).toBe(false);
  });

  it('cases a model move in dark slate and leaves the log move dotted and bare', () => {
    const { arc, line } = setup(withDeviations, DEFAULT_OPTIONS, 'greyscale');
    const casing = arc('dev-model').querySelector('[data-model-move-casing]');
    expect(casing?.getAttribute('stroke')).toBe(MODEL_MOVE_CASING);
    expect(line('dev-model').getAttribute('stroke-dasharray')).toBeNull();
    expect(arc('dev-log').querySelector('[data-model-move-casing]')).toBeNull();
    expect(line('dev-log').getAttribute('stroke-dasharray')).toBeTruthy();
  });

  it('keeps lane titles readable in their type colour', () => {
    const { view } = setup(withDeviations, DEFAULT_OPTIONS, 'greyscale');
    const title = view.getByTestId('lane-title-item').querySelector('text')!;
    expect(title.getAttribute('fill')).toBe(readableOnWhite(colors.item));
    expect(title.getAttribute('opacity')).toBe('1');
  });

  it('fades a deviation count with its arc while something else is hovered', () => {
    const { q } = setup(withDeviations, DEFAULT_OPTIONS, 'greyscale');
    const label = q('[data-deviation-label="dev-log"]')!;
    expect(label.getAttribute('opacity')).toBe('1');
    // pick is item-only and not an end of the deviation: the order lane's arcs fade, the item path stays.
    fireEvent.mouseEnter(q('[data-node-id="pay"]')!);
    expect(Number(label.getAttribute('opacity'))).toBeLessThan(1);
  });

  it('gives a deviation one label, not also a frequency label', () => {
    const { q, view } = setup(withDeviations, { ...DEFAULT_OPTIONS, arcLabels: 'frequency' }, 'greyscale');
    expect(q('[data-deviation-label="dev-log"]')).not.toBeNull();
    const texts = [...view.container.querySelectorAll('text')].map((t) => t.textContent);
    // The deviation's weight (3) is not printed as a frequency next to its count (also 3, once).
    expect(texts.filter((t) => t === '3').length).toBe(1);
  });
});

describe('a model move between parallel branches', () => {
  const parallel = fromTraces({
    order: [
      [['place', 'pick', 'pack', 'ship'], 5],
      [['place', 'pack', 'pick', 'ship'], 3],
    ],
  });
  const interleaveId = computeLayout(parallel, DEFAULT_OPTIONS).arcs.find((a) => a.cls === 'interleave')!.id;
  const graph: LabGraph = {
    ...parallel,
    arcs: parallel.arcs.map((a) =>
      a.id === interleaveId
        ? { ...a, deviation: { kind: 'modelMove' as const, objects: 3, events: 0, skippedNodes: ['check'] } }
        : a,
    ),
  };

  it('is drawn solid at full strength, not dashed and dimmed like a parallel model arc', () => {
    expect(DEFAULT_OPTIONS.parallelArcs).toBe('dimmed');
    const { arc, line, result } = setup(graph, DEFAULT_OPTIONS, 'greyscale');
    expect(result.arcs.find((a) => a.id === interleaveId)?.cls).toBe('interleave');
    expect(line(interleaveId).getAttribute('stroke-dasharray')).toBeNull();
    expect(arc(interleaveId).getAttribute('opacity')).toBe('1');
  });

  it('leaves the model parallel arcs dashed and dimmed', () => {
    // The drawn arc of the model's two-way line between the branches.
    const otherId = computeLayout(parallel, DEFAULT_OPTIONS).arcs.find((a) => a.cls === 'interleave' && a.twoWay?.drawn !== false)!.id;
    const { arc, line } = setup(parallel, DEFAULT_OPTIONS);
    expect(line(otherId).getAttribute('stroke-dasharray')).toBeTruthy();
    expect(Number(arc(otherId).getAttribute('opacity'))).toBeLessThanOrEqual(0.45);
  });
});
