import type {
  DurationUnit,
  ObjectCondition,
  ObjectConditionKind,
} from "@/contexts/FilterStackContext";

export const DURATION_UNIT_SECONDS: Record<DurationUnit, number> = {
  minutes: 60,
  hours: 3600,
  days: 86400,
};

export const CONDITION_KINDS: { kind: ObjectConditionKind; label: string; hint: string }[] = [
  { kind: "duration",    label: "Lifecycle duration", hint: "Time from an object's first to its last event" },
  { kind: "event_count", label: "Number of events",   hint: "How many events an object takes part in" },
  { kind: "activity",    label: "Contains activities", hint: "Activities an object does or doesn't go through" },
  { kind: "endpoints",   label: "Starts / ends with",  hint: "An object's first and last activity" },
  { kind: "follows",     label: "Directly follows",    hint: "One activity immediately followed by another" },
];

export function newCondition(kind: ObjectConditionKind, objectType: string): ObjectCondition {
  switch (kind) {
    case "duration":    return { kind, object_type: objectType, min: null, max: null, unit: "days" };
    case "event_count": return { kind, object_type: objectType, min: null, max: null };
    case "activity":    return { kind, object_type: objectType, mode: "any", activities: [] };
    case "endpoints":   return { kind, object_type: objectType, start: [], end: [] };
    case "follows":     return { kind, object_type: objectType, from: "", to: "", negate: false };
  }
}

/** Why a condition cannot be applied yet, or null when it is complete. */
export function conditionProblem(c: ObjectCondition): string | null {
  if (!c.object_type) return "Choose an object type";
  switch (c.kind) {
    case "duration":
    case "event_count":
      if (c.min == null && c.max == null) return "Set a minimum, a maximum or both";
      if (c.min != null && c.max != null && c.min > c.max) return "The minimum is above the maximum";
      return null;
    case "activity":
      return c.activities.length === 0 ? "Choose at least one activity" : null;
    case "endpoints":
      return c.start.length === 0 && c.end.length === 0 ? "Choose a start or an end activity" : null;
    case "follows":
      return !c.from || !c.to ? "Choose both activities" : null;
  }
}

function fmtDurationValue(seconds: number, unit: DurationUnit): string {
  const value = seconds / DURATION_UNIT_SECONDS[unit];
  return `${Number.isInteger(value) ? value : value.toFixed(1)}`;
}

function fmtRange(min: number | null, max: number | null, fmt: (n: number) => string, suffix: string): string {
  if (min != null && max != null) return `${fmt(min)}–${fmt(max)} ${suffix}`;
  if (min != null) return `≥ ${fmt(min)} ${suffix}`;
  return `≤ ${fmt(max as number)} ${suffix}`;
}

function fmtList(names: string[]): string {
  return names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

/** One-line, human-readable summary, e.g. "order: lasts 2–10 days". */
export function describeCondition(c: ObjectCondition): string {
  const subject = c.object_type || "objects";
  switch (c.kind) {
    case "duration":
      if (c.min == null && c.max == null) return `${subject}: any duration`;
      return `${subject}: lasts ${fmtRange(c.min, c.max, (n) => fmtDurationValue(n, c.unit), c.unit)}`;
    case "event_count":
      if (c.min == null && c.max == null) return `${subject}: any number of events`;
      return `${subject}: ${fmtRange(c.min, c.max, String, "events")}`;
    case "activity": {
      const verb = { any: "has any of", all: "has all of", none: "has none of" }[c.mode];
      return `${subject} ${verb} ${fmtList(c.activities) || "…"}`;
    }
    case "endpoints": {
      const parts = [];
      if (c.start.length) parts.push(`starts with ${fmtList(c.start)}`);
      if (c.end.length) parts.push(`ends with ${fmtList(c.end)}`);
      return `${subject} ${parts.join(" and ") || "…"}`;
    }
    case "follows":
      return `${subject}: ${c.negate ? "never " : ""}${c.from || "…"} → ${c.to || "…"}`;
  }
}
