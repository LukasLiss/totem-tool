import axios from 'axios';

import { parseOcpnModelFile, type OcpnModelFile } from '@/editors/shared/model-types';
import { isCancelledError } from '@/store/computationStore';
import type { OccnNet } from '@/utils/occnTransform';

import type { OcdfgGraph } from '../NewOCDFGVisualizer';
import type { ProcessAreaDetailModel } from './detailModel';
import type { DetailRequestConfig } from './detailRequest';

/** What an opened process area shows. */
export type ProcessAreaDetail =
  | { kind: 'empty' }
  | { kind: 'ocdfg'; graph: OcdfgGraph }
  | { kind: 'ocpn'; net: OcpnModelFile }
  | { kind: 'occn'; net: OccnNet };

export const EMPTY_DETAIL: ProcessAreaDetail = { kind: 'empty' };

/** Discovers the model of an opened area on the part of the log `config` leaves. */
export async function fetchDetailModel(
  model: ProcessAreaDetailModel,
  backendBaseUrl: string,
  fileId: number | string,
  config: DetailRequestConfig,
  signal: AbortSignal,
): Promise<ProcessAreaDetail> {
  const request = { ...config, signal };
  switch (model) {
    case 'ocpn': {
      const { data } = await axios.get<{ ocpn?: unknown }>(
        `${backendBaseUrl}/api/files/${fileId}/discover_ocpn/`,
        request,
      );
      const parsed = parseOcpnModelFile(data?.ocpn);
      if (parsed.ok === false) throw new Error(parsed.error);
      return parsed.model.transitions.length > 0 ? { kind: 'ocpn', net: parsed.model } : EMPTY_DETAIL;
    }
    case 'occn': {
      const { data } = await axios.get<OccnNet>(`${backendBaseUrl}/api/occn/`, {
        ...request,
        params: { ...config.params, file_id: fileId },
      });
      return data.activities.length > 0 ? { kind: 'occn', net: data } : EMPTY_DETAIL;
    }
    case 'ocdfg': {
      const { data } = await axios.get<{ dfg?: OcdfgGraph }>(`${backendBaseUrl}/api/new-ocdfg/`, {
        ...request,
        params: { ...config.params, file_id: fileId },
      });
      const graph = data?.dfg;
      if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.links)) {
        throw new Error('Invalid OCDFG payload');
      }
      return graph.nodes.length > 0 ? { kind: 'ocdfg', graph } : EMPTY_DETAIL;
    }
  }
}

/** Short enough for the small box of an area that has nothing to show yet. */
export function detailErrorMessage(error: unknown): string {
  if (isCancelledError(error)) return 'Computation cancelled.';
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 408) return 'Discovery timed out.';
    if (error.response?.data?.error) return String(error.response.data.error);
  }
  return error instanceof Error ? error.message : 'Failed to load the model';
}
