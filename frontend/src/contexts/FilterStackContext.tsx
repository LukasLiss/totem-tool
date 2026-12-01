import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FilterStackContext } from "./filterStackHooks";

export type FilterType = "time_range" | "object_types" | "activity" | "object_rules";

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

export type FilterRule = {
  id: string;
  type: FilterType;
  enabled: boolean;
  params: TimeRangeParams | ObjectTypesParams | ActivityParams | ObjectRulesParams;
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

  const replaceFilters = useCallback((types: FilterType[], rules: FilterRuleDraft[]) => {
    const kept = filtersRef.current.filter(f => !types.includes(f.type));
    const next = [...kept, ...rules.map(rule => ({ ...rule, id: newRuleId() }))];
    filtersRef.current = next;
    setFilters(next);
    return next;
  }, []);

  return (
    <FilterStackContext.Provider
      value={{ filters, addFilter, removeFilter, replaceFilters }}
    >
      {children}
    </FilterStackContext.Provider>
  );
}
