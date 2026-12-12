/**
 * AlignmentSketch — a draft of the object-centric alignment widget for its
 * edit tile and settings popup, modelled on the explorer without any names:
 * with "Show settings in view mode" the settings bar (model, execution
 * source, execution, compute) on top; the four tiles (alignment cost,
 * synchronous, log and model moves); the alignment graph — moves as boxes
 * split into a log half (top) and a model half (bottom) in the three move
 * styles (synchronous: green, solid; log move: amber, dashed, no model part
 * "≫"; model move: violet, dotted, no log part "≫"), object chips in the
 * object types' colors, grey arrows between moves sharing an object — and the
 * legend. With "Show silent moves" a faded silent move (τ) joins the chain.
 * The alignment depends on the log and the model, so it is a fixed example.
 */

import React from "react";
import { cn } from "@/lib/utils";
import { mapTypesToColors } from "@/utils/objectColors";
import { MOVE_STYLES } from "./layout";

const WIDTH = 320;
const INK = "var(--muted-foreground)";
const BORDER = "#e2e8f0";
const EDGE = "#64748B";
// Two object types, blue and orange, as in the other drafts.
const PALETTE = Object.values(mapTypesToColors(["a", "b", "c"]));
const TYPE_COLORS = [PALETTE[0], PALETTE[2]];

const BOX = { w: 48, h: 34 };
const COLUMN_STEP = 68;
const ARROW = 4;

type Kind = keyof typeof MOVE_STYLES;
// A move: its kind, column, row (0 top, 1 bottom, 0.5 between) and the object types it uses.
type SketchMove = { kind: Kind; column: number; row: number; types: number[]; silent?: boolean };

const BASE_MOVES: SketchMove[] = [
  { kind: "sync", column: 0, row: 0.5, types: [0, 1] },
  { kind: "log", column: 1, row: 0, types: [1] },
  { kind: "sync", column: 1, row: 1, types: [0] },
  { kind: "model", column: 2, row: 0.5, types: [0, 1] },
  { kind: "sync", column: 3, row: 0.5, types: [0, 1] },
];
// Arrows as [from, to] move indexes.
const BASE_EDGES: [number, number][] = [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4]];

/** A settings dropdown placeholder in the settings bar. */
function Dropdown({ x, y, w }: { x: number; y: number; w: number }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={10} rx={2.5} fill="#ffffff" stroke={BORDER} strokeWidth={0.7} />
      <rect x={x + 4} y={y + 3.9} width={w - 14} height={2.2} rx={1.1} fill={INK} opacity={0.45} />
      <polyline points={`${x + w - 7},${y + 4} ${x + w - 5},${y + 6} ${x + w - 3},${y + 4}`} fill="none" stroke={INK} strokeWidth={0.6} />
    </g>
  );
}

/** One half of a move box: a label bar and the object chips, or "≫" where the move has no such part. */
function Half({
  x,
  y,
  w,
  h,
  types,
  empty,
  silent,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  types: number[];
  empty: boolean;
  silent?: boolean;
}) {
  if (empty) {
    return (
      <text x={x + 5} y={y + h / 2} dominantBaseline="central" fontSize={6.5} fill="#94a3b8">
        ≫
      </text>
    );
  }
  if (silent) {
    return (
      <text x={x + 5} y={y + h / 2} dominantBaseline="central" fontSize={6.5} fontStyle="italic" fill="#64748b">
        τ
      </text>
    );
  }
  return (
    <g>
      <rect x={x + 5} y={y + 3.5} width={w * 0.45} height={2.2} rx={1.1} fill="#0f172a" opacity={0.45} />
      {types.map((t, i) => (
        <rect key={t} x={x + 5 + i * 11} y={y + h - 7} width={9} height={4} rx={1.2} fill={TYPE_COLORS[t]} />
      ))}
    </g>
  );
}

const AlignmentSketch: React.FC<{
  /** "Show settings in view mode": the settings bar on top. */
  showControls: boolean;
  /** "Show silent moves": a silent move in the chain. */
  showSilentMoves: boolean;
  /** Sizing of the SVG; defaults to the full width, at most `max-w-sm`. */
  className?: string;
}> = ({ showControls, showSilentMoves, className }) => {
  // With silent moves shown, a silent (τ) move sits before the last synchronous one.
  const moves: SketchMove[] = showSilentMoves
    ? [
        ...BASE_MOVES.slice(0, 4),
        { kind: "sync", column: 3, row: 0.5, types: [0], silent: true },
        { ...BASE_MOVES[4], column: 4 },
      ]
    : BASE_MOVES;
  const edges: [number, number][] = showSilentMoves ? [...BASE_EDGES.slice(0, 4), [3, 4], [4, 5]] : BASE_EDGES;

  const controlsHeight = showControls ? 20 : 0;
  const tilesY = 6 + controlsHeight;
  const graphY = tilesY + 22 + 10;
  const legendY = graphY + 2 * BOX.h + 10 + 14;
  const height = legendY + 10;

  const columns = Math.max(...moves.map((m) => m.column)) + 1;
  const graphWidth = (columns - 1) * COLUMN_STEP + BOX.w;
  const x0 = (WIDTH - graphWidth) / 2;
  const boxAt = (m: SketchMove): [number, number] => [x0 + m.column * COLUMN_STEP, graphY + m.row * (BOX.h + 10)];

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${height}`}
      className={cn("mx-auto block", className ?? "w-full max-w-sm")}
      role="img"
      aria-label="Layout sketch of the object-centric alignment"
    >
      {/* The settings bar: model, execution source, execution and the compute button. */}
      {showControls && (
        <g>
          <Dropdown x={6} y={6} w={66} />
          <Dropdown x={78} y={6} w={54} />
          <Dropdown x={138} y={6} w={78} />
          <rect x={WIDTH - 6 - 50} y={6} width={50} height={10} rx={2.5} fill="#0f172a" />
          <rect x={WIDTH - 6 - 40} y={9.9} width={30} height={2.2} rx={1.1} fill="#ffffff" opacity={0.85} />
        </g>
      )}

      {/* The tiles: alignment cost (in red: the execution deviates), synchronous, log and model moves. */}
      {[0, 1, 2, 3].map((i) => {
        const w = (WIDTH - 12 - 3 * 6) / 4;
        const x = 6 + i * (w + 6);
        return (
          <g key={i}>
            <rect x={x} y={tilesY} width={w} height={22} rx={3} fill="#ffffff" stroke={BORDER} strokeWidth={0.8} />
            <rect x={x + 5} y={tilesY + 5} width={w * 0.55} height={2.2} rx={1.1} fill={INK} opacity={0.4} />
            <rect
              x={x + 5}
              y={tilesY + 12}
              width={i === 0 ? 10 : 16}
              height={4.5}
              rx={1.5}
              fill={i === 0 ? "#be123c" : "#0f172a"}
              opacity={i === 0 ? 0.8 : 0.55}
            />
          </g>
        );
      })}

      {/* The alignment graph: arrows between moves that share an object, then the moves. */}
      {edges.map(([from, to], i) => {
        const [ax, ay] = boxAt(moves[from]);
        const [bx, by] = boxAt(moves[to]);
        const sx = ax + BOX.w;
        const sy = ay + BOX.h / 2;
        const ex = bx - ARROW;
        const ey = by + BOX.h / 2;
        const mx = (sx + ex) / 2;
        return (
          <g key={i}>
            <path d={`M${sx},${sy} C${mx},${sy} ${mx},${ey} ${ex},${ey}`} fill="none" stroke={EDGE} strokeWidth={1} />
            <polygon points={`${bx},${ey} ${ex},${ey - 2.2} ${ex},${ey + 2.2}`} fill={EDGE} />
          </g>
        );
      })}
      {moves.map((m, i) => {
        const [x, y] = boxAt(m);
        const style = MOVE_STYLES[m.kind];
        const dash = style.border === "dashed" ? "3 1.6" : style.border === "dotted" ? "1 1.4" : undefined;
        const half = BOX.h / 2;
        return (
          <g key={i} opacity={m.silent ? 0.7 : 1}>
            <rect x={x} y={y} width={BOX.w} height={BOX.h} rx={3} fill={style.fill} stroke={style.color} strokeWidth={1.1} strokeDasharray={dash} />
            <line x1={x} x2={x + BOX.w} y1={y + half} y2={y + half} stroke={style.color} strokeWidth={0.6} strokeDasharray={dash} />
            <Half x={x} y={y} w={BOX.w} h={half} types={m.types} empty={m.kind === "model"} />
            <Half x={x} y={y + half} w={BOX.w} h={half} types={m.types} empty={m.kind === "log"} silent={m.silent} />
          </g>
        );
      })}

      {/* The legend: the three move kinds, then the object types. */}
      {(["sync", "log", "model"] as Kind[]).map((kind, i) => {
        const style = MOVE_STYLES[kind];
        const dash = style.border === "dashed" ? "2.4 1.2" : style.border === "dotted" ? "0.8 1.1" : undefined;
        const x = 6 + i * 52;
        return (
          <g key={kind}>
            <rect x={x} y={legendY - 3} width={9} height={6} rx={1.5} fill={style.fill} stroke={style.color} strokeWidth={0.9} strokeDasharray={dash} />
            <rect x={x + 13} y={legendY - 1.1} width={30} height={2.2} rx={1.1} fill={INK} opacity={0.4} />
          </g>
        );
      })}
      {TYPE_COLORS.map((color, i) => {
        const x = 6 + 3 * 52 + i * 44;
        return (
          <g key={color}>
            <rect x={x} y={legendY - 3} width={6} height={6} rx={1.2} fill={color} />
            <rect x={x + 10} y={legendY - 1.1} width={26} height={2.2} rx={1.1} fill={INK} opacity={0.4} />
          </g>
        );
      })}
    </svg>
  );
};

export default AlignmentSketch;
