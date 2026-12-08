/**
 * What the metro map shows of the token animation besides the tokens:
 *
 *  - Start and end places. An object is created by its first event and
 *    leaves with its last, so no token runs on their lines. They lie dimmed;
 *    when an object of the type starts at activity A, its start place and the
 *    line into A flash, likewise the line out of A and the end place when one
 *    ends there.
 *  - Self loops, which have no line on the map: the card's "↻" shows how
 *    many objects are in a self loop at the moment (between the two events),
 *    as the tokens show those on the lines.
 * The flashes fade with the tokens (`fade`: the highlighted type, the lines
 * kept in view while hovering).
 *
 * A flash lasts the same screen time whatever the speed (FLASH_SECONDS, or
 * as set in the speed popover): at the moment it is `window` = that × speed
 * seconds of the log (the AnimationPanel passes it). It fades
 * out over that time from the latest event, so a place that is busy stays
 * lit and a quiet one flickers. A place is as lit as the most lit of its
 * lines.
 *
 * The timing is pure (metroPulseData, pulseAt), the drawing goes into the
 * canvas' layers directly, every frame, without a render.
 */
import type { RefObject } from 'react';
import type { AnimationEffects, Tokens } from '../tokenAnimation';
import { METRO, metroArcD, type MetroArc, type MetroDfgLayout, type MetroStation } from './metroDfgLayout';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FALLBACK = '#64748b';

/** Sorted event times. */
type Times = Float64Array;

export interface MetroPulseData {
  /** Start and end lines: when objects started (ended) along them, and their start (end) place. */
  arcs: Array<{ arc: MetroArc; terminal: MetroStation; times: Times }>;
  /** Per station and type with a self loop: the loops' starts and ends (for the count). */
  loops: Array<{ station: string; type: string; from: Times; to: Times }>;
}

/** Times (any order) as a sorted typed array. */
const sorted = (list: number[]): Times => Float64Array.from(list).sort();

/** Number of times ≤ t. */
function countUpTo(times: Times, t: number): number {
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

/** The flashes' and counts' event times on this map, for the objects shown. */
export function metroPulseData(
  layout: MetroDfgLayout,
  tokens: Tokens,
  showObject?: (object: number) => boolean,
): MetroPulseData {
  const stationById = new Map(layout.stations.map((s) => [s.id, s]));
  const terminalOf = new Map<string, MetroStation>();
  for (const s of layout.stations) if (s.kind !== 'activity') terminalOf.set(`${s.kind}|${s.types[0]}`, s);
  // The start line into an activity, the end line out of it, per type.
  const lineOf = new Map<string, MetroArc>();
  for (const a of layout.arcs) {
    const src = stationById.get(a.source);
    const tgt = stationById.get(a.target);
    if (src?.kind === 'start') lineOf.set(`start|${a.type}|${a.target}`, a);
    else if (tgt?.kind === 'end') lineOf.set(`end|${a.type}|${a.source}`, a);
  }

  const arcTimes = new Map<string, number[]>();
  const terminalOfArc = new Map<string, MetroStation>();
  const push = (map: Map<string, number[]>, key: string, t: number) => {
    const list = map.get(key);
    if (list) list.push(t);
    else map.set(key, [t]);
  };
  for (const kind of ['start', 'end'] as const) {
    const events = kind === 'start' ? tokens.starts : tokens.ends;
    for (let i = 0; i < events.count; i++) {
      const object = events.object[i];
      if (showObject && !showObject(object)) continue;
      const type = tokens.objectTypes[tokens.objectType[object]];
      const line = lineOf.get(`${kind}|${type}|${tokens.activities[events.activity[i]]}`);
      const terminal = terminalOf.get(`${kind}|${type}`);
      // A start or end the map doesn't draw (the type hidden): nothing to flash.
      if (!line || !terminal) continue;
      push(arcTimes, line.id, events.time[i]);
      terminalOfArc.set(line.id, terminal);
    }
  }

  const loops = new Map<string, { station: string; type: string; from: number[]; to: number[] }>();
  for (let i = 0; i < tokens.count; i++) {
    const k = tokens.arc[i];
    if (tokens.arcSource[k] !== tokens.arcTarget[k]) continue;
    const object = tokens.object[i];
    if (showObject && !showObject(object)) continue;
    const station = tokens.arcSource[k];
    const type = tokens.objectTypes[tokens.arcType[k]];
    if (!stationById.has(station)) continue;
    const key = `${station}|${type}`;
    let loop = loops.get(key);
    if (!loop) loops.set(key, (loop = { station, type, from: [], to: [] }));
    loop.from.push(tokens.start[i]);
    loop.to.push(tokens.start[i] + tokens.duration[i]);
  }
  // Every station with a self loop on its card gets a count, also when none of its objects is shown.
  for (const st of layout.stations) {
    for (const s of st.selfLoops) {
      const key = `${st.id}|${s.type}`;
      if (!loops.has(key)) loops.set(key, { station: st.id, type: s.type, from: [], to: [] });
    }
  }

  const arcById = new Map(layout.arcs.map((a) => [a.id, a]));
  return {
    arcs: [...arcTimes].map(([id, times]) => ({ arc: arcById.get(id)!, terminal: terminalOfArc.get(id)!, times: sorted(times) })),
    loops: [...loops.values()].map((l) => ({ station: l.station, type: l.type, from: sorted(l.from), to: sorted(l.to) })),
  };
}

/** Draws one moment into the layers: `below` the stations (the token layer), `above` them. */
export function drawMetroPulses(
  data: MetroPulseData,
  colors: Record<string, string>,
  below: SVGGElement | null,
  above: SVGGElement | null,
  time: number,
  window: number,
  fade: (type: string, arc: string) => number,
): void {
  const color = (t: string) => colors[t] ?? FALLBACK;
  const el = (name: string, attrs: Record<string, string | number>) => {
    const e = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };

  // Each place as lit as the most lit of its lines.
  const placeLit = new Map<MetroStation, number>();
  for (const { arc, terminal, times } of data.arcs) {
    const lit = pulseAt(times, time, window) * fade(arc.type, arc.id);
    if (lit <= 0) continue;
    placeLit.set(terminal, Math.max(lit, placeLit.get(terminal) ?? 0));
    if (below)
      below.appendChild(
        el('path', { d: metroArcD(arc), fill: 'none', stroke: color(arc.type), 'stroke-width': arc.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: lit }),
      );
  }
  if (above) {
    while (above.firstChild) above.removeChild(above.firstChild);
    for (const [station, lit] of placeLit) {
      const type = station.types[0];
      const dot = station.dots[0];
      if (!dot) continue;
      // The place as drawn, at full strength over its dimmed self.
      const g = el('g', { opacity: lit });
      g.appendChild(el('circle', { cx: dot.x, cy: dot.y, r: METRO.terminalR, fill: '#fff', stroke: color(type), 'stroke-width': 3 }));
      if (station.kind === 'end') g.appendChild(el('circle', { cx: dot.x, cy: dot.y, r: 2.6, fill: color(type) }));
      above.appendChild(g);
    }
  }

  // The cards' self loop counts (MetroDfgSvg leaves them empty while the animation runs).
  const svg = (above ?? below)?.ownerSVGElement;
  if (!svg) return;
  const counts = new Map(data.loops.map((l) => [`${l.station}|${l.type}`, openAt(l.from, l.to, time)]));
  for (const span of svg.querySelectorAll<SVGTSpanElement>('tspan[data-loop-station]')) {
    const n = counts.get(`${span.dataset.loopStation}|${span.dataset.loopType}`) ?? 0;
    const text = n.toLocaleString();
    if (span.textContent !== text) span.textContent = text;
    span.setAttribute('opacity', n > 0 ? '1' : '0.45');
  }
}

/** The pulses for the AnimationPanel (its `effects`): built per tokens and shown objects, drawn every frame. */
export function metroAnimationEffects(
  layout: MetroDfgLayout,
  colors: Record<string, string>,
  above: RefObject<SVGGElement | null>,
): AnimationEffects {
  return {
    prepare(tokens: Tokens, showObject?: (object: number) => boolean) {
      const data = metroPulseData(layout, tokens, showObject);
      return {
        draw: (below, time, window, fade) => drawMetroPulses(data, colors, below, above.current, time, window, fade),
        clear: () => {
          const g = above.current;
          if (g) while (g.firstChild) g.removeChild(g.firstChild);
        },
      };
    },
  };
}
