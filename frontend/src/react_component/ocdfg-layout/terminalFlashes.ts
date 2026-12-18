/**
 * The start and end flashes of the token animation, shared by the metro map
 * (metro/metroPulses) and the lanes (lanesFlashes): an object is created by
 * its first event and leaves with its last, so no token runs on the lines
 * from a start place or into an end place. They lie dimmed; when an object of
 * the type starts at activity A, its start place and the line into A flash,
 * likewise the line out of A and the end place when one ends there.
 *
 * A flash lasts the same screen time whatever the speed (FLASH_SECONDS, or
 * as set in the speed popover): at the moment it is `window` = that × speed
 * seconds of the log (the AnimationPanel passes it). It fades out over that
 * time from the latest event, so a place that is busy stays lit and a quiet
 * one flickers. A place is as lit as the most lit of its lines, and the
 * flashes fade with the tokens (`fade`: the highlighted type, the lines kept
 * in view while hovering).
 *
 * Pure: which lines flash and how much; each map draws them its own way.
 */
import type { Tokens } from './tokenAnimation';

/** Sorted event times. */
export type Times = Float64Array;

/** Times (any order) as a sorted typed array. */
export const sortedTimes = (list: number[]): Times => Float64Array.from(list).sort();

/** Number of times ≤ t. */
export function countUpTo(times: Times, t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** How lit a flash is at `time`: 1 at an event, fading to 0 `window` later; the latest event counts. */
export function pulseAt(times: Times, time: number, window: number): number {
  const n = countUpTo(times, time);
  if (n === 0 || !(window > 0)) return 0;
  const age = time - times[n - 1];
  return age < window ? 1 - age / window : 0;
}

/** How many intervals [from, to) hold `time` (from and to each sorted). */
export function openAt(from: Times, to: Times, time: number): number {
  return countUpTo(from, time) - countUpTo(to, time);
}

/** A line from a start place into an activity, or out of an activity into an end place. */
export interface FlashLine {
  /** The arc's id (also what the hover focus keeps). */
  id: string;
  type: string;
  kind: 'start' | 'end';
  /** The activity it starts into or ends from. */
  activity: string;
  /** The start or end place's id. */
  terminal: string;
}

/** The start and end lines of a map: its arcs from a start place or into an end place. */
export function flashLines(
  nodes: ReadonlyArray<{ id: string; kind: string }>,
  arcs: ReadonlyArray<{ id: string; source: string; target: string; type: string }>,
): FlashLine[] {
  const kindOf = new Map(nodes.map((n) => [n.id, n.kind]));
  const lines: FlashLine[] = [];
  for (const a of arcs) {
    if (kindOf.get(a.source) === 'start') lines.push({ id: a.id, type: a.type, kind: 'start', activity: a.target, terminal: a.source });
    else if (kindOf.get(a.target) === 'end') lines.push({ id: a.id, type: a.type, kind: 'end', activity: a.source, terminal: a.target });
  }
  return lines;
}

/** A line with the moments objects started (ended) along it. */
export interface FlashTimes {
  line: FlashLine;
  times: Times;
}

/** When objects (of those shown) started and ended along each line; lines without any are left out. */
export function flashTimes(lines: FlashLine[], tokens: Tokens, showObject?: (object: number) => boolean): FlashTimes[] {
  const lineOf = new Map(lines.map((l) => [`${l.kind}|${l.type}|${l.activity}`, l]));
  const times = new Map<FlashLine, number[]>();
  for (const kind of ['start', 'end'] as const) {
    const events = kind === 'start' ? tokens.starts : tokens.ends;
    for (let i = 0; i < events.count; i++) {
      const object = events.object[i];
      if (showObject && !showObject(object)) continue;
      const type = tokens.objectTypes[tokens.objectType[object]];
      // A start or end the map doesn't draw (the type hidden): nothing to flash.
      const line = lineOf.get(`${kind}|${type}|${tokens.activities[events.activity[i]]}`);
      if (!line) continue;
      const list = times.get(line);
      if (list) list.push(events.time[i]);
      else times.set(line, [events.time[i]]);
    }
  }
  return [...times].map(([line, list]) => ({ line, times: sortedTimes(list) }));
}

/** The lines lit at `time` (with how much) and every place as lit as its most lit line. */
export function litFlashes(
  data: FlashTimes[],
  time: number,
  window: number,
  fade: (type: string, arc: string) => number,
): { lines: Array<{ line: FlashLine; lit: number }>; places: Map<string, number> } {
  const lines: Array<{ line: FlashLine; lit: number }> = [];
  const places = new Map<string, number>();
  for (const { line, times } of data) {
    const lit = pulseAt(times, time, window) * fade(line.type, line.id);
    if (lit <= 0) continue;
    lines.push({ line, lit });
    places.set(line.terminal, Math.max(lit, places.get(line.terminal) ?? 0));
  }
  return { lines, places };
}
