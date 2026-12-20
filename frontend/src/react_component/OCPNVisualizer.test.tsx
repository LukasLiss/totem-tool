// @vitest-environment happy-dom

import axios from 'axios';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    isAxiosError: (err: unknown) => !!(err as { isAxiosError?: boolean })?.isAxiosError,
    isCancel: () => false,
  },
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { info: vi.fn(), success: vi.fn(), error: vi.fn(), loading: vi.fn() }),
}));

vi.mock('@/editors/ocpn/layout', () => ({
  layoutOcpn: vi.fn(async (nodes: Array<{ id: string }>) =>
    nodes.map((node, index) => ({ ...node, position: { x: index * 150, y: 100 } })),
  ),
}));

import { toast } from 'sonner';
import { useFilterStore } from '@/store/filterStore';
import OCPNVisualizer from './OCPNVisualizer';

const get = vi.mocked(axios.get);
const post = vi.mocked(axios.post);

/** order: p1 → place → p2; item: p3 → place. */
const NET = {
  format: 'ocpn',
  version: 1,
  name: 'net',
  objectTypes: [{ name: 'order' }, { name: 'item' }],
  places: [
    { id: 'p1', objectType: 'order', initial: true },
    { id: 'p2', objectType: 'order', final: true },
    { id: 'p3', objectType: 'item', initial: true },
  ],
  transitions: [{ id: 'place', label: 'place order' }],
  arcs: [
    { id: 'a1', source: 'p1', target: 'place' },
    { id: 'a2', source: 'place', target: 'p2' },
    { id: 'a3', source: 'p3', target: 'place' },
  ],
};

beforeEach(() => {
  get.mockImplementation(async (url: string) => (url.includes('/discover_ocpn/') ? { data: { ocpn: NET } } : { data: [] }));
  post.mockResolvedValue({ data: {} });
});

afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
  useFilterStore.setState({ appliedRules: [], isApplied: false });
});

describe('OCPNVisualizer', () => {
  it('shows an empty net when the global and the local filter leave nothing, and saves nothing', async () => {
    const { rerender } = render(<OCPNVisualizer fileId={1} autoStart height={400} />);
    await waitFor(() => expect(screen.getByTestId('ocpn-legend')).toBeTruthy());

    // The global filter keeps only "order"; the local one then keeps only "item".
    useFilterStore.setState({
      appliedRules: [{ id: 'object_types', type: 'object_types', enabled: true, params: { include: ['order'] } }],
      isApplied: true,
    });
    rerender(<OCPNVisualizer fileId={1} autoStart height={400} localFilterParams={{ object_types: 'item' }} />);

    // No type is left in the legend (it used to keep the previous net's types)...
    await waitFor(() => expect(screen.queryByTestId('ocpn-legend')).toBeNull());

    // ...and saving says there is nothing to save instead of storing the previous net.
    fireEvent.click(screen.getByRole('button', { name: /Save the discovered OC Petri Net/ }));
    expect(toast.info).toHaveBeenCalledWith('Nothing was saved: the OC Petri Net is empty.');
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
