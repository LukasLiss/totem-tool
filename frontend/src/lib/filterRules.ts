/**
 * Advanced filter rules: metadata, chip summaries and the `filter_rules`
 * query parameter they travel in.
 *
 * The basic rules (time range, object types, activities) each map to one
 * flat query parameter. The advanced ones (attribute values, O2O relations,
 * first/last activity, lifespan, variants, SQL) are sent together as one
 * JSON list, `filter_rules=[{type, params}, …]`, which the backend parses in
 * `_parse_filter_params` and applies in the filter shadow. A local filter
 * stores the same string in its flat params, so it is saved with dashboards
 * and the project exactly like the basic parameters.
 *
 * Several rules AND together, so merging a global and a local filter is a
 * plain concatenation of their lists.
 */
import {
  Boxes,
  Clock,
  Code2,
  GitFork,
  ListFilter,
  Network,
  Tags,
  type LucideIcon,
} from "lucide-react";
import type {
  AdvancedFilterParams,
  AdvancedFilterType,
  EventAttributeParams,
  FilterRule,
  FilterType,
  ObjectAttributeParams,
  ObjectLifespanParams,
  ObjectRelationParams,
  SqlParams,
  StartEndActivityParams,
  VariantParams,
} from "@/contexts/FilterStackContext";

/** The query parameter holding the advanced rules as JSON. */
export const FILTER_RULES_PARAM = "filter_rules";

export const BASIC_FILTER_TYPES = ["time_range", "object_types", "activity", "object_rules"] as const;

export const ADVANCED_FILTER_TYPES: AdvancedFilterType[] = [
  "object_attribute",
  "object_relation",
  "start_end_activity",
  "object_lifespan",
  "event_attribute",
  "variant",
  "sql",
];

export const ALL_FILTER_TYPES: FilterType[] = [...BASIC_FILTER_TYPES, ...ADVANCED_FILTER_TYPES];

export function isAdvancedType(type: FilterType): type is AdvancedFilterType {
  return (ADVANCED_FILTER_TYPES as string[]).includes(type);
}

export function isAdvancedRule(rule: FilterRule): boolean {
  return isAdvancedType(rule.type);
}

export type AdvancedTypeMeta = {
  label: string;
  /** One line in the "More filters" menu. */
  description: string;
  group: "Objects" | "Events" | "Custom";
  icon: LucideIcon;
};

export const ADVANCED_TYPE_META: Record<AdvancedFilterType, AdvancedTypeMeta> = {
  object_attribute: {
    label: "Object attributes",
    description: "Keep objects by attribute value",
    group: "Objects",
    icon: Tags,
  },
  object_relation: {
    label: "Object relations",
    description: "Keep objects with (or without) an O2O relation",
    group: "Objects",
    icon: Network,
  },
  start_end_activity: {
    label: "Start / end activity",
    description: "Keep objects whose first or last event has an activity",
    group: "Objects",
    icon: GitFork,
  },
  object_lifespan: {
    label: "Object lifespan",
    description: "Keep objects by the time between first and last event",
    group: "Objects",
    icon: Clock,
  },
  event_attribute: {
    label: "Event attributes",
    description: "Keep events by attribute value",
    group: "Events",
    icon: ListFilter,
  },
  variant: {
    label: "Variants",
    description: "Keep the most or least frequent stored variants",
    group: "Events",
    icon: Boxes,
  },
  sql: {
    label: "SQL",
    description: "Keep objects and events matching a WHERE clause",
    group: "Custom",
    icon: Code2,
  },
};

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const DURATION_UNITS: [string, number][] = [
  ["d", 86400],
  ["h", 3600],
  ["min", 60],
  ["s", 1],
];

/** A short human duration: "3 d", "4.5 h", "12 min", "40 s". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  const abs = Math.abs(seconds);
  for (const [unit, size] of DURATION_UNITS) {
    if (abs >= size || unit === "s") {
      const value = seconds / size;
      const rounded = Math.abs(value) >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
      return `${rounded} ${unit}`;
    }
  }
  return `${seconds} s`;
}

function fmtNumber(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString() : String(Math.round(n * 1000) / 1000);
}

function listSummary(values: string[], noun: string): string {
  if (values.length === 0) return `no ${noun}`;
  if (values.length === 1) return values[0];
  return `${values.length} ${noun}`;
}

function conditionSummary(p: EventAttributeParams | ObjectAttributeParams): string {
  let text: string;
  if (p.values) {
    text = listSummary(p.values, "values");
    text = p.values.length === 1 ? `= ${text}` : `∈ ${text}`;
  } else if (p.min != null && p.max != null) {
    text = `${fmtNumber(p.min)}–${fmtNumber(p.max)}`;
  } else if (p.min != null) {
    text = `≥ ${fmtNumber(p.min)}`;
  } else {
    text = `≤ ${fmtNumber(p.max ?? 0)}`;
  }
  return `${p.attribute} ${text}`;
}

function scope(objectType: string | null): string {
  return objectType ? `${objectType}: ` : "";
}

/** The text of an advanced rule's chip. */
export function advancedRuleSummary(rule: FilterRule): string {
  switch (rule.type) {
    case "object_attribute": {
      const p = rule.params as ObjectAttributeParams;
      return scope(p.object_type) + conditionSummary(p);
    }
    case "event_attribute":
      return conditionSummary(rule.params as EventAttributeParams);
    case "object_relation": {
      const p = rule.params as ObjectRelationParams;
      const what = [p.qualifier ? `"${p.qualifier}"` : null, p.related_type ? `→ ${p.related_type}` : null]
        .filter(Boolean)
        .join(" ");
      return `${scope(p.object_type)}${p.mode === "with" ? "with" : "without"} ${what || "O2O relation"}`;
    }
    case "start_end_activity": {
      const p = rule.params as StartEndActivityParams;
      const verb = p.position === "first" ? "starts with" : "ends with";
      return `${scope(p.object_type)}${verb} ${listSummary(p.include, "activities")}`;
    }
    case "object_lifespan": {
      const p = rule.params as ObjectLifespanParams;
      let span: string;
      if (p.min_seconds != null && p.max_seconds != null) {
        span = `${formatDuration(p.min_seconds)}–${formatDuration(p.max_seconds)}`;
      } else if (p.min_seconds != null) {
        span = `≥ ${formatDuration(p.min_seconds)}`;
      } else {
        span = `≤ ${formatDuration(p.max_seconds ?? 0)}`;
      }
      return `${scope(p.object_type)}lifespan ${span}`;
    }
    case "variant": {
      const p = rule.params as VariantParams;
      if (p.mode === "include") return `${listSummary(p.include ?? [], "variants")}`;
      return `${p.mode === "top" ? "Top" : "Bottom"} ${fmtNumber(p.percent ?? 0)}% variants`;
    }
    case "sql": {
      const p = rule.params as SqlParams;
      const parts = [p.objects ? "objects" : null, p.events ? "events" : null].filter(Boolean);
      return `SQL (${parts.join(" + ")})`;
    }
    default:
      return rule.type;
  }
}

// ---------------------------------------------------------------------------
// The `filter_rules` query parameter
// ---------------------------------------------------------------------------

type WireRule = { type: AdvancedFilterType; params: AdvancedFilterParams };

/** `filter_rules` for the enabled advanced rules, or undefined when there are none. */
export function encodeFilterRules(rules: FilterRule[]): string | undefined {
  const wire: WireRule[] = rules
    .filter((r) => r.enabled && isAdvancedType(r.type))
    .map((r) => ({ type: r.type as AdvancedFilterType, params: r.params as AdvancedFilterParams }));
  return wire.length > 0 ? JSON.stringify(wire) : undefined;
}

/** The advanced rules of a `filter_rules` value (ids derived from the position). */
export function decodeFilterRules(raw: string | undefined | null): FilterRule[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: FilterRule[] = [];
  data.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const { type, params } = item as { type?: unknown; params?: unknown };
    if (typeof type !== "string" || !isAdvancedType(type as FilterType)) return;
    if (!params || typeof params !== "object") return;
    out.push({
      id: `adv-${i}`,
      type: type as AdvancedFilterType,
      enabled: true,
      params: params as AdvancedFilterParams,
    });
  });
  return out;
}

/** Both filters' rules apply (AND), so the merged list is simply both lists. */
export function mergeFilterRulesParam(
  globalRaw: string | undefined,
  localRaw: string | undefined,
): string | undefined {
  const parse = (raw: string | undefined): unknown[] => {
    if (!raw) return [];
    try {
      const data = JSON.parse(raw);
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  };
  const merged = [...parse(globalRaw), ...parse(localRaw)];
  return merged.length > 0 ? JSON.stringify(merged) : undefined;
}

export function newRuleId(): string {
  return Math.random().toString(36).slice(2, 10);
}

// ---------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------

/**
 * Budget of one advanced rule (its params as JSON). A project stores its
 * whole filter in 1 MiB (`MAX_FILTER_BYTES`), so a rule may take a quarter of
 * it: that is ~10,000 process-area variant ids, more than a dialog lists.
 */
export const MAX_RULE_BYTES = 256 * 1024;

/** What makes a rule large, for messages: "variants", "values", … and how many. */
function selectionOf(type: FilterType, params: unknown): { noun: string; count: number } | null {
  const p = (params ?? {}) as Record<string, unknown>;
  if (type === "variant" && Array.isArray(p.include)) return { noun: "variants", count: p.include.length };
  if ((type === "object_attribute" || type === "event_attribute") && Array.isArray(p.values)) {
    return { noun: "values", count: p.values.length };
  }
  if (type === "start_end_activity" && Array.isArray(p.include)) {
    return { noun: "activities", count: p.include.length };
  }
  return null;
}

/** "Too many variants selected (1,234)." — or a generic sentence. */
export function tooManySelectedMessage(type: FilterType, params: unknown): string {
  const selection = selectionOf(type, params);
  if (!selection) return "The filter is too large.";
  return `Too many ${selection.noun} selected (${selection.count.toLocaleString()}).`;
}

/** Advice that goes with `tooManySelectedMessage`. */
export function tooManySelectedAdvice(type: FilterType): string {
  if (type === "variant") return "Select fewer, or keep the most or least frequent variants instead.";
  if (type === "object_attribute" || type === "event_attribute") {
    return "Select fewer, or use a numeric range or a SQL filter instead.";
  }
  return "Select fewer.";
}

/** A message when one rule's params exceed `MAX_RULE_BYTES`, else null. */
export function ruleSizeProblem(type: FilterType, params: unknown): string | null {
  if (params == null || JSON.stringify(params).length <= MAX_RULE_BYTES) return null;
  return `${tooManySelectedMessage(type, params)} ${tooManySelectedAdvice(type)}`;
}

/** Why a set of rules is too large to save: names the largest rule's selection. */
export function largestRuleMessage(rules: FilterRule[]): string {
  let largest: FilterRule | null = null;
  let size = -1;
  for (const rule of rules) {
    const s = JSON.stringify(rule.params).length;
    if (s > size) {
      size = s;
      largest = rule;
    }
  }
  if (!largest) return "The filter is too large.";
  return `${tooManySelectedMessage(largest.type, largest.params)} ${tooManySelectedAdvice(largest.type)}`;
}
