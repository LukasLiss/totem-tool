import type { ProcessAreaSnapshot } from "@/store/processAreaStore";

import {
  type AdvancedSettings,
  type ExecutionSettings,
  EXTRACTION_OPTIONS,
  DEFAULT_PROCESS_AREA_COLUMNS,
  type ProcessAreaColumns,
  type ProcessAreaRequest,
  type StoredVariantsSummary,
  type VariantsMode,
  ISO_OPTIONS,
  LEADING_EXTRACTIONS,
  RESOURCE_AWARE_EXTRACTION,
  type StoreSettings,
} from "./types";

export function isLeadingExtraction(extraction: ExecutionSettings["extraction"]): boolean {
  return LEADING_EXTRACTIONS.includes(extraction);
}

export function isResourceAware(extraction: ExecutionSettings["extraction"]): boolean {
  return extraction === RESOURCE_AWARE_EXTRACTION;
}

/** Column-name rules mirrored from totem_lib.ocel.event_columns. */
const COLUMN_NAME_RE = /^[A-Za-z0-9_ .:+#/()[\]-]{1,64}$/;
const FIXED_EVENT_COLUMNS = ["event_id", "activity", "timestamp_unix"];

export function columnNameError(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a column name.";
  if (!COLUMN_NAME_RE.test(trimmed)) {
    return "Use 1–64 letters, digits, spaces or _ . : - + # / ( ) [ ].";
  }
  if (FIXED_EVENT_COLUMNS.includes(trimmed.toLowerCase())) {
    return `"${trimmed}" is a fixed column of the events table.`;
  }
  return null;
}

/**
 * Why the current settings cannot be submitted, or `null` when they can.
 * The backend validates again; this only gives immediate feedback.
 */
export function settingsBlocker(
  execution: ExecutionSettings,
  store: StoreSettings,
): string | null {
  if (isLeadingExtraction(execution.extraction) && !execution.leadingType) {
    return "Select a leading object type.";
  }
  if (isResourceAware(execution.extraction) && execution.businessObjectTypes.length === 0) {
    return "Select at least one business object type (or a process area).";
  }
  if (store.enabled) {
    const executionError = columnNameError(store.executionColumn);
    if (executionError) return `Execution column: ${executionError}`;
    if (store.computeVariants && store.storeVariantColumn) {
      const variantError = columnNameError(store.variantColumn);
      if (variantError) return `Variant column: ${variantError}`;
      if (store.variantColumn.trim() === store.executionColumn.trim()) {
        return "The execution column and the variant column must differ.";
      }
    }
  }
  return null;
}

/** Apply a process area: its object types and activities become the business ones. */
export function applyProcessArea(
  execution: ExecutionSettings,
  area: Pick<ProcessAreaSnapshot, "objectTypes" | "activities">,
): ExecutionSettings {
  return {
    ...execution,
    extraction: RESOURCE_AWARE_EXTRACTION,
    businessObjectTypes: [...area.objectTypes].sort((a, b) => a.localeCompare(b)),
    businessActivities: [...area.activities].sort((a, b) => a.localeCompare(b)),
  };
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((value) => set.has(value));
}

/** The process area whose object types and activities match the selection, if any. */
export function matchingProcessAreaId(
  execution: ExecutionSettings,
  areas: ProcessAreaSnapshot[],
): string | null {
  if (!isResourceAware(execution.extraction)) return null;
  const match = areas.find(
    (area) =>
      sameSet(area.objectTypes, execution.businessObjectTypes) &&
      sameSet(area.activities, execution.businessActivities),
  );
  return match?.id ?? null;
}

/** Human-readable label of a process area for pickers: "order, item +2 more · level 0". */
export function processAreaOptionLabel(area: ProcessAreaSnapshot, maxTypes = 3): string {
  const shown = area.objectTypes.slice(0, maxTypes).join(", ");
  const rest = area.objectTypes.length - maxTypes;
  const types = rest > 0 ? `${shown} +${rest} more` : shown;
  return `${types} · level ${area.level}`;
}

/** One-line summary of the active settings for the collapsed header. */
export function summarizeSettings(
  execution: ExecutionSettings,
  iso: AdvancedSettings["iso"],
  store: StoreSettings,
): string {
  const extraction = EXTRACTION_OPTIONS.find((o) => o.value === execution.extraction)?.label ?? execution.extraction;
  const parts = [extraction];
  if (isLeadingExtraction(execution.extraction)) {
    parts.push(execution.leadingType ? `leading: ${execution.leadingType}` : "no leading type");
  } else if (isResourceAware(execution.extraction)) {
    const n = execution.businessObjectTypes.length;
    parts.push(n === 0 ? "no business objects" : `${n} business object type${n === 1 ? "" : "s"}`);
    const a = execution.businessActivities.length;
    parts.push(a === 0 ? "all activities" : `${a} business activit${a === 1 ? "y" : "ies"}`);
  }
  if (!store.enabled || store.computeVariants) {
    parts.push(ISO_OPTIONS.find((o) => o.value === iso)?.label ?? iso);
  }
  if (store.enabled) {
    parts.push(
      store.computeVariants
        ? `store executions${store.storeVariantColumn ? " + variants" : ""}`
        : "store executions only",
    );
  }
  return parts.join(" · ");
}

/** Why the process-area columns cannot be used, or `null` when they can. */
export function processAreaColumnsBlocker(columns: ProcessAreaColumns): string | null {
  const executionError = columnNameError(columns.executionColumn);
  if (executionError) return `Execution column: ${executionError}`;
  const variantError = columnNameError(columns.variantColumn);
  if (variantError) return `Variant column: ${variantError}`;
  if (columns.executionColumn.trim() === columns.variantColumn.trim()) {
    return "The execution column and the variant column must differ.";
  }
  return null;
}

/** The requested columns that already exist in the events table. */
export function existingColumns(columns: ProcessAreaColumns, existing: string[]): string[] {
  const present = new Set(existing);
  return [columns.executionColumn.trim(), columns.variantColumn.trim()].filter((c) => present.has(c));
}

/** The dashboard-persisted shape of the current settings. */
export function toAdvancedSettings(
  execution: ExecutionSettings,
  iso: AdvancedSettings["iso"],
  timeoutS: number,
  mode: VariantsMode = "process_areas",
  areaColumns: ProcessAreaColumns = DEFAULT_PROCESS_AREA_COLUMNS,
  processAreaAssetId: number | null = null,
): AdvancedSettings {
  return {
    mode,
    process_area_asset: processAreaAssetId,
    area_execution_column: areaColumns.executionColumn,
    area_variant_column: areaColumns.variantColumn,
    extraction: execution.extraction,
    iso,
    timeout_s: timeoutS,
    leading_type: execution.leadingType,
    business_object_types: execution.businessObjectTypes,
    business_activities: execution.businessActivities,
  };
}

/**
 * Whether variants stored in the event log were computed with the settings
 * the explorer shows now, so they can be displayed instead of recomputed.
 *
 * Process-area mode: same grouping and, when the areas are known
 * (``areas`` not null), the same object types and activities per area (as
 * sets). Results stored before the activities were recorded never match, so
 * the explorer offers them instead of showing them as current. Custom mode: same
 * extraction parameters and grouping. The filter is checked by the backend
 * (``filter_matches``) and the column contents by ``valid``.
 */
export function storedMatchesSettings(
  stored: Pick<StoredVariantsSummary, "kind" | "metadata">,
  mode: VariantsMode,
  execution: ExecutionSettings,
  iso: AdvancedSettings["iso"],
  areas: ProcessAreaRequest[] | null = null,
): boolean {
  const meta = stored.metadata ?? {};
  if (meta.iso !== iso) return false;
  if (mode === "process_areas") {
    if (stored.kind !== "process_areas") return false;
    if (areas === null) return true;
    const storedAreas = meta.areas ?? [];
    if (storedAreas.some((a) => !Array.isArray(a.activities))) return false;
    const setKey = (values: string[]) => JSON.stringify([...new Set(values)].sort());
    const key = (a: { object_types: string[]; activities?: string[] }) =>
      JSON.stringify([setKey(a.object_types), setKey(a.activities ?? [])]);
    return sameSet(storedAreas.map(key), areas.map(key));
  }
  if (stored.kind !== "custom" || meta.extraction !== execution.extraction) return false;
  if (isLeadingExtraction(execution.extraction)) {
    return (meta.leading_type ?? "") === execution.leadingType;
  }
  if (isResourceAware(execution.extraction)) {
    return (
      sameSet(meta.business_object_types ?? [], execution.businessObjectTypes) &&
      sameSet(meta.business_activities ?? [], execution.businessActivities)
    );
  }
  return true;
}
