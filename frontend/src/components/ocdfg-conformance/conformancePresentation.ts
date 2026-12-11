/**
 * Shared formatting and colour bands for OC-DFG conformance.
 *
 * Feature-local by convention: `totem-conformance/` and `occn-conformance/`
 * each own their bands too, because their fitness numbers mean different
 * things and a shared scale would imply they are comparable.
 */
import type {
  DeviationArc,
  OcdfgConformanceResponse,
} from "@/api/ocdfgConformanceApi";

export interface FitnessBand {
  id: "poor" | "moderate" | "strong" | "unavailable";
  label: string;
  color: string;
}

export const FITNESS_BANDS: FitnessBand[] = [
  { id: "poor", label: "Below 0.75", color: "#DC2626" },
  { id: "moderate", label: "0.75 – 0.89", color: "#D97706" },
  { id: "strong", label: "0.90 and above", color: "#16A34A" },
  { id: "unavailable", label: "No data", color: "#94A3B8" },
];

export function getFitnessBand(value: number | null | undefined): FitnessBand {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return FITNESS_BANDS[3];
  }
  if (value < 0.75) return FITNESS_BANDS[0];
  if (value < 0.9) return FITNESS_BANDS[1];
  return FITNESS_BANDS[2];
}

export function getFitnessColor(value: number | null | undefined): string {
  return getFitnessBand(value).color;
}

/** Two decimals, or an em dash when there is no number to show. */
export function formatFitness(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(2)
    : "—";
}

export function formatCount(value: number): string {
  return value.toLocaleString();
}

export const DEVIATION_LABELS: Record<DeviationArc["kind"], string> = {
  logMove: "Log move",
  modelMove: "Model move",
};

export const DEVIATION_DESCRIPTIONS: Record<DeviationArc["kind"], string> = {
  logMove: "Events the log recorded that the model does not allow here.",
  modelMove: "Activities the model requires that the log skipped.",
};

export interface DeviationTotals {
  logMoveArcs: number;
  modelMoveArcs: number;
  objects: number;
  events: number;
}

export function summariseDeviations(arcs: DeviationArc[]): DeviationTotals {
  return arcs.reduce<DeviationTotals>(
    (totals, arc) => ({
      logMoveArcs: totals.logMoveArcs + (arc.kind === "logMove" ? 1 : 0),
      modelMoveArcs: totals.modelMoveArcs + (arc.kind === "modelMove" ? 1 : 0),
      objects: totals.objects + arc.objects,
      events: totals.events + arc.events,
    }),
    { logMoveArcs: 0, modelMoveArcs: 0, objects: 0, events: 0 }
  );
}

export interface ObjectTypeRow {
  objectType: string;
  objects: number;
  fittingObjects: number;
  deviatingObjects: number;
  unalignableObjects: number;
  fitness: number | null;
}

/** The per-object-type rows, sorted by name so the strip never reorders. */
export function objectTypeRows(
  result: OcdfgConformanceResponse
): ObjectTypeRow[] {
  return Object.entries(result.object_type_metrics)
    .map(([objectType, metrics]) => ({
      objectType,
      objects: metrics.objects,
      fittingObjects: metrics.fitting_objects,
      deviatingObjects: metrics.deviating_objects,
      unalignableObjects: metrics.unalignable_objects,
      fitness: metrics.fitness,
    }))
    .sort((left, right) => left.objectType.localeCompare(right.objectType));
}
