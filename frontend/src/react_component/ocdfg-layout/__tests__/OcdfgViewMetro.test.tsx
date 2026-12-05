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

afterEach(() => cleanup());

describe('OcdfgView metro style', () => {
  it('draws the metro map instead of the lanes and offers no animation', async () => {
    const utils = view({ fileId: 7, layoutDefaults: { ...DEFAULT_OPTIONS, mapStyle: 'metro' } });
    await waitFor(() => expect(utils.container.querySelector('[data-testid="ocdfg-metro"]')).not.toBeNull());
    expect(utils.container.querySelector('svg[aria-label="OC-DFG layout"]')).toBeNull();
    expect(utils.queryByRole('button', { name: 'Animation' })).toBeNull();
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
    expect(utils.queryByRole('button', { name: 'Animation' })).toBeNull();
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
