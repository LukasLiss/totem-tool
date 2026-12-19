/**
 * The annotations the backend sends next to a discovered TOTeM model
 * (`annotations` of `discover_totem`): the distributions behind its symbols.
 * One entry per direction of each related type pair. Durations are in seconds.
 */

export type TotemActivityCardinality = {
  activity: string;
  /** Events of the activity with an object of type `from`… */
  total: number;
  /** …of which this many have zero, one or several objects of type `to`. */
  zero: number;
  one: number;
  many: number;
  mean: number;
  max: number;
};

export type TotemCountBin = { min: number; max: number; count: number };

export type TotemLifespanSide = {
  mean_start: number;
  mean_end: number;
  /** Per column of the heatmap, how many of the pairs' objects are alive. */
  alive: number[];
};

export type TotemRelationAnnotation = {
  from: string;
  to: string;
  event_cardinality: { total: number; activities: TotemActivityCardinality[] } | null;
  log_cardinality: {
    total: number;
    mean: number;
    median: number;
    max: number;
    bins: TotemCountBin[];
  } | null;
  temporal: {
    pairs: number;
    /** Time the columns span, from the first event of either object. */
    horizon: number;
    max_duration: number;
    source: TotemLifespanSide;
    target: TotemLifespanSide;
  } | null;
};

export type TotemObjectTypeAnnotation = {
  objects: number;
  mean_lifespan: number;
  median_lifespan: number;
  max_lifespan: number;
};

export type TotemAnnotations = {
  version: number;
  object_types: Record<string, TotemObjectTypeAnnotation>;
  relations: TotemRelationAnnotation[];
};

/** Whether `count` objects satisfy a cardinality symbol of the model. */
export function satisfiesCardinality(symbol: string | null, count: number): boolean {
  switch (symbol) {
    case '0':
      return count === 0;
    case '1':
      return count === 1;
    case '0...1':
      return count <= 1;
    case '1..*':
      return count >= 1;
    case '0...*':
      return true;
    default:
      return false;
  }
}

/** "62%", and "<1%" / ">99%" where rounding would claim none or all. */
export function formatShare(part: number, total: number): string {
  if (total <= 0) return '0%';
  const percent = (part / total) * 100;
  if (percent > 0 && percent < 1) return '<1%';
  if (percent > 99 && percent < 100) return '>99%';
  return `${Math.round(percent)}%`;
}

export function formatBin(bin: TotemCountBin): string {
  return bin.min === bin.max
    ? bin.min.toLocaleString()
    : `${bin.min.toLocaleString()}–${bin.max.toLocaleString()}`;
}

/** Average with one decimal, without a trailing ".0". */
export function formatMean(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: value < 10 ? 1 : 0 });
}
