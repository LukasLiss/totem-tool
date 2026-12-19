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

describe('annotations on hover', () => {
  const direction = (from: string, to: string, lc: string, ec: string, tr: string) => ({
    stat: {
      from,
      to,
      lc_total: 10,
      ec_total: 10,
      tr_total: 10,
      lc_percentages: { [lc]: 0.9 },
      ec_percentages: { [ec]: 0.9 },
      tr_percentages: { [tr]: 0.9 },
    },
    annotation: {
      from,
      to,
      event_cardinality: {
        total: 10,
        activities: [
          { activity: `${from} activity`, total: 10, zero: 1, one: 9, many: 0, mean: 0.9, max: 1 },
        ],
      },
      log_cardinality: {
        total: 10,
        mean: 1.1,
        median: 1,
        max: 2,
        bins: [
          { min: 0, max: 0, count: 0 },
          { min: 1, max: 1, count: 9 },
          { min: 2, max: 2, count: 1 },
        ],
      },
      temporal: {
        pairs: 10,
        horizon: 172800,
        max_duration: 864000,
        source: { mean_start: 0, mean_end: 86400, alive: [10, 2] },
        target: { mean_start: 0, mean_end: 172800, alive: [10, 10] },
      },
    },
  });
  const forward = direction('orders', 'products', '1', '1', 'D');
  const backward = direction('products', 'orders', '1..*', '0...1', 'Di');
  const lifespan = (days: number) => ({
    objects: 10,
    mean_lifespan: days * 86400,
    median_lifespan: days * 86400,
    max_lifespan: days * 86400,
  });

  const mockTotem = (annotations: object | undefined) =>
    get.mockImplementation(async (url: string) =>
      url.includes('/discover_totem/')
        ? {
            data: {
              tempgraph: { nodes: ['orders', 'products'] },
              type_relations: [['orders', 'products']],
              relations_stats: [forward.stat, backward.stat],
              annotations,
            },
          }
        : { data: [] },
    );
  const annotations = {
    version: 1,
    object_types: { orders: lifespan(1), products: lifespan(30) },
    relations: [forward.annotation, backward.annotation],
  };
  const card = () => screen.findByTestId('totem-annotation-card');

  it('splits the event cardinalities of both directions per activity', async () => {
    mockTotem(annotations);
    render(<TotemMiner fileId={1} height="100%" />);
    fireEvent.mouseEnter(await screen.findByLabelText('Event cardinality of orders and products'));
    const text = (await card()).textContent;
    expect(text).toContain('orders activity');
    expect(text).toContain('products activity');
    expect(text).toContain('1 holds for 90% of 10 events');
    expect(text).toContain('0...1 holds for 100% of 10 events');
  });

  it('shows the distribution of the direction whose label is hovered', async () => {
    mockTotem(annotations);
    render(<TotemMiner fileId={1} height="100%" />);
    fireEvent.mouseEnter(await screen.findByLabelText('Log cardinality from products to orders'));
    const text = (await card()).textContent;
    expect(text).toContain('How many orders is each products object related to?');
    expect(text).toContain('1..* holds for 100%');
    expect(text).toContain('9 (90%)');
  });

  it('shows the lifespans behind the temporal relation, and closes on Escape', async () => {
    mockTotem(annotations);
    render(<TotemMiner fileId={1} height="100%" />);
    fireEvent.mouseEnter(await screen.findByLabelText('Temporal relation of orders and products'));
    const open = await card();
    expect(open.textContent).toContain('orders during products');
    expect(open.textContent).toContain('+2 d');
    const columns = [...open.querySelectorAll('[title]')].map((el) => el.getAttribute('title'));
    expect(columns).toContain('+1 d to +2 d: 20% alive');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('totem-annotation-card')).toBeNull();
  });

  it('draws the model without hover details when there are no annotations', async () => {
    mockTotem(undefined);
    const { container } = render(<TotemMiner fileId={1} height="100%" />);
    await findFit();
    expect(container.querySelectorAll('[data-annotation]').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-annotation][tabindex]')).toBeNull();
  });
});
