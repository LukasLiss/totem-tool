/**
 * Thumbnails of the DFG, OCCN, OCPN and handover graph for the dashboard's
 * component panel: small graphs drawn in the style of the widgets' edit-mode
 * drafts (`OcdfgSketch`, `OccnSketch`, `OcpnSketch`, `HandoverSketch`) —
 * same shapes, colors and markers — but reduced, like the panel's schematic
 * thumbnails, so they stay readable at thumbnail size.
 *
 * The three process models share one layout: two object types (blue, orange) start apart,
 * meet in one activity (a transition in the Petri net) and part again. The
 * DFG draws it with its colored start nodes and white activities with type
 * dots; the OCCN with its start squares and striped activities, putting what
 * sets a causal net apart first: the bindings (see `OccnThumbnail`); the
 * OCPN as the DFG's graph turned into a Petri net (places between its
 * transitions), its orange arcs variable (a double line); the flattened
 * replay shows the same net with a deviation halo on a place. The handover
 * graph has its own, calm layout (see `HandoverThumbnail`), the alignment a
 * row of move boxes (see `AlignmentThumbnail`). A margin keeps
 * them off the box's edges, so the panel treats them like the drafts beside
 * them.
 *
 * Coordinates are in viewBox units; the SVG fills its box (`className`).
 */

import React, { useId } from "react";
import { cn } from "@/lib/utils";
import { mapTypesToColors } from "@/utils/objectColors";
import { MOVE_STYLES } from "@/components/oc-alignment/layout";

const OUTLINE = "#0f172a";
const INK = "#64748b";
// The palette as the sketches use it; blue and orange tell the two types apart best.
const PALETTE = Object.values(mapTypesToColors(["a", "b", "c"]));
const TYPE_COLORS = [PALETTE[0], PALETTE[2]];

// ---------------------------------------------------------------------------
// The shared layout
// ---------------------------------------------------------------------------

type Pt = [number, number];

const VIEW = { x: -45, y: -2, width: 310, height: 94 };
const ACTIVITY = { w: 40, h: 18 };
const ARROW = 4;
// Per type (0 blue, 1 orange): where it starts, the shared activity, and where it goes.
const START_AT: Pt[] = [[14, 26], [14, 64]];
const MIDDLE: Pt = [96, 45];
const TARGETS: Pt[] = [[186, 22], [186, 68]];
// The two types enter and leave the shared activity a lane apart.
const lane = (type: number) => (type === 0 ? -5 : 5);

/** A left-to-right arc as a cubic curve, from (sx, sy) to (ex, ey) less the arrowhead. */
function lrCurve([sx, sy]: Pt, [ex, ey]: Pt): Pt[] {
  const mx = (sx + ex) / 2;
  return [[sx, sy], [mx, sy], [mx, ey], [ex - ARROW, ey]];
}

/** The four arcs (in and out, per type), between the edges of nodes this wide. */
function layoutArcs(
  widths: { start: number; middle: number; target: number },
): { incoming: Pt[][]; outgoing: Pt[][] } {
  const [mx, my] = MIDDLE;
  return {
    incoming: START_AT.map((at, type) => lrCurve([at[0] + widths.start / 2, at[1]], [mx - widths.middle / 2, my + lane(type)])),
    outgoing: TARGETS.map((at, type) => lrCurve([mx + widths.middle / 2, my + lane(type)], [at[0] - widths.target / 2, at[1]])),
  };
}

function curve(p: Pt[]): string {
  return `M${p[0].join(",")} C${p[1].join(",")} ${p[2].join(",")} ${p[3].join(",")}`;
}

function arrowHead(p: Pt[]): string {
  const [x, y] = p[3];
  return `${x + ARROW},${y} ${x},${y - 2.2} ${x},${y + 2.2}`;
}

/** A point on the curve at t (0..1). */
function pointAt(p: Pt[], t: number): Pt {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1].map((k) => w.reduce((sum, wi, j) => sum + wi * p[j][k], 0)) as Pt;
}

function Svg({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <svg
      viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`}
      className={cn("mx-auto block", className)}
      role="img"
      aria-label={label}
    >
      {children}
    </svg>
  );
}

/** The arcs, in their type's color (incoming then outgoing, each blue then orange). */
function Arcs({ arcs }: { arcs: Pt[][] }) {
  return (
    <>
      {arcs.map((p, i) => (
        <g key={i}>
          <path d={curve(p)} fill="none" stroke={TYPE_COLORS[i % 2]} strokeWidth={1.4} />
          <polygon points={arrowHead(p)} fill={TYPE_COLORS[i % 2]} />
        </g>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Object-centric DFG
// ---------------------------------------------------------------------------

const DFG_START = { w: 18, h: 11 };

/** The DFG in its draft's style: colored start nodes, white activities with a dot per type, an arc per type. */
export function DfgThumbnail({ className }: { className?: string }) {
  const { incoming, outgoing } = layoutArcs({ start: DFG_START.w, middle: ACTIVITY.w, target: ACTIVITY.w });
  const { w, h } = ACTIVITY;
  const activity = (id: string, [x, y]: Pt, types: number[]) => (
    <g key={id}>
      <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={4} fill="#ffffff" stroke={OUTLINE} strokeWidth={0.7} />
      <rect x={x - 11} y={y - 4.8} width={22} height={2.4} rx={1.2} fill={INK} opacity={0.55} />
      {types.map((t, k) => (
        <circle key={t} cx={x + (k - (types.length - 1) / 2) * 6} cy={y + 3.6} r={2} fill={TYPE_COLORS[t]} />
      ))}
    </g>
  );
  return (
    <Svg label="Object-centric directly-follows graph" className={className}>
      <Arcs arcs={[...incoming, ...outgoing]} />
      {START_AT.map(([x, y], type) => (
        <g key={type}>
          <rect x={x - DFG_START.w / 2} y={y - DFG_START.h / 2} width={DFG_START.w} height={DFG_START.h} rx={3} fill={TYPE_COLORS[type]} />
          <rect x={x - 5} y={y - 1.1} width={10} height={2.2} rx={1.1} fill="#ffffff" opacity={0.8} />
        </g>
      ))}
      {activity("middle", MIDDLE, [0, 1])}
      {activity("blue", TARGETS[0], [0])}
      {activity("orange", TARGETS[1], [1])}
    </Svg>
  );
}

// ---------------------------------------------------------------------------
// Object-centric causal net
// ---------------------------------------------------------------------------

// What sets a causal net apart are its bindings, so they come first: large
// markers on the arcs of the shared activity (a circle for exactly one object,
// a square for several) and a clearly drawn line joining the markers of each
// binding, in and out. The activities stay quiet, in the draft's light stripes.
const OCCN_START = 11;
const BINDING_MARKER = 9;

/** A light tone of a type color, as the activities' stripes use them. */
function lighten(hex: string, amount = 0.45): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  return `rgb(${mix((n >> 16) & 255)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`;
}

/** The causal net in its draft's style, reduced to what matters: the bindings. */
export function OccnThumbnail({ className }: { className?: string }) {
  const clipBase = useId().replace(/:/g, "");
  const { w, h } = ACTIVITY;
  const { incoming, outgoing } = layoutArcs({ start: OCCN_START, middle: ACTIVITY.w, target: ACTIVITY.w });
  // The markers of the shared activity's two bindings; the orange arcs take several objects (squares).
  // They sit well out on the arcs, where the two have spread apart (about 19 and 21 units),
  // so the line between them reads as a binding rather than one blob.
  const inMarkers = incoming.map((p) => pointAt(p, 0.6));
  const outMarkers = outgoing.map((p) => pointAt(p, 0.4));

  const activity = (id: string, [x, y]: Pt, types: number[]) => {
    const stripe = h / types.length;
    const clipId = `${clipBase}-${id}`;
    return (
      <g key={id}>
        <clipPath id={clipId}>
          <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={4} />
        </clipPath>
        <g clipPath={`url(#${clipId})`}>
          {types.map((t, k) => (
            <rect key={t} x={x - w / 2} y={y - h / 2 + k * stripe} width={w} height={stripe} fill={lighten(TYPE_COLORS[t])} />
          ))}
        </g>
        <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={4} fill="none" stroke={OUTLINE} strokeOpacity={0.35} strokeWidth={0.7} />
        <rect x={x - 11} y={y - 1.2} width={22} height={2.4} rx={1.2} fill={OUTLINE} opacity={0.4} />
      </g>
    );
  };

  /** A binding: the line joining its markers (bowing away from the activity), then the markers. */
  const binding = (points: Pt[], side: "in" | "out") => {
    const [a, b] = points;
    const bow = side === "out" ? 7 : -7;
    return (
      <g>
        <path
          d={`M${a.join(",")} Q${(a[0] + b[0]) / 2 + bow},${(a[1] + b[1]) / 2} ${b.join(",")}`}
          fill="none"
          stroke={OUTLINE}
          strokeWidth={1.6}
          strokeLinecap="round"
        />
        {points.map(([x, y], type) =>
          type === 1 ? (
            <rect key={type} x={x - BINDING_MARKER / 2} y={y - BINDING_MARKER / 2} width={BINDING_MARKER} height={BINDING_MARKER} rx={1} fill={TYPE_COLORS[type]} stroke={OUTLINE} strokeWidth={1} />
          ) : (
            <circle key={type} cx={x} cy={y} r={BINDING_MARKER / 2} fill={TYPE_COLORS[type]} stroke={OUTLINE} strokeWidth={1} />
          ),
        )}
      </g>
    );
  };

  return (
    <Svg label="Object-centric causal net" className={className}>
      <Arcs arcs={[...incoming, ...outgoing]} />
      {START_AT.map(([x, y], type) => (
        <g key={type}>
          <rect x={x - OCCN_START / 2} y={y - OCCN_START / 2} width={OCCN_START} height={OCCN_START} rx={2.5} fill={TYPE_COLORS[type]} />
          <polygon points={`${x - 1.8},${y - 2.6} ${x + 2.8},${y} ${x - 1.8},${y + 2.6}`} fill="#ffffff" />
        </g>
      ))}
      {activity("middle", MIDDLE, [0, 1])}
      {activity("blue", TARGETS[0], [0])}
      {activity("orange", TARGETS[1], [1])}

      {binding(inMarkers, "in")}
      {binding(outMarkers, "out")}
    </Svg>
  );
}

// ---------------------------------------------------------------------------
// Object-centric Petri net
// ---------------------------------------------------------------------------

// The DFG's graph as a Petri net, in the draft's shapes and on the same
// layout: the start places (filled in their type's color, with a play glyph)
// feed the shared activity, and the two activities after it (labeled
// transitions: white, with a dot per type) are each reached through a place
// of their type (white, ringed in its color), since a transition never
// follows a transition directly. The orange arcs at the shared activity are
// variable: a double line, as in the draft.
const PLACE_R = 8;
const TRANSITION = { w: 34, h: 18 };
// With a place between the transitions the net has one column more than the
// DFG, so its own, even spacing (about 66 units, every arc about as long),
// centered in the shared frame. The inner places share their activity's
// row, so only the arcs where the types meet and part curve.
const [START_ROW_BLUE, START_ROW_ORANGE] = [START_AT[0][1], START_AT[1][1]];
const [ROW_BLUE, ROW_ORANGE] = [TARGETS[0][1], TARGETS[1][1]];
const OCPN_START: Pt[] = [[6, START_ROW_BLUE], [6, START_ROW_ORANGE]];
const OCPN_MIDDLE: Pt = [72, MIDDLE[1]];
const INNER_PLACES: Pt[] = [[140, ROW_BLUE], [140, ROW_ORANGE]];
const OCPN_TARGETS: Pt[] = [[206, ROW_BLUE], [206, ROW_ORANGE]];

/** An arc as a curve with its arrowhead; variable arcs as a double line. */
function PetriArc({ points, type, variable = false }: { points: Pt[]; type: number; variable?: boolean }) {
  return (
    <g>
      <path d={curve(points)} fill="none" stroke={TYPE_COLORS[type]} strokeWidth={variable ? 3.6 : 1.4} />
      {variable && <path d={curve(points)} fill="none" stroke="#ffffff" strokeWidth={1.3} />}
      <polygon points={arrowHead(points)} fill={TYPE_COLORS[type]} />
    </g>
  );
}

/** A labeled transition: white, light outline, a label bar and a dot per object type. */
function Transition({ at: [x, y], types }: { at: Pt; types: number[] }) {
  return (
    <g>
      <rect
        x={x - TRANSITION.w / 2}
        y={y - TRANSITION.h / 2}
        width={TRANSITION.w}
        height={TRANSITION.h}
        rx={3}
        fill="#ffffff"
        stroke="#cbd5e1"
        strokeWidth={0.8}
      />
      <rect x={x - 10} y={y - 4.6} width={20} height={2.4} rx={1.2} fill={INK} opacity={0.55} />
      {types.map((t, k) => (
        <circle key={t} cx={x + (k - (types.length - 1) / 2) * 6} cy={y + 3.6} r={1.9} fill={TYPE_COLORS[t]} />
      ))}
    </g>
  );
}

// The flattened replay's thumbnail: the same net with a deviation, a reddish
// halo around the blue inner place. Token-based replay finds deviations as
// missing or remaining tokens in places, so the halo marks a place.
const DEVIATION = "#F43F5E";
const DEVIATION_PLACE = 0;

/**
 * The DFG's layout as a Petri net in its draft's style: places, labeled
 * transitions, variable arcs. `deviation` adds the replay's deviation halo.
 */
export function OcpnThumbnail({ className, deviation = false }: { className?: string; deviation?: boolean }) {
  const [mx, my] = OCPN_MIDDLE;
  const half = TRANSITION.w / 2;
  const incoming = OCPN_START.map((at, type) => lrCurve([at[0] + PLACE_R, at[1]], [mx - half, my + lane(type)]));
  const toPlaces = INNER_PLACES.map((at, type) => lrCurve([mx + half, my + lane(type)], [at[0] - PLACE_R, at[1]]));
  const onward = INNER_PLACES.map((at, type) => lrCurve([at[0] + PLACE_R, at[1]], [OCPN_TARGETS[type][0] - half, OCPN_TARGETS[type][1]]));
  return (
    <Svg label="Object-centric Petri net" className={className}>
      {incoming.map((p, type) => <PetriArc key={`in-${type}`} points={p} type={type} variable={type === 1} />)}
      {toPlaces.map((p, type) => <PetriArc key={`out-${type}`} points={p} type={type} variable={type === 1} />)}
      {onward.map((p, type) => <PetriArc key={`on-${type}`} points={p} type={type} />)}

      {OCPN_START.map(([x, y], type) => (
        <g key={`start-${type}`}>
          <circle cx={x} cy={y} r={PLACE_R} fill={TYPE_COLORS[type]} stroke={TYPE_COLORS[type]} strokeWidth={1.4} />
          <polygon points={`${x - 2},${y - 3} ${x + 3.2},${y} ${x - 2},${y + 3}`} fill="#ffffff" />
        </g>
      ))}
      {deviation && (
        // A soft glow with a ring around it, so the deviation stands out even small.
        <g>
          <circle cx={INNER_PLACES[DEVIATION_PLACE][0]} cy={INNER_PLACES[DEVIATION_PLACE][1]} r={PLACE_R + 7} fill={DEVIATION} fillOpacity={0.45} />
          <circle cx={INNER_PLACES[DEVIATION_PLACE][0]} cy={INNER_PLACES[DEVIATION_PLACE][1]} r={PLACE_R + 7} fill="none" stroke={DEVIATION} strokeWidth={1.2} />
        </g>
      )}
      {INNER_PLACES.map(([x, y], type) => (
        <circle key={`place-${type}`} cx={x} cy={y} r={PLACE_R} fill="#ffffff" stroke={TYPE_COLORS[type]} strokeWidth={1.4} />
      ))}

      <Transition at={OCPN_MIDDLE} types={[0, 1]} />
      <Transition at={OCPN_TARGETS[0]} types={[0]} />
      <Transition at={OCPN_TARGETS[1]} types={[1]} />
    </Svg>
  );
}

// ---------------------------------------------------------------------------
// Handover of work
// ---------------------------------------------------------------------------

// The handover graph, calm: five resources of one type (filled circles in
// green, the draft's size) handing work on along arrows of one business
// object type (red), in the draft's arrow style (slightly curved, the width
// standing for how much work, heads growing with the line), one resource
// keeping work to itself (a loop), and the draft's legend card top left: a
// row per type, a grey bar standing in for its name.
const HANDOVER_NODE_R = 9;
const HANDOVER_NODES: Pt[] = [[10, 54], [72, 20], [92, 72], [152, 40], [212, 66]];
// [from, to, width, bend]; from === to is a loop.
const HANDOVER_EDGES: [number, number, number, number][] = [
  [0, 1, 1.6, -6],
  [0, 2, 2.8, 6],
  [1, 3, 2.2, -6],
  [2, 3, 3, 6],
  [3, 4, 1.8, -6],
  [4, 4, 2, 0],
];

/** The arrowhead at `tip`, coming from `control`; returns where the line stops inside it. */
function handoverHead(tip: Pt, control: Pt, width: number): { head: string; lineEnd: Pt } {
  const length = 4.5 + width * 1.4;
  const half = 2.2 + width * 0.8;
  const dx = tip[0] - control[0];
  const dy = tip[1] - control[1];
  const n = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / n, dy / n];
  const [bx, by] = [tip[0] - ux * length, tip[1] - uy * length];
  return {
    head: `${tip[0]},${tip[1]} ${bx - uy * half},${by + ux * half} ${bx + uy * half},${by - ux * half}`,
    lineEnd: [bx + ux * 1.5, by + uy * 1.5],
  };
}

/** A handover arrow between two resources, bent sideways by `bend`. */
function handoverArrow(from: Pt, to: Pt, width: number, bend: number): { d: string; head: string } {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const n = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / n, dy / n];
  const start: Pt = [from[0] + ux * HANDOVER_NODE_R, from[1] + uy * HANDOVER_NODE_R];
  const tip: Pt = [to[0] - ux * (HANDOVER_NODE_R + 1.5), to[1] - uy * (HANDOVER_NODE_R + 1.5)];
  const control: Pt = [(start[0] + tip[0]) / 2 - uy * bend, (start[1] + tip[1]) / 2 + ux * bend];
  const { head, lineEnd } = handoverHead(tip, control, width);
  return { d: `M${start.join(",")} Q${control.join(",")} ${lineEnd.join(",")}`, head };
}

/** A resource handing work to itself: a loop above it. */
function handoverLoop([x, y]: Pt, width: number): { d: string; head: string } {
  const a0 = (-125 * Math.PI) / 180;
  const a1 = (-55 * Math.PI) / 180;
  const start: Pt = [x + HANDOVER_NODE_R * Math.cos(a0), y + HANDOVER_NODE_R * Math.sin(a0)];
  const tip: Pt = [x + (HANDOVER_NODE_R + 1.5) * Math.cos(a1), y + (HANDOVER_NODE_R + 1.5) * Math.sin(a1)];
  const c1: Pt = [x - 16, y - HANDOVER_NODE_R - 22];
  const c2: Pt = [x + 16, y - HANDOVER_NODE_R - 22];
  const { head, lineEnd } = handoverHead(tip, c2, width);
  return { d: `M${start.join(",")} C${c1.join(",")} ${c2.join(",")} ${lineEnd.join(",")}`, head };
}

// The palette's green and red (`utils/objectColors`: its second and fifth color).
const HANDOVER_COLORS = Object.values(mapTypesToColors(["a", "b", "c", "d", "e"]));
const HANDOVER_RESOURCE_COLOR = HANDOVER_COLORS[1];
const HANDOVER_WORK_COLOR = HANDOVER_COLORS[4];
const HANDOVER_LEGEND = { x: -38, y: 2, width: 40, rows: [HANDOVER_RESOURCE_COLOR, HANDOVER_WORK_COLOR] };

/** The handover graph in its draft's style, reduced: one resource type, one object type. */
export function HandoverThumbnail({ className }: { className?: string }) {
  const resourceColor = HANDOVER_RESOURCE_COLOR;
  const workColor = HANDOVER_WORK_COLOR;
  const legend = HANDOVER_LEGEND;
  return (
    <Svg label="Handover of work" className={className}>
      <rect
        x={legend.x}
        y={legend.y}
        width={legend.width}
        height={9 + legend.rows.length * 9}
        rx={4}
        fill="var(--card, #ffffff)"
        stroke="var(--border, #e5e7eb)"
        strokeWidth={0.8}
      />
      {legend.rows.map((color, i) => (
        <g key={i}>
          <circle cx={legend.x + 8} cy={legend.y + 9 + i * 9} r={2.4} fill={color} />
          <rect x={legend.x + 14} y={legend.y + 7.5 + i * 9} width={i ? 18 : 22} height={3} rx={1.5} fill={INK} opacity={0.35} />
        </g>
      ))}
      {HANDOVER_EDGES.map(([from, to, width, bend], i) => {
        const { d, head } =
          from === to
            ? handoverLoop(HANDOVER_NODES[from], width)
            : handoverArrow(HANDOVER_NODES[from], HANDOVER_NODES[to], width, bend);
        return (
          <g key={i} opacity={0.9}>
            <path d={d} fill="none" stroke={workColor} strokeWidth={width} />
            <polygon points={head} fill={workColor} strokeLinejoin="round" />
          </g>
        );
      })}
      {HANDOVER_NODES.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={HANDOVER_NODE_R} fill={resourceColor} />
      ))}
    </Svg>
  );
}

// ---------------------------------------------------------------------------
// Object-centric alignment
// ---------------------------------------------------------------------------

// An excerpt of an alignment in the draft's style (`AlignmentSketch`): four
// moves in a row — synchronous, log move, model move, synchronous — each a
// box split into its log half (top) and model half (bottom) in its move
// style (green solid, amber dashed, violet dotted), "≫" where a move has no
// such part, the object chips of the objects it moves, and grey arrows in
// between. No tiles and no legend, so the moves stay readable.
const ALIGN_BOX = { w: 50, h: 40 };
const ALIGN_STEP = 70;
const ALIGN_EDGE = "#64748B";
const ALIGN_MOVES: { kind: keyof typeof MOVE_STYLES; types: number[] }[] = [
  { kind: "sync", types: [0, 1] },
  { kind: "log", types: [1] },
  { kind: "model", types: [0] },
  { kind: "sync", types: [0, 1] },
];

/** The alignment notation: move boxes in the three move styles, joined by arrows. */
export function AlignmentThumbnail({ className }: { className?: string }) {
  const x0 = VIEW.x + (VIEW.width - ((ALIGN_MOVES.length - 1) * ALIGN_STEP + ALIGN_BOX.w)) / 2;
  const y = VIEW.y + (VIEW.height - ALIGN_BOX.h) / 2;
  const half = ALIGN_BOX.h / 2;
  return (
    <Svg label="Object-centric alignment" className={className}>
      {ALIGN_MOVES.slice(1).map((_, i) => {
        const sx = x0 + i * ALIGN_STEP + ALIGN_BOX.w;
        const tip = x0 + (i + 1) * ALIGN_STEP;
        const cy = y + half;
        return (
          <g key={`edge-${i}`}>
            <line x1={sx} y1={cy} x2={tip - ARROW} y2={cy} stroke={ALIGN_EDGE} strokeWidth={1.2} />
            <polygon points={`${tip},${cy} ${tip - ARROW},${cy - 2.4} ${tip - ARROW},${cy + 2.4}`} fill={ALIGN_EDGE} />
          </g>
        );
      })}
      {ALIGN_MOVES.map((move, i) => {
        const x = x0 + i * ALIGN_STEP;
        const style = MOVE_STYLES[move.kind];
        const dash = style.border === "dashed" ? "3.5 1.8" : style.border === "dotted" ? "1.2 1.6" : undefined;
        const halfContent = (top: number, empty: boolean) =>
          empty ? (
            <text x={x + 6} y={top + half / 2} dominantBaseline="central" fontSize={8} fill="#94a3b8">
              ≫
            </text>
          ) : (
            <g>
              <rect x={x + 6} y={top + 4.5} width={22} height={2.6} rx={1.3} fill={OUTLINE} opacity={0.45} />
              {move.types.map((t, k) => (
                <rect key={t} x={x + 6 + k * 13} y={top + half - 8.5} width={11} height={5} rx={1.4} fill={TYPE_COLORS[t]} />
              ))}
            </g>
          );
        return (
          <g key={i}>
            <rect x={x} y={y} width={ALIGN_BOX.w} height={ALIGN_BOX.h} rx={3.5} fill={style.fill} stroke={style.color} strokeWidth={1.3} strokeDasharray={dash} />
            <line x1={x} x2={x + ALIGN_BOX.w} y1={y + half} y2={y + half} stroke={style.color} strokeWidth={0.7} strokeDasharray={dash} />
            {halfContent(y, move.kind === "model")}
            {halfContent(y + half, move.kind === "log")}
          </g>
        );
      })}
    </Svg>
  );
}
