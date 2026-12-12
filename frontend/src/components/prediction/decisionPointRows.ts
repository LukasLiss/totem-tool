export type DecisionPointRow = {
  object_id: string;
  arrived: string; // ISO timestamp: the object reaches the place
  decided: string; // ISO timestamp: the next transition fires
  branch: string;  // label of that transition
};

// To decide with your advisor
export const MIN_FRACTION = 0.6;     // at least 60% of the rows before the cut-off…
export const MAX_FRACTION = 0.9;     // …and at most 90%
export const DEFAULT_FRACTION = 0.8; // suggested: 80% before, 20% after

const DAY_MS = 24 * 60 * 60 * 1000;

export type CutoffSplit = {
  train: number;          // rows decided before the cut-off
  test: number;           // rows that arrived on or after it
  runningRows: number;    // rows that straddle it, left out
  runningObjects: number; // distinct objects those rows belong to
};

export type PendingRow = { object_id: string; arrived: string };

export function splitAtCutoff(
  rows: DecisionPointRow[],
  pending: PendingRow[],
  cutoff: string
): CutoffSplit {
  const cut = new Date(cutoff).getTime();
  const running = new Set<string>();
  let train = 0, test = 0, runningRows = 0;

  for (const row of rows) {
    if (new Date(row.decided).getTime() < cut) train++;
    else if (new Date(row.arrived).getTime() >= cut) test++;
    else { runningRows++; running.add(row.object_id); }
  }
  // Waiting without a decision: running at the cut-off if they arrived before it
  for (const row of pending) {
    if (new Date(row.arrived).getTime() < cut) running.add(row.object_id);
  }
  return { train, test, runningRows, runningObjects: running.size };
}

/** Arrival times as numbers (milliseconds), oldest first. */
export function sortedArrivals(rows: DecisionPointRow[]): number[] {
  return rows.map((row) => new Date(row.arrived).getTime()).sort((a, b) => a - b);
}

/** A time as "YYYY-MM-DD" (UTC), the format a date input uses. */
export const toDay = (t: number) => new Date(t).toISOString().slice(0, 10);

const addDays = (day: string, days: number) => toDay(new Date(day).getTime() + days * DAY_MS);

/** Keeps a day between min and max. */
export function clampDay(day: string, min: string, max: string): string {
  if (day < min) return min;
  if (day > max) return max;
  return day;
}

/** The first and last allowed cut-off day, and the suggested one. */
export function allowedCutoffs(arrivals: number[]): { min: string; max: string; suggested: string } {
  // The arrival time at a share of the rows, e.g. 0.6 → the 60% point
  const at = (fraction: number) =>
    arrivals[Math.min(arrivals.length - 1, Math.floor(fraction * arrivals.length))];

  const min = addDays(toDay(at(MIN_FRACTION)), 1); // the day after the 60% point: at least 60% before
  const max = toDay(at(MAX_FRACTION));             // the day of the 90% point: at most 90% before
  if (max < min) return { min, max: min, suggested: min }; // very few days of data
  return { min, max, suggested: clampDay(toDay(at(DEFAULT_FRACTION)), min, max) };
}