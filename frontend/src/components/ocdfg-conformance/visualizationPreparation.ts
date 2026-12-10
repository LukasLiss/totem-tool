/**
 * The gate between "a response arrived" and "we can draw it".
 *
 * Mirrors `totem-conformance/visualizationPreparation.ts`: a result is only
 * ready when it belongs to the asset and log currently selected, and when it
 * is structurally what the Python contract promises. Everything else becomes
 * a status the view can render instead of a half-drawn canvas.
 */
import type { ProjectAsset } from "@/api/assetsApi";
import type {
  DeviationArc,
  OcdfgConformanceResponse,
} from "@/api/ocdfgConformanceApi";

export type OcdfgVisualizationPreparation =
  | { status: "ready"; asset: ProjectAsset; result: OcdfgConformanceResponse }
  | {
      status: "unavailable" | "invalid" | "empty";
      title: string;
      description: string;
    };

export function prepareOcdfgVisualization(
  asset: ProjectAsset | null,
  result: OcdfgConformanceResponse | null,
  eventLogId: number | null
): OcdfgVisualizationPreparation {
  if (!asset || !result) {
    return {
      status: "unavailable",
      title: "No result yet",
      description: "Pick a stored OC-DFG model and run the check.",
    };
  }

  if (result.asset_id !== asset.id || result.file_id !== eventLogId) {
    return {
      status: "unavailable",
      title: "Result context changed",
      description:
        "This result belongs to a different event log or model. Run the check again.",
    };
  }

  if (!isValidConformanceResponse(result)) {
    return {
      status: "invalid",
      title: "Result could not be read",
      description:
        "The server answered in an unexpected shape. Try running the check again.",
    };
  }

  if (!isOcdfgAssetContent(asset.content_json)) {
    return {
      status: "invalid",
      title: "Stored model could not be read",
      description:
        'This asset does not contain a canonical OC-DFG document (schema "ocdfg").',
    };
  }

  if (Object.keys(result.object_type_metrics).length === 0) {
    return {
      status: "empty",
      title: "Nothing to compare",
      description:
        "The model declares no object type that appears in this event log.",
    };
  }

  return { status: "ready", asset, result };
}

/** Structural re-check of the Python contract, field by field. */
export function isValidConformanceResponse(
  value: unknown
): value is OcdfgConformanceResponse {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;

  if (!Number.isInteger(candidate.file_id)) return false;
  if (!Number.isInteger(candidate.asset_id)) return false;
  if (!isNullableNumber(candidate.fitness)) return false;
  if (typeof candidate.truncated !== "boolean") return false;
  if (!isRecordOf(candidate.fitness_by_object_type, isNullableNumber)) return false;
  if (!isRecordOf(candidate.object_counts, Number.isInteger)) return false;
  if (!isRecordOf(candidate.object_type_metrics, isObjectTypeMetrics)) return false;
  if (!isStringArray(candidate.unmapped_activities)) return false;
  if (!isStringArray(candidate.object_types_not_in_model)) return false;
  if (!isStringArray(candidate.object_types_not_in_log)) return false;
  if (!isStringArray(candidate.object_types_without_path)) return false;
  if (!Array.isArray(candidate.deviation_arcs)) return false;
  return candidate.deviation_arcs.every(isDeviationArc);
}

export function isDeviationArc(value: unknown): value is DeviationArc {
  if (typeof value !== "object" || value === null) return false;
  const arc = value as Record<string, unknown>;
  return (
    typeof arc.object_type === "string" &&
    typeof arc.source === "string" &&
    typeof arc.target === "string" &&
    (arc.kind === "logMove" || arc.kind === "modelMove") &&
    Number.isInteger(arc.objects) &&
    Number.isInteger(arc.events)
  );
}

function isObjectTypeMetrics(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const metrics = value as Record<string, unknown>;
  return (
    Number.isInteger(metrics.objects) &&
    Number.isInteger(metrics.fitting_objects) &&
    Number.isInteger(metrics.deviating_objects) &&
    Number.isInteger(metrics.unalignable_objects) &&
    Number.isInteger(metrics.total_cost) &&
    isNullableNumber(metrics.fitness)
  );
}

/** The canonical `schema: "ocdfg"` document, as the editor and discovery write it. */
export function isOcdfgAssetContent(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const content = value as Record<string, unknown>;
  return (
    content.schema === "ocdfg" &&
    content.version === 1 &&
    isStringArray(content.object_types) &&
    isStringArray(content.activities) &&
    Array.isArray(content.edges)
  );
}

function isNullableNumber(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRecordOf(
  value: unknown,
  predicate: (entry: unknown) => boolean
): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value as Record<string, unknown>).every(predicate);
}
