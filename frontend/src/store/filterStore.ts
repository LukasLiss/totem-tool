import { create } from "zustand";
import type {
  FilterRule, TimeRangeParams, ObjectTypesParams, ActivityParams, ObjectRulesParams,
} from "@/contexts/FilterStackContext";
import { parseObjectConditions } from "@/lib/objectConditions";
import { encodeFilterRules, FILTER_RULES_PARAM, mergeFilterRulesParam } from "@/lib/filterRules";
import { ACTIVITY_FREQUENCY_PARAM, resolveActivityFrequency } from "@/lib/activityFrequency";

/** How much of the log survives the applied global filter. */
export type FilterStats = {
  objectPct:    number;
  eventPct:     number;
  objectBefore: number;
  objectAfter:  number;
  eventBefore:  number;
  eventAfter:   number;
};

type FilterStore = {
  /** Rules currently applied to the data endpoints (see the axios interceptor). */
  appliedRules: FilterRule[];
  isApplied:    boolean;
  /** Bumped on every change so components can refetch. */
  version:      number;
  /** Object/event counts for the applied rules; `null` until a log is known. */
  stats:        FilterStats | null;
  setApplied:   (rules: FilterRule[], stats?: FilterStats | null) => void;
  setStats:     (stats: FilterStats | null) => void;
  /** Drop the applied rules. Existing stats fall back to "everything kept". */
  clear:        () => void;
  /**
   * Forget the applied rules and stats when another project opens, before its
   * views mount, so none of them is computed with the previous project's
   * filter. No version bump: the views still mounted belong to the project
   * being left and must not recompute for it. The new project's own filter is
   * restored by the filter bar (FilterChipStack) once it has loaded.
   */
  resetForProjectSwitch: () => void;
};

function unfilteredStats(stats: FilterStats | null): FilterStats | null {
  if (!stats) return null;
  return {
    ...stats,
    objectPct: 1,
    eventPct: 1,
    objectAfter: stats.objectBefore,
    eventAfter: stats.eventBefore,
  };
}

export const useFilterStore = create<FilterStore>((set) => ({
  appliedRules: [],
  isApplied:    false,
  version:      0,
  stats:        null,
  setApplied:   (rules, stats) => set((s) => ({
    appliedRules: rules,
    isApplied: rules.length > 0,
    version: s.version + 1,
    stats: stats === undefined ? s.stats : stats,
  })),
  setStats:     (stats) => set({ stats }),
  clear:        () => set((s) => ({
    appliedRules: [],
    isApplied: false,
    version: s.version + 1,
    stats: unfilteredStats(s.stats),
  })),
  resetForProjectSwitch: () => set({ appliedRules: [], isApplied: false, stats: null }),
}));

export function useFilterVersion() {
  return useFilterStore((s) => s.version);
}

export function buildFilterParams(rules: FilterRule[]): Record<string, string> {
  const params: Record<string, string> = {};
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.type === "time_range") {
      const p = rule.params as TimeRangeParams;
      if (p.after  != null) params.after  = String(p.after);
      if (p.before != null) params.before = String(p.before);
    } else if (rule.type === "object_types") {
      const p = rule.params as ObjectTypesParams;
      if (p.include.length > 0) params.object_types = p.include.join(",");
    } else if (rule.type === "activity") {
      const p = rule.params as ActivityParams;
      if (p.include.length > 0) params.activities = p.include.join(",");
    } else if (rule.type === "object_rules") {
      const p = rule.params as ObjectRulesParams;
      if (p.rules.length > 0) params.object_rules = JSON.stringify(p.rules);
    }
  }
  // Attribute, relation, lifespan, variant and SQL rules: one JSON parameter.
  const advanced = encodeFilterRules(rules);
  if (advanced) params[FILTER_RULES_PARAM] = advanced;
  return params;
}

/**
 * Merge global and local filter params with intersection semantics:
 * - Date range: take the tighter window (max after, min before)
 * - Activities / object_types: comma-separated intersection
 * - Object conditions (`object_rules`) and advanced rules (`filter_rules`):
 *   both lists apply, so they are concatenated
 */
export function mergeFilterParamsIntersection(
  globalParams: Record<string, string>,
  localParams: Record<string, string>,
): { merged: Record<string, string>; noResults: boolean } {
  const merged: Record<string, string> = { ...globalParams };
  let noResults = false;

  if (localParams.after != null) {
    const g = globalParams.after != null ? Number(globalParams.after) : -Infinity;
    merged.after = String(Math.max(g, Number(localParams.after)));
  }
  if (localParams.before != null) {
    const g = globalParams.before != null ? Number(globalParams.before) : Infinity;
    merged.before = String(Math.min(g, Number(localParams.before)));
  }

  if (localParams.activities != null) {
    if (globalParams.activities) {
      const globalSet = new Set(globalParams.activities.split(","));
      const hit = localParams.activities.split(",").filter((a) => globalSet.has(a));
      merged.activities = hit.join(",");
      if (hit.length === 0) noResults = true;
    } else {
      merged.activities = localParams.activities;
    }
  }

  if (localParams.object_types != null) {
    if (globalParams.object_types) {
      const globalSet = new Set(globalParams.object_types.split(","));
      const hit = localParams.object_types.split(",").filter((t) => globalSet.has(t));
      merged.object_types = hit.join(",");
      if (hit.length === 0) noResults = true;
    } else {
      merged.object_types = localParams.object_types;
    }
  }

  // Object conditions are all applied together (AND), so both sets apply.
  if (localParams.object_rules != null) {
    merged.object_rules = JSON.stringify([
      ...parseObjectConditions(globalParams.object_rules),
      ...parseObjectConditions(localParams.object_rules),
    ]);
  }

  if (localParams[FILTER_RULES_PARAM] != null) {
    const rules = mergeFilterRulesParam(globalParams[FILTER_RULES_PARAM], localParams[FILTER_RULES_PARAM]);
    if (rules) merged[FILTER_RULES_PARAM] = rules;
  }

  return { merged, noResults };
}

export type EffectiveFilterConfig = {
  params?: Record<string, string>;
  _skipGlobalFilter: boolean;
  /** True when the intersection of global and local filters is empty — callers should skip fetching and render an empty state. */
  _noResults: boolean;
};

/**
 * Compute the effective axios config fragment for filter params.
 *
 * - Local inactive → let the interceptor inject global filter (or nothing).
 * - Local active, global disabled → use local params only.
 * - Both active → merge with intersection semantics
 */
export function getEffectiveFilterConfig(
  localFilterParams: Record<string, string> | undefined,
  filterEnabled: boolean,
): EffectiveFilterConfig {
  // The DFG's activity-frequency entry, folded into the activities the backend knows.
  if (localFilterParams && ACTIVITY_FREQUENCY_PARAM in localFilterParams) {
    const resolved = resolveActivityFrequency(localFilterParams);
    if (resolved.noResults) {
      return { params: resolved.params, _skipGlobalFilter: true, _noResults: true };
    }
    localFilterParams = resolved.params;
  }
  const localActive = !!localFilterParams && Object.keys(localFilterParams).length > 0;

  if (!localActive) {
    return { _skipGlobalFilter: !filterEnabled, _noResults: false };
  }

  if (!filterEnabled) {
    return { params: localFilterParams, _skipGlobalFilter: true, _noResults: false };
  }

  // Both active — merge with the current global filter state.
  const { appliedRules, isApplied } = useFilterStore.getState();
  if (!isApplied) {
    return { params: localFilterParams, _skipGlobalFilter: true, _noResults: false };
  }

  const globalParams = buildFilterParams(appliedRules);
  const { merged, noResults } = mergeFilterParamsIntersection(globalParams, localFilterParams);
  return { params: merged, _skipGlobalFilter: true, _noResults: noResults };
}

/**
 * Axios config fragment for a request that honours both the global filter
 * (when `filterEnabled`) and a widget's local filter, intersected via
 * `getEffectiveFilterConfig`. An empty intersection is sent as an impossible
 * time window (after > before), so the endpoint still answers in its usual
 * shape, just without any events — callers need no special empty path.
 */
export function filterRequestConfig(
  localFilterParams: Record<string, string> | undefined,
  filterEnabled: boolean,
): { params?: Record<string, string>; _skipGlobalFilter: boolean } {
  const { params, _skipGlobalFilter, _noResults } = getEffectiveFilterConfig(localFilterParams, filterEnabled);
  if (!params) return { _skipGlobalFilter };
  return { _skipGlobalFilter, params: _noResults ? { ...params, after: "1", before: "0" } : params };
}
