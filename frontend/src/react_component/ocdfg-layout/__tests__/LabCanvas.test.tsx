// @vitest-environment happy-dom

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LabCanvas from '../LabCanvas';
import { fromTraces } from '../graph';
import { computeLayout } from '../layout';
import { DEFAULT_OPTIONS } from '../options';
import type { LayoutOptions } from '../types';

// order: place → pay → ship; item: place → pick → ship; "pick" belongs to item only.
const graph = fromTraces({
  order: [[['place', 'pay', 'ship'], 5]],
  item: [[['place', 'pick', 'ship'], 8]],
});
const colors = { order: '#2563EB', item: '#10B981' };

function setup(options = DEFAULT_OPTIONS, onFocusChange?: (arcs: ReadonlySet<string> | null) => void) {
  const result = computeLayout(graph, options);
  const view = render(<LabCanvas result={result} options={options} colors={colors} onFocusChange={onFocusChange} />);
  const node = (id: string) => view.container.querySelector(`[data-node-id="${CSS.escape(id)}"]`)!;
  const arc = (id: string) => view.container.querySelector(`[data-arc-id="${CSS.escape(id)}"]`)!;
  const opacity = (el: Element) => Number(el.getAttribute('opacity'));
  return { view, node, arc, opacity };
}

afterEach(cleanup);

describe('LabCanvas hover highlighting', () => {
  it('highlights only the arcs and activities of a type while its lane title is hovered', () => {
    const { view, node, arc, opacity } = setup();
    const title = view.getByTestId('lane-title-item');

    fireEvent.mouseEnter(title);
    expect(opacity(arc('pick→ship@item'))).toBeGreaterThan(0.5);
    expect(opacity(arc('pay→ship@order'))).toBeLessThan(0.2);
    expect(opacity(node('pick'))).toBe(1);
    expect(opacity(node('place'))).toBe(1); // shared with item
    expect(opacity(node('pay'))).toBeLessThan(1); // order only
    expect(opacity(node('__start__:order'))).toBeLessThan(1);

    fireEvent.mouseLeave(title);
    expect(opacity(arc('pay→ship@order'))).toBeGreaterThan(0.5);
    expect(opacity(node('pay'))).toBe(1);
  });

  it('fades activities that are not connected to the hovered activity', async () => {
    const { node, arc, opacity } = setup();
    fireEvent.mouseEnter(node('pay'));
    // pay is connected to place (before) and ship (after), not to pick.
    expect(opacity(node('pay'))).toBe(1);
    expect(opacity(node('place'))).toBe(1);
    expect(opacity(node('ship'))).toBe(1);
    expect(opacity(node('pick'))).toBeLessThan(1);
    expect(opacity(node('__start__:item'))).toBeLessThan(1);
    expect(opacity(arc('place→pay@order'))).toBeGreaterThan(0.5);
    expect(opacity(arc('pick→ship@item'))).toBeLessThan(0.2);

    // Let go after a moment (shared with the metro map), so crossing a gap doesn't flash the map.
    fireEvent.mouseLeave(node('pay'));
    expect(opacity(node('pick'))).toBeLessThan(1);
    await waitFor(() => expect(opacity(node('pick'))).toBe(1));
  });

  it("keeps an arc and its two ends while it is hovered, and a type's route on its start", () => {
    const { node, arc, opacity } = setup();
    fireEvent.mouseEnter(arc('pick→ship@item'));
    expect(opacity(node('pick'))).toBe(1);
    expect(opacity(node('ship'))).toBe(1);
    expect(opacity(node('pay'))).toBeLessThan(1);
    expect(opacity(arc('place→pick@item'))).toBeLessThan(0.2);
    fireEvent.mouseLeave(arc('pick→ship@item'));

    fireEvent.mouseEnter(node('__start__:order'));
    expect(opacity(arc('pay→ship@order'))).toBeGreaterThan(0.5);
    expect(opacity(arc('pick→ship@item'))).toBeLessThan(0.2);
    expect(opacity(node('pick'))).toBeLessThan(1);
  });

  it('keeps just the loop and its activity while a self loop is hovered', () => {
    const looping = fromTraces({ order: [[['place', 'pay', 'pay', 'ship'], 4]] });
    const result = computeLayout(looping, DEFAULT_OPTIONS);
    const onFocusChange = vi.fn();
    const view = render(<LabCanvas result={result} options={DEFAULT_OPTIONS} colors={colors} onFocusChange={onFocusChange} />);
    const loop = view.container.querySelector('[data-self-loop="pay@order"]')!;
    fireEvent.mouseEnter(loop);
    const arc = view.container.querySelector('[data-arc-id="place→pay@order"]')!;
    expect(Number(arc.getAttribute('opacity'))).toBeLessThan(0.2);
    expect(Number(loop.getAttribute('opacity'))).toBeGreaterThan(0.5);
    expect(Number(view.container.querySelector('[data-node-id="pay"]')!.getAttribute('opacity'))).toBe(1);
    expect(Number(view.container.querySelector('[data-node-id="place"]')!.getAttribute('opacity'))).toBeLessThan(1);
    expect([...(onFocusChange.mock.lastCall![0] as Set<string>)]).toEqual(['pay→pay@order']);
  });

  it('reports the arcs kept in view, for the tokens', async () => {
    const onFocusChange = vi.fn();
    const { node } = setup(DEFAULT_OPTIONS, onFocusChange);
    expect(onFocusChange).toHaveBeenLastCalledWith(null);
    fireEvent.mouseEnter(node('pay'));
    const kept = onFocusChange.mock.lastCall![0] as Set<string>;
    expect([...kept].sort()).toEqual(['pay→ship@order', 'place→pay@order']);
    fireEvent.mouseLeave(node('pay'));
    await waitFor(() => expect(onFocusChange).toHaveBeenLastCalledWith(null));
  });

  it('dims merge-point trunks of arcs that are not highlighted', () => {
    const options = { ...DEFAULT_OPTIONS, mergePoints: true };
    const result = computeLayout(graph, options);
    expect(result.trunks.every((t) => t.arcs.length > 0 && t.node)).toBe(true);
    const { view, opacity } = setup(options);
    fireEvent.mouseEnter(view.getByTestId('lane-title-order'));
    const trunks = [...view.container.querySelectorAll('g[opacity]')].filter((g) => g.getAttribute('opacity') === '0.08');
    expect(trunks.length).toBeGreaterThan(0);
    expect(trunks.every((g) => opacity(g) < 0.2)).toBe(true);
  });
});

describe('LabCanvas arc strength by duration', () => {
  // place→pay takes twice as long as pick→ship; the other arcs have no time.
  const timed = {
    ...graph,
    arcs: graph.arcs.map((a) => ({
      ...a,
      avgLeadTime: a.id === 'place→pay@order' ? 3600 : a.id === 'pick→ship@item' ? 1800 : null,
    })),
  };
  const draw = (options = DEFAULT_OPTIONS) => {
    const view = render(<LabCanvas result={computeLayout(timed, options)} options={options} colors={colors} />);
    return (id: string) => Number(view.container.querySelector(`[data-arc-id="${CSS.escape(id)}"]`)!.getAttribute('opacity'));
  };

  it('keeps the arc opacity while the switch is off', () => {
    const opacity = draw();
    expect(opacity('place→pay@order')).toBe(DEFAULT_OPTIONS.arcOpacity);
    expect(opacity('pick→ship@item')).toBe(DEFAULT_OPTIONS.arcOpacity);
  });

  it('draws slower arcs stronger, like the handover graph (0.1 to 0.85)', () => {
    const opacity = draw({ ...DEFAULT_OPTIONS, arcDurationShade: true });
    expect(opacity('place→pay@order')).toBeCloseTo(0.85);
    expect(opacity('pick→ship@item')).toBeCloseTo(0.475);
    expect(opacity('pay→ship@order')).toBeCloseTo(0.1); // no time
  });
});

describe('LabCanvas self loops', () => {
  // order: place → pay → pay → ship, so pay has a self loop; it takes half as long as place→pay.
  const base = fromTraces({ order: [[['place', 'pay', 'pay', 'ship'], 4]] });
  const looped = {
    ...base,
    arcs: base.arcs.map((a) => ({
      ...a,
      avgLeadTime: a.source === 'pay' && a.target === 'pay' ? 1800 : a.id === 'place→pay@order' ? 3600 : null,
    })),
  };
  const draw = (options = DEFAULT_OPTIONS) => {
    const view = render(<LabCanvas result={computeLayout(looped, options)} options={options} colors={colors} />);
    return { view, loop: () => view.container.querySelector('[data-self-loop="pay@order"]')! };
  };

  it.each(['cornerRing', 'sideLoop', 'badge'] as const)('shows the hover box for a %s self loop', (selfLoopStyle) => {
    const { view, loop } = draw({ ...DEFAULT_OPTIONS, selfLoopStyle });
    expect(loop()).not.toBeNull();

    fireEvent.mouseEnter(loop());
    expect(view.getByText('pay → pay')).toBeDefined();
    // The box prints each row's label with a colon.
    expect(view.getByText('Frequency:')).toBeDefined();
    expect(view.getByText('Avg Time:')).toBeDefined();
    expect(view.getByText('30 min')).toBeDefined();

    fireEvent.mouseLeave(loop());
    expect(view.queryByText('pay → pay')).toBeNull();
  });

  it('shades a self loop by its time like the other arcs', () => {
    const { loop } = draw({ ...DEFAULT_OPTIONS, selfLoopStyle: 'cornerRing', arcDurationShade: true });
    expect(Number(loop().getAttribute('opacity'))).toBeCloseTo(0.475);
  });
});

describe('LabCanvas heads "small, one size"', () => {
  // order: place → pay → check, back to pay once, then ship; pay repeats itself once.
  const graph2 = fromTraces({
    order: [
      [['place', 'pay', 'check', 'ship'], 6],
      [['place', 'pay', 'pay', 'check', 'pay', 'check', 'ship'], 2],
    ],
  });
  const paths = (el: Element | null) => el!.querySelectorAll('path').length;
  const draw = (arrowStyle: LayoutOptions['arrowStyle'], graph = graph2) => {
    const options = { ...DEFAULT_OPTIONS, crossPlacement: 'columns' as const, arrowStyle };
    const result = computeLayout(graph, options);
    const view = render(<LabCanvas result={result} options={options} colors={colors} />);
    const arc = (id: string) => view.container.querySelector(`[data-arc-id="${CSS.escape(id)}"]`);
    const loop = () => view.container.querySelector('[data-self-loop="pay@order"]');
    return { arc, loop, result };
  };

  it('draws a head on every arc and self loop, like the triangles', () => {
    const triangle = draw('triangle');
    const counts = {
      forward: paths(triangle.arc('place→pay@order')),
      back: paths(triangle.arc('check→pay@order')),
      self: paths(triangle.loop()),
    };
    cleanup();
    const plug = draw('plug');
    expect(paths(plug.arc('place→pay@order'))).toBe(counts.forward);
    expect(paths(plug.arc('check→pay@order'))).toBe(counts.back);
    expect(paths(plug.loop())).toBe(counts.self);
  });

  it('draws parallel arcs in both directions as one line with a head at each end', () => {
    const graph = fromTraces({
      order: [
        [['place', 'pick', 'pack', 'ship'], 5],
        [['place', 'pack', 'pick', 'ship'], 3],
      ],
    });
    const { arc, result } = draw('plug', graph);
    const pair = result.arcs.filter((a) => a.twoWay);
    expect(pair.length).toBe(2);
    const drawn = pair.find((a) => a.twoWay!.drawn)!;
    const hidden = pair.find((a) => !a.twoWay!.drawn)!;
    expect(drawn.twoWay!.partner).toBe(hidden.id);
    expect(hidden.points).toEqual([...drawn.points].reverse());
    expect(arc(hidden.id)).toBeNull();
    // Hit area, line and two heads.
    expect(paths(arc(drawn.id))).toBe(4);
  });
});
