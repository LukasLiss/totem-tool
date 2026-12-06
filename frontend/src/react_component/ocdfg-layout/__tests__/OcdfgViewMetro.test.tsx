// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get } }));
vi.mock('@/hooks/useObjectTypeColors', async () => {
  const { mapTypesToColors } = await import('@/utils/objectColors');
  return {
    useObjectTypeColors: (_fileId: unknown, types: string[], overrides?: Record<string, string>) =>
      mapTypesToColors(types, overrides),
  };
});
// ELK in the test's own thread (no worker in happy-dom).
vi.mock('@/utils/elk', async () => {
  const ELK = (await import('elkjs/lib/elk.bundled.js')).default;
  const elk = new ELK();
  return {
    elkLayout: (g: Parameters<typeof elk.layout>[0]) => elk.layout(g),
    isLayoutAbort: (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
  };
});

import OcdfgView from '../OcdfgView';
import type { FlowsPayload } from '../tokenAnimation';
import { fromTraces } from '../graph';
import { DEFAULT_OPTIONS } from '../options';

const graph = fromTraces({
  order: [
    [['place', 'pay', 'ship'], 5],
    [['place', 'pay', 'pay', 'ship'], 2],
  ],
  item: [[['place', 'pick', 'ship'], 8]],
});

function view(props: Partial<React.ComponentProps<typeof OcdfgView>> = {}) {
  return render(<OcdfgView graph={graph} height={600} sliderMode="weight" layoutDefaults={DEFAULT_OPTIONS} {...props} />);
}

afterEach(() => {
  cleanup();
  get.mockReset();
});

/** At t = 0 an order leaves "place" for "pay" and an item for "pick"; the order pays again (a self loop) 100 → 200. */
const payload: FlowsPayload = {
  activities: ['pay', 'pick', 'place'],
  object_types: ['item', 'order'],
  objects: { type: [1, 0], variant_rank: null },
  flows: {
    object: [0, 1, 0],
    source: [2, 2, 0],
    target: [0, 1, 0],
    start: [0, 0, 100],
    duration: [100, 100, 100],
  },
  total_objects: 2,
};

describe('OcdfgView metro style', () => {
  it('draws the metro map instead of the lanes', async () => {
    const utils = view({ fileId: 7, layoutDefaults: { ...DEFAULT_OPTIONS, mapStyle: 'metro' } });
    await waitFor(() => expect(utils.container.querySelector('[data-testid="ocdfg-metro"]')).not.toBeNull());
    expect(utils.container.querySelector('svg[aria-label="OC-DFG layout"]')).toBeNull();
    // The self loop of "pay" sits on its station's card.
    expect(utils.container.textContent).toContain('↻ 2');
  });

  it('switches between the styles in the layout panel', async () => {
    const utils = view({ fileId: 7 });
    expect(utils.container.querySelector('svg[aria-label="OC-DFG layout"]')).not.toBeNull();
    expect(utils.getByRole('button', { name: 'Animation' })).not.toBeNull();
    fireEvent.click(utils.getByRole('button', { name: 'Change the layout' }));
    await act(async () => {
      fireEvent.click(utils.getByRole('radio', { name: 'Metro' }));
    });
    await waitFor(() => expect(utils.container.querySelector('[data-testid="ocdfg-metro"]')).not.toBeNull());
    // The animation is offered on the metro map too.
    expect(utils.getByRole('button', { name: 'Animation' })).not.toBeNull();
    // Only the options the metro map follows.
    expect(utils.queryByLabelText('Arc routing')).toBeNull();
    expect(utils.getByLabelText('Arcs inside parallel blocks')).not.toBeNull();
    // Both metro layouts: rows and columns (the default) and the previous one.
    expect(utils.getByRole('radio', { name: 'Rows & columns' }).getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      fireEvent.click(utils.getByRole('radio', { name: 'ELK (previous)' }));
    });
    await waitFor(() => expect(utils.getByRole('radio', { name: 'ELK (previous)' }).getAttribute('aria-checked')).toBe('true'));
    expect(utils.container.querySelector('[data-testid="ocdfg-metro"]')).not.toBeNull();
    fireEvent.click(utils.getByRole('radio', { name: 'Lanes' }));
    await waitFor(() => expect(utils.container.querySelector('svg[aria-label="OC-DFG layout"]')).not.toBeNull());
    expect(utils.container.querySelector('[data-testid="ocdfg-metro"]')).toBeNull();
  });
});

describe('OcdfgView metro style animation', () => {
  it('runs the tokens along the metro lines, beneath the stations, the lines faded', async () => {
    get.mockResolvedValue({ data: payload });
    const utils = view({ fileId: 7, layoutDefaults: { ...DEFAULT_OPTIONS, mapStyle: 'metro' } });
    await waitFor(() => expect(utils.container.querySelector('[data-testid="ocdfg-metro"]')).not.toBeNull());
    await act(async () => {
      fireEvent.click(utils.getByRole('button', { name: 'Animation' }));
    });
    const layer = await waitFor(() => {
      const g = utils.container.querySelector('[data-testid="ocdfg-token-layer"]');
      expect(g?.querySelectorAll('circle').length).toBe(2);
      return g!;
    });
    // Each token at the start of its line: at its type's dot of "place".
    const metro = utils.container.querySelector('[data-testid="ocdfg-metro"]')!;
    expect(metro.contains(layer)).toBe(true);
    const place = [...metro.querySelectorAll('g')].find((g) => g.querySelector('text')?.textContent === 'place')!;
    const at = (c: Element) => `${Number(c.getAttribute('cx')).toFixed(1)},${Number(c.getAttribute('cy')).toFixed(1)}`;
    const placeDots = [...place.querySelectorAll('circle[data-dot-type]')].map(at).sort();
    expect([...layer.querySelectorAll('circle')].map(at).sort()).toEqual(placeDots);
    // Above the lines (faded), below the stations.
    const dimmed = layer.previousElementSibling as SVGGElement;
    expect(dimmed.getAttribute('opacity')).toBe('0.3');
    expect(layer.parentElement!.firstElementChild).toBe(dimmed);
    const after = [...layer.parentElement!.children].slice(2).map((e) => e.textContent).join(' ');
    for (const station of ['place', 'pay', 'pick', 'ship']) expect(after).toContain(station);
    // The self loop has no line on the map: that step doesn't move.
    const scrub = utils.getByRole('slider', { name: 'Point in time' });
    fireEvent.keyDown(scrub, { key: 'End' });
    expect(layer.querySelectorAll('circle').length).toBe(0);
  });
});
