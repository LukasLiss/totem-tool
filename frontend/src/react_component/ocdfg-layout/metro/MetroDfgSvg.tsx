/**
 * Draws a metro-map OC-DFG (metroDfgLayout): tracks in the object types'
 * colours, each arc fanning into its type's dot at the stations, label cards
 * with the frequency and the self loops, start and end terminals.
 */
import { memo, useMemo } from 'react';
import type { Pt } from '../types';
import { curveHead } from './curveHead';
import { METRO, roundedPath, type MetroArc, type MetroDfgLayout, type MetroStation } from './metroDfgLayout';

export type MetroHover =
  | { kind: 'arc'; arc: MetroArc; x: number; y: number }
  | { kind: 'station'; station: MetroStation; x: number; y: number };

interface Props {
  layout: MetroDfgLayout;
  colors: Record<string, string>;
  /** Object type to emphasise; the others fade. */
  focusType?: string | null;
  showFrequencies?: boolean;
  onHover?: (hover: MetroHover | null) => void;
}

const FALLBACK = '#64748b';
const FADED = 0.12;

/** Distance between chevrons along a lane. */
const CHEVRON_EVERY = 160;
/** Kept clear of the corners at both ends of a lane. */
const CHEVRON_CLEAR = 18;

/**
 * Chevrons along the vertical stretches of a detour's line (its lane, where
 * which way it runs isn't clear from the stations): at heights on a grid
 * common to the whole map, so lines running side by side get theirs level,
 * reading as one arrow across the bundle; a coarse grid on long stretches,
 * a finer one where it would leave a stretch without any.
 */
export function chevronMarks(points: Pt[]): Array<{ x: number; y: number; angle: number }> {
  const marks: Array<{ x: number; y: number; angle: number }> = [];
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
    for (let step = CHEVRON_EVERY; step >= CHEVRON_EVERY / 8; step /= 2) {
      const ys: number[] = [];
      for (let y = Math.ceil(lo / step) * step; y <= hi; y += step) ys.push(y);
      if (ys.length === 0) continue;
      for (const y of ys) marks.push({ x: a.x, y, angle });
      break;
    }
  }
  return marks;
}

/** Below this width a chevron is drawn in the line's colour around it, above it white inside. */
const THIN = 5;

/**
 * The detours' chevrons, one per bundle: level marks of one type on lines
 * lying side by side, touching, become one chevron across them all.
 */
export function bundleChevrons(arcs: MetroArc[]): Array<{ x: number; y: number; angle: number; width: number; type: string }> {
  const all: Array<{ x: number; y: number; angle: number; width: number; type: string }> = [];
  for (const arc of arcs) {
    if (!arc.detour) continue;
    for (const m of chevronMarks(arc.path?.points ?? arc.points)) all.push({ ...m, width: arc.width, type: arc.type });
  }
  all.sort((a, b) => a.type.localeCompare(b.type) || a.y - b.y || a.angle - b.angle || a.x - b.x);
  const out: typeof all = [];
  let lo = 0;
  for (const m of all) {
    const last = out[out.length - 1];
    const left = m.x - m.width / 2;
    if (last && last.type === m.type && last.y === m.y && last.angle === m.angle && Math.abs(lo + last.width - left) < 0.6) {
      last.width = m.x + m.width / 2 - lo;
      last.x = lo + last.width / 2;
    } else {
      out.push({ ...m });
      lo = left;
    }
  }
  return out;
}

function MetroDfgSvgInner({ layout, colors, focusType, showFrequencies = true, onHover }: Props) {
  const color = (t: string) => colors[t] ?? FALLBACK;
  const fade = (t: string) => (focusType && focusType !== t ? FADED : 1);
  const hoverAt = (e: React.MouseEvent) => ({ x: e.clientX, y: e.clientY });
  const chevrons = useMemo(() => bundleChevrons(layout.arcs), [layout.arcs]);

  const stationById = useMemo(() => new Map(layout.stations.map((st) => [st.id, st])), [layout.stations]);
  const renderArc = (arc: MetroArc) => {
    if (arc.points.length < 2) return null;
    const c = color(arc.type);
    const faint = arc.cls === 'interleave';
    // The line as drawn: beside the lines it shares a stretch with, into its dots.
    const line = arc.path?.points ?? arc.points;
    const d = arc.curve
      ? `M${arc.points[0].x},${arc.points[0].y} C${arc.points[1].x},${arc.points[1].y} ${arc.points[2].x},${arc.points[2].y} ${arc.points[3].x},${arc.points[3].y}`
      : roundedPath(line, arc.path?.radii);
    let head: string | null = null;
    const target = stationById.get(arc.target);
    if (arc.curve && target) {
      // Arrowhead where the curve comes out from under the target's capsule, along the curve.
      const { tip, ux, uy } = curveHead(arc.points, target.capsule);
      const s = 4.5;
      head = `M${tip.x - ux * s - uy * s * 0.6},${tip.y - uy * s + ux * s * 0.6} L${tip.x},${tip.y} L${tip.x - ux * s + uy * s * 0.6},${tip.y - uy * s - ux * s * 0.6}`;
    }
    return (
      <g
        key={arc.id}
        opacity={fade(arc.type) * (faint ? 0.4 : 1)}
        onMouseMove={onHover ? (e) => onHover({ kind: 'arc', arc, ...hoverAt(e) }) : undefined}
        onMouseLeave={onHover ? () => onHover(null) : undefined}
      >
        <path d={d} stroke="transparent" strokeWidth={Math.max(10, arc.width + 6)} />
        <path d={d} stroke={c} strokeWidth={arc.width} strokeDasharray={faint ? '1.5 3.5' : undefined} />
        {head && <path d={head} stroke={c} strokeWidth={1.4} />}
      </g>
    );
  };

  return (
    <g className="metro-dfg">
      {/* Interleaving arcs: faint, dotted, behind every other line */}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" data-testid="metro-interleaving">
        {layout.arcs.map((arc) => (arc.cls === 'interleave' && arc.curve ? renderArc(arc) : null))}
      </g>

      {/* Tracks */}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        {layout.arcs.map((arc) => (arc.cls === 'interleave' && arc.curve ? null : renderArc(arc)))}
      </g>

      {/* Which way the detours run: chevrons along their lanes */}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
        {chevrons.map((m, i) => {
          const thin = m.width < THIN;
          // Half its span across the line(s): around a thin line, within a wide bundle.
          const h = thin ? m.width / 2 + 2.4 : Math.min(5, m.width / 2 - 0.6);
          return (
            <path
              key={i}
              d={`M${-h * 0.9},${-h} L${h * 0.4},0 L${-h * 0.9},${h}`}
              transform={`translate(${m.x},${m.y}) rotate(${m.angle})`}
              stroke={thin ? color(m.type) : '#fff'}
              strokeWidth={thin ? 1.4 : 1.5}
              opacity={fade(m.type)}
            />
          );
        })}
      </g>

      {/* Stations */}
      {layout.stations.map((st) => {
        const stationFade = focusType && !st.types.includes(focusType) ? FADED : 1;
        const hover = onHover
          ? {
              onMouseMove: (e: React.MouseEvent) => onHover({ kind: 'station', station: st, ...hoverAt(e) }),
              onMouseLeave: () => onHover(null),
            }
          : {};
        if (st.kind !== 'activity') {
          const type = st.types[0];
          const dot = st.dots[0];
          const c = color(type);
          return (
            <g key={st.id} opacity={fade(type)} {...hover}>
              <circle cx={dot.x} cy={dot.y} r={METRO.terminalR} fill="#fff" stroke={c} strokeWidth={3} />
              {st.kind === 'end' && <circle cx={dot.x} cy={dot.y} r={2.6} fill={c} />}
              {st.kind === 'start' && (
                <text x={dot.x + METRO.terminalR + 5} y={dot.y + 3.8} fontSize={10.5} fontWeight={600} fill={c}>
                  {type}
                </text>
              )}
            </g>
          );
        }
        const cap = st.capsule;
        const card = st.card!;
        const second: Array<{ text: string; fill: string }> = [];
        if (showFrequencies) second.push({ text: st.frequency.toLocaleString(), fill: '#64748b' });
        for (const s of st.selfLoops) second.push({ text: `↻ ${s.weight.toLocaleString()}`, fill: color(s.type) });
        return (
          <g key={st.id} opacity={stationFade} {...hover}>
            <rect x={cap.x} y={cap.y} width={cap.w} height={cap.h} rx={cap.h / 2} fill="#fff" stroke="#334155" strokeWidth={1.3} />
            {st.dots.map((d) => (
              <circle key={d.type} cx={d.x} cy={d.y} r={METRO.dotR} fill="#fff" stroke={color(d.type)} strokeWidth={2.6} opacity={fade(d.type)} />
            ))}
            <rect x={card.x} y={card.y} width={card.w} height={card.h} rx={6} fill="#fff" stroke="#e2e8f0" filter="url(#metro-card-shadow)" />
            <text
              x={card.x + METRO.cardPadX}
              y={second.length ? card.y + card.h / 2 - 2 : card.y + card.h / 2 + 4}
              fontSize={11}
              fontWeight={600}
              fill="#0f172a"
            >
              {st.label}
            </text>
            {second.length > 0 && (
              <text x={card.x + METRO.cardPadX} y={card.y + card.h / 2 + 10} fontSize={9.5}>
                {second.map((s, i) => (
                  <tspan key={i} fill={s.fill} dx={i === 0 ? 0 : 8}>
                    {s.text}
                  </tspan>
                ))}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

export const MetroDfgSvg = memo(MetroDfgSvgInner);

/** Shared <defs>; render once inside the <svg>. */
export function MetroDfgDefs() {
  return (
    <defs>
      <filter id="metro-card-shadow" x="-10%" y="-20%" width="120%" height="160%">
        <feDropShadow dx="0" dy="1" stdDeviation="1.2" floodColor="#0f172a" floodOpacity="0.08" />
      </filter>
    </defs>
  );
}
