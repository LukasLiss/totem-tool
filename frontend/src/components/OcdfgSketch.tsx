/**
 * OcdfgSketch — a draft of the object-centric directly-follows graph for the
 * OCDFG widgets' edit tiles and settings popups, modelled on the visualizer
 * without any names: per object type a colored start and end node, white
 * activity boxes with a dot per object type they belong to, and one colored
 * arc per object type. It follows the layout
 * direction; as a metro map (always top to bottom) the activities are
 * stations with a dot per type and their name on a card beside them, the
 * arcs lines that run straight down and turn in the gaps between the rows.
 * With "Show controls panel" the visualizer's title, legend
 * and toolbar appear top left (the lock button highlighted while interactions
 * start locked). The graph depends on the log, so it is a fixed example.
 */

import React, { useRef } from "react";
import { cn } from "@/lib/utils";
import { mapTypesToColors } from "@/utils/objectColors";
import SketchLockBadge from "./SketchLockBadge";
import { useSvgUnitsPerPixel } from "./sketchScale";

// Top to bottom: as wide as the graph (three columns of nodes), plus room
// on the right for the lock badge.
const TB_GRAPH_WIDTH = 186;
// Room on the left for the controls panel (title, legend, toolbar).
const CONTROLS_WIDTH = 72;
const LOCK_ROOM = 24;
// Top to bottom: room above and below, so the nearly square graph doesn't
// draw larger than the wide ones when a tile's height is what limits it.
const TB_PAD_Y = 24;
// Left to right: wide enough for the five layers to keep their spacing.
const WIDTH_LR = 360;
const HEIGHT = 220;
const INK = "var(--muted-foreground)";
const LINE = "#0f172a";
const TYPE_COLORS = Object.values(mapTypesToColors(["a", "b", "c"]));
const TYPES = [0, 1, 2];

const TERMINAL = { w: 22, h: 13 };
const ACTIVITY = { w: 46, h: 21 };
const ARROW = 4;

// Nodes on layers along the flow, with a position across it (-1..1).
type SketchNode = { layer: number; slot: number; kind: "terminal" | "activity"; types: number[]; label: number };
const NODES: Record<string, SketchNode> = {
  s0: { layer: 0, slot: -1, kind: "terminal", types: [0], label: 12 },
  s1: { layer: 0, slot: 0, kind: "terminal", types: [1], label: 12 },
  s2: { layer: 0, slot: 1, kind: "terminal", types: [2], label: 12 },
  a: { layer: 1, slot: -0.5, kind: "activity", types: [0, 1], label: 26 },
  b: { layer: 1, slot: 1, kind: "activity", types: [2], label: 20 },
  c: { layer: 2, slot: 0, kind: "activity", types: [0, 1, 2], label: 30 },
  d: { layer: 3, slot: -0.8, kind: "activity", types: [0], label: 22 },
  e: { layer: 3, slot: 0.5, kind: "activity", types: [1, 2], label: 28 },
  e0: { layer: 4, slot: -1, kind: "terminal", types: [0], label: 12 },
  e1: { layer: 4, slot: 0, kind: "terminal", types: [1], label: 12 },
  e2: { layer: 4, slot: 1, kind: "terminal", types: [2], label: 12 },
};
// Arcs as [from, to, object type].
const ARCS: [string, string, number][] = [
  ["s0", "a", 0], ["s1", "a", 1], ["s2", "b", 2],
  ["a", "c", 0], ["a", "c", 1], ["b", "c", 2],
  ["c", "d", 0], ["c", "e", 1], ["c", "e", 2],
  ["d", "e0", 0], ["e", "e1", 1], ["e", "e2", 2],
];
// The metro map: stations a bit left of the middle, so their cards fit on the right.
const METRO = { pitch: 7, capsuleH: 11, terminalR: 4.5, line: 2.2, shift: -16, spread: 54, cardGap: 3 };

/** The metro look of the example graph, top to bottom (MetroDfgSvg, without names). */
function MetroSketchGraph({ left, showFrequencies }: { left: number; showFrequencies: boolean }) {
  const place = ({ layer, slot }: SketchNode): [number, number] => [
    left + TB_GRAPH_WIDTH / 2 + METRO.shift + slot * METRO.spread,
    16 + layer * 47,
  ];
  const capsuleW = (node: SketchNode) => 4 + METRO.pitch * node.types.length;
  const halfH = (node: SketchNode) => (node.kind === "terminal" ? METRO.terminalR : METRO.capsuleH / 2);
  /** Where a type's line meets the station: its dot. */
  const dotX = (node: SketchNode, type: number) => {
    const [x] = place(node);
    if (node.kind === "terminal") return x;
    return x - capsuleW(node) / 2 + 2 + METRO.pitch * (node.types.indexOf(type) + 0.5);
  };

  const lines = ARCS.map(([from, to, type], i) => {
    const a = NODES[from];
    const b = NODES[to];
    const x1 = dotX(a, type);
    const x2 = dotX(b, type);
    const y1 = place(a)[1] + halfH(a);
    const y2 = place(b)[1] - halfH(b);
    let d = `M${x1},${y1} V${y2}`;
    if (Math.abs(x2 - x1) > 0.5) {
      // Straight down, a turn in the gap between the rows, straight down again.
      const my = (y1 + y2) / 2;
      const r = Math.min(4, Math.abs(x2 - x1) / 2, (y2 - y1) / 2);
      const dir = Math.sign(x2 - x1);
      d = `M${x1},${y1} V${my - r} Q${x1},${my} ${x1 + dir * r},${my} H${x2 - dir * r} Q${x2},${my} ${x2},${my + r} V${y2}`;
    }
    return <path key={i} d={d} fill="none" stroke={TYPE_COLORS[type]} strokeWidth={METRO.line} strokeLinecap="round" />;
  });

  return (
    <g>
      {lines}
      {Object.entries(NODES).map(([id, node]) => {
        const [x, y] = place(node);
        if (node.kind === "terminal") {
          return <circle key={id} cx={x} cy={y} r={METRO.terminalR} fill={TYPE_COLORS[node.types[0]]} stroke="#ffffff" strokeWidth={1.2} />;
        }
        // A station: a capsule with a dot per object type, the name on a card beside it.
        const w = capsuleW(node);
        const cardX = x + w / 2 + METRO.cardGap;
        const cardH = showFrequencies ? 15 : 11;
        return (
          <g key={id}>
            <rect x={x - w / 2} y={y - METRO.capsuleH / 2} width={w} height={METRO.capsuleH} rx={METRO.capsuleH / 2} fill="#ffffff" stroke={LINE} strokeWidth={0.8} />
            {node.types.map((t) => (
              <circle key={t} cx={dotX(node, t)} cy={y} r={2.4} fill={TYPE_COLORS[t]} />
            ))}
            <rect x={cardX} y={y - cardH / 2} width={node.label + 8} height={cardH} rx={3} fill="#ffffff" stroke="#e2e8f0" strokeWidth={0.7} />
            <rect x={cardX + 4} y={showFrequencies ? y - 3.6 : y - 1.3} width={node.label} height={2.6} rx={1.3} fill={INK} opacity={0.55} />
            {showFrequencies && <rect x={cardX + 4} y={y + 1.6} width={node.label * 0.45} height={2} rx={1} fill={INK} opacity={0.3} />}
          </g>
        );
      })}
    </g>
  );
}


const OcdfgSketch: React.FC<{
  /** Lanes (default) or metro map; the metro map ignores the direction. */
  mapStyle?: "lanes" | "metro";
  layoutDirection: "TB" | "LR";
  showControls: boolean;
  interactionLocked: boolean;
  /** A small value label on each arc, like "Frequency labels on arcs". */
  frequencyLabels?: boolean;
  /** The frequency line on the metro map's station cards, like "Show frequencies". */
  showFrequencies?: boolean;
  /** Sizing of the SVG; defaults to the full width, at most `max-w-sm`. */
  className?: string;
}> = ({
  mapStyle = "lanes",
  layoutDirection,
  showControls,
  interactionLocked,
  frequencyLabels = false,
  showFrequencies = true,
  className,
}) => {
  const metro = mapStyle === "metro";
  const lr = !metro && layoutDirection === "LR";
  // The controls panel takes the left edge. The graph's room is the same
  // either way, so it keeps its size: without the panel it just moves to the middle.
  const left = showControls ? CONTROLS_WIDTH : CONTROLS_WIDTH / 2;
  const width = lr ? WIDTH_LR : CONTROLS_WIDTH + TB_GRAPH_WIDTH + LOCK_ROOM;
  const svgRef = useRef<SVGSVGElement>(null);
  const padY = lr ? 0 : TB_PAD_Y;
  const viewHeight = HEIGHT + 2 * padY;
  const unitsPerPixel = useSvgUnitsPerPixel(svgRef, width, viewHeight);
  const place = ({ layer, slot }: SketchNode): [number, number] =>
    lr
      ? [left + 16 + layer * ((width - CONTROLS_WIDTH - 40) / 4), HEIGHT / 2 + slot * 62]
      : [left + TB_GRAPH_WIDTH / 2 + slot * 62, 16 + layer * 47];
  const size = (node: SketchNode) => (node.kind === "terminal" ? TERMINAL : ACTIVITY);

  const arcs = ARCS.map(([from, to, type], i) => {
    const a = NODES[from];
    const b = NODES[to];
    const [x1, y1] = place(a);
    const [x2, y2] = place(b);
    // Arcs of different types between the same nodes run side by side.
    const lane = (type - 1) * 4;
    let d: string;
    let head: string;
    let mid: [number, number];
    if (lr) {
      const sx = x1 + size(a).w / 2;
      const ex = x2 - size(b).w / 2;
      const sy = y1 + lane;
      const ey = y2 + lane;
      const mx = (sx + ex) / 2;
      d = `M${sx},${sy} C${mx},${sy} ${mx},${ey} ${ex - ARROW},${ey}`;
      head = `${ex},${ey} ${ex - ARROW},${ey - 2.2} ${ex - ARROW},${ey + 2.2}`;
      mid = [mx, (sy + ey) / 2];
    } else {
      const sy = y1 + size(a).h / 2;
      const ey = y2 - size(b).h / 2;
      const sx = x1 + lane;
      const ex = x2 + lane;
      const my = (sy + ey) / 2;
      d = `M${sx},${sy} C${sx},${my} ${ex},${my} ${ex},${ey - ARROW}`;
      head = `${ex},${ey} ${ex - 2.2},${ey - ARROW} ${ex + 2.2},${ey - ARROW}`;
      mid = [(sx + ex) / 2, my];
    }
    return (
      <g key={i}>
        <path d={d} fill="none" stroke={TYPE_COLORS[type]} strokeWidth={1.4} />
        <polygon points={head} fill={TYPE_COLORS[type]} />
        {frequencyLabels && (
          // A placeholder for the number, in the type's color on a white backing.
          <g>
            <rect x={mid[0] - 6} y={mid[1] - 3.5} width={12} height={7} rx={2} fill="#ffffff" />
            <rect x={mid[0] - 4} y={mid[1] - 1.3} width={8} height={2.6} rx={1.3} fill={TYPE_COLORS[type]} />
          </g>
        )}
      </g>
    );
  });

  return (
    <svg
      ref={svgRef}
      viewBox={`0 ${-padY} ${width} ${viewHeight}`}
      className={cn("mx-auto block", className ?? "w-full max-w-sm")}
      role="img"
      aria-label="Layout sketch of the object-centric directly-follows graph"
    >
      {metro ? <MetroSketchGraph left={left} showFrequencies={showFrequencies} /> : arcs}

      {!metro && Object.entries(NODES).map(([id, node]) => {
        const [x, y] = place(node);
        const { w, h } = size(node);
        if (node.kind === "terminal") {
          return (
            <g key={id}>
              <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={3} fill={TYPE_COLORS[node.types[0]]} />
              <rect x={x - node.label / 2} y={y - 1.2} width={node.label} height={2.4} rx={1.2} fill="#ffffff" opacity={0.8} />
            </g>
          );
        }
        // An activity: its name and a dot per object type, filled where it belongs.
        return (
          <g key={id}>
            <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={4} fill="#ffffff" stroke={LINE} strokeWidth={0.7} />
            <rect x={x - node.label / 2} y={y - 5.5} width={node.label} height={2.6} rx={1.3} fill={INK} opacity={0.55} />
            {node.types.map((t, i) => (
              <circle key={t} cx={x + (i - (node.types.length - 1) / 2) * 6} cy={y + 4} r={2} fill={TYPE_COLORS[t]} />
            ))}
          </g>
        );
      })}

      {/* The visualizer's controls: title, legend and toolbar. */}
      {showControls && (
        <g>
          <rect x={8} y={8} width={44} height={3.6} rx={1.8} fill="var(--foreground)" opacity={0.7} />
          <rect x={6} y={18} width={58} height={38} rx={4} fill="#ffffff" stroke="#e5e7eb" strokeWidth={0.7} />
          <rect x={11} y={23.5} width={26} height={2.6} rx={1.3} fill={INK} opacity={0.55} />
          {TYPES.map((t) => (
            <g key={t}>
              <circle cx={13} cy={33 + t * 8} r={2.2} fill={TYPE_COLORS[t]} />
              <rect x={18} y={31.8 + t * 8} width={[28, 22, 32][t]} height={2.4} rx={1.2} fill={INK} opacity={0.35} />
            </g>
          ))}
          <rect x={6} y={61} width={58} height={13} rx={6.5} fill="#ffffff" stroke="#e2e8f0" strokeWidth={0.7} />
          {[0, 1, 2, 3].map((i) => (
            <circle
              key={i}
              cx={15 + i * 13.3}
              cy={67.5}
              r={3.6}
              fill={i === 3 && interactionLocked ? "#e2e8f0" : "#ffffff"}
              stroke="#cbd5e1"
              strokeWidth={0.6}
            />
          ))}
        </g>
      )}

      {/* Interactions start locked: a lock badge top right, with or without the controls. */}
      {interactionLocked && <SketchLockBadge right={width} top={-padY} unitsPerPixel={unitsPerPixel} />}
    </svg>
  );
};

export default OcdfgSketch;
