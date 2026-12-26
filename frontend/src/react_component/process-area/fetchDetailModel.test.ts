import axios, { AxiosError, type AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { detailErrorMessage, fetchDetailModel } from './fetchDetailModel';

const config = { params: { object_types: 'Truck' }, _skipGlobalFilter: true };
const load = (model: 'ocdfg' | 'ocpn' | 'occn', data: unknown) => {
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ data });
  return { get, result: fetchDetailModel(model, 'http://b', 7, config, new AbortController().signal) };
};

const ocpn = (transitions: unknown[]) => ({
  ocpn: { format: 'ocpn', version: 1, name: 'n', objectTypes: [], places: [], transitions, arcs: [] },
});

afterEach(() => vi.restoreAllMocks());

describe('fetchDetailModel', () => {
  it('asks each endpoint for the restricted part of the log', async () => {
    const dfg = load('ocdfg', { dfg: { nodes: [{ id: 'a' }], links: [] } });
    expect((await dfg.result).kind).toBe('ocdfg');
    expect(dfg.get).toHaveBeenCalledWith(
      'http://b/api/new-ocdfg/',
      expect.objectContaining({ params: { object_types: 'Truck', file_id: 7 }, _skipGlobalFilter: true }),
    );

    const petri = load('ocpn', ocpn([{ id: 't1', label: 'a' }]));
    expect((await petri.result).kind).toBe('ocpn');
    expect(petri.get).toHaveBeenLastCalledWith(
      'http://b/api/files/7/discover_ocpn/',
      expect.objectContaining({ params: { object_types: 'Truck' } }),
    );

    const causal = load('occn', { activities: [{ id: 'a', count: 1 }] });
    expect((await causal.result).kind).toBe('occn');
    expect(causal.get).toHaveBeenLastCalledWith(
      'http://b/api/occn/',
      expect.objectContaining({ params: { object_types: 'Truck', file_id: 7 } }),
    );
  });

  it('reports a model without activities as empty', async () => {
    expect((await load('ocdfg', { dfg: { nodes: [], links: [] } }).result).kind).toBe('empty');
    expect((await load('ocpn', ocpn([])).result).kind).toBe('empty');
    expect((await load('occn', { activities: [] }).result).kind).toBe('empty');
  });

  it('rejects an unreadable answer', async () => {
    await expect(load('ocdfg', {}).result).rejects.toThrow('Invalid OCDFG payload');
    await expect(load('ocpn', {}).result).rejects.toThrow();
  });
});

describe('detailErrorMessage', () => {
  const failure = (status: number, data: unknown) =>
    new AxiosError('Request failed', undefined, undefined, undefined, { status, data } as AxiosResponse);

  it('prefers the reason the backend gives', () => {
    expect(detailErrorMessage(failure(408, { error: 'long text' }))).toBe('Discovery timed out.');
    expect(detailErrorMessage(failure(500, { error: 'No events' }))).toBe('No events');
    expect(detailErrorMessage(new Error('Layout'))).toBe('Layout');
  });
});
