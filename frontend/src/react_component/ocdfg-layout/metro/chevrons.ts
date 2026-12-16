/**
 * The chevrons along the detours' lines in a metro map, showing which way
 * they run. They sit at the heights of station rows: lines run across only in
 * the gaps between rows, so nothing crosses a lane there, and every lane
 * passing a row gets its chevron at the same height. Which rows carry them is
 * decided once for the whole map (at least `SPACING` apart, from the top), so
 * they form level rows across the map instead of one per lane.
 */
import type { Pt } from '../types';
import type { MetroArc } from './metroDfgLayout';

/** The least distance between two rows of chevrons. */
const SPACING = 120;
/** Kept clear of the corners at both ends of a lane. */
const CHEVRON_CLEAR = 18;
/** Chevrons of one type closer than this in height on touching lines are one. */
const LEVEL = 3;

export interface ChevronMark {
  x: number;
  y: number;
  angle: number;
}

/** The middle heights of the station rows: stations overlapping in height form one row. Top to bottom. */
export function stationRows(boxes: ReadonlyArray<{ y: number; h: number }>): number[] {
  const spans = boxes.map((b) => [b.y, b.y + b.h]).sort((p, q) => p[0] - q[0]);
  const rows: number[][] = [];
  for (const [top, bottom] of spans) {
    const last = rows[rows.length - 1];
    if (last && top < last[1]) last[1] = Math.max(last[1], bottom);
    else rows.push([top, bottom]);
  }
  return rows.map(([top, bottom]) => (top + bottom) / 2);
}

/** The rows carrying chevrons: from the top, each at least `SPACING` below the last one taken. */
export function chevronRows(rows: number[]): number[] {
  const out: number[] = [];
  for (const y of rows) if (out.length === 0 || y - out[out.length - 1] >= SPACING) out.push(y);
  return out;
}

/**
 * Chevrons along the vertical stretches of a detour's line (its lane, where
 * which way it runs isn't clear from the stations): at the chosen rows it
 * passes; passing none of them, at the station row nearest its middle.
 * A stretch passing no station row gets none: it lies within one gap between
 * rows, where lines run across, and only a forward line runs there (down,
 * the way the map reads; a loop always passes the rows it climbs).
 */
export function chevronMarks(points: Pt[], chosen: number[] = [], rows: number[] = []): ChevronMark[] {
  const marks: ChevronMark[] = [];
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i + 2 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (Math.abs(a.x - b.x) > 0.01) continue;
    // Not where it runs along its stations' line, only out in its lane.
    if (Math.abs(a.x - first.x) < 0.5 || Math.abs(a.x - last.x) < 0.5) continue;
    const lo = Math.min(a.y, b.y) + CHEVRON_CLEAR;
    const hi = Math.max(a.y, b.y) - CHEVRON_CLEAR;
    if (hi <= lo) continue;
    const angle = b.y > a.y ? 90 : -90;
    let ys = chosen.filter((y) => y >= lo && y <= hi);
    if (ys.length === 0) {
      const mid = (lo + hi) / 2;
      ys = rows.filter((y) => y >= lo && y <= hi).sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid) || p - q).slice(0, 1);
    }
    for (const y of ys) marks.push({ x: a.x, y, angle });
  }
  return marks;
}

/**
 * The detours' chevrons, one per bundle: level marks of one type on lines
 * lying side by side, touching, become one chevron across them all.
 * `stations`: the stations' boxes, whose rows the chevrons sit in.
 */
export function bundleChevrons(
  arcs: MetroArc[],
  stations: ReadonlyArray<{ y: number; h: number }> = [],
): Array<ChevronMark & { width: number; type: string; arcs: string[] }> {
  const rows = stationRows(stations);
  const chosen = chevronRows(rows);
  // `arcs`: the lines a (merged) chevron stands on, so it fades with them.
  const all: Array<ChevronMark & { width: number; type: string; arcs: string[] }> = [];
  for (const arc of arcs) {
    if (!arc.detour) continue;
    for (const m of chevronMarks(arc.path?.points ?? arc.points, chosen, rows)) all.push({ ...m, width: arc.width, type: arc.type, arcs: [arc.id] });
  }
  // Touching neighbours, left to right, at (nearly) the same height become one.
  all.sort((a, b) => a.type.localeCompare(b.type) || a.angle - b.angle || a.x - b.x || a.y - b.y);
  const out: typeof all = [];
  const spans: Array<{ lo: number; m: (typeof all)[number] }> = [];
  for (const m of all) {
    const left = m.x - m.width / 2;
    const join = spans.find(
      (s) => s.m.type === m.type && s.m.angle === m.angle && Math.abs(s.m.y - m.y) < LEVEL && Math.abs(s.lo + s.m.width - left) < 0.6,
    );
    if (join) {
      join.m.width = m.x + m.width / 2 - join.lo;
      join.m.x = join.lo + join.m.width / 2;
      join.m.arcs.push(...m.arcs);
    } else {
      const own = { ...m, arcs: [...m.arcs] };
      out.push(own);
      spans.push({ lo: left, m: own });
    }
  }
  return out;
}
