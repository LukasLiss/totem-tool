import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FilterStackContext } from "./filterStackHooks";

/**
 * One rule per type; each has its own chip in the filter bar and its own flat
 * query parameter (`object_rules` holds the object conditions as JSON).
 */
export type BasicFilterType = "time_range" | "object_types" | "activity" | "object_rules";

/**
 * Rules that look beyond one column (see totem_lib/ocel/filter_rules.py).
 * Several of one type may be set; they reach the backend as the JSON
 * `filter_rules` query parameter.
 */
export type AdvancedFilterType =
  | "object_attribute"
  | "object_relation"
  | "start_end_activity"
  | "object_lifespan"
  | "event_attribute"
  | "variant"
  | "sql";

export type FilterType = BasicFilterType | AdvancedFilterType;

export type TimeRangeParams = { after?: number; before?: number };
export type ObjectTypesParams = { include: string[] };
export type ActivityParams = { include: string[] };

export type DurationUnit = "minutes" | "hours" | "days";

/**
 * A condition on whole objects of one type, judged on each object's complete
 * history. Objects of `object_type` that fail it are removed together with
 * every event they take part in. Field names match the backend's
 * `object_rules` query param.
 */
export type ObjectCondition =
  /** Lifecycle (first to last event) in seconds; `unit` is only for display. */
  | { kind: "duration"; object_type: string; min: number | null; max: number | null; unit: DurationUnit }
  | { kind: "event_count"; object_type: string; min: number | null; max: number | null }
  | { kind: "activity"; object_type: string; mode: "any" | "all" | "none"; activities: string[] }
  | { kind: "endpoints"; object_type: string; start: string[]; end: string[] }
  | { kind: "follows"; object_type: string; from: string; to: string; negate: boolean };

export type ObjectConditionKind = ObjectCondition["kind"];
export type ObjectRulesParams = { rules: ObjectCondition[] };

/** The value test of the attribute rules: a list of values or a numeric range. */
export type AttributeCondition = {
  values?: string[];
  min?: number | null;
  max?: number | null;
  /** Also keep elements without a value. */
  keep_missing?: boolean;
};

export type ObjectAttributeParams = AttributeCondition & {
  object_type: string | null;
  attribute: string;
};

export type EventAttributeParams = AttributeCondition & { attribute: string };

export type ObjectRelationParams = {
  object_type: string | null;
  qualifier: string | null;
  related_type: string | null;
  direction: "out" | "in" | "any";
  mode: "with" | "without";
};

export type StartEndActivityParams = {
  object_type: string | null;
  position: "first" | "last";
  include: string[];
};

export type ObjectLifespanParams = {
  object_type: string | null;
  min_seconds: number | null;
  max_seconds: number | null;
};

export type VariantParams = {
  column: string;
  /** Column with the process-execution id; null counts events. */
  count_column: string | null;
  mode: "top" | "bottom" | "include";
  percent?: number;
  include?: string[];
};

export type SqlParams = { objects: string | null; events: string | null };

export type AdvancedFilterParams =
  | ObjectAttributeParams
  | EventAttributeParams
  | ObjectRelationParams
  | StartEndActivityParams
  | ObjectLifespanParams
  | VariantParams
  | SqlParams;

export type FilterRule = {
  id: string;
  type: FilterType;
  enabled: boolean;
  params: TimeRangeParams | ObjectTypesParams | ActivityParams | ObjectRulesParams | AdvancedFilterParams;
};

export type FilterRuleDraft = Omit<FilterRule, "id">;

type FilterStackProviderProps = {
  children: ReactNode;
  initialFilters?: FilterRule[];
  onChange?: (filters: FilterRule[]) => void;
};

function newRuleId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function FilterStackProvider({
  children,
  initialFilters = [],
  onChange,
}: FilterStackProviderProps) {
  const [filters, setFilters] = useState<FilterRule[]>(initialFilters);
  // Mirror of `filters` so `replaceFilters` can return the new list without
  // waiting for a re-render.
  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);

  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isFirstRender.current) { isFirstRender.current = false; return; }
    onChange?.(filters);
  }, [filters, onChange]);

  const addFilter = useCallback((rule: FilterRuleDraft) => {
    setFilters(prev => [...prev, { ...rule, id: newRuleId() }]);
  }, []);

  const removeFilter = useCallback((id: string) => {
    setFilters(prev => prev.filter(f => f.id !== id));
  }, []);

  const updateFilter = useCallback((id: string, params: FilterRule["params"]) => {
    setFilters(prev => prev.map(f => (f.id === id ? { ...f, params } : f)));
  }, []);

  const replaceFilters = useCallback((types: FilterType[], rules: (FilterRuleDraft | FilterRule)[]) => {
    const kept = filtersRef.current.filter(f => !types.includes(f.type));
    // A rule that already has an id (one restored from the project or the
    // tab) keeps it, so the restored stack equals the applied rules and the
    // bar does not offer to apply them again.
    const next = [
      ...kept,
      ...rules.map(rule => ({ ...rule, id: ("id" in rule && rule.id) || newRuleId() })),
    ];
    filtersRef.current = next;
    setFilters(next);
    return next;
  }, []);

  return (
    <FilterStackContext.Provider
      value={{ filters, addFilter, removeFilter, updateFilter, replaceFilters }}
    >
      {children}
    </FilterStackContext.Provider>
  );
}
