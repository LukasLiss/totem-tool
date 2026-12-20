/**
 * The activity-frequency entry of a local filter: set by the event-type
 * slider of the OC-DFGs, it keeps the most frequent activities.
 *
 * It travels in the local filter's flat params under its own key, apart from
 * the user's own `activities` list, which it never touches:
 *
 *   activity_frequency = {"share":80,"keep":["Create order","Pay",…]}
 *
 * `share` is the slider's position; `keep` the activities it resolves to
 * for the data the DFG last counted (the global filter and the rest of the
 * local filter; see useActivityFrequency, which keeps it up to date). The
 * backend only knows one `activities` include list, so before a request the
 * entry is folded into it (`resolveActivityFrequency`, called by
 * getEffectiveFilterConfig): the user's own list as far as kept, or the kept
 * list alone. The filter logic itself stays the backend's.
 */

export const ACTIVITY_FREQUENCY_PARAM = 'activity_frequency';

export type ActivityFrequency = {
  /** Percentage of the activities to keep, the most frequent first (0–100). */
  share: number;
  /** The activities kept at that share. */
  keep: string[];
};

export function parseActivityFrequency(raw: string | undefined | null): ActivityFrequency | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ActivityFrequency>;
    if (typeof value?.share !== 'number' || !Number.isFinite(value.share) || !Array.isArray(value.keep)) return null;
    return {
      share: Math.min(100, Math.max(0, value.share)),
      keep: value.keep.filter((a): a is string => typeof a === 'string'),
    };
  } catch {
    return null;
  }
}

export function encodeActivityFrequency(entry: ActivityFrequency): string {
  return JSON.stringify({ share: entry.share, keep: [...entry.keep].sort() });
}

/** The params without the entry: what the slider's percentages are taken of. */
export function withoutActivityFrequency(params: Record<string, string>): Record<string, string> {
  if (!(ACTIVITY_FREQUENCY_PARAM in params)) return params;
  const rest = { ...params };
  delete rest[ACTIVITY_FREQUENCY_PARAM];
  return rest;
}

/**
 * The params the backend understands: the entry folded into `activities`.
 * `noResults` when nothing is left (the user's list and the kept one share
 * no activity).
 */
export function resolveActivityFrequency(params: Record<string, string>): {
  params: Record<string, string>;
  noResults: boolean;
} {
  if (!(ACTIVITY_FREQUENCY_PARAM in params)) return { params, noResults: false };
  const entry = parseActivityFrequency(params[ACTIVITY_FREQUENCY_PARAM]);
  const rest = withoutActivityFrequency(params);
  if (!entry) return { params: rest, noResults: false };
  const own = rest.activities ? rest.activities.split(',').filter(Boolean) : null;
  const kept = new Set(entry.keep);
  const activities = own ? own.filter((a) => kept.has(a)) : [...entry.keep];
  if (activities.length === 0) return { params: rest, noResults: true };
  return { params: { ...rest, activities: activities.join(',') }, noResults: false };
}

/**
 * The activities kept at `share` percent, the most frequent first: at least
 * share × n of the n activities (rounded up, and at least one), and with the
 * last one kept every activity as frequent as it: ties stay together, so an
 * activity is never dropped while one with the same count is kept.
 */
export function keptActivities(counts: Record<string, number>, share: number): string[] {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (entries.length === 0) return [];
  const n = entries.length;
  const k = Math.min(n, Math.max(1, Math.ceil((Math.min(100, Math.max(0, share)) / 100) * n - 1e-9)));
  const threshold = entries[k - 1][1];
  return entries.filter(([, count]) => count >= threshold).map(([activity]) => activity);
}

export function sameActivitySet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

/** How many activities the entry keeps, for its row in the local filter: "9 kept". */
export function activityFrequencySummary(entry: ActivityFrequency): string {
  return `${entry.keep.length} kept`;
}

/** The entry explained (the row's tooltip in the local filter), with the activities it keeps. */
export function activityFrequencyDescription(entry: ActivityFrequency, listed = 12): string {
  const names = [...entry.keep].sort((a, b) => a.localeCompare(b));
  const shown = names.slice(0, listed).join(', ') + (names.length > listed ? `, +${names.length - listed} more` : '');
  return (
    `Keeps the ${Math.round(entry.share)}% most frequent activities (ties kept together); ` +
    `the others are filtered out. Set with the Event types slider of the directly-follows graph.\n` +
    `Kept: ${shown}`
  );
}
