// @vitest-environment happy-dom

import axios from 'axios';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    isAxiosError: (err: unknown) => !!(err as { isAxiosError?: boolean })?.isAxiosError,
  },
}));

import TotemMiner from './TotemMiner';
import { extractEdges } from './TotemMinerVisualizer';

const get = vi.mocked(axios.get);

/** A small TOTeM result: two object types and one relation between them. */
const TOTEM_RESULT = {
  tempgraph: { nodes: ['order', 'item'], D: [['order', 'item']] },
  type_relations: [['order', 'item']],
  relations_stats: [],
  cardinalities: [],
};

beforeEach(() => {
  get.mockImplementation(async (url: string) =>
    url.includes('/discover_totem/') ? { data: TOTEM_RESULT } : { data: [] },
  );
});

afterEach(() => {
  cleanup();
  get.mockReset();
});

/** The pill's "Fit to view" button, once the graph has arrived. */
const findFit = () => screen.findByRole('button', { name: 'Fit to view' });

describe('TotemMiner', () => {
  it('puts the title on the canvas and τ, relayout and save into the shared pill', async () => {
    const { container } = render(<TotemMiner fileId={1} height="100%" onToggleFilter={() => undefined} />);
    expect(screen.getByText('TOTeM Model')).toBeTruthy();
    const pill = (await findFit()).closest('[data-pill-spot]') as HTMLElement;
    expect(pill.dataset.pillSpot).toBe('bottom-right');
    expect(pill.querySelector('[aria-label="τ"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Relayout' })).toBeTruthy();
    // No header bar above the canvas any more.
    expect(container.querySelector('[data-testid="widget-header"]')).toBeNull();
  });

  it('starts in the fit mode and leaves it when zooming, until fit is pressed', async () => {
    render(<TotemMiner fileId={1} height="100%" />);
    const fit = () => screen.getByRole('button', { name: 'Fit to view' });
    await findFit();
    expect(fit().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTitle('Zoom in'));
    expect(fit().getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(fit());
    expect(fit().getAttribute('aria-pressed')).toBe('true');
  });

  it('shows no pill while there is no graph', () => {
    render(<TotemMiner fileId={null} height="100%" />);
    expect(screen.getByText('TOTeM Model')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Fit to view' })).toBeNull();
    expect(get).not.toHaveBeenCalledWith(expect.stringContaining('/discover_totem/'), expect.anything());
  });
});

describe('cardinality labels', () => {
  // Four different values, so a label taken from the wrong direction shows.
  const stat = (from: string, to: string, lc: string, ec: string, tr: string) => ({
    from,
    to,
    lc_total: 1,
    ec_total: 1,
    tr_total: 1,
    lc_percentages: { [lc]: 1 },
    ec_percentages: { [ec]: 1 },
    tr_percentages: { [tr]: 1 },
  });
  const cardinalities = [
    { from: 'orders', to: 'products', log_cardinality: '1', event_cardinality: '0...*' },
    { from: 'products', to: 'orders', log_cardinality: '1..*', event_cardinality: '0...1' },
  ];

  it.each([
    ['D', ['orders', 'products']],
    ['Di', ['products', 'orders']],
  ])('puts each direction at the end of the type it counts (%s)', (key, pair) => {
    const [edge] = extractEdges({ [key]: [pair] }, cardinalities);
    expect(edge).toMatchObject({
      from: 'orders',
      to: 'products',
      sourceLabel: '1..*',
      targetLabel: '1',
      bubbleLabel: '0...1|0...*',
    });
  });

  it('draws the log cardinality of both directions and both event cardinalities', async () => {
    get.mockImplementation(async (url: string) =>
      url.includes('/discover_totem/')
        ? {
            data: {
              tempgraph: { nodes: ['orders', 'products'] },
              type_relations: [['orders', 'products']],
              relations_stats: [
                stat('orders', 'products', '1', '0...*', 'D'),
                stat('products', 'orders', '1..*', '0...1', 'Di'),
              ],
              cardinalities: [],
            },
          }
        : { data: [] },
    );
    const { container } = render(<TotemMiner fileId={1} height="100%" />);
    await findFit();
    const texts = [...container.querySelectorAll('svg text')].map((t) => t.textContent);
    expect(texts).toContain('1..*');
    expect(texts).toContain('1');
    // The two halves swap when the line runs right to left.
    expect(texts.some((t) => t === '0...1|0...*' || t === '0...*|0...1')).toBe(true);
  });
});
