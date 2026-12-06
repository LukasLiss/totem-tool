/**
 * Pan & zoom canvas of the metro OC-DFG (MetroDfgSvg). The view behaves like
 * LabCanvas's: the fit mode clear of the canvas controls, gliding zoom and
 * fit buttons, the shared gestures and the fade-in.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useCanvasGestures } from '@/components/canvas/useCanvasGestures';
import type { CanvasLock } from '@/components/canvas/useCanvasLock';
import { createViewGlide } from '@/components/canvas/viewGlide';
import { fadeInStyle } from '@/components/canvas/fadeIn';
import { HoverTooltip, type TooltipRow } from '../../MetricTooltip';
import { bestFit, type FitRect } from '../fitMargins';
import type { LabCanvasHandle } from '../LabCanvas';
import type { MetroArc, MetroDfgLayout } from './metroDfgLayout';
import { MetroDfgDefs, MetroDfgSvg, type MetroHover } from './MetroDfgSvg';
import { METRO_FONT } from './useMetroDfgLayout';

type ViewBox = { x: number; y: number; w: number; h: number };

interface Props {
  layout: MetroDfgLayout;
  colors: Record<string, string>;
  /** Pan and zoom with mouse/wheel (hovering works either way). */
  panZoom?: boolean;
  /** The host's lock (useCanvasLock): while it holds, the page scrolls over the graph unless ⌘/Ctrl is held. A double-click fits the view. */
  lockGestures?: CanvasLock['gestures'];
  showFrequencies?: boolean;
  fitPadding?: Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>;
  fitAvoid?: FitRect[];
  maxFitScale?: number;
  /** Changes of this key re-fit the view even after the user panned/zoomed. */
  fitKey?: string;
  onFittedChange?: (fitted: boolean) => void;
  highlightType?: string | null;
  fadeHidden?: boolean;
  onSized?: () => void;
}

const PAD = 36;
const DRAG_THRESHOLD = 3;

function zoomedView(v: ViewBox, factor: number, cx?: number, cy?: number): ViewBox {
  const px = cx ?? v.x + v.w / 2;
  const py = cy ?? v.y + v.h / 2;
  const w = Math.min(20000, Math.max(40, v.w * factor));
  const h = (v.h * w) / v.w;
  return { x: px - ((px - v.x) * w) / v.w, y: py - ((py - v.y) * h) / v.h, w, h };
}

const MetroDfgCanvas = forwardRef<LabCanvasHandle, Props>(function MetroDfgCanvas(
  {
    layout,
    colors,
    panZoom = true,
    lockGestures,
    showFrequencies = true,
    fitPadding,
    fitAvoid,
    maxFitScale = 1.6,
    fitKey,
    onFittedChange,
    highlightType = null,
    fadeHidden,
    onSized,
  },
  ref,
) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () =>
      setSize((prev) => (prev.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight }));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const padKey = JSON.stringify(fitPadding ?? {});
  const avoidKey = JSON.stringify(fitAvoid ?? []);
  const fitBox = useMemo<ViewBox>(() => {
    const bw = Math.max(40, layout.width);
    const bh = Math.max(40, layout.height);
    if (size.w < 40 || size.h < 40) return { x: -PAD, y: -PAD, w: bw + 2 * PAD, h: bh + 2 * PAD };
    const p = { top: PAD / 2, right: PAD / 2, bottom: PAD / 2, left: PAD / 2, ...JSON.parse(padKey) };
    const fit = bestFit(size, { w: bw, h: bh }, p, JSON.parse(avoidKey) as FitRect[], maxFitScale);
    return { x: -fit.x / fit.scale, y: -fit.y / fit.scale, w: size.w / fit.scale, h: size.h / fit.scale };
  }, [layout.width, layout.height, size, padKey, avoidKey, maxFitScale]);

  const [view, setViewState] = useState<ViewBox>(fitBox);
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = useCallback((next: ViewBox | ((v: ViewBox) => ViewBox)) => {
    setViewState((prev) => (typeof next === 'function' ? next(prev) : next));
  }, []);

  // The fit mode: the view follows the fit until the user zooms or pans.
  const userMoved = useRef(false);
  const onFittedRef = useRef(onFittedChange);
  onFittedRef.current = onFittedChange;
  const setUserMoved = useCallback((moved: boolean) => {
    if (userMoved.current === moved) return;
    userMoved.current = moved;
    onFittedRef.current?.(!moved);
  }, []);
  const glide = useMemo(() => createViewGlide(), []);
  useEffect(() => () => glide.cancel(), [glide]);

  const lastFitKey = useRef(fitKey);
  useEffect(() => {
    if (lastFitKey.current !== fitKey) {
      lastFitKey.current = fitKey;
      setUserMoved(false);
    }
    if (!userMoved.current) {
      glide.cancel();
      setView(fitBox);
    }
  }, [fitBox, fitKey, glide, setView, setUserMoved]);

  const onSizedRef = useRef(onSized);
  onSizedRef.current = onSized;
  useEffect(() => {
    if (size.w >= 40 && size.h >= 40) onSizedRef.current?.();
  }, [size]);

  const scaleOf = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return 1;
    const v = viewRef.current;
    return Math.max(v.w / Math.max(1, el.clientWidth), v.h / Math.max(1, el.clientHeight));
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      fit: () => {
        setUserMoved(false);
        glide.start(viewRef.current, fitBox, setView);
      },
      zoom: (f) => {
        glide.start(viewRef.current, zoomedView(viewRef.current, f), setView);
        setUserMoved(true);
      },
      svg: () => svgRef.current,
    }),
    [fitBox, glide, setView, setUserMoved],
  );

  const drag = useRef<{ x: number; y: number; vx: number; vy: number; panning: boolean } | null>(null);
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
      setView((v) => ({ ...v, x: v.x - dx * s, y: v.y - dy * s }));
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
      glide.cancel();
      setView((v) => zoomedView(v, 1 / scale, p.x, p.y));
      setUserMoved(true);
    },
    onMultiTouchStart: () => {
      drag.current = null;
      setGrabbing(false);
    },
  });

  const onPointerDown = (e: React.PointerEvent) => {
    if (!panZoom || e.button !== 0 || (e.pointerType === 'touch' && !e.isPrimary)) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    glide.cancel();
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, panning: false };
    setGrabbing(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.panning && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) < DRAG_THRESHOLD) return;
    d.panning = true;
    const s = scaleOf();
    setView((v) => ({ ...v, x: d.vx - (e.clientX - d.x) * s, y: d.vy - (e.clientY - d.y) * s }));
    setUserMoved(true);
  };
  const onPointerUp = () => {
    drag.current = null;
    setGrabbing(false);
  };

  const [hover, setHover] = useState<MetroHover | null>(null);
  const labelOf = useMemo(() => {
    const byId = new Map(layout.stations.map((s) => [s.id, s]));
    return (id: string) => {
      const s = byId.get(id);
      if (!s) return id;
      return s.kind === 'activity' ? s.label : `${s.types[0]} ${s.kind}`;
    };
  }, [layout.stations]);
  // Interleaving arcs a→b and b→a overlap, so either one's tooltip shows both.
  const reverseOf = useMemo(() => {
    const byEnds = new Map(layout.arcs.filter((a) => a.cls === 'interleave').map((a) => [`${a.type}|${a.source}|${a.target}`, a]));
    return (a: MetroArc) => byEnds.get(`${a.type}|${a.target}|${a.source}`);
  }, [layout.arcs]);
  const tooltip = useMemo(() => (hover ? describe(hover, labelOf, reverseOf) : null), [hover, labelOf, reverseOf]);

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden">
      <svg
        ref={svgRef}
        xmlns="http://www.w3.org/2000/svg"
        width="100%"
        height="100%"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        preserveAspectRatio="xMidYMid meet"
        style={{
          cursor: panZoom ? (grabbing ? 'grabbing' : 'grab') : 'default',
          fontFamily: METRO_FONT,
          background: '#ffffff',
          touchAction: panZoom ? 'none' : 'auto',
          ...(fadeHidden === undefined ? {} : fadeInStyle(fadeHidden)),
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerUp}
        role="img"
        aria-label="OC-DFG metro map"
        data-testid="ocdfg-metro"
      >
        <MetroDfgDefs />
        <MetroDfgSvg layout={layout} colors={colors} focusType={highlightType} showFrequencies={showFrequencies} onHover={setHover} />
      </svg>
      {hover && tooltip && !grabbing && <HoverTooltip x={hover.x} y={hover.y} title={tooltip.title} rows={tooltip.rows} />}
    </div>
  );
});

export default MetroDfgCanvas;

function describe(
  hover: MetroHover,
  labelOf: (id: string) => string,
  reverseOf: (a: MetroArc) => MetroArc | undefined,
): { title: string; rows: TooltipRow[] } {
  if (hover.kind === 'arc') {
    const a = hover.arc;
    const back = a.cls === 'interleave' ? reverseOf(a) : undefined;
    if (back) {
      // Both directions, the one pointed at first.
      const line = (x: MetroArc) => `${x.weight.toLocaleString()}${x.avgLeadTime != null ? ` · ${formatDuration(x.avgLeadTime)}` : ''}`;
      return {
        title: `${labelOf(a.source)} ⇄ ${labelOf(a.target)}`,
        rows: [
          { label: 'Object type', value: a.type },
          { label: `${labelOf(a.source)} → ${labelOf(a.target)}`, value: line(a) },
          { label: `${labelOf(back.source)} → ${labelOf(back.target)}`, value: line(back) },
          { label: 'Between', value: 'parallel branches' },
        ],
      };
    }
    const rows: TooltipRow[] = [
      { label: 'Object type', value: a.type },
      { label: 'Frequency', value: a.weight.toLocaleString() },
    ];
    if (a.avgLeadTime != null) rows.push({ label: 'Avg Time', value: formatDuration(a.avgLeadTime) });
    if (a.cls === 'back') rows.push({ label: 'Direction', value: 'back (loop)' });
    if (a.cls === 'interleave') rows.push({ label: 'Between', value: 'parallel branches' });
    return { title: `${labelOf(a.source)} → ${labelOf(a.target)}`, rows };
  }
  const s = hover.station;
  if (s.kind !== 'activity') return { title: `${s.types[0]} ${s.kind}`, rows: [] };
  const rows: TooltipRow[] = [
    { label: 'Frequency', value: s.frequency.toLocaleString() },
    { label: s.types.length > 1 ? 'Object types' : 'Object type', value: s.types.join(', ') },
  ];
  for (const l of s.selfLoops) {
    const time = l.avgLeadTime != null ? ` · ${formatDuration(l.avgLeadTime)}` : '';
    rows.push({ label: `Repeats (${l.type})`, value: `${l.weight.toLocaleString()}${time}` });
  }
  return { title: s.label, rows };
}

function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 120) return `${Math.round(seconds)} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${(seconds / 3600).toFixed(1)} h`;
  return `${(seconds / 86400).toFixed(1)} d`;
}
