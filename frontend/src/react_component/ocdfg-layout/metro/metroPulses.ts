/**
 * What the metro map shows of the token animation besides the tokens:
 *
 *  - Start and end places flash with the lines into and out of the
 *    activities where objects start and end (shared with the lanes:
 *    terminalFlashes, which also explains the timing).
 *  - Self loops, which have no line on the map: the card's "↻" shows how
 *    many objects are in a self loop at the moment (between the two events),
 *    as the tokens show those on the lines.
 *
 * The timing is pure (metroPulseData, terminalFlashes), the drawing goes into
 * the canvas' layers directly, every frame, without a render.
 */
import type { RefObject } from 'react';
import type { AnimationEffects, Tokens } from '../tokenAnimation';
import { flashLines, flashTimes, litFlashes, openAt, sortedTimes, type FlashTimes, type Times } from '../terminalFlashes';
import { METRO, metroArcD, type MetroArc, type MetroDfgLayout, type MetroStation } from './metroDfgLayout';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FALLBACK = '#64748b';

export interface MetroPulseData {
  /** Start and end lines: when objects started (ended) along them, and their start (end) place. */
  arcs: Array<{ arc: MetroArc; terminal: MetroStation; times: Times }>;
  /** The same as the shared flashes draw them (terminalFlashes). */
  flashes: FlashTimes[];
  /** Per station and type with a self loop: the loops' starts and ends (for the count). */
  loops: Array<{ station: string; type: string; from: Times; to: Times }>;
}

/** The flashes' and counts' event times on this map, for the objects shown. */
export function metroPulseData(
  layout: MetroDfgLayout,
  tokens: Tokens,
  showObject?: (object: number) => boolean,
): MetroPulseData {
  const stationById = new Map(layout.stations.map((s) => [s.id, s]));
  const flashes = flashTimes(flashLines(layout.stations, layout.arcs), tokens, showObject);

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
    arcs: flashes.map((f) => ({ arc: arcById.get(f.line.id)!, terminal: stationById.get(f.line.terminal)!, times: f.times })),
    flashes,
    loops: [...loops.values()].map((l) => ({ station: l.station, type: l.type, from: sortedTimes(l.from), to: sortedTimes(l.to) })),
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

  // Each place as lit as the most lit of its lines (terminalFlashes).
  const { lines, places } = litFlashes(data.flashes, time, window, fade);
  const arcById = new Map(data.arcs.map((a) => [a.arc.id, a]));
  if (below)
    for (const { line, lit } of lines) {
      const arc = arcById.get(line.id)!.arc;
      below.appendChild(
        el('path', { d: metroArcD(arc), fill: 'none', stroke: color(arc.type), 'stroke-width': arc.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: lit }),
      );
    }
  if (above) {
    while (above.firstChild) above.removeChild(above.firstChild);
    const stationOf = new Map(data.arcs.map((a) => [a.terminal.id, a.terminal]));
    for (const [id, lit] of places) {
      const station = stationOf.get(id)!;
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
