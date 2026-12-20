// @vitest-environment happy-dom

import axios from 'axios';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));

import { useActivityFrequency } from '../useActivityFrequency';
import { ACTIVITY_FREQUENCY_PARAM, parseActivityFrequency } from '@/lib/activityFrequency';
import type { LabGraph } from '../types';

const graph = {
  types: ['order'],
  nodes: [
    { id: 'A', label: 'A', kind: 'activity', types: ['order'], frequency: 100 },
    { id: 'B', label: 'B', kind: 'activity', types: ['order'], frequency: 50 },
    { id: 'C', label: 'C', kind: 'activity', types: ['order'], frequency: 10 },
    { id: '__start__:order', label: 'order', kind: 'start', types: ['order'], frequency: 3 },
  ],
  arcs: [],
} as unknown as LabGraph;

afterEach(() => vi.clearAllMocks());

describe('useActivityFrequency', () => {
  it('writes the entry into the local filter on commit, next to the user\'s own rules', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() =>
      useActivityFrequency({
        enabled: true,
        fileId: 1,
        filterEnabled: false,
        localFilterParams: { after: '5' },
        onLocalFilterChange: onChange,
        graph,
      }),
    );
    expect(result.current?.share).toBe(100);
    expect(result.current?.counts).toEqual({ A: 100, B: 50, C: 10 });
    act(() => result.current!.commit(60));
    const params = onChange.mock.calls[0][0] as Record<string, string>;
    expect(params.after).toBe('5');
    expect(parseActivityFrequency(params[ACTIVITY_FREQUENCY_PARAM])).toEqual({ share: 60, keep: ['A', 'B'] });
  });

  it('removes the entry at 100%', () => {
    const onChange = vi.fn();
    vi.mocked(axios.get).mockResolvedValue({ data: { counts: { A: 100, B: 50, C: 10 } } });
    const entry = JSON.stringify({ share: 60, keep: ['A', 'B'] });
    const { result } = renderHook(() =>
      useActivityFrequency({
        enabled: true,
        fileId: 1,
        filterEnabled: false,
        localFilterParams: { after: '5', [ACTIVITY_FREQUENCY_PARAM]: entry },
        onLocalFilterChange: onChange,
        graph,
      }),
    );
    act(() => result.current!.commit(100));
    expect(onChange).toHaveBeenCalledWith({ after: '5' });
  });

  it('matches the entry to changed data before the DFG is computed', async () => {
    const onChange = vi.fn();
    // The data changed: C is now more frequent than B.
    vi.mocked(axios.get).mockResolvedValue({ data: { counts: { A: 100, B: 5, C: 40 } } });
    const entry = JSON.stringify({ share: 60, keep: ['A', 'B'] });
    const { result } = renderHook(() =>
      useActivityFrequency({
        enabled: true,
        fileId: 1,
        filterEnabled: false,
        localFilterParams: { [ACTIVITY_FREQUENCY_PARAM]: entry },
        onLocalFilterChange: onChange,
        graph,
      }),
    );
    expect(result.current?.pending).toBe(true);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    // Counted without the entry itself.
    expect(vi.mocked(axios.get).mock.calls[0][0]).toContain('/api/new-ocdfg/activity-counts/');
    expect(vi.mocked(axios.get).mock.calls[0][1]).not.toHaveProperty(['params', ACTIVITY_FREQUENCY_PARAM]);
    const params = onChange.mock.calls[0][0] as Record<string, string>;
    expect(parseActivityFrequency(params[ACTIVITY_FREQUENCY_PARAM])).toEqual({ share: 60, keep: ['A', 'C'] });
    expect(result.current?.pending).toBe(true);
  });
});
