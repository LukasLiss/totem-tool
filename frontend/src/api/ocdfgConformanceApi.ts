/**
 * Client for `POST /api/files/<id>/ocdfg_conformance/`.
 *
 * The types mirror `OCDFGConformanceResult.to_dict()` in
 * `totem_lib/dfg/conformance/result.py` field for field. Auth, the global
 * filter and the `X-Totem-Job-Id` tag that drives the progress panel are all
 * added by the axios interceptors, so there is nothing to pass here.
 */
import axios from "axios";

/** A deviation drawn on the OC-DFG. */
export type DeviationKind = "logMove" | "modelMove";

export interface DeviationArc {
  object_type: string;
  source: string;
  target: string;
  kind: DeviationKind;
  /** Distinct objects that deviated this way — what the arc label shows. */
  objects: number;
  /** Log-move events covered; always 0 for a model move, which is a *missing* event. */
  events: number;
  /** Model moves only: the nodes the log skipped. */
  skipped_nodes?: string[];
  /** Log moves only: the activities that were not allowed here. */
  activities?: string[];
}

export interface OcdfgObjectTypeMetrics {
  objects: number;
  fitting_objects: number;
  deviating_objects: number;
  unalignable_objects: number;
  total_cost: number;
  fitness: number | null;
}

export interface OcdfgConformanceResponse {
  file_id: number;
  asset_id: number;
  max_objects: number;
  timeout_s: number;
  /** `null` when nothing could be scored — never 0 for "no data". */
  fitness: number | null;
  fitness_by_object_type: Record<string, number | null>;
  object_type_metrics: Record<string, OcdfgObjectTypeMetrics>;
  object_counts: Record<string, number>;
  deviation_arcs: DeviationArc[];
  unmapped_activities: string[];
  object_types_not_in_model: string[];
  object_types_not_in_log: string[];
  /** Model layers with no path from start to end: nothing can replay on them. */
  object_types_without_path: string[];
  truncated: boolean;
}

const FILES_URL = "/api/files/";

export async function runOcdfgConformance(
  eventLogId: number,
  assetId: number
): Promise<OcdfgConformanceResponse> {
  const { data } = await axios.post<OcdfgConformanceResponse>(
    `${FILES_URL}${eventLogId}/ocdfg_conformance/`,
    { asset_id: assetId }
  );
  return data;
}
