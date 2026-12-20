/**
 * Draws a metro-map OC-DFG (metroDfgLayout): tracks in the object types'
 * colours, each arc fanning into its type's dot at the stations, label cards
 * with the frequency and the self loops, start and end terminals.
 */
import { memo, useMemo, type Ref } from 'react';
import { DIMMED_ARC_OPACITY } from '../tokenAnimation';
import { bundleChevrons } from './chevrons';
import { curveHead } from './curveHead';
import { FOCUS_FADE, type GraphFocus } from '../hoverFocus';
import { DROPPED_OPACITY, DROPPED_STYLE, dropsArc } from '../dropped';
import { arcShapes, nearestArc } from './nearestArc';
import { METRO, metroArcD, type MetroArc, type MetroDfgLayout, type MetroStation } from './metroDfgLayout';

export type MetroHover =
  | { kind: 'arc'; arc: MetroArc; x: number; y: number }
  /** `type`: the dot pointed at, if the pointer is on one. */
  | { kind: 'station'; station: MetroStation; type?: string; x: number; y: number };

interface Props {
  layout: MetroDfgLayout;
  colors: Record<string, string>;
  /** What stays in view (hoverFocus); the rest fades. */
  focus?: GraphFocus | null;
  showFrequencies?: boolean;
  onHover?: (hover: MetroHover | null) => void;
  /** The token animation's layer (AnimationPanel draws into it): above the lines, below the stations, so tokens run into them. */
  tokenLayerRef?: Ref<SVGGElement>;
  /** The animation's layer above the stations (the start and end places' flashes, metroPulses). */
  pulseLayerRef?: Ref<SVGGElement>;
  /**
   * While the tokens run: the lines and the start and end places fade (the
   * places flash when objects start or end there), and the cards' self loop
   * counts are left empty for the animation to fill in (objects in a self
   * loop at the moment).
   */
  dimArcs?: boolean;
  /** Activities about to drop out (the event-type slider's preview): greyed out with their arcs (dropped.tsx). */
  dropped?: ReadonlySet<string> | null;
}

const FALLBACK = '#64748b';
const FADED = 0.12;
/** How far past a line's edge the pointer still counts as on it (map units, as the hover band). */
const ARC_REACH = 6;
/** Fading in and out with the focus, softly (shared with the lanes). */
const SOFT = FOCUS_FADE;
/** Interleaving arcs sit faint in the background. */
const INTERLEAVE_OPACITY = 0.4;

/** Below this width a chevron is drawn in the line's colour around it, above it white inside. */
const THIN = 5;

function MetroDfgSvgInner({
  layout,
  colors,
  focus = null,
  showFrequencies = true,
  onHover,
  tokenLayerRef,
  pulseLayerRef,
  dimArcs = false,
  dropped = null,
}: Props) {
  const color = (t: string) => colors[t] ?? FALLBACK;
  const arcFade = (id: string) => (focus && !focus.arcs.has(id) ? FADED : 1);
  const stationFade = (id: string) => (focus && !focus.stations.has(id) ? FADED : 1);
  // Within a station kept in view, the dots of the types that don't connect fade.
  const dotFade = (station: string, type: string) => {
    const kept = focus?.stations.get(station);
    return kept && !kept.has(type) ? FADED : 1;
  };
  const hoverAt = (e: React.MouseEvent) => ({ x: e.clientX, y: e.clientY });
  const chevrons = useMemo(() => bundleChevrons(layout.arcs, layout.stations), [layout.arcs, layout.stations]);
  const arcById = useMemo(() => new Map(layout.arcs.map((a) => [a.id, a])), [layout.arcs]);
  // The event-type slider's preview: what drops out is greyed out.
  const dropsAll = (ids: string[]) =>
    dropped != null && dropped.size > 0 && ids.every((id) => {
      const a = arcById.get(id);
      return !a || dropsArc(dropped, a);
    });

  const stationById = useMemo(() => new Map(layout.stations.map((st) => [st.id, st])), [layout.stations]);
  // The hover bands overlap in bundles: the line nearest to the pointer is the one pointed at.
  const shapes = useMemo(() => arcShapes(layout.arcs), [layout.arcs]);
  const arcAt = (e: React.MouseEvent, fallback: MetroArc): MetroArc => {
    const ctm = (e.currentTarget as SVGGraphicsElement).ownerSVGElement?.getScreenCTM();
    if (!ctm) return fallback;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return nearestArc(shapes, p, ARC_REACH) ?? fallback;
  };
  /** `inLayer`: drawn in the interleaving layer, which carries the faintness for all its arcs at once. */
  const renderArc = (arc: MetroArc, inLayer = false) => {
    if (arc.points.length < 2) return null;
    const c = color(arc.type);
    const faint = arc.cls === 'interleave';
    const d = metroArcD(arc);
    let head: string | null = null;
    const target = stationById.get(arc.target);
    if (arc.curve && target) {
      // Arrowhead where the curve comes out from under the target's capsule, along the curve.
      const { tip, ux, uy } = curveHead(arc.points, target.capsule);
      const s = 4.5;
      head = `M${tip.x - ux * s - uy * s * 0.6},${tip.y - uy * s + ux * s * 0.6} L${tip.x},${tip.y} L${tip.x - ux * s + uy * s * 0.6},${tip.y - uy * s - ux * s * 0.6}`;
    }
    const drop = dropsArc(dropped, arc);
    return (
      <g
        key={arc.id}
        opacity={arcFade(arc.id) * (faint && !inLayer ? INTERLEAVE_OPACITY : 1) * (drop ? DROPPED_OPACITY : 1)}
        style={drop ? DROPPED_STYLE : SOFT}
        onMouseMove={onHover ? (e) => onHover({ kind: 'arc', arc: arcAt(e, arc), ...hoverAt(e) }) : undefined}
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
      <g opacity={dimArcs ? DIMMED_ARC_OPACITY : undefined}>
      {/* Interleaving arcs: faint, dotted, behind every other line. Faded as one layer, so overlapping arcs don't darken. */}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" opacity={INTERLEAVE_OPACITY} data-testid="metro-interleaving">
        {layout.arcs.map((arc) => (arc.cls === 'interleave' && arc.curve ? renderArc(arc, true) : null))}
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
              // Centred on its point (tip and arms equally far), so chevrons up and down at one height cover the same span.
              d={`M${-h * 0.65},${-h} L${h * 0.65},0 L${-h * 0.65},${h}`}
              transform={`translate(${m.x},${m.y}) rotate(${m.angle})`}
              stroke={thin ? color(m.type) : '#fff'}
              strokeWidth={thin ? 1.4 : 1.5}
              opacity={(focus && !m.arcs.some((id) => focus.arcs.has(id)) ? FADED : 1) * (dropsAll(m.arcs) ? DROPPED_OPACITY : 1)}
              style={dropsAll(m.arcs) ? DROPPED_STYLE : SOFT}
            />
          );
        })}
      </g>
      </g>

      {tokenLayerRef && <g ref={tokenLayerRef} pointerEvents="none" data-export="live" data-testid="ocdfg-token-layer" />}

      {/* Stations */}
      {layout.stations.map((st) => {
        const opacity = stationFade(st.id);
        const primary = focus?.primary.has(st.id) ?? false;
        const hover = onHover
          ? {
              onMouseMove: (e: React.MouseEvent) => {
                // On a dot: that object type only.
                const type = (e.target as Element).getAttribute?.('data-dot-type') ?? undefined;
                onHover({ kind: 'station', station: st, type, ...hoverAt(e) });
              },
              onMouseLeave: () => onHover(null),
            }
          : {};
        if (st.kind !== 'activity') {
          const type = st.types[0];
          const dot = st.dots[0];
          const c = color(type);
          return (
            <g key={st.id} {...hover}>
              {/* Faded, the place lets the line through its white middle: an opaque disc keeps the line's end covered. */}
              <circle cx={dot.x} cy={dot.y} r={METRO.terminalR + 1.5} fill="#fff" />
              <g opacity={opacity * (dimArcs ? DIMMED_ARC_OPACITY : 1)} style={SOFT}>
                <circle cx={dot.x} cy={dot.y} r={METRO.terminalR} fill="#fff" stroke={c} strokeWidth={3} />
                {st.kind === 'end' && <circle cx={dot.x} cy={dot.y} r={2.6} fill={c} />}
                {st.kind === 'start' && (
                  <text x={dot.x + METRO.terminalR + 5} y={dot.y + 3.8} fontSize={10.5} fontWeight={600} fill={c}>
                    {type}
                  </text>
                )}
              </g>
            </g>
          );
        }
        const cap = st.capsule;
        const card = st.card!;
        const second: Array<{ text: string; fill: string; loopType?: string }> = [];
        if (showFrequencies) second.push({ text: st.frequency.toLocaleString(), fill: '#64748b' });
        // While animating, the number is the objects in the loop now (filled in by metroPulses; never wider
        // than the total the card is sized for).
        for (const s of st.selfLoops)
          second.push(dimArcs ? { text: '↻ ', fill: color(s.type), loopType: s.type } : { text: `↻ ${s.weight.toLocaleString()}`, fill: color(s.type) });
        return (
          <g
            key={st.id}
            opacity={opacity * (dropped?.has(st.id) ? DROPPED_OPACITY : 1)}
            style={dropped?.has(st.id) ? DROPPED_STYLE : SOFT}
            data-dropped={dropped?.has(st.id) ? '' : undefined}
            {...hover}
          >
            <rect
              x={cap.x}
              y={cap.y}
              width={cap.w}
              height={cap.h}
              rx={cap.h / 2}
              fill="#fff"
              stroke={primary ? '#0f172a' : '#334155'}
              strokeWidth={primary ? 2.2 : 1.3}
            />
            {st.dots.map((d) => (
              <circle
                key={d.type}
                data-dot-type={d.type}
                cx={d.x}
                cy={d.y}
                r={METRO.dotR}
                fill="#fff"
                stroke={color(d.type)}
                strokeWidth={2.6}
                opacity={dotFade(st.id, d.type)}
                style={SOFT}
              />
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
                    {s.loopType != null && <tspan data-loop-station={st.id} data-loop-type={s.loopType} data-export="live" />}
                  </tspan>
                ))}
              </text>
            )}
          </g>
        );
      })}

      {pulseLayerRef && <g ref={pulseLayerRef} pointerEvents="none" data-export="live" data-testid="ocdfg-pulse-layer" />}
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
