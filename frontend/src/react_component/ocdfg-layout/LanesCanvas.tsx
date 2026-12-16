/**
 * The lanes style's canvas: the SVG of a lanes layout (layout.ts). Draws
 * exactly what the layout computed, so every routing/port/arrow variant is
 * visible as is. Supports pan & zoom
 * (interactive mode) or a fixed fit (thumbnails in the gallery).
 */
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { backgroundForTypes, textColorForBackground } from '@/utils/objectColors';
import { HoverTooltip, type TooltipRow } from '../MetricTooltip';
import { useCanvasGestures } from '@/components/canvas/useCanvasGestures';
import type { CanvasLock } from '@/components/canvas/useCanvasLock';
import { bestFit, type FitRect } from './fitMargins';
import { createViewGlide } from '@/components/canvas/viewGlide';
import { fadeInStyle } from '@/components/canvas/fadeIn';
import { dist, pathD, pointAt, polylineLength, trimEnd } from './geometry';
import { arcKey, DIMMED_ARC_OPACITY } from './tokenAnimation';
import { FOCUS_FADE, graphFocus, useFocusTarget, type FocusTarget, type GraphFocus } from './hoverFocus';
import type { ArcDeviation, LayoutOptions, LayoutResult, PlacedNode, Pt, RoutedArc, SelfLoop } from './types';

export interface LanesCanvasHandle {
  fit: () => void;
  zoom: (factor: number) => void;
  svg: () => SVGSVGElement | null;
}

export type ViewBox = { x: number; y: number; w: number; h: number };

interface LanesCanvasProps {
  result: LayoutResult;
  /** Controlled view (e.g. zoom shared between gallery cells). */
  view?: ViewBox | null;
  onViewChange?: (view: ViewBox) => void;
  options: LayoutOptions;
  colors: Record<string, string>;
  interactive?: boolean;
  /** Pan and zoom with mouse/wheel (hover highlighting works either way). */
  panZoom?: boolean;
  /** The host's lock (useCanvasLock): while it holds, the page scrolls over the graph unless ⌘/Ctrl is held. A double-click fits the view. */
  lockGestures?: CanvasLock['gestures'];
  /** Layer above the graph for the token animation (drawn into by AnimationPanel). */
  tokenLayerRef?: React.Ref<SVGGElement>;
  /** The animation's layer above the nodes (the start and end places' flashes, lanesFlashes). */
  pulseLayerRef?: React.Ref<SVGGElement>;
  /** Pointing at things highlights their connections (off while recording a video). */
  hoverFocus?: boolean;
  /** Fade the arcs (token animation running), so the tokens stand out. */
  dimArcs?: boolean;
  /** The arcs kept in view while pointing at something (hoverFocus; null: all), so the tokens on the others fade. */
  onFocusChange?: (arcs: ReadonlySet<string> | null) => void;
  /** Screen space (px) kept free around the graph when fitting, e.g. for a legend. */
  fitPadding?: Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>;
  /** Controls on the canvas (px boxes) the fit keeps the graph clear of, each on its best side. */
  fitAvoid?: FitRect[];
  /** Largest zoom used when fitting a small graph. */
  maxFitScale?: number;
  /** Changes of this key re-fit the view even after the user panned/zoomed. */
  fitKey?: string;
  /**
   * Whether the view follows the fit: true until the user zooms or pans, then
   * false until `fit()` (or a new `fitKey`). While it is true, a changed
   * `fitPadding` or box size re-fits the view.
   */
  onFittedChange?: (fitted: boolean) => void;
  highlightType?: string | null;
  /** The host's fade-in (fadeIn): hidden while true, fading in after; unset, no fade. */
  fadeHidden?: boolean;
  /** Called once the box is measured and the view fitted to it. */
  onSized?: () => void;
  /**
   * How hard the conformance deviations are pushed forward.
   *
   * - `none` — every arc in its object type's colour (the discovery views).
   * - `greyscale` — the model in grey, deviations in bright colour.
   *
   * Under `greyscale` the deviations also sit outside the layer the token
   * animation fades, so pressing play dims the model and leaves them at full
   * strength.
   */
  deviationEmphasis?: 'none' | 'greyscale';
  className?: string;
}

/** What pointing at `h` focuses: a start or end stands for its object type's route; a self loop just for itself. */
function focusTargetOf(h: NonNullable<Hover>): FocusTarget {
  if (h.kind === 'arc') return { kind: 'arc', id: h.arc.id };
  if (h.kind === 'selfLoop') return { kind: 'loop', id: h.loop.node, type: h.loop.type };
  const n = h.node;
  return n.kind === 'activity' ? { kind: 'station', id: n.id } : { kind: 'type', type: n.objectType ?? n.types[0] };
}

/** Hovered element and the pointer position (viewport coordinates). */
type Hover =
  | { kind: 'arc'; arc: RoutedArc; x: number; y: number }
  | { kind: 'selfLoop'; loop: SelfLoop; x: number; y: number }
  | { kind: 'node'; node: PlacedNode; x: number; y: number }
  | null;

const PAD = 36;

/** The view zoomed by `factor` (below 1: closer) around a point, the view's centre by default. */
function zoomedView(v: ViewBox, factor: number, cx?: number, cy?: number): ViewBox {
  const px = cx ?? v.x + v.w / 2;
  const py = cy ?? v.y + v.h / 2;
  const w = Math.min(20000, Math.max(40, v.w * factor));
  const h = (v.h * w) / v.w;
  return { x: px - ((px - v.x) * w) / v.w, y: py - ((py - v.y) * h) / v.h, w, h };
}
/** Pointer movement (px) from which pressing and moving counts as panning. */
const DRAG_THRESHOLD = 3;
/** `#rrggbb` -> [r, g, b]; anything unparseable falls back to slate. */
function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [100, 116, 139];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (r: number, g: number, b: number) =>
  '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** Perceptual grey of a colour, so the model reads as "pushed back". */
function toGrey(hex: string): string {
  const [r, g, b] = parseHex(hex);
  // Rec. 601 luma, then lifted towards white so greys stay light enough to
  // sit under the deviations rather than compete with them.
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const lifted = y + (255 - y) * 0.45;
  return toHex(lifted, lifted, lifted);
}

/**
 * A punchier version of a palette colour, for the deviations. The plain
 * palette is tuned to sit calmly among many arcs; against a grey model it
 * reads as dim, so saturation is pushed up and the lightness pulled into a
 * narrow, vivid band.
 */
function vivid(hex: string): string {
  const [r, g, b] = parseHex(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let sat = 0;
  if (d !== 0) {
    sat = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s2 = Math.min(1, sat * 1.25 + 0.08);
  const l2 = Math.min(0.55, Math.max(0.42, l));

  const c = (1 - Math.abs(2 * l2 - 1)) * s2;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l2 - c / 2;
  const [rr, gg, bb] =
    h < 60 ? [c, x, 0]
    : h < 120 ? [x, c, 0]
    : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c]
    : h < 300 ? [x, 0, c]
    : [c, 0, x];
  return toHex((rr + m) * 255, (gg + m) * 255, (bb + m) * 255);
}

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

const LanesCanvas = forwardRef<LanesCanvasHandle, LanesCanvasProps>(function LanesCanvas(
  {
    result,
    options,
    colors,
    interactive = true,
    panZoom = interactive,
    lockGestures,
    tokenLayerRef,
    pulseLayerRef,
    hoverFocus = true,
    dimArcs = false,
    onFocusChange,
    deviationEmphasis = 'none',
    fitPadding,
    fitAvoid,
    maxFitScale = 1.6,
    fitKey,
    onFittedChange,
    highlightType = null,
    fadeHidden,
    onSized,
    className,
    view: controlledView,
    onViewChange,
  },
  ref,
) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const gid = useId().replace(/:/g, '');
  // Container size, to fit with padding in screen pixels.
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setSize((prev) => (prev.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight }));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const padKey = JSON.stringify(fitPadding ?? {});
  const avoidKey = JSON.stringify(fitAvoid ?? []);
  const fitBox = useMemo(() => {
    const b = result.bounds;
    if (!Number.isFinite(b.minX)) return { x: -100, y: -100, w: 200, h: 200 };
    const bw = Math.max(40, b.maxX - b.minX);
    const bh = Math.max(40, b.maxY - b.minY);
    if (size.w < 40 || size.h < 40) {
      return { x: b.minX - PAD, y: b.minY - PAD, w: bw + 2 * PAD, h: bh + 2 * PAD };
    }
    const p = { top: PAD / 2, right: PAD / 2, bottom: PAD / 2, left: PAD / 2, ...JSON.parse(padKey) };
    // As large as the free room allows, clear of the controls (see bestFit).
    const fit = bestFit(size, { w: bw, h: bh }, p, JSON.parse(avoidKey) as FitRect[], maxFitScale);
    return { x: b.minX - fit.x / fit.scale, y: b.minY - fit.y / fit.scale, w: size.w / fit.scale, h: size.h / fit.scale };
  }, [result.bounds, size, padKey, avoidKey, maxFitScale]);
  const [ownView, setOwnView] = useState(fitBox);
  const view = controlledView ?? ownView;
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = useCallback(
    (next: ViewBox | ((v: ViewBox) => ViewBox)) => {
      const v = typeof next === 'function' ? next(viewRef.current) : next;
      if (onViewChange) onViewChange(v);
      else setOwnView(v);
    },
    [onViewChange],
  );
  // The fit mode: the view follows the fit until the user zooms or pans.
  const userMoved = useRef(false);
  const onFittedChangeRef = useRef(onFittedChange);
  onFittedChangeRef.current = onFittedChange;
  const setUserMoved = useCallback((moved: boolean) => {
    if (userMoved.current === moved) return;
    userMoved.current = moved;
    onFittedChangeRef.current?.(!moved);
  }, []);
  const lastFitKey = useRef(fitKey);

  // The zoom and fit buttons glide there (viewGlide); the wheel, a pinch and
  // dragging stay immediate and stop a glide still running.
  const glide = useMemo(() => createViewGlide(), []);
  useEffect(() => () => glide.cancel(), [glide]);

  useEffect(() => {
    if (lastFitKey.current !== fitKey) {
      lastFitKey.current = fitKey;
      setUserMoved(false);
    }
    if (!onViewChange && (!userMoved.current || !interactive)) {
      // A new fit (a box or panel change) replaces a fit glide still on its way.
      glide.cancel();
      setOwnView(fitBox);
    }
  }, [fitBox, fitKey, interactive, onViewChange, setUserMoved, glide]);

  // Measured and fitted to the box: the host may show a graph it held back (fadeIn).
  const onSizedRef = useRef(onSized);
  onSizedRef.current = onSized;
  useEffect(() => {
    if (size.w >= 40 && size.h >= 40) onSizedRef.current?.();
  }, [size]);

  const scaleOf = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return 1;
    return Math.max(view.w / Math.max(1, el.clientWidth), view.h / Math.max(1, el.clientHeight));
  }, [view]);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    glide.cancel();
    setView((v: ViewBox) => zoomedView(v, factor, cx, cy));
    setUserMoved(true);
  }, [glide, setView, setUserMoved]);

  useImperativeHandle(ref, () => ({
    fit: () => {
      setUserMoved(false);
      glide.start(viewRef.current, fitBox, setView);
    },
    zoom: (f) => {
      glide.start(viewRef.current, zoomedView(viewRef.current, f), setView);
      setUserMoved(true);
    },
    svg: () => svgRef.current,
  }), [fitBox, glide, setView, setUserMoved]);

  // Trackpad, pinch, mouse wheel and two-finger touch (shared with the other
  // canvases): two fingers move, a pinch or the mouse wheel zooms at the
  // pointer. Either ends the fit mode, like the zoom buttons and dragging.
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; panning: boolean } | null>(null);
  // State, not just the ref: the cursor must open again as soon as the drag ends.
  const [grabbing, setGrabbing] = useState(false);
  useCanvasGestures(svgRef, panZoom ? true : lockGestures ? 'locked' : false, {
    ...lockGestures,
    // With the host's controls: a double-click fits the view, as the fit button.
    onDoubleClick: lockGestures
      ? () => {
          setUserMoved(false);
          glide.start(viewRef.current, fitBox, setView);
        }
      : undefined,
    onPan: (dx, dy) => {
      glide.cancel();
      const s = scaleOf();
      setView((v: ViewBox) => ({ ...v, x: v.x - dx * s, y: v.y - dy * s }));
      setUserMoved(true);
    },
    onZoom: (scale, clientX, clientY) => {
      const el = svgRef.current;
      const ctm = el?.getScreenCTM();
      let p: { x?: number; y?: number } = {};
      if (el && ctm) {
        const pt = el.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        p = pt.matrixTransform(ctm.inverse());
      }
      zoomAt(1 / scale, p.x, p.y);
    },
    // Two fingers: they move and zoom; the one-finger drag stops.
    onMultiTouchStart: () => {
      drag.current = null;
      setGrabbing(false);
    },
  });

  const onPointerDown = (e: React.PointerEvent) => {
    // Grab and move with the mouse or one finger; a second finger is a gesture.
    if (!panZoom || e.button !== 0 || (e.pointerType === 'touch' && !e.isPrimary)) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    glide.cancel();
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, panning: false };
    setGrabbing(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const d = drag.current;
    // A click that wobbles a few pixels is no pan (and keeps the fit).
    if (!d.panning && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) < DRAG_THRESHOLD) return;
    d.panning = true;
    const s = scaleOf();
    setView((v: ViewBox) => ({ ...v, x: d.vx - (e.clientX - d.x) * s, y: d.vy - (e.clientY - d.y) * s }));
    setUserMoved(true);
  };
  const onPointerUp = () => {
    drag.current = null;
    setGrabbing(false);
  };

  const [hover, setHover] = useState<Hover>(null);
  const relPos = (e: React.MouseEvent) => ({ x: e.clientX, y: e.clientY });

  // Hovering a lane title highlights that object type, like the legend does.
  const [laneHover, setLaneHover] = useState<string | null>(null);
  const activeType = laneHover ?? highlightType;
  // What stays in view while pointing at something: the metro map's rules
  // (hoverFocus), shared with it. Not while dragging the view; the
  // highlighted type when nothing is pointed at.
  const [target, pointAt] = useFocusTarget();
  const onHover = (h: Hover) => {
    setHover(h);
    pointAt(h ? focusTargetOf(h) : null);
  };
  const focusGraph = useMemo(() => ({ arcs: result.arcs, stations: result.nodes }), [result.arcs, result.nodes]);
  const focus = useMemo<GraphFocus | null>(() => {
    if (hoverFocus && target && !grabbing) return graphFocus(focusGraph, target);
    return activeType ? graphFocus(focusGraph, { kind: 'type', type: activeType }) : null;
  }, [hoverFocus, target, grabbing, focusGraph, activeType]);
  /** A self loop stays with its node and type; pointing at a node keeps only that node's loops. */
  const keepsLoop = useCallback(
    (s: SelfLoop) =>
      !focus || ((focus.stations.get(s.node)?.has(s.type) ?? false) && (focus.primary.size === 0 || focus.primary.has(s.node))),
    [focus],
  );
  // The arcs kept in view, for the token animation (its tokens fade like the arcs; self loops carry tokens too).
  useEffect(() => {
    if (!onFocusChange) return;
    if (!focus) return onFocusChange(null);
    const kept = new Set(focus.arcs);
    for (const s of result.selfLoops) if (keepsLoop(s)) kept.add(arcKey(s.node, s.node, s.type));
    onFocusChange(kept);
  }, [focus, keepsLoop, result.selfLoops, onFocusChange]);
  const arcById = useMemo(() => new Map(result.arcs.map((a) => [a.id, a])), [result.arcs]);

  const dimArc = (a: RoutedArc) => focus !== null && !focus.arcs.has(a.id);
  const dimNode = (n: PlacedNode) => focus !== null && !focus.stations.has(n.id);
  /** Trunks and junctions of merge points follow the arcs they join. */
  const dimJoined = (arcIds: string[]) => arcIds.every((id) => {
    const a = arcById.get(id);
    return !a || dimArc(a);
  });

  const baseColor = (t: string) => colors[t] ?? '#64748b';
  /** Colour of the model itself, pushed back in the emphasis modes. */
  const color =
    deviationEmphasis === 'greyscale' ? (t: string) => toGrey(baseColor(t)) : baseColor;
  /** Deviations keep the object-type colour, brightened so they carry. */
  const deviationColor =
    deviationEmphasis === 'none' ? baseColor : (t: string) => vivid(baseColor(t));
  const emphasised = deviationEmphasis !== 'none';
  const isDeviation = (a: { deviation?: unknown }) => a.deviation !== undefined;
  const modelArcs = emphasised ? result.arcs.filter((a) => !isDeviation(a)) : result.arcs;
  const deviationArcs = emphasised ? result.arcs.filter(isDeviation) : [];
  const modelLoops = emphasised
    ? result.selfLoops.filter((l) => !isDeviation(l))
    : result.selfLoops;
  const deviationLoops = emphasised ? result.selfLoops.filter(isDeviation) : [];
  const o = options;

  // The open hand only on the background, where grabbing is what one does:
  // over lines and nodes the arrow, whose tip points exactly (the hand's
  // middle can't tell two neighbouring lines apart). While dragging, the
  // closed hand everywhere.
  const itemCursor = grabbing ? 'inherit' : 'default';

  /** One self loop; `fullStrength` for a deviation drawn above the pushed-back model. */
  const renderSelfLoop = (s: SelfLoop, i: number, colorFn: (t: string) => string, fullStrength = false) => {
    const c = colorFn(s.type);
    const dim = !keepsLoop(s);
    // The same hover box as the other arcs.
    const hoverProps = {
      onMouseEnter: (e: React.MouseEvent) => onHover({ kind: 'selfLoop', loop: s, ...relPos(e) }),
      onMouseLeave: () => onHover(null),
    };
    if (s.style === 'badge') {
      return (
        <g key={`self-${i}`} opacity={dim ? 0.2 : 1} style={FOCUS_FADE} data-self-loop={`${s.node}@${s.type}`} {...hoverProps}>
          <circle cx={s.center.x} cy={s.center.y} r={s.radius} fill="#ffffff" stroke={c} strokeWidth={1.6} />
          <text x={s.center.x} y={s.center.y + 0.5} textAnchor="middle" dominantBaseline="middle" fontSize={10} fontWeight={700} fill={c} pointerEvents="none">
            ↻
          </text>
        </g>
      );
    }
    const head = arrowHead(s.points, s.width, o);
    const pts = head ? trimEnd(s.points, head.trim) : s.points;
    return (
      <g key={`self-${i}`} opacity={dim ? 0.15 : fullStrength ? 1 : o.arcOpacity} style={FOCUS_FADE} data-self-loop={`${s.node}@${s.type}`} {...hoverProps}>
        {o.arcHalo && <path d={pathD(s.points)} fill="none" stroke="#fff" strokeWidth={s.width + 3} />}
        <path
          d={pathD(pts)}
          fill="none"
          stroke={c}
          strokeWidth={s.width}
          strokeLinecap="round"
          strokeDasharray={
            s.deviation?.kind === 'logMove'
              ? `${Math.max(1.5, s.width * 0.9)} ${Math.max(2.5, s.width * 1.6)}`
              : undefined
          }
        />
        {head && <HeadShape head={head} color={c} width={s.width} />}
        {/* A deviating self loop carries its object count, like the
            deviation arcs do; without it the loop says only "something
            repeated here", not how often. */}
        {s.deviation && (
          <text
            x={s.center.x}
            y={s.center.y}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={10}
            fontWeight={700}
            stroke="var(--background, #ffffff)"
            strokeWidth={3}
            paintOrder="stroke"
            fill={c}
            pointerEvents="none"
          >
            {s.deviation.objects.toLocaleString()}
          </text>
        )}
        {/* A wider invisible hit area, so the thin loop is easy to hover. */}
        <path d={pathD(s.points)} fill="none" stroke="transparent" strokeWidth={s.width + 8} pointerEvents="stroke" />
      </g>
    );
  };

  return (
    <div ref={wrapRef} className={`relative h-full w-full overflow-hidden ${className ?? ''}`}>
      <svg
        ref={svgRef}
        xmlns="http://www.w3.org/2000/svg"
        width="100%"
        height="100%"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ cursor: panZoom ? (grabbing ? 'grabbing' : 'grab') : 'default', fontFamily: FONT, background: '#ffffff', touchAction: panZoom ? 'none' : 'auto', ...(fadeHidden === undefined ? {} : fadeInStyle(fadeHidden)) }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerUp}
        role="img"
        aria-label="OC-DFG layout"
      >
        <defs>
          {o.nodeStyle === 'gradient' &&
            result.nodes
              .filter((n) => n.kind === 'activity' && n.types.length > 1)
              .map((n) => (
                <linearGradient key={n.id} id={`${gid}-g-${cssId(n.id)}`} x1="0" y1="0" x2="1" y2="1">
                  {n.types.map((t, i) => (
                    <stop key={t} offset={`${(i / Math.max(1, n.types.length - 1)) * 100}%`} stopColor={color(t)} />
                  ))}
                </linearGradient>
              ))}
        </defs>

        {o.showLanes &&
          result.lanes.map((l) => {
            const { x: tx, y: ty, anchor } = l.label;
            // Generous invisible hit area around the title.
            const hitW = l.label.width + 16;
            const hitX = anchor === 'start' ? tx - 8 : anchor === 'end' ? tx - hitW + 8 : tx - hitW / 2;
            const active = laneHover === l.type;
            return (
              <g key={`lane-${l.type}`} opacity={activeType && activeType !== l.type ? 0.35 : 1} style={FOCUS_FADE}>
                <rect x={l.x} y={l.y} width={l.width} height={l.height} rx={12} fill={color(l.type)} fillOpacity={active ? 0.1 : 0.06} stroke={color(l.type)} strokeOpacity={active ? 0.45 : 0.18} strokeDasharray="4 4" />
                <g
                  data-testid={`lane-title-${l.type}`}
                  style={{ cursor: grabbing ? 'inherit' : 'pointer' }}
                  onMouseEnter={() => setLaneHover(l.type)}
                  onMouseLeave={() => setLaneHover((t) => (t === l.type ? null : t))}
                >
                  <rect x={hitX} y={ty - 11} width={hitW} height={22} rx={4} fill={color(l.type)} fillOpacity={active ? 0.12 : 0} />
                  <text
                    x={tx}
                    y={ty}
                    textAnchor={anchor}
                    dominantBaseline="middle"
                    fontSize={11}
                    fontWeight={active ? 700 : 600}
                    fill={color(l.type)}
                    opacity={active ? 1 : 0.8}
                    pointerEvents="none"
                    style={{ letterSpacing: 0.5, textTransform: 'uppercase' }}
                  >
                    {l.type}
                  </text>
                  <title>{`Highlight ${l.type}`}</title>
                </g>
              </g>
            );
          })}

        {o.showRanks &&
          result.rankLines.map((r, i) => (
            <line key={`rank-${i}`} x1={r.a.x} y1={r.a.y} x2={r.b.x} y2={r.b.y} stroke="#94a3b8" strokeOpacity={0.35} strokeDasharray="2 6" />
          ))}

        {/* Everything arc-like sits in one group, so the token animation can fade it. */}
        <g opacity={dimArcs ? DIMMED_ARC_OPACITY : undefined} style={{ cursor: itemCursor }} data-testid="ocdfg-arc-layer">
        {/* Halos first, so crossings read as over/under. */}
        {o.arcHalo &&
          modelArcs.map((a) =>
            (a.mergedGroup && a.mergedGroup.index > 0) || a.twoWay?.drawn === false ? null : (
              <path key={`halo-${a.id}`} d={pathD(a.points)} fill="none" stroke="#ffffff" strokeWidth={a.width + 3.5} strokeLinecap="round" strokeLinejoin="round" opacity={dimArc(a) ? 0.3 : 1} style={FOCUS_FADE} />
            ),
          )}

        {/* A two-way line is drawn once, by its heavier arc. */}
        {modelArcs.filter((a) => a.twoWay?.drawn !== false).map((a) => (
          <ArcShape
            key={a.id}
            arc={a}
            color={a.deviation ? deviationColor(a.type) : color(a.type)}
            options={o}
            dim={dimArc(a)}
            onEnter={(e) => onHover({ kind: 'arc', arc: a, ...relPos(e) })}
            onLeave={() => onHover(null)}
          />
        ))}

        {result.trunks.map((t, i) => {
          const head = t.arrow ? arrowHead(t.points, t.width, o) : null;
          const pts = head ? trimEnd(t.points, head.trim) : t.points;
          return (
            <g key={`trunk-${i}`} opacity={dimJoined(t.arcs) ? 0.08 : o.arcOpacity} style={FOCUS_FADE}>
              <path d={pathD(pts)} fill="none" stroke={color(t.type)} strokeWidth={t.width} strokeLinecap="butt" />
              {head && <HeadShape head={head} color={color(t.type)} width={t.width} />}
            </g>
          );
        })}
        {result.junctions.map((j, i) => (
          <circle key={`j-${i}`} cx={j.x} cy={j.y} r={3.2} fill="#ffffff" stroke={color(j.type)} strokeWidth={2} opacity={dimJoined(j.arcs) ? 0.15 : 1} style={FOCUS_FADE} />
        ))}
        {modelLoops.map((s, i) => renderSelfLoop(s, i, color))}
        </g>

        {/* Deviations sit OUTSIDE the group the token animation fades, so
            pressing play pushes the model back and leaves them at full
            strength. */}
        {emphasised && (
          <g style={{ cursor: itemCursor }} data-testid="ocdfg-deviation-layer">
            {deviationArcs.map((a) => (
              <ArcShape
                key={a.id}
                arc={a}
                color={deviationColor(a.type)}
                options={o}
                dim={dimArc(a)}
                // Full strength: the canvas-wide arc opacity would wash the
                // deviation out against the pushed-back model.
                strength={1}
                onEnter={(e) => onHover({ kind: 'arc', arc: a, ...relPos(e) })}
                onLeave={() => onHover(null)}
              />
            ))}
            {deviationLoops.map((s, i) => renderSelfLoop(s, i, deviationColor, true))}
          </g>
        )}

        <g style={{ cursor: itemCursor }}>
        {result.nodes.map((n) => (
          <NodeShape
            key={n.id}
            node={n}
            options={o}
            color={color}
            gradientId={`${gid}-g-${cssId(n.id)}`}
            dim={dimNode(n)}
            // While the animation runs, start and end places lie dimmed like the arcs (their flashes: lanesFlashes).
            quiet={dimArcs && n.kind !== 'activity'}
            onEnter={(e) => onHover({ kind: 'node', node: n, ...relPos(e) })}
            onLeave={() => onHover(null)}
          />
        ))}
        </g>

        {/* Deviation arcs always carry their object count, whatever the
            frequency-label setting is: an unlabelled deviation says nothing. */}
        <g>
          {result.arcs.map((a) =>
            a.deviation && a.labelPos ? (
              <g key={`dev-label-${a.id}`} pointerEvents="none">
                <text
                  x={a.labelPos.x}
                  y={a.labelPos.y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={10}
                  fontWeight={700}
                  stroke="var(--background, #ffffff)"
                  strokeWidth={3}
                  paintOrder="stroke"
                  fill={deviationColor(a.type)}
                >
                  {a.deviation.objects.toLocaleString()}
                </text>
              </g>
            ) : null,
          )}
        </g>

        {o.arcLabels === 'frequency' && (
          <g opacity={dimArcs ? DIMMED_ARC_OPACITY : undefined}>
          {result.arcs.map((a) =>
            a.labelPos && (!a.mergedGroup || a.mergedGroup.index === 0) ? (
              <text
                key={`lbl-${a.id}`}
                x={a.labelPos.x}
                y={a.labelPos.y}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={10}
                fill={a.mergedGroup ? '#334155' : color(a.type)}
                stroke="#ffffff"
                strokeWidth={3}
                paintOrder="stroke"
                opacity={dimArc(a) ? 0.2 : 1}
                style={FOCUS_FADE}
                pointerEvents="none"
              >
                {a.mergedGroup ? a.mergedGroup.types.length + '×' : a.weight}
              </text>
            ) : null,
          )}
          </g>
        )}

        {tokenLayerRef && <g ref={tokenLayerRef} pointerEvents="none" data-export="live" data-testid="ocdfg-token-layer" />}
        {pulseLayerRef && <g ref={pulseLayerRef} pointerEvents="none" data-export="live" data-testid="ocdfg-pulse-layer" />}
      </svg>

      {interactive && hover && <HoverTooltip x={hover.x} y={hover.y} title={tooltipTitle(result, hover)} rows={tooltipRows(result, hover)} />}
    </div>
  );
});

export default LanesCanvas;

// ---------------------------------------------------------------------------

function cssId(s: string) {
  return s.replace(/[^a-zA-Z0-9_-]/g, (c) => `_${c.charCodeAt(0)}`);
}

/** The other direction of a two-way line. */
function partnerOf(result: LayoutResult, arc: RoutedArc): RoutedArc | undefined {
  return arc.twoWay ? result.arcs.find((x) => x.id === arc.twoWay!.partner) : undefined;
}

function tooltipTitle(result: LayoutResult, hover: NonNullable<Hover>): string {
  if (hover.kind === 'arc' && partnerOf(result, hover.arc)) return `${labelOf(result, hover.arc.source)} ⇄ ${labelOf(result, hover.arc.target)}`;
  if (hover.kind === 'arc') return `${labelOf(result, hover.arc.source)} → ${labelOf(result, hover.arc.target)}`;
  if (hover.kind === 'selfLoop') {
    const label = labelOf(result, hover.loop.node);
    return `${label} → ${label}`;
  }
  const n = hover.node;
  return n.kind === 'activity' ? n.label : `${n.objectType} ${n.kind}`;
}

/** At most this many activity names before the rest become "+N more". */
const MAX_LISTED_ACTIVITIES = 4;

function listActivities(names: readonly string[]): string {
  if (names.length <= MAX_LISTED_ACTIVITIES) return names.join(', ');
  return `${names.slice(0, MAX_LISTED_ACTIVITIES).join(', ')} +${names.length - MAX_LISTED_ACTIVITIES} more`;
}

/**
 * Rows for a deviation. The arc is anchored between the activities that *did*
 * match, so without naming the offending activity the picture only says
 * "something went wrong between these two" -- and for a log move that
 * activity may not even be drawn on this layer.
 */
function deviationRows(type: string, deviation: ArcDeviation): TooltipRow[] {
  const rows: TooltipRow[] = [
    { label: 'Deviation', value: deviation.kind === 'logMove' ? 'Log move' : 'Model move' },
    { label: 'Object type', value: type },
  ];
  if (deviation.kind === 'modelMove') {
    if (deviation.skippedNodes?.length) {
      rows.push({ label: 'Model required', value: listActivities(deviation.skippedNodes) });
    }
    rows.push({ label: 'Objects that skipped it', value: deviation.objects.toLocaleString() });
  } else {
    if (deviation.activities?.length) {
      rows.push({ label: 'Log recorded', value: listActivities(deviation.activities) });
    }
    rows.push({ label: 'Objects affected', value: deviation.objects.toLocaleString() });
    rows.push({ label: 'Events', value: deviation.events.toLocaleString() });
  }
  return rows;
}

function tooltipRows(result: LayoutResult, hover: NonNullable<Hover>): TooltipRow[] {
  const back = hover.kind === 'arc' ? partnerOf(result, hover.arc) : undefined;
  if (hover.kind === 'arc' && back) {
    // Both directions, as in the metro map.
    const a = hover.arc;
    const line = (x: RoutedArc) => `${x.weight.toLocaleString()}${x.avgLeadTime != null ? ` · ${formatDuration(x.avgLeadTime)}` : ''}`;
    return [
      { label: 'Object type', value: a.type },
      { label: `${labelOf(result, a.source)} → ${labelOf(result, a.target)}`, value: line(a) },
      { label: `${labelOf(result, back.source)} → ${labelOf(result, back.target)}`, value: line(back) },
      { label: 'Between', value: 'parallel branches' },
    ];
  }
  if (hover.kind === 'arc') {
    if (hover.arc.deviation) return deviationRows(hover.arc.type, hover.arc.deviation);
    const rows: TooltipRow[] = [
      { label: 'Object type', value: hover.arc.type },
      { label: 'Frequency', value: hover.arc.weight.toLocaleString() },
    ];
    if (hover.arc.avgLeadTime != null) rows.push({ label: 'Avg Time', value: formatDuration(hover.arc.avgLeadTime) });
    return rows;
  }
  if (hover.kind === 'selfLoop') {
    if (hover.loop.deviation) return deviationRows(hover.loop.type, hover.loop.deviation);
    const rows: TooltipRow[] = [
      { label: 'Object type', value: hover.loop.type },
      { label: 'Frequency', value: hover.loop.weight.toLocaleString() },
    ];
    if (hover.loop.avgLeadTime != null) rows.push({ label: 'Avg Time', value: formatDuration(hover.loop.avgLeadTime) });
    return rows;
  }
  const rows: TooltipRow[] = [];
  if (hover.node.kind === 'activity') rows.push({ label: 'Frequency', value: hover.node.frequency.toLocaleString() });
  rows.push({ label: hover.node.types.length > 1 ? 'Object types' : 'Object type', value: hover.node.types.join(', ') });
  return rows;
}

function labelOf(result: LayoutResult, id: string) {
  const n = result.nodes.find((x) => x.id === id);
  if (!n) return id;
  return n.kind === 'activity' ? n.label : `${n.objectType} ${n.kind}`;
}

function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 120) return `${Math.round(seconds)} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${(seconds / 3600).toFixed(1)} h`;
  return `${(seconds / 86400).toFixed(1)} d`;
}

interface Head {
  kind: 'fill' | 'stroke' | 'circle';
  pts: Pt[];
  trim: number;
  r?: number;
  c?: Pt;
}

function endDirection(points: Pt[]): { tip: Pt; d: Pt } | null {
  if (points.length < 2) return null;
  const tip = points[points.length - 1];
  for (let i = points.length - 2; i >= 0; i--) {
    const l = dist(points[i], tip);
    if (l > 2) return { tip, d: { x: (tip.x - points[i].x) / l, y: (tip.y - points[i].y) / l } };
  }
  return null;
}

function arrowHead(points: Pt[], width: number, o: LayoutOptions): Head | null {
  if (o.arrowStyle === 'none' || o.arrowStyle === 'chevrons' || o.arrowStyle === 'tapered') return null;
  const e = endDirection(points);
  if (!e) return null;
  const { tip, d } = e;
  const n = { x: -d.y, y: d.x };
  if (o.arrowStyle === 'plug') {
    // One small size for every arc: just wider than the line.
    const len = 7 * o.arrowSize;
    const hw = Math.max(3.4 * o.arrowSize, width / 2 + 1.8);
    const b = { x: tip.x - d.x * len, y: tip.y - d.y * len };
    return { kind: 'fill', pts: [tip, { x: b.x + n.x * hw, y: b.y + n.y * hw }, { x: b.x - n.x * hw, y: b.y - n.y * hw }], trim: len * 0.8 };
  }
  const s = (6 + width * 1.5) * o.arrowSize;
  const base = { x: tip.x - d.x * s, y: tip.y - d.y * s };
  const halfW = s * 0.55;
  const l = { x: base.x + n.x * halfW, y: base.y + n.y * halfW };
  const r = { x: base.x - n.x * halfW, y: base.y - n.y * halfW };
  switch (o.arrowStyle) {
    case 'triangle':
      return { kind: 'fill', pts: [tip, l, r], trim: s * 0.8 };
    case 'stealth': {
      const inner = { x: tip.x - d.x * s * 0.62, y: tip.y - d.y * s * 0.62 };
      const l2 = { x: tip.x - d.x * s * 1.1 + n.x * halfW, y: tip.y - d.y * s * 1.1 + n.y * halfW };
      const r2 = { x: tip.x - d.x * s * 1.1 - n.x * halfW, y: tip.y - d.y * s * 1.1 - n.y * halfW };
      return { kind: 'fill', pts: [tip, l2, inner, r2], trim: s * 0.6 };
    }
    case 'open':
      return { kind: 'stroke', pts: [l, tip, r], trim: Math.max(1, width * 0.5) };
    case 'circle': {
      const rr = Math.max(2.6, width * 0.95) * o.arrowSize;
      return { kind: 'circle', pts: [], trim: rr * 1.6, r: rr, c: { x: tip.x - d.x * rr, y: tip.y - d.y * rr } };
    }
    default:
      return null;
  }
}

function HeadShape({ head, color, width }: { head: Head; color: string; width: number }) {
  if (head.kind === 'circle') return <circle cx={head.c!.x} cy={head.c!.y} r={head.r} fill={color} />;
  const d = pathD(head.pts) + (head.kind === 'fill' ? 'Z' : '');
  return head.kind === 'fill' ? (
    <path d={d} fill={color} />
  ) : (
    <path d={d} fill="none" stroke={color} strokeWidth={Math.max(1.4, width * 0.75)} strokeLinecap="round" strokeLinejoin="round" />
  );
}

function ArcShape({
  arc,
  color,
  options: o,
  dim,
  strength,
  onEnter,
  onLeave,
}: {
  arc: RoutedArc;
  color: string;
  options: LayoutOptions;
  dim: boolean;
  /** The opacity instead of the arc opacity, e.g. 1 for a deviation over the pushed-back model. */
  strength?: number;
  onEnter: (e: React.MouseEvent) => void;
  onLeave: () => void;
}) {
  const interleave = arc.cls === 'interleave' && o.parallelArcs === 'dimmed';
  const base = strength ?? o.arcOpacity;
  const opacity = dim ? 0.08 : interleave ? Math.min(0.45, base) : base;
  const head = arc.arrow && (!arc.mergedGroup || arc.mergedGroup.index === 0) ? arrowHead(arc.points, arc.width, o) : null;
  // A two-way line: a head at its start, too.
  const tail = arc.twoWay && head ? arrowHead([...arc.points].reverse(), arc.width, o) : null;
  const endTrimmed = head ? trimEnd(arc.points, head.trim) : arc.points;
  const pts = tail ? [...trimEnd([...endTrimmed].reverse(), tail.trim)].reverse() : endTrimmed;
  const logMove = arc.deviation?.kind === 'logMove';
  // A log move is dotted. The dash is tied to the stroke width so it stays
  // legible at every zoom, and is short enough to read as "dotted" rather
  // than as the longer dash the dimmed interleave arcs already use.
  // Columns: one dash length for every interleave arc, however thick.
  const dash = logMove
    ? `${Math.max(1.5, arc.width * 0.9)} ${Math.max(2.5, arc.width * 1.6)}`
    : interleave
      ? o.crossPlacement === 'columns' ? '5 4' : `${Math.max(3, arc.width * 2)} ${Math.max(3, arc.width * 2)}`
      : undefined;
  const headColor = arc.mergedGroup ? '#334155' : color;

  let body: React.ReactNode;
  if (arc.mergedGroup) {
    const L = 9;
    const n = arc.mergedGroup.size;
    body = (
      <path
        d={pathD(pts)}
        fill="none"
        stroke={color}
        strokeWidth={arc.width}
        strokeDasharray={`${L} ${L * (n - 1)}`}
        strokeDashoffset={-arc.mergedGroup.index * L}
        strokeLinecap="butt"
      />
    );
  } else if (o.arrowStyle === 'tapered' && arc.arrow) {
    const pieces = 10;
    const total = polylineLength(pts);
    const parts: React.ReactNode[] = [];
    for (let i = 0; i < pieces; i++) {
      const sub = slice(pts, (i / pieces) * total, ((i + 1) / pieces) * total);
      const w = arc.width * (1.7 - (1.35 * i) / (pieces - 1));
      parts.push(<path key={i} d={pathD(sub)} fill="none" stroke={color} strokeWidth={Math.max(0.6, w)} strokeLinecap="round" strokeDasharray={dash} />);
    }
    body = <>{parts}</>;
  } else {
    body = (
      <path
        d={pathD(pts)}
        fill="none"
        stroke={color}
        strokeWidth={arc.width}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={dash}
      />
    );
  }

  let chevrons: React.ReactNode = null;
  if (o.arrowStyle === 'chevrons' && arc.arrow && (!arc.mergedGroup || arc.mergedGroup.index === 0)) {
    const total = polylineLength(arc.points);
    const count = Math.max(1, Math.floor(total / 70));
    const marks: React.ReactNode[] = [];
    for (let i = 1; i <= count; i++) {
      const { p, dir } = pointAt(arc.points, i / (count + 1));
      const s = (3.5 + arc.width * 0.9) * o.arrowSize;
      const n = { x: -dir.y, y: dir.x };
      const a = { x: p.x - dir.x * s + n.x * s, y: p.y - dir.y * s + n.y * s };
      const b = { x: p.x - dir.x * s - n.x * s, y: p.y - dir.y * s - n.y * s };
      marks.push(
        <path
          key={i}
          d={pathD([a, p, b])}
          fill="none"
          stroke={arc.mergedGroup ? '#ffffff' : '#ffffff'}
          strokeWidth={Math.max(1.2, arc.width * 0.45)}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.95}
        />,
      );
    }
    chevrons = marks;
  }

  return (
    <g opacity={opacity} style={FOCUS_FADE} onMouseEnter={onEnter} onMouseLeave={onLeave} data-arc-id={arc.id}>
      {/* Wide transparent hit area for hovering thin arcs. */}
      <path d={pathD(arc.points)} fill="none" stroke="transparent" strokeWidth={Math.max(8, arc.width + 6)} />
      {body}
      {head && <HeadShape head={head} color={headColor} width={arc.width} />}
      {tail && <HeadShape head={tail} color={headColor} width={arc.width} />}
      {chevrons}
    </g>
  );
}

/** Sub-polyline between two arc-length positions. */
function slice(points: Pt[], from: number, to: number): Pt[] {
  const out: Pt[] = [];
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const l = dist(a, b);
    const s = acc;
    const e = acc + l;
    if (e >= from && s <= to && l > 0) {
      const t0 = Math.max(0, (from - s) / l);
      const t1 = Math.min(1, (to - s) / l);
      const p0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 };
      const p1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };
      if (out.length === 0) out.push(p0);
      out.push(p1);
    }
    acc = e;
  }
  return out;
}

function NodeShape({
  node: n,
  options: o,
  color,
  gradientId,
  dim,
  quiet = false,
  onEnter,
  onLeave,
}: {
  node: PlacedNode;
  options: LayoutOptions;
  color: (t: string) => string;
  gradientId: string;
  dim: boolean;
  /** Drawn faint (a start or end while the animation runs). */
  quiet?: boolean;
  onEnter: (e: React.MouseEvent) => void;
  onLeave: () => void;
}) {
  const x = n.x - n.width / 2;
  const y = n.y - n.height / 2;
  const common = { opacity: (dim ? 0.3 : 1) * (quiet ? DIMMED_ARC_OPACITY : 1), style: FOCUS_FADE, onMouseEnter: onEnter, onMouseLeave: onLeave, 'data-node-id': n.id };
  const horizontal = o.direction === 'LR' || o.direction === 'RL';

  if (n.kind !== 'activity') {
    const c = color(n.objectType ?? n.types[0]);
    const isStart = n.kind === 'start';
    // Label beside the terminal, away from the flow.
    const label = n.label;
    const lx = horizontal ? n.x : n.x + n.width / 2 + 6;
    const ly = horizontal ? (n.y - n.height / 2 - 8) : n.y;
    const anchor = horizontal ? 'middle' : 'start';
    // Columns with lane titles: the lane already names the type.
    const text = o.terminalStyle !== 'pill' && !(o.crossPlacement === 'columns' && o.showLanes) && (
      <text x={lx} y={ly} textAnchor={anchor} dominantBaseline="middle" fontSize={11} fontWeight={600} fill={c}>
        {label}
      </text>
    );
    switch (o.terminalStyle) {
      case 'pill':
        return (
          <g {...common}>
            <rect x={x} y={y} width={n.width} height={n.height} rx={n.height / 2} fill={c} />
            <text x={n.x} y={n.y + 0.5} textAnchor="middle" dominantBaseline="middle" fontSize={11} fontWeight={600} fill="#ffffff">
              {isStart ? `▶ ${label}` : `${label} ■`}
            </text>
          </g>
        );
      case 'dot':
        return (
          <g {...common}>
            <circle cx={n.x} cy={n.y} r={isStart ? 6 : 5} fill={isStart ? c : '#ffffff'} stroke={c} strokeWidth={2.5} />
            {text}
          </g>
        );
      case 'bar':
        return (
          <g {...common}>
            <rect x={x} y={y} width={n.width} height={n.height} rx={2} fill={c} />
            {text}
          </g>
        );
      default:
        return (
          <g {...common}>
            <circle cx={n.x} cy={n.y} r={n.width / 2} fill={c} stroke="#ffffff" strokeWidth={2} />
            {isStart ? (
              <path d={`M${n.x - 3.5},${n.y - 5.5}L${n.x + 5.5},${n.y}L${n.x - 3.5},${n.y + 5.5}Z`} fill="#ffffff" />
            ) : (
              <rect x={n.x - 4.5} y={n.y - 4.5} width={9} height={9} rx={1} fill="#ffffff" />
            )}
            {text}
          </g>
        );
    }
  }

  const label = truncate(n.label, Math.floor((n.width - 14) / 6.2));
  const freq = o.showFrequencies ? <tspan fontSize={10} fill="#64748b">{n.frequency.toLocaleString()}</tspan> : null;
  const labelY = o.showFrequencies ? n.y - 5 : n.y + 0.5;

  switch (o.nodeStyle) {
    case 'gradient': {
      const bg = n.types.length > 1 ? `url(#${gradientId})` : color(n.types[0]);
      const css = backgroundForTypes(n.types, Object.fromEntries(n.types.map((t) => [t, color(t)])));
      const fg = textColorForBackground(css);
      return (
        <g {...common}>
          <rect x={x} y={y} width={n.width} height={n.height} rx={8} fill={bg} stroke="#ffffff" strokeWidth={1.5} />
          <text x={n.x} y={labelY} textAnchor="middle" dominantBaseline="middle" fontSize={12} fontWeight={600} fill={fg}>
            {label}
          </text>
          {o.showFrequencies && (
            <text x={n.x} y={n.y + 11} textAnchor="middle" dominantBaseline="middle" fontSize={10} fill={fg} opacity={0.85}>
              {n.frequency.toLocaleString()}
            </text>
          )}
        </g>
      );
    }
    case 'pill': {
      const c = color(n.types[0]);
      return (
        <g {...common}>
          <rect x={x} y={y} width={n.width} height={n.height} rx={n.height / 2} fill="#ffffff" />
          <rect x={x} y={y} width={n.width} height={n.height} rx={n.height / 2} fill={c} fillOpacity={0.12} stroke={c} strokeWidth={1.6} />
          <text x={n.x} y={labelY} textAnchor="middle" dominantBaseline="middle" fontSize={12} fontWeight={600} fill="#0f172a">
            {label}
          </text>
          {o.showFrequencies && (
            <text x={n.x} y={n.y + 10} textAnchor="middle" dominantBaseline="middle">
              {freq}
            </text>
          )}
        </g>
      );
    }
    case 'station': {
      const dots = n.types.length;
      const spacing = 10;
      const startX = n.x - ((dots - 1) * spacing) / 2;
      return (
        <g {...common}>
          <rect x={x} y={y} width={n.width} height={n.height} rx={7} fill="#ffffff" stroke="#0f172a" strokeWidth={2.4} />
          <text x={n.x} y={o.showFrequencies ? n.y - 6 : n.y - 3} textAnchor="middle" dominantBaseline="middle" fontSize={12} fontWeight={700} fill="#0f172a">
            {label}
          </text>
          {n.types.map((t, i) => (
            <circle key={t} cx={startX + i * spacing} cy={y + n.height - 9} r={3.6} fill={color(t)} />
          ))}
          {o.showFrequencies && (
            <text x={x + n.width - 6} y={y + n.height - 8} textAnchor="end" dominantBaseline="middle" fontSize={9} fill="#64748b">
              {n.frequency.toLocaleString()}
            </text>
          )}
        </g>
      );
    }
    case 'minimal': {
      const dots = n.types.length;
      return (
        <g {...common}>
          <rect x={x} y={y} width={n.width} height={n.height} rx={5} fill="#ffffff" fillOpacity={0.88} />
          {n.types.map((t, i) => (
            <circle key={t} cx={x + 7 + i * 7} cy={labelY} r={2.8} fill={color(t)} />
          ))}
          <text x={x + 10 + dots * 7} y={labelY} dominantBaseline="middle" fontSize={12} fontWeight={600} fill="#0f172a">
            {label}
          </text>
          {o.showFrequencies && (
            <text x={x + 10 + dots * 7} y={n.y + 10} dominantBaseline="middle">
              {freq}
            </text>
          )}
        </g>
      );
    }
    default: {
      const stripe = 5;
      const segW = n.width / n.types.length;
      const clipId = `${gradientId}-clip`;
      return (
        <g {...common}>
          <clipPath id={clipId}>
            <rect x={x} y={y} width={n.width} height={n.height} rx={7} />
          </clipPath>
          <rect x={x} y={y} width={n.width} height={n.height} rx={7} fill="#ffffff" />
          <g clipPath={`url(#${clipId})`}>
            {n.typeBands
              ? n.typeBands.map((b, i, bands) => {
                  // Always on top. Top to bottom: each type above where its arcs come in;
                  // left to right: the types in their band order, equal stretches (the
                  // arcs still attach at their bands on the flow side).
                  const r =
                    o.direction === 'LR' || o.direction === 'RL'
                      ? { x: x + (i * n.width) / bands.length, y, width: n.width / bands.length + 0.5, height: stripe }
                      : { x: n.x + b.from, y, width: b.to - b.from + 0.5, height: stripe };
                  return <rect key={b.type} {...r} fill={color(b.type)} />;
                })
              : n.types.map((t, i) => (
                  <rect key={t} x={x + i * segW} y={y} width={segW + 0.5} height={stripe} fill={color(t)} />
                ))}
          </g>
          <rect x={x} y={y} width={n.width} height={n.height} rx={7} fill="none" stroke="#cbd5e1" strokeWidth={1.2} />
          <text x={n.x} y={labelY + 2} textAnchor="middle" dominantBaseline="middle" fontSize={12} fontWeight={600} fill="#0f172a">
            {label}
          </text>
          {o.showFrequencies && (
            <text x={n.x} y={n.y + 12} textAnchor="middle" dominantBaseline="middle">
              {freq}
            </text>
          )}
        </g>
      );
    }
  }
}

function truncate(s: string, max: number) {
  if (max <= 3) return s.slice(0, Math.max(1, max));
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
