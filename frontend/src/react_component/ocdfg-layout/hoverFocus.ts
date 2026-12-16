/**
 * What stays in view when something on the OC-DFG is pointed at, on the metro
 * map and on the lanes alike; the rest fades (and so do the tokens on the
 * faded arcs). One model for every target, so they all read alike:
 *  - an activity: its lines in and out and the stations at their other ends,
 *    there only the dots of the types that connect (who comes before, who after);
 *  - one dot of an activity: the same for that object type only;
 *  - a line: the line and its two stations; between parallel branches also
 *    the line back (they overlap, and the tooltip shows both);
 *  - an object type (a start or end terminal, the legend): the type's route;
 *  - a self loop (the lanes draw them): just the loop and its activity.
 * Pure, so it can be tested without the DOM; useFocusTarget is the timing
 * both canvases share.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/** What the focus needs of a map: its arcs and its stations (the lanes' nodes). */
export interface FocusGraph {
  arcs: ReadonlyArray<{ id: string; source: string; target: string; type: string; cls?: string }>;
  stations: ReadonlyArray<{ id: string; types: string[] }>;
}

export type FocusTarget =
  | { kind: 'station'; id: string; type?: string }
  | { kind: 'arc'; id: string }
  | { kind: 'type'; type: string }
  | { kind: 'loop'; id: string; type: string };

export interface GraphFocus {
  arcs: Set<string>;
  /** The stations kept, each with the object types whose dots stay. */
  stations: Map<string, Set<string>>;
  /** The station(s) pointed at (a line: both ends), drawn emphasised. */
  primary: Set<string>;
}

export const sameTarget = (a: FocusTarget | null, b: FocusTarget | null) =>
  a === b || (a != null && b != null && JSON.stringify(a) === JSON.stringify(b));

export function graphFocus(layout: FocusGraph, target: FocusTarget): GraphFocus {
  const arcs = new Set<string>();
  const stations = new Map<string, Set<string>>();
  const primary = new Set<string>();
  const keep = (station: string, type: string) => {
    const types = stations.get(station) ?? new Set<string>();
    types.add(type);
    stations.set(station, types);
  };

  if (target.kind === 'type') {
    for (const a of layout.arcs) if (a.type === target.type) arcs.add(a.id);
    for (const s of layout.stations) if (s.types.includes(target.type)) keep(s.id, target.type);
    return { arcs, stations, primary };
  }

  if (target.kind === 'loop') {
    // No line in or out: only the station, with the loop's type.
    keep(target.id, target.type);
    primary.add(target.id);
    return { arcs, stations, primary };
  }

  if (target.kind === 'arc') {
    const a = layout.arcs.find((x) => x.id === target.id);
    if (!a) return { arcs, stations, primary };
    arcs.add(a.id);
    // Interleaving lines a→b and b→a overlap (on the lanes: one line): both stay, arrowheads included.
    if (a.cls === 'interleave') {
      const back = layout.arcs.find((x) => x.cls === 'interleave' && x.type === a.type && x.source === a.target && x.target === a.source);
      if (back) arcs.add(back.id);
    }
    for (const end of [a.source, a.target]) {
      keep(end, a.type);
      primary.add(end);
    }
    return { arcs, stations, primary };
  }

  const station = layout.stations.find((s) => s.id === target.id);
  if (!station) return { arcs, stations, primary };
  primary.add(station.id);
  for (const t of target.type ? [target.type] : station.types) keep(station.id, t);
  for (const a of layout.arcs) {
    if (target.type && a.type !== target.type) continue;
    const other = a.source === station.id ? a.target : a.target === station.id ? a.source : null;
    if (other == null) continue;
    arcs.add(a.id);
    keep(other, a.type);
  }
  return { arcs, stations, primary };
}

export interface Neighbour {
  id: string;
  weight: number;
}

/**
 * The stations directly before and after a station (heaviest first), with
 * the summed weight of the lines between; `type` restricts it to one object
 * type. Lines between parallel branches are neither before nor after: left out.
 */
export function stationNeighbours(
  layout: { arcs: ReadonlyArray<{ source: string; target: string; type: string; cls?: string; weight: number }> },
  id: string,
  type?: string,
): { before: Neighbour[]; after: Neighbour[] } {
  const before = new Map<string, number>();
  const after = new Map<string, number>();
  for (const a of layout.arcs) {
    if (a.cls === 'interleave' || (type && a.type !== type)) continue;
    if (a.target === id && a.source !== id) before.set(a.source, (before.get(a.source) ?? 0) + a.weight);
    if (a.source === id && a.target !== id) after.set(a.target, (after.get(a.target) ?? 0) + a.weight);
  }
  const sorted = (m: Map<string, number>) =>
    [...m].map(([n, weight]) => ({ id: n, weight })).sort((p, q) => q.weight - p.weight || p.id.localeCompare(q.id));
  return { before: sorted(before), after: sorted(after) };
}

/** Fading in and out with the focus, softly: the style of everything that fades with it, on both maps. */
export const FOCUS_FADE = { transition: 'opacity 160ms ease-out' } as const;

/** How long the focus stays after the pointer left (ms). */
export const LEAVE_GRACE_MS = 120;

/**
 * The target the focus follows: set at once, let go only after a moment, so
 * the pointer crossing the gap between two things doesn't flash the whole map.
 * `point(next)` with the target under the pointer (null: nothing).
 */
export function useFocusTarget(): [FocusTarget | null, (next: FocusTarget | null) => void] {
  const [target, setTarget] = useState<FocusTarget | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
    },
    [],
  );
  const point = useCallback((next: FocusTarget | null) => {
    if (leaveTimer.current) {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
    if (next) setTarget((prev) => (sameTarget(prev, next) ? prev : next));
    else leaveTimer.current = setTimeout(() => setTarget(null), LEAVE_GRACE_MS);
  }, []);
  return [target, point];
}
