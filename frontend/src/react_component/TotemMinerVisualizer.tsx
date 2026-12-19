/**
 * TOTeM Miner Visualizer
 *
 * Renders the TOTeM temporal graph as a hierarchical graph matching the thesis paper:
 *  - Layered (Sugiyama-style) top-to-bottom layout based on D-relation direction
 *  - Each object type is a coloured rounded-rectangle node (auto-width)
 *  - Arcs styled by relation type (black=D, red=P, blue=I, dashed=I)
 *  - Log cardinality of each direction near the type it counts
 *  - Oval with the event cardinalities of both directions at arc midpoint
 *  - Filled square terminator at arc source endpoint
 *  - Pan & zoom via SVG transform
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import axios from 'axios';
import { API_BASE_URL } from '@/config/api';
import { useFilterVersion, getEffectiveFilterConfig } from '@/store/filterStore';
import { isCancelledError } from '@/store/computationStore';
import { WidgetStatus } from '@/components/ui/WidgetStatus';
import { Button } from '@/components/ui/button';
import { VisualizerEmptyState } from '@/components/ui/VisualizerEmptyState';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardAction,
} from '@/components/ui/card';
import { RefreshCcw, Plus, Minus, Scan, Lock, Unlock } from 'lucide-react';
import { ControlPill } from '@/components/canvas/ControlPill';
import type { PillRegion, PillSpot } from '@/components/canvas/pillSpots';
import { FIT_GAP, bestFit, pillRect } from '@/components/canvas/canvasFit';
import { useCanvasGestures } from '@/components/canvas/useCanvasGestures';
import { CanvasLockHint } from '@/components/canvas/CanvasLockHint';
import { lockButtonTitle, useCanvasLock } from '@/components/canvas/useCanvasLock';
import { createViewGlide, glideDuration } from '@/components/canvas/viewGlide';
import { fadeInStyle, useFadeIn } from '@/components/canvas/fadeIn';
import { useFitAvoidRects } from '@/components/canvas/useFitAvoidRects';
import { textColorForBackground } from '../utils/objectColors';
import { useObjectTypeColors } from '@/hooks/useObjectTypeColors';

// Fixed colors for some well-known object types; the others come from the log's type list.
const MINER_TYPE_COLORS: Record<string, string> = {
  'Forklift': '#f59e0b',
  'Vehicle': '#22c55e',
  'Transport Document': '#ef4444',
  'Customer Order': '#10b981',
  'Container': '#2563eb',
  'Handling Unit': '#7c3aed',
  'Truck': '#06b6d4',
};
import { computeTotemHubLayout } from '@/components/totem/totemLayout';
import { TotemAnnotationCard, type TotemAnnotationContent } from '@/components/totem/TotemAnnotationCard';
import type { TotemAnnotations, TotemRelationAnnotation } from '@/components/totem/totemAnnotations';

// ─── Types ───────────────────────────────────────────────────────────────────

type TotemCardinality = {
  from: string;
  to: string;
  log_cardinality: string | null;
  event_cardinality: string | null;
};

type TotemRelationStat = {
  from: string;
  to: string;
  lc_total: number;
  ec_total: number;
  tr_total: number;
  lc_percentages: Record<string, number>;
  ec_percentages: Record<string, number>;
  tr_percentages: Record<string, number>;
};

type TotemApiResponse = {
  tempgraph: {
    nodes?: string[];
    [relation: string]: string[] | string[][];
  };
  cardinalities?: TotemCardinality[];
  type_relations?: Array<string[]>;
  all_event_types?: string[];
  object_type_to_event_types?: Record<string, string[]>;
  relations_stats?: TotemRelationStat[];
  annotations?: TotemAnnotations;
};

type RelationType = 'D' | 'P' | 'I' | 'A' | 'Di' | string;

type GraphEdge = {
  id: string;
  from: string;
  to: string;
  relation: RelationType;
  sourceLabel: string;   // log cardinality target → source, near the source
  targetLabel: string;   // log cardinality source → target, near the target
  bubbleLabel: string;   // event cardinalities "source side|target side"
};

type LayoutNode = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  textColor: string;
};

export type TotemMinerVisualizerControls = {
  processAreaScale: number;
  onProcessAreaScaleChange: (v: number) => void;
  autoZoomEnabled: boolean;
  onAutoZoomToggle: () => void;
  minScale: number;
  maxScale: number;
  scaleStep: number;
};

/** @deprecated use TotemMinerVisualizerControls */
export type TotemVisualizerControls = TotemMinerVisualizerControls;

type TotemMinerVisualizerProps = {
  eventLogId?: number | string | null;
  height?: string | number;
  backendBaseUrl?: string;
  reloadSignal?: number;
  relayoutSignal?: number;
  /** The card's title (with its filters), drawn in the canvas's top-left corner. */
  title?: React.ReactNode;
  /** More controls at the end of the control pill (τ, relayout, save). */
  pillExtras?: React.ReactNode;
  embedded?: boolean;
  onControlsReady?: (controls: TotemMinerVisualizerControls) => void;
  tau?: number;
  filterEnabled?: boolean;
  localFilterParams?: Record<string, string>;
};

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_BACKEND = API_BASE_URL;
/** Where the control pill may go, as on the other graph canvases: the top corners hold the title. */
const TOTEM_PILL_SPOTS: readonly PillSpot[] = ['bottom-right', 'bottom-left', 'left', 'right'];
/**
 * The space the layout runs in (layout units), the same for every tile, so the
 * arrangement does not depend on the tile's size (as the handover's canvas).
 */
const LAYOUT_SPACE = { width: 1000, height: 700 };
/** Zoom limits of the view. */
const MIN_ZOOM = 0.15;
const MAX_ZOOM = 5;
/** Largest zoom of the fit, so a small model is not blown up (as before). */
const FIT_MAX_ZOOM = 1.6;
/**
 * Room the fit keeps around the node boxes (layout units) where the drawing
 * cannot be measured (no getBBox, e.g. in tests): above and below for the
 * curved same-layer arcs (they bow up to ~30 beyond their nodes) with their
 * cardinality bubble, at the sides for arrowheads and bubbles.
 */
const FIT_PAD_X = 16;
const FIT_PAD_Y = 28;
/** Around the measured drawing: half the widest stroke, which the measured box leaves out. */
const FIT_STROKE_PAD = 3;

const RELATION_COLOR: Record<string, string> = {
  D: '#0f172a',
  Di: '#0f172a',
  P: '#0f172a',
  I: '#0f172a',
  A: '#64748b',
};

const NODE_H = 36;
const NODE_PADDING_X = 16;
const NODE_R = 6;
const OVAL_RY = 10;
const SQUARE_SIZE = 7;
/** Width of the invisible line that makes an arc easy to hover. */
const ARC_HIT_WIDTH = 14;
const LABEL_HIT_HEIGHT = 16;
/** Hover delays (ms): opening skips arcs merely crossed, closing lets the pointer reach the card. */
const CARD_OPEN_DELAY = 120;
const CARD_CLOSE_DELAY = 220;
const FONT_SIZE_NODE = 12;
const FONT_SIZE_LABEL = 10;
const FONT_SIZE_BUBBLE = 9.5;
const NODE_FONT_FAMILY = 'Inter, ui-sans-serif, system-ui, sans-serif';

// Approximate char width at given font size (used for auto-sizing nodes)
function estimateTextWidth(text: string, fontSize: number): number {
  return text.length * fontSize * 0.62;
}

function nodeWidth(label: string): number {
  return Math.max(80, estimateTextWidth(label, FONT_SIZE_NODE) + NODE_PADDING_X * 2);
}

// ─── Cardinality helpers ──────────────────────────────────────────────────────

/** "1..n" → "1,*" | "1..1" → "1" | "0..1" → "0..1" */
function formatCardinality(raw: string | null | undefined): string {
  if (!raw) return '';
  const s = raw.trim();
  if (s === '1..1' || s === '1') return '1';
  if (s === '1..n' || s === '1..*' || s === '1..N' || s === '1,n' || s === '1,*') return '1..*';
  if (s === '0..n' || s === '0..*' || s === '0..N' || s === '0,n' || s === '0,*') return '0..*';
  if (s === '0..1' || s === '0,1') return '0..1';
  return s.replace(/,[nN*]/, '..*').replace(/\.\.[nN]/, '..*');
}

/**
 * Build the "source side|target side" oval label. Like the log labels, each
 * event cardinality sits on the side of the type it counts.
 */
function makeBubbleLabel(
  sourceToTargetEc: string | null | undefined,
  targetToSourceEc: string | null | undefined,
): string {
  const sourceSide = formatCardinality(targetToSourceEc) || '0';
  const targetSide = formatCardinality(sourceToTargetEc) || '0';
  return `${sourceSide}|${targetSide}`;
}

// Helper functions for frontend relation discovery based on tau
function getMostPreciseLc(
  lcPercentages: Record<string, number> | undefined,
  tau: number
): string {
  if (!lcPercentages) return 'None';
  if (lcPercentages['0'] >= tau) return '0';
  if (lcPercentages['1'] >= tau) return '1';
  if (lcPercentages['0...1'] >= tau) return '0...1';
  if (lcPercentages['1..*'] >= tau) return '1..*';
  if (lcPercentages['0...*'] >= tau) return '0...*';
  return 'None';
}

function getMostPreciseEc(
  ecPercentages: Record<string, number> | undefined,
  tau: number
): string {
  if (!ecPercentages) return 'None';
  if (ecPercentages['0'] >= tau) return '0';
  if (ecPercentages['1'] >= tau) return '1';
  if (ecPercentages['0...1'] >= tau) return '0...1';
  if (ecPercentages['1..*'] >= tau) return '1..*';
  if (ecPercentages['0...*'] >= tau) return '0...*';
  return 'None';
}

function hasValidEventCardinalityPair(
  ec: string,
  inverseEc: string,
  tau: number
): boolean {
  if (tau < 1) return true;
  return !(
    (ec === '1' && inverseEc === '0') ||
    (ec === '0' && inverseEc === '1')
  );
}

function getMostPreciseTr(
  trPercentages: Record<string, number> | undefined,
  tau: number
): string {
  if (!trPercentages) return 'None';
  if (trPercentages['D'] >= tau) return 'D';
  if (trPercentages['Di'] >= tau) return 'Di';
  if (trPercentages['I'] >= tau) return 'I';
  if (trPercentages['Ii'] >= tau) return 'Ii';
  if (trPercentages['P'] >= tau) return 'P';
  return 'None';
}


// ─── Extract edges from tempgraph ────────────────────────────────────────────

// eslint-disable-next-line react-refresh/only-export-components -- exported for the tests
export function extractEdges(
  tempgraph: TotemApiResponse['tempgraph'],
  cardinalities: TotemCardinality[],
): GraphEdge[] {
  const cardMap = new Map<string, TotemCardinality>();
  cardinalities.forEach((c) => cardMap.set(`${c.from}→${c.to}`, c));

  const edges: GraphEdge[] = [];
  const RELATION_KEYS = ['D', 'Di', 'P', 'I', 'Ii', 'A'];

  for (const key of RELATION_KEYS) {
    const list = tempgraph[key];
    if (!Array.isArray(list)) continue;
    (list as string[][]).forEach((pair) => {
      if (!Array.isArray(pair) || pair.length < 2) return;
      let [from, to] = pair;
      let relation = key;
      // Inverse relations are rendered by reversing the arc direction so each
      // marker keeps the same meaning as in the paper.
      if (key === 'Di') {
        [from, to] = [to, from];
        relation = 'D';
      } else if (key === 'Ii') {
        [from, to] = [to, from];
        relation = 'I';
      }
      const card = cardMap.get(`${from}→${to}`);
      const inverseCard = cardMap.get(`${to}→${from}`);
      edges.push({
        id: `${key}::${from}→${to}`,
        from,
        to,
        relation,
        sourceLabel: formatCardinality(inverseCard?.log_cardinality),
        targetLabel: formatCardinality(card?.log_cardinality),
        bubbleLabel: makeBubbleLabel(card?.event_cardinality, inverseCard?.event_cardinality),
      });
    });
  }
  return edges;
}

// ─── Arc / geometry helpers ──────────────────────────────────────────────────

/** Point where the line from (cx,cy)→(tx,ty) exits a rectangle centred at (cx,cy). */
function clipToBorder(
  cx: number, cy: number,
  tx: number, ty: number,
  hw: number, hh: number,
): { x: number; y: number } {
  const dx = tx - cx, dy = ty - cy;
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return { x: cx, y: cy };
  const sx = hw / Math.abs(dx || 1e-9);
  const sy = hh / Math.abs(dy || 1e-9);
  const s = Math.min(sx, sy);
  return { x: cx + dx * s, y: cy + dy * s };
}

/** Arrowhead polygon at (tx,ty) pointing from (sx,sy)→(tx,ty). */
function arrowPath(sx: number, sy: number, tx: number, ty: number, size = 9): string {
  const dx = tx - sx, dy = ty - sy;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const ux = dx / len, uy = dy / len;
  const px = -uy, py = ux;
  const ax = tx - ux * size, ay = ty - uy * size;
  return `M ${tx} ${ty} L ${ax + px * size * 0.42} ${ay + py * size * 0.42} L ${ax - px * size * 0.42} ${ay - py * size * 0.42} Z`;
}

/** A quadratic bezier SVG path string with control point offset perpendicularly. */
function bezierPath(
  x1: number, y1: number,
  x2: number, y2: number,
  curvature = 0,
): string {
  if (Math.abs(curvature) < 0.5) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const cx = mx - (dy / len) * curvature;
  const cy = my + (dx / len) * curvature;
  return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
}

/** Point along a quadratic bezier at arbitrary t (0 to 1) */
function bezierPoint(
  x1: number, y1: number,
  x2: number, y2: number,
  curvature = 0,
  t = 0.5,
): { x: number; y: number } {
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  if (Math.abs(curvature) < 0.5) {
    return {
      x: x1 + (x2 - x1) * t,
      y: y1 + (y2 - y1) * t,
    };
  }
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const cpx = mx - (dy / len) * curvature;
  const cpy = my + (dx / len) * curvature;
  const u = 1 - t;
  return {
    x: u * u * x1 + 2 * u * t * cpx + t * t * x2,
    y: u * u * y1 + 2 * u * t * cpy + t * t * y2,
  };
}
/** An element of the model whose annotation can be shown. */
type AnnotatedElement = {
  kind: 'temporal' | 'event' | 'log';
  from: string;
  to: string;
  relation: RelationType;
};

// ─── Main Component ──────────────────────────────────────────────────────────

function TotemMinerVisualizer({
  eventLogId,
  height = '100%',
  backendBaseUrl = DEFAULT_BACKEND,
  reloadSignal,
  relayoutSignal,
  embedded = false,
  onControlsReady,
  tau = 0.8,
  filterEnabled = true,
  localFilterParams,
  title,
  pillExtras,
}: TotemMinerVisualizerProps) {
  const filterVersion = useFilterVersion();
  const effectiveFilterVersion = filterEnabled ? filterVersion : 0;
  const localFilterParamsRef = useRef(localFilterParams);
  localFilterParamsRef.current = localFilterParams;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawData, setRawData] = useState<TotemApiResponse | null>(null);

  // Pan & zoom
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  // The zoom and fit buttons glide (viewGlide); the wheel, a pinch and
  // dragging stay immediate and stop a glide still running. A fit glide runs
  // until fitGlideUntil: the fit effect continues it instead of jumping.
  const viewRef = useRef({ zoom: 1, x: 0, y: 0 });
  viewRef.current = { zoom, x: pan.x, y: pan.y };
  const viewGlide = useMemo(() => createViewGlide(), []);
  useEffect(() => () => viewGlide.cancel(), [viewGlide]);
  const fitGlideUntil = useRef(0);
  // A new model is hidden until fitted, then fades in (fadeIn, as the process areas).
  const { hidden: awaitingFit, hideFirstFor, reveal: revealModel } = useFadeIn();
  const applyView = useCallback((view: { zoom: number; x: number; y: number }) => {
    viewRef.current = view;
    setZoom(view.zoom);
    setPan({ x: view.x, y: view.y });
  }, []);
  const isPanning = useRef(false);
  const panStart = useRef({ x: 0, y: 0 });
  const panOrigin = useRef({ x: 0, y: 0 });
  const [manualNodePositions, setManualNodePositions] = useState<Map<string, { x: number; y: number }>>(
    () => new Map(),
  );
  const manualPositionsRef = useRef(manualNodePositions);
  const draggedNode = useRef<{
    id: string;
    origin: { x: number; y: number };
    pointer: { x: number; y: number };
  } | null>(null);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  manualPositionsRef.current = manualNodePositions;

  const [layoutPositions, setLayoutPositions] = useState<Map<string, { x: number; y: number }>>(
    () => new Map(),
  );

  const containerRef = useRef<HTMLDivElement>(null);
  // The lock: the page scrolls over the model; Ctrl/⌘ + wheel, a pinch and a double-click still reach it.
  const lock = useCanvasLock(true);
  // Locked and no ⌘/Ctrl held (holding one opens the lock while held).
  const panLocked = !lock.open;
  const setPanLocked = lock.setLocked;
  const svgRef = useRef<SVGSVGElement>(null);
  /** The drawn model (nodes, arcs, bubbles, labels), measured for the fit. */
  const contentRef = useRef<SVGGElement>(null);
  /**
   * The fit mode (the fit button grey), as on the other graph canvases: the
   * model is placed clear of the title and the pill and follows when they or
   * the box change, until the user zooms, pans or drags a node.
   */
  const [fitted, setFitted] = useState(true);
  const [pillRegion, setPillRegion] = useState<PillRegion | null>(null);
  const [svgSize, setSvgSize] = useState({ width: 800, height: 600 });
  const [stableSvgSize, setStableSvgSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setStableSvgSize(svgSize);
    }, 250);
    return () => clearTimeout(timer);
  }, [svgSize]);

  const effectiveReloadSignal = reloadSignal ?? 0;

  // ── Fetch ────────────────────────────────────────────────────────────────────
  const abortRef = useRef<AbortController | null>(null);
  const fetchData = useCallback(async () => {
    if (!eventLogId) { setRawData(null); return; }
    const filterConfig = getEffectiveFilterConfig(localFilterParamsRef.current, filterEnabled);
    if (filterConfig._noResults) { setRawData(null); return; }
    // A superseded request is aborted so the backend stops computing it.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const { data } = await axios.get<TotemApiResponse>(
        `${backendBaseUrl}/api/files/${eventLogId}/discover_totem/`,
        { params: filterConfig.params, _skipGlobalFilter: filterConfig._skipGlobalFilter, signal: controller.signal },
      );
      if (abortRef.current !== controller) return;
      setRawData(data);
    } catch (err) {
      if (abortRef.current !== controller) return;
      setError(
        isCancelledError(err)
          ? 'Computation cancelled'
          : err instanceof Error ? err.message : 'Failed to load TOTeM data',
      );
      setRawData(null);
    } finally {
      if (abortRef.current === controller) setLoading(false);
    }
  }, [backendBaseUrl, eventLogId, filterEnabled, effectiveFilterVersion, localFilterParams]);

  useEffect(() => { fetchData(); }, [fetchData, effectiveReloadSignal]);
  useEffect(() => () => abortRef.current?.abort(), []);

  // ── Container size ───────────────────────────────────────────────────────────
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver(() =>
      setSvgSize({ width: el.clientWidth, height: el.clientHeight }),
    );
    obs.observe(el);
    setSvgSize({ width: el.clientWidth, height: el.clientHeight });
    return () => obs.disconnect();
  }, []);

  // ── Build graph data ─────────────────────────────────────────────────────────
  const { nodeIds, edges, rawCardinalities } = useMemo(() => {
    if (!rawData) return { nodeIds: [], edges: [], rawCardinalities: [] };

    const nodes = new Set<string>();
    // Seed nodes from tempgraph to ensure isolated object types without relations are included
    (rawData.tempgraph?.nodes || []).forEach((n) => nodes.add(n));

    const tempgraph: Record<string, string[][]> = {
      P: [],
      I: [],
      D: []
    };
    const cardinalities: TotemCardinality[] = [];

    const typeRelations = rawData.type_relations || [];
    const relationsData = rawData.relations_stats || [];

    const relMap = new Map<string, TotemRelationStat>();
    relationsData.forEach((rel) => {
      relMap.set(`${rel.from}→${rel.to}`, rel);
    });

    typeRelations.forEach((pair) => {
      if (pair.length < 2) return;
      const [t1, t2] = pair;
      nodes.add(t1);
      nodes.add(t2);

      const rel12 = relMap.get(`${t1}→${t2}`);
      const rel21 = relMap.get(`${t2}→${t1}`);

      const lc = getMostPreciseLc(rel12?.lc_percentages, tau);
      const lc_i = getMostPreciseLc(rel21?.lc_percentages, tau);
      const ec = getMostPreciseEc(rel12?.ec_percentages, tau);
      const ec_i = getMostPreciseEc(rel21?.ec_percentages, tau);

      if (!hasValidEventCardinalityPair(ec, ec_i, tau)) {
        return;
      }

      const tr = getMostPreciseTr(rel12?.tr_percentages, tau);
      const tr_i = getMostPreciseTr(rel21?.tr_percentages, tau);

      if (tr === 'Di' || tr === 'Ii') {
        const inverseTr = tr === 'Di' ? 'D' : 'I';
        if (tr_i && (tr_i === 'D' || tr_i === 'I' || tr_i === 'P')) {
          tempgraph[tr_i] = tempgraph[tr_i] || [];
          tempgraph[tr_i].push([t2, t1]);
        } else {
          tempgraph[inverseTr] = tempgraph[inverseTr] || [];
          tempgraph[inverseTr].push([t2, t1]);
        }
      } else if (tr && (tr === 'D' || tr === 'I' || tr === 'P')) {
        tempgraph[tr] = tempgraph[tr] || [];
        tempgraph[tr].push([t1, t2]);
      } else if (tr_i && (tr_i === 'D' || tr_i === 'I')) {
        tempgraph[tr_i] = tempgraph[tr_i] || [];
        tempgraph[tr_i].push([t2, t1]);
      }

      cardinalities.push({
        from: t1,
        to: t2,
        log_cardinality: lc === 'None' ? null : lc,
        event_cardinality: ec === 'None' ? null : ec
      });
      cardinalities.push({
        from: t2,
        to: t1,
        log_cardinality: lc_i === 'None' ? null : lc_i,
        event_cardinality: ec_i === 'None' ? null : ec_i
      });
    });

    const nodeIds = Array.from(nodes).sort();
    const edges = extractEdges(tempgraph, cardinalities);


    return { nodeIds, edges, rawCardinalities: cardinalities };
  }, [rawData, tau]);
  // From the log's full type list, so the threshold (tau) hiding types doesn't shift the colors.
  const colorMap = useObjectTypeColors(eventLogId, nodeIds, MINER_TYPE_COLORS);

  // Node widths (auto-sized to label)
  const widthMap = useMemo(
    () => new Map(nodeIds.map((id) => [id, nodeWidth(id)])),
    [nodeIds],
  );

  // ── Hierarchical layout & Relayout controls ──────────────────────────────────
  // The layout runs in a fixed space (LAYOUT_SPACE), not the canvas: its ring
  // grows with the width it gets, so laying out for the canvas made the nodes
  // small in a wide tile. In a fixed space the arrangement does not depend on
  // the tile, and resizing only changes the view (the fit's zoom).
  const handleRelayout = useCallback(() => {
    if (nodeIds.length === 0) return;
    const newLayout = computeTotemHubLayout(nodeIds, edges, LAYOUT_SPACE.width, LAYOUT_SPACE.height, nodeWidth);
    setLayoutPositions(newLayout);
    setManualNodePositions(new Map());
    setFitted(true);
  }, [nodeIds, edges]);

  // Relayout runs when the button is pressed (the signal counts up), not
  // whenever its inputs change (e.g. τ), which used to lay the model out again.
  const handledRelayout = useRef(0);
  useEffect(() => {
    if (!relayoutSignal || relayoutSignal === handledRelayout.current) return;
    handledRelayout.current = relayoutSignal;
    handleRelayout();
  }, [relayoutSignal, handleRelayout]);

  // Run layout on initial load or if layoutPositions is empty
  useEffect(() => {
    if (nodeIds.length > 0 && layoutPositions.size === 0) {
      const initialLayout = computeTotemHubLayout(nodeIds, edges, LAYOUT_SPACE.width, LAYOUT_SPACE.height, nodeWidth);
      setLayoutPositions(initialLayout);
      setFitted(true);
      // Fades in only the first time per log (fadeIn).
      hideFirstFor(eventLogId);
    }
  }, [nodeIds, edges, layoutPositions.size, hideFirstFor, eventLogId]);

  useEffect(() => {
    setLayoutPositions(new Map());
    setManualNodePositions(new Map());
  }, [eventLogId]);

  const layoutNodes: LayoutNode[] = useMemo(
    () =>
      nodeIds.map((id) => {
        // Manual positions override the layout positions.
        const pos = manualNodePositions.get(id) ?? layoutPositions.get(id) ?? { x: 100, y: 100 };
        const color = colorMap[id] ?? '#2563eb';
        const textColor = textColorForBackground(color, { minContrast: 3.8, gradientSamples: [] });
        return { id, x: pos.x, y: pos.y, width: widthMap.get(id) ?? 80, height: NODE_H, color, textColor };
      }),
    [nodeIds, layoutPositions, colorMap, widthMap, manualNodePositions],
  );

  const nodePos = useMemo(
    () => new Map(layoutNodes.map((n) => [n.id, n])),
    [layoutNodes],
  );

  useEffect(() => {
    const knownNodeIds = new Set(nodeIds);
    setManualNodePositions((positions) => {
      const next = new Map([...positions].filter(([id]) => knownNodeIds.has(id)));
      return next.size === positions.size ? positions : next;
    });
  }, [nodeIds]);

  // ── Fit mode ─────────────────────────────────────────────────────────────────
  // The controls the fit keeps clear of (the title: marked data-fit-avoid), and the pill.
  const avoidRects = useFitAvoidRects(containerRef, [Boolean(title), nodeIds.length]);
  const fitAvoid = useMemo(
    () => [...avoidRects, ...(pillRegion ? [pillRect(pillRegion)] : [])],
    [avoidRects, pillRegion],
  );
  /** The whole model as large as fits clear of the controls (bestFit), centred while it has room. */
  const placeFitted = useCallback((duration = 0) => {
    if (layoutNodes.length === 0 || !stableSvgSize) return;
    // What is drawn, measured (in layout units: the box before the view's
    // pan and zoom); without a measurement, the node boxes plus the room for
    // arcs and bubbles.
    let box: { x: number; y: number; width: number; height: number } | null = null;
    try {
      const measured = contentRef.current?.getBBox();
      if (measured && measured.width > 0 && measured.height > 0) box = measured;
    } catch {
      /* not rendered (yet) */
    }
    const minX = box ? box.x - FIT_STROKE_PAD : Math.min(...layoutNodes.map((n) => n.x - n.width / 2)) - FIT_PAD_X;
    const maxX = box ? box.x + box.width + FIT_STROKE_PAD : Math.max(...layoutNodes.map((n) => n.x + n.width / 2)) + FIT_PAD_X;
    const minY = box ? box.y - FIT_STROKE_PAD : Math.min(...layoutNodes.map((n) => n.y - n.height / 2)) - FIT_PAD_Y;
    const maxY = box ? box.y + box.height + FIT_STROKE_PAD : Math.max(...layoutNodes.map((n) => n.y + n.height / 2)) + FIT_PAD_Y;
    const fit = bestFit(
      { w: stableSvgSize.width, h: stableSvgSize.height },
      { w: maxX - minX, h: maxY - minY },
      { top: FIT_GAP, right: FIT_GAP, bottom: FIT_GAP, left: FIT_GAP },
      fitAvoid,
      FIT_MAX_ZOOM,
    );
    const nz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fit.scale));
    const target = { zoom: nz, x: fit.x - minX * nz, y: fit.y - minY * nz };
    if (duration > 0) {
      viewGlide.start(viewRef.current, target, applyView, duration);
    } else {
      viewGlide.cancel();
      applyView(target);
    }
    revealModel();
  }, [layoutNodes, stableSvgSize, fitAvoid, viewGlide, applyView, revealModel]);
  // In the fit mode, fit whenever the layout, the box or a control changes.
  useEffect(() => {
    if (fitted) placeFitted(Math.max(0, fitGlideUntil.current - performance.now()));
  }, [fitted, placeFitted]);

  /**
   * Trackpad, pinch and touch, as on the other graph canvases (the shared
   * hook): two fingers move the model, a pinch or the mouse wheel zooms at the
   * pointer, two fingers on a touch screen do both. Dragging the background
   * stays as it is. The lock switches all of it off.
   */
  useCanvasGestures(svgRef, panLocked ? 'locked' : true, {
    ...lock.gestures,
    // A double-click fits the view, as the fit button.
    onDoubleClick: () => handleFit(),
    onPan: (dx, dy) => {
      viewGlide.cancel();
      setFitted(false);
      setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
    },
    onZoom: (scale, clientX, clientY) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      viewGlide.cancel();
      setFitted(false);
      const cursorX = clientX - rect.left;
      const cursorY = clientY - rect.top;
      setZoom((z) => {
        const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z * scale));
        setPan((p) => ({
          x: cursorX - (cursorX - p.x) * (newZoom / z),
          y: cursorY - (cursorY - p.y) * (newZoom / z),
        }));
        return newZoom;
      });
    },
    onMultiTouchStart: () => {
      isPanning.current = false;
    },
  });

  const zoomToCenter = (factor: number) => {
    if (!containerRef.current) return;
    setFitted(false);
    const rect = containerRef.current.getBoundingClientRect();
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;

    const from = viewRef.current;
    const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, from.zoom * factor));
    viewGlide.start(from, {
      zoom: newZoom,
      x: centerX - (centerX - from.x) * (newZoom / from.zoom),
      y: centerY - (centerY - from.y) * (newZoom / from.zoom),
    }, applyView);
  };

  const handleZoomIn = () => zoomToCenter(1.2);
  const handleZoomOut = () => zoomToCenter(1 / 1.2);
  /** Back to the fit mode. */
  const handleFit = () => {
    const duration = glideDuration();
    fitGlideUntil.current = performance.now() + duration;
    setFitted(true);
    placeFitted(duration);
  };

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (panLocked || e.button !== 0) return;
    viewGlide.cancel();
    isPanning.current = true;
    panStart.current = { x: e.clientX, y: e.clientY };
    panOrigin.current = { x: pan.x, y: pan.y };
  }, [pan, panLocked, viewGlide]);
  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isPanning.current) return;
    setFitted(false);
    setPan({ x: panOrigin.current.x + e.clientX - panStart.current.x, y: panOrigin.current.y + e.clientY - panStart.current.y });
  }, []);
  const handleMouseUp = useCallback(() => { isPanning.current = false; }, []);

  const handleNodeMouseDown = useCallback((e: React.MouseEvent<SVGGElement>, nodeId: string) => {
    if (e.button !== 0) return;
    const node = nodePos.get(nodeId);
    if (!node) return;

    e.preventDefault();
    e.stopPropagation();
    // Moving a node makes the arrangement the user's: the fit mode ends.
    setFitted(false);
    draggedNode.current = {
      id: nodeId,
      origin: { x: node.x, y: node.y },
      pointer: { x: e.clientX, y: e.clientY },
    };
    setDraggingNodeId(nodeId);
  }, [nodePos]);

  useEffect(() => {
    const handleWindowMouseMove = (e: MouseEvent) => {
      const drag = draggedNode.current;
      if (!drag) return;

      setManualNodePositions((positions) => {
        const next = new Map(positions);
        next.set(drag.id, {
          x: drag.origin.x + (e.clientX - drag.pointer.x) / zoom,
          y: drag.origin.y + (e.clientY - drag.pointer.y) / zoom,
        });
        return next;
      });
    };
    const handleWindowMouseUp = () => {
      draggedNode.current = null;
      setDraggingNodeId(null);
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [zoom]);

  // Expose controls
  useEffect(() => {
    onControlsReady?.({
      processAreaScale: zoom,
      onProcessAreaScaleChange: setZoom,
      autoZoomEnabled: !lock.locked,
      onAutoZoomToggle: () => setPanLocked((v) => !v),
      minScale: 0.15, maxScale: 5, scaleStep: 0.05,
    });
  }, [zoom, lock.locked, setPanLocked, onControlsReady]);

  const computedHeight = typeof height === 'number' ? `${height}px` : height;

  // ── Determine curvature per edge (same layer → curve, else straight) ─────────
  const edgeCurvatures = useMemo(() => {
    const layerOf = new Map<string, number>();
    layoutNodes.forEach((n) => {
      // Use y-position as proxy for layer index (higher y = deeper layer)
      layerOf.set(n.id, Math.round(n.y));
    });

    // Count parallel edges between same node pair (for offset)
    const pairCount = new Map<string, number>();
    const pairIndex = new Map<string, number>();
    for (const e of edges) {
      const key = [e.from, e.to].sort().join('↔');
      pairCount.set(key, (pairCount.get(key) ?? 0) + 1);
    }
    for (const e of edges) {
      const key = [e.from, e.to].sort().join('↔');
      const idx = pairIndex.get(key) ?? 0;
      pairIndex.set(key, idx + 1);
      const count = pairCount.get(key) ?? 1;
      const sameLayer = layerOf.get(e.from) === layerOf.get(e.to);
      // Curve same-layer edges or multi-edges, but keep precedes (I) edges direct.
      const baseCurve = e.relation === 'I' ? 0 : sameLayer ? 60 : count > 1 ? 40 : 0;
      const sign = idx % 2 === 0 ? 1 : -1;
      pairIndex.set(e.id, baseCurve * sign);
    }
    return pairIndex;
  }, [edges, layoutNodes]);

  // ── Annotations on hover ─────────────────────────────────────────────────────
  const annotations = rawData?.annotations;
  const annotationMap = useMemo(
    () => new Map((annotations?.relations ?? []).map((a): [string, TotemRelationAnnotation] => [`${a.from}→${a.to}`, a])),
    [annotations],
  );
  const [hovered, setHovered] = useState<(AnnotatedElement & { anchor: { x: number; y: number } }) | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const keepCard = useCallback(() => window.clearTimeout(hoverTimer.current), []);
  const closeCard = useCallback((delay = 0) => {
    window.clearTimeout(hoverTimer.current);
    if (delay > 0) hoverTimer.current = window.setTimeout(() => setHovered(null), delay);
    else setHovered(null);
  }, []);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  // The card stands at a point of the screen: once the view or the model moves, it would be off.
  useEffect(() => closeCard(), [zoom, pan, rawData, tau, closeCard]);
  useEffect(() => {
    if (!hovered) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeCard();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hovered, closeCard]);

  /** Props that make an SVG element show an annotation on hover and on keyboard focus. */
  const annotate = useCallback((element: AnnotatedElement, label: string) => {
    if (!annotationMap.has(`${element.from}→${element.to}`)) return {};
    return {
      role: 'button',
      tabIndex: 0,
      'aria-label': label,
      style: { cursor: 'help' },
      onMouseEnter: (e: React.MouseEvent) => {
        if (isPanning.current || draggedNode.current) return;
        const anchor = { x: e.clientX, y: e.clientY };
        window.clearTimeout(hoverTimer.current);
        hoverTimer.current = window.setTimeout(() => setHovered({ ...element, anchor }), CARD_OPEN_DELAY);
      },
      onMouseLeave: () => closeCard(CARD_CLOSE_DELAY),
      onFocus: (e: React.FocusEvent<SVGElement>) => {
        const box = e.currentTarget.getBoundingClientRect();
        window.clearTimeout(hoverTimer.current);
        setHovered({ ...element, anchor: { x: box.left + box.width / 2, y: box.top + box.height / 2 } });
      },
      onBlur: () => closeCard(),
    };
  }, [annotationMap, closeCard]);

  const cardContent = useMemo((): TotemAnnotationContent | null => {
    if (!hovered || !annotations) return null;
    const { kind, from, to, relation } = hovered;
    const annotation = annotationMap.get(`${from}→${to}`);
    if (!annotation) return null;
    const cardinality = (a: string, b: string) =>
      rawCardinalities.find((c) => c.from === a && c.to === b);
    if (kind === 'log') {
      return { kind, annotation, symbol: cardinality(from, to)?.log_cardinality ?? null };
    }
    if (kind === 'event') {
      const inverse = annotationMap.get(`${to}→${from}`);
      return {
        kind,
        directions: [annotation, ...(inverse ? [inverse] : [])].map((a) => ({
          annotation: a,
          symbol: cardinality(a.from, a.to)?.event_cardinality ?? null,
        })),
      };
    }
    const stat = rawData?.relations_stats?.find((s) => s.from === from && s.to === to);
    return {
      kind,
      annotation,
      relation,
      shares: stat?.tr_percentages ?? {},
      objectTypes: annotations.object_types,
    };
  }, [hovered, annotations, annotationMap, rawCardinalities, rawData]);

  // ── Render edges ─────────────────────────────────────────────────────────────
  const renderedEdges = useMemo(() => {
    const cardMap = new Map<string, TotemCardinality>();
    rawCardinalities.forEach((c) => cardMap.set(`${c.from}→${c.to}`, c));

    // Keep track of occupied space to avoid overlaps
    const occupiedRects: { x1: number; y1: number; x2: number; y2: number }[] = [];
    
    // Add all nodes as occupied
    layoutNodes.forEach(n => {
       occupiedRects.push({
         x1: n.x - n.width/2 - 10,
         y1: n.y - NODE_H/2 - 10,
         x2: n.x + n.width/2 + 10,
         y2: n.y + NODE_H/2 + 10
       });
    });

    function isOccupied(cx: number, cy: number, w: number, h: number) {
      const rx1 = cx - w/2;
      const ry1 = cy - h/2;
      const rx2 = cx + w/2;
      const ry2 = cy + h/2;
      return occupiedRects.some(r => !(rx2 < r.x1 || rx1 > r.x2 || ry2 < r.y1 || ry1 > r.y2));
    }

    const edgeData = edges.map((edge) => {
      const src = nodePos.get(edge.from);
      const tgt = nodePos.get(edge.to);
      if (!src || !tgt) return null;

      const curvature = edgeCurvatures.get(edge.id) ?? 0;
      const color = RELATION_COLOR[edge.relation] ?? '#64748b';
      const isParallel = edge.relation === 'P';
      const isInitiating = edge.relation === 'I';

      // Clip endpoints to node borders
      const srcPt = clipToBorder(src.x, src.y, tgt.x, tgt.y, src.width / 2 + 1, NODE_H / 2 + 1);
      const tgtPt = clipToBorder(tgt.x, tgt.y, src.x, src.y, tgt.width / 2 + 6, NODE_H / 2 + 6);

      const edgeDx = tgtPt.x - srcPt.x;
      const edgeDy = tgtPt.y - srcPt.y;
      const edgeLen = Math.sqrt(edgeDx * edgeDx + edgeDy * edgeDy) || 1;
      const perpX = -edgeDy / edgeLen;
      const perpY = edgeDx / edgeLen;

      const gapOffset = Math.min(6, edgeLen * 0.25);
      const tSource = gapOffset / edgeLen;
      const tTarget = 1 - tSource;
      const parallelSource = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, tSource);
      const parallelTarget = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, tTarget);

      const path = isParallel
        ? bezierPath(parallelSource.x, parallelSource.y, parallelTarget.x, parallelTarget.y, curvature * 0.8)
        : bezierPath(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature);
      const arrow = arrowPath(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, 9);

      // Stagger bubbles vertically based on horizontal angle to reduce overlap
      const bubbleT = 0.5 + (edgeDx / edgeLen) * 0.15;
      let midPt = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, bubbleT);

      // Angle parallel to the edge vector (same logic as TotemRelationEdge)
      const rawAngle = Math.atan2(edgeDy, edgeDx) * (180 / Math.PI);
      const flipped = rawAngle > 90 || rawAngle < -90;
      const bubbleAngle = flipped ? rawAngle + (rawAngle > 0 ? -180 : 180) : rawAngle;

      // Keep pill text placement matching the physical node placement when flipped
      const rawBubbleLabel = edge.bubbleLabel || '0|0';
      let bubbleLabel = rawBubbleLabel;
      if (rawBubbleLabel.includes('|')) {
        const parts = rawBubbleLabel.split('|');
        if (parts.length === 2) {
          const pillLeft = flipped ? parts[1] : parts[0];
          const pillRight = flipped ? parts[0] : parts[1];
          bubbleLabel = `${pillLeft}|${pillRight}`;
        }
      }

      const bubbleW = Math.max(40, estimateTextWidth(bubbleLabel, FONT_SIZE_BUBBLE) + 16);
      
      if (bubbleW > 0) {
        const shifts = [0.1, -0.1, 0.2, -0.2, 0.3, -0.3];
        let sIdx = 0;
        while (isOccupied(midPt.x, midPt.y, bubbleW, 24) && sIdx < shifts.length) {
          const testT = Math.max(0.15, Math.min(0.85, (0.5 + (edgeDx / edgeLen) * 0.15) + shifts[sIdx]));
          midPt = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, testT);
          sIdx++;
        }
        occupiedRects.push({
          x1: midPt.x - bubbleW/2,
          y1: midPt.y - 12,
          x2: midPt.x + bubbleW/2,
          y2: midPt.y + 12,
        });
      }

      // Source and target label positions
      let srcT = 0.22;
      let tgtT = 0.78;
      let srcL = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, srcT);
      let tgtL = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, tgtT);
      
      let srcPerpSign = 1;
      let tgtPerpSign = 1;

      let srcLText = { x: srcL.x + perpX * 12 * srcPerpSign, y: srcL.y + perpY * 12 * srcPerpSign };
      const srcW = edge.sourceLabel ? estimateTextWidth(edge.sourceLabel, FONT_SIZE_LABEL) + 10 : 0;
      if (srcW > 0) {
         if (isOccupied(srcLText.x, srcLText.y, srcW, 16)) {
            srcPerpSign = -1; // try other side
            srcLText = { x: srcL.x + perpX * 12 * srcPerpSign, y: srcL.y + perpY * 12 * srcPerpSign };
            if (isOccupied(srcLText.x, srcLText.y, srcW, 16)) {
               // try sliding
               const shifts = [0.05, -0.05, 0.1, -0.1, 0.15, -0.15];
               let sIdx = 0;
               while (isOccupied(srcLText.x, srcLText.y, srcW, 16) && sIdx < shifts.length) {
                 srcT = Math.max(0.05, Math.min(0.95, 0.22 + shifts[sIdx]));
                 srcL = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, srcT);
                 srcPerpSign = 1;
                 srcLText = { x: srcL.x + perpX * 12 * srcPerpSign, y: srcL.y + perpY * 12 * srcPerpSign };
                 if (!isOccupied(srcLText.x, srcLText.y, srcW, 16)) break;
                 srcPerpSign = -1;
                 srcLText = { x: srcL.x + perpX * 12 * srcPerpSign, y: srcL.y + perpY * 12 * srcPerpSign };
                 sIdx++;
               }
            }
         }
         occupiedRects.push({ x1: srcLText.x - srcW/2, y1: srcLText.y - 8, x2: srcLText.x + srcW/2, y2: srcLText.y + 8 });
      }

      let tgtLText = { x: tgtL.x + perpX * 12 * tgtPerpSign, y: tgtL.y + perpY * 12 * tgtPerpSign };
      const tgtW = edge.targetLabel ? estimateTextWidth(edge.targetLabel, FONT_SIZE_LABEL) + 10 : 0;
      if (tgtW > 0) {
         if (isOccupied(tgtLText.x, tgtLText.y, tgtW, 16)) {
            tgtPerpSign = -1; // try other side
            tgtLText = { x: tgtL.x + perpX * 12 * tgtPerpSign, y: tgtL.y + perpY * 12 * tgtPerpSign };
            if (isOccupied(tgtLText.x, tgtLText.y, tgtW, 16)) {
               // try sliding
               const shifts = [0.05, -0.05, 0.1, -0.1, 0.15, -0.15];
               let sIdx = 0;
               while (isOccupied(tgtLText.x, tgtLText.y, tgtW, 16) && sIdx < shifts.length) {
                 tgtT = Math.max(0.05, Math.min(0.95, 0.78 + shifts[sIdx]));
                 tgtL = bezierPoint(srcPt.x, srcPt.y, tgtPt.x, tgtPt.y, curvature, tgtT);
                 tgtPerpSign = 1;
                 tgtLText = { x: tgtL.x + perpX * 12 * tgtPerpSign, y: tgtL.y + perpY * 12 * tgtPerpSign };
                 if (!isOccupied(tgtLText.x, tgtLText.y, tgtW, 16)) break;
                 tgtPerpSign = -1;
                 tgtLText = { x: tgtL.x + perpX * 12 * tgtPerpSign, y: tgtL.y + perpY * 12 * tgtPerpSign };
                 sIdx++;
               }
            }
         }
         occupiedRects.push({ x1: tgtLText.x - tgtW/2, y1: tgtLText.y - 8, x2: tgtLText.x + tgtW/2, y2: tgtLText.y + 8 });
      }

      return { edge, path, color, isParallel, isInitiating, srcPt, tgtPt, arrow, midPt, srcLText, tgtLText, srcW, tgtW, perpX, perpY, parallelSource, parallelTarget, bubbleWidth: bubbleW, bubbleLabel, bubbleAngle };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item));

    return (
      <>
        {/* Pass 1: Render all arcs so they sit behind decorations */}
        {edgeData.map((d) => (
          <path
            key={`path-${d.edge.id}`}
            d={d.path}
            stroke={d.color}
            strokeWidth={d.isParallel ? 1.2 : 1.5}
            fill="none"
          />
        ))}

        {/* Wide invisible arcs, below the decorations, to hover the temporal relation */}
        {edgeData.map((d) => (
          <path
            key={`hit-${d.edge.id}`}
            data-annotation="temporal"
            d={d.path}
            stroke="transparent"
            strokeWidth={ARC_HIT_WIDTH}
            fill="none"
            pointerEvents="stroke"
            {...annotate(
              { kind: 'temporal', from: d.edge.from, to: d.edge.to, relation: d.edge.relation },
              `Temporal relation of ${d.edge.from} and ${d.edge.to}`,
            )}
          />
        ))}

        {/* Pass 2: Render all terminators, text, and bubbles on top */}
        {edgeData.map((d) => (
          <g key={`dec-${d.edge.id}`}>
            {/* During (D): the box sits next to the containing target type. */}
            {d.edge.relation === 'D' && (
              <rect
                x={d.tgtPt.x - SQUARE_SIZE / 2}
                y={d.tgtPt.y - SQUARE_SIZE / 2}
                width={SQUARE_SIZE}
                height={SQUARE_SIZE}
                fill={d.color}
                pointerEvents="none"
              />
            )}

            {/* Precedes (I): a triangle points toward the later target type. */}
            {d.isInitiating && <path d={d.arrow} fill={d.color} pointerEvents="none" />}

            {/* Parallel (P): double tee markers at both ends form the paper's || relation. */}
            {d.isParallel && (
              <g pointerEvents="none">
                <line x1={d.srcPt.x + d.perpX * 7} y1={d.srcPt.y + d.perpY * 7} x2={d.srcPt.x - d.perpX * 7} y2={d.srcPt.y - d.perpY * 7} stroke={d.color} strokeWidth={4.5} strokeLinecap="butt" />
                <line x1={d.parallelSource.x + d.perpX * 7} y1={d.parallelSource.y + d.perpY * 7} x2={d.parallelSource.x - d.perpX * 7} y2={d.parallelSource.y - d.perpY * 7} stroke={d.color} strokeWidth={4.5} strokeLinecap="butt" />
                <line x1={d.parallelTarget.x + d.perpX * 7} y1={d.parallelTarget.y + d.perpY * 7} x2={d.parallelTarget.x - d.perpX * 7} y2={d.parallelTarget.y - d.perpY * 7} stroke={d.color} strokeWidth={4.5} strokeLinecap="butt" />
                <line x1={d.tgtPt.x + d.perpX * 7} y1={d.tgtPt.y + d.perpY * 7} x2={d.tgtPt.x - d.perpX * 7} y2={d.tgtPt.y - d.perpY * 7} stroke={d.color} strokeWidth={4.5} strokeLinecap="butt" />
              </g>
            )}

            {/* Source label offset perpendicularly */}
            {d.edge.sourceLabel && (
              <g
                data-annotation="log"
                {...annotate(
                  { kind: 'log', from: d.edge.to, to: d.edge.from, relation: d.edge.relation },
                  `Log cardinality from ${d.edge.to} to ${d.edge.from}`,
                )}
              >
                <rect
                  x={d.srcLText.x - d.srcW / 2}
                  y={d.srcLText.y - LABEL_HIT_HEIGHT / 2}
                  width={d.srcW}
                  height={LABEL_HIT_HEIGHT}
                  fill="transparent"
                />
                <text
                  x={d.srcLText.x}
                  y={d.srcLText.y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={FONT_SIZE_LABEL}
                  fontFamily={NODE_FONT_FAMILY}
                  fontWeight="600"
                  fill={d.color}
                >
                  {d.edge.sourceLabel}
                </text>
              </g>
            )}

            {/* Target label offset perpendicularly */}
            {d.edge.targetLabel && (
              <g
                data-annotation="log"
                {...annotate(
                  { kind: 'log', from: d.edge.from, to: d.edge.to, relation: d.edge.relation },
                  `Log cardinality from ${d.edge.from} to ${d.edge.to}`,
                )}
              >
                <rect
                  x={d.tgtLText.x - d.tgtW / 2}
                  y={d.tgtLText.y - LABEL_HIT_HEIGHT / 2}
                  width={d.tgtW}
                  height={LABEL_HIT_HEIGHT}
                  fill="transparent"
                />
                <text
                  x={d.tgtLText.x}
                  y={d.tgtLText.y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={FONT_SIZE_LABEL}
                  fontFamily={NODE_FONT_FAMILY}
                  fontWeight="600"
                  fill={d.color}
                >
                  {d.edge.targetLabel}
                </text>
              </g>
            )}

            {/* Midpoint oval (event cardinalities of both directions) aligned with line direction */}
            {d.bubbleLabel && (
              <g
                data-annotation="event"
                transform={`rotate(${d.bubbleAngle}, ${d.midPt.x}, ${d.midPt.y})`}
                {...annotate(
                  { kind: 'event', from: d.edge.from, to: d.edge.to, relation: d.edge.relation },
                  `Event cardinality of ${d.edge.from} and ${d.edge.to}`,
                )}
              >
                <ellipse
                  cx={d.midPt.x}
                  cy={d.midPt.y}
                  rx={d.bubbleWidth / 2}
                  ry={OVAL_RY}
                  fill="#ffffff"
                  stroke={d.color}
                  strokeWidth={1.2}
                />
                <text
                  x={d.midPt.x}
                  y={d.midPt.y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={FONT_SIZE_BUBBLE}
                  fontFamily={NODE_FONT_FAMILY}
                  fontWeight="600"
                  fill={d.color}
                >
                  {d.bubbleLabel}
                </text>
              </g>
            )}
          </g>
        ))}
      </>
    );
  }, [edges, nodePos, edgeCurvatures, rawCardinalities, annotate]);

  // ── Render nodes ─────────────────────────────────────────────────────────────
  const renderedNodes = useMemo(() =>
    layoutNodes.map((n) => (
      <g
        key={n.id}
        transform={`translate(${n.x - n.width / 2}, ${n.y - NODE_H / 2})`}
        onMouseDown={(e) => handleNodeMouseDown(e, n.id)}
        style={{ cursor: draggingNodeId === n.id ? 'grabbing' : 'grab' }}
      >
        <rect
          width={n.width}
          height={NODE_H}
          rx={NODE_R}
          ry={NODE_R}
          fill={n.color}
          stroke="rgba(0,0,0,0.15)"
          strokeWidth={1}
        />
        <text
          x={n.width / 2}
          y={NODE_H / 2}
          textAnchor="middle"
          dominantBaseline="middle"
          fontSize={FONT_SIZE_NODE}
          fontWeight={700}
          fontFamily={NODE_FONT_FAMILY}
          fill={n.textColor}
        >
          {n.id}
        </text>
      </g>
    )),
    [layoutNodes, handleNodeMouseDown, draggingNodeId],
  );

  // ── Legend ───────────────────────────────────────────────────────────────────
  // ── Core visualizer ──────────────────────────────────────────────────────────
  const core = (
    <>
    <div
      ref={containerRef}
      // The box in which the fit looks for the controls (data-fit-avoid).
      data-canvas-shell
      style={{
        position: 'relative',
        width: '100%',
        height: computedHeight,
        background: '#ffffff',
        overflow: 'hidden',
        cursor: panLocked ? 'default' : isPanning.current ? 'grabbing' : 'grab',
      }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      <CanvasLockHint hint={lock.hint} />

      {/* Empty state */}
      {!eventLogId && (
        <VisualizerEmptyState
          label="TOTeM Miner"
          message="Select an event log to discover its TOTeM model."
        />
      )}

      {/* Error */}
      {error && (
        <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 30, background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '8px 14px', color: '#991b1b', fontSize: 13, whiteSpace: 'nowrap' }}>
          {error}
        </div>
      )}

      {/* Loading */}
      {(loading || !stableSvgSize) && (
        <WidgetStatus
          kind="running"
          overlay
          label="Discovering TOTeM model…"
          fileId={eventLogId}
          urlIncludes="/discover_totem/"
          cancellable
        />
      )}

      {/* SVG graph */}
      <svg
        ref={svgRef}
        width={svgSize.width}
        height={svgSize.height}
        style={{ display: 'block', userSelect: 'none', ...fadeInStyle(awaitingFit) }}
      >
        <defs>
          <style>{`@keyframes totem-spin { to { transform: rotate(360deg); } }`}</style>
        </defs>
        <g ref={contentRef} transform={`translate(${pan.x},${pan.y}) scale(${zoom})`}>
          {renderedEdges}
          {renderedNodes}
        </g>
      </svg>

      {/* The card's title (with its filters), top left as on the other canvases. */}
      {title && (
        <div
          data-fit-avoid="header"
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          style={{ position: 'absolute', top: 16, left: 16, zIndex: 15, maxWidth: 'calc(100% - 32px)', cursor: 'default' }}
        >
          {title}
        </div>
      )}

      {/* The shared control pill, movable: zoom, fit and lock first, then the
          card's own controls. Only with a result, or after an error (the τ
          slider of the analysis page is in it): before that there is nothing to zoom. */}
      {(rawData || error) && (
      <ControlPill spots={TOTEM_PILL_SPOTS} storageKey={embedded ? 'totemminer:embedded' : 'totemminer'} onRegionChange={setPillRegion}>
        <Button type="button" variant="outline" size="icon" onClick={handleZoomIn} className="rounded-full h-9 w-9" title="Zoom in">
          <Plus className="h-4 w-4" />
        </Button>
        <Button type="button" variant="outline" size="icon" onClick={handleZoomOut} className="rounded-full h-9 w-9" title="Zoom out">
          <Minus className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          // Grey while the view follows the fit; zooming, panning or dragging a node ends it.
          variant={fitted ? 'secondary' : 'outline'}
          size="icon"
          onClick={handleFit}
          className="rounded-full h-9 w-9"
          title={fitted ? 'Fitted to view: follows the panels until you zoom or pan' : 'Fit to view'}
          aria-label="Fit to view"
          aria-pressed={fitted}
        >
          <Scan className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant={lock.locked ? 'secondary' : 'outline'}
          size="icon"
          onClick={() => setPanLocked((v) => !v)}
          className="rounded-full h-9 w-9"
          title={lockButtonTitle(lock.locked)}
          aria-label={lock.locked ? 'Unlock interactions' : 'Lock interactions'}
          aria-pressed={lock.locked}
        >
          {lock.locked ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
        </Button>
        {pillExtras}
      </ControlPill>
      )}

      {/* Legend — bottom right */}
    </div>
    {hovered && cardContent && (
      <TotemAnnotationCard
        content={cardContent}
        anchor={hovered.anchor}
        typeColors={colorMap}
        onPointerEnter={keepCard}
        onPointerLeave={() => closeCard(CARD_CLOSE_DELAY)}
      />
    )}
    </>
  );

  if (embedded) return core;

  return (
    <Card className="@container/card w-full flex flex-col">
      <CardHeader className="items-center relative z-10 justify-between flex-shrink-0">
        <CardTitle>TOTeM Model</CardTitle>
        <CardAction className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleRelayout} disabled={!eventLogId} className="flex items-center gap-2">
            <RefreshCcw className="h-4 w-4" />
            Relayout
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="p-0 flex-1 min-h-0">{core}</CardContent>
    </Card>
  );
}

export default TotemMinerVisualizer;
