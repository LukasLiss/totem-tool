/**
 * What stays in view when something on the metro map is pointed at; the rest
 * fades. One model for every target, so they all read alike:
 *  - an activity: its lines in and out and the stations at their other ends,
 *    there only the dots of the types that connect (who comes before, who after);
 *  - one dot of an activity: the same for that object type only;
 *  - a line: the line and its two stations; between parallel branches also
 *    the line back (they overlap, and the tooltip shows both);
 *  - an object type (a start or end terminal, the legend): the type's route.
 * Pure, so it can be tested without the DOM.
 */
import type { MetroDfgLayout } from './metroDfgLayout';

export type MetroFocusTarget =
  | { kind: 'station'; id: string; type?: string }
  | { kind: 'arc'; id: string }
  | { kind: 'type'; type: string };

export interface MetroFocus {
  arcs: Set<string>;
  /** The stations kept, each with the object types whose dots stay. */
  stations: Map<string, Set<string>>;
  /** The station(s) pointed at (a line: both ends), drawn emphasised. */
  primary: Set<string>;
}

export const sameTarget = (a: MetroFocusTarget | null, b: MetroFocusTarget | null) =>
  a === b || (a != null && b != null && JSON.stringify(a) === JSON.stringify(b));

export function metroFocus(layout: Pick<MetroDfgLayout, 'arcs' | 'stations'>, target: MetroFocusTarget): MetroFocus {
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

  if (target.kind === 'arc') {
    const a = layout.arcs.find((x) => x.id === target.id);
    if (!a) return { arcs, stations, primary };
    arcs.add(a.id);
    // Interleaving lines a→b and b→a overlap: both stay, arrowheads included (as MetroDfgCanvas' reverseOf).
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
  layout: Pick<MetroDfgLayout, 'arcs'>,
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
