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
