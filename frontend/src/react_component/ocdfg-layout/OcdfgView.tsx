/**
 * The body of the OC-DFG visualizers (arc weight and variants): legend with
 * a switch and a slider per object type, toolbar, and the graph drawn with
 * the OC-DFG layout (layout.ts) instead of a generic graph layout.
 *
 * The toolbar's layout button opens the layout panel; its options are kept
 * by `useLayoutOptions` where the caller stores them (dashboard widget or
 * project). The `detail` variant (process-area drill-downs) shows only the
 * graph and reports its size so the surrounding box can follow it.
 */
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CanvasLockHint } from '@/components/canvas/CanvasLockHint';
import { lockButtonTitle, useCanvasLock } from '@/components/canvas/useCanvasLock';
import { ChevronDown, Download, Loader2, LockIcon, MinusIcon, Play, PlusIcon, Route, ScanIcon, SlidersHorizontal, UnlockIcon } from 'lucide-react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { downloadBlob, downloadSvgView, exportFileName } from '@/components/canvas/exportImage';
import { recordSvgAnimation } from '@/components/canvas/exportVideo';
import { fmtPlaybackStamp } from '@/components/canvas/playback';
import { ocdfgExportLegend } from './ocdfgExportLegend';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ExportPanel } from '@/components/canvas/ExportPanel';
import { CANVAS_PANEL_SHELL } from '@/components/canvas/panelHeader';
import { PillToggle } from '@/components/canvas/PillToggle';
import { useFadeIn } from '@/components/canvas/fadeIn';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import SaveModelAssetButton from '@/components/SaveModelAssetDialog';
import { ControlPill, type PillRegion, type PillSpot } from '@/components/canvas/ControlPill';
import { panelAtPill, roomBelowForPill } from '@/components/canvas/pillSpots';
import { FIT_GAP, pillRect, TITLE_LEGEND_GAP, type FitRect } from './fitMargins';
import { ObjectTypePanel } from '@/components/canvas/ObjectTypePanel';
import { EventTypesPanel } from '@/components/canvas/EventTypesPanel';
import { keptActivities } from '@/lib/activityFrequency';
import type { ActivityFrequencyState } from './useActivityFrequency';
import { useLegendCollapsed } from '@/components/canvas/legendStart';
import { useObjectTypeColors } from '@/hooks/useObjectTypeColors';
import OcdfgLayoutStatusCard from '../OcdfgLayoutStatusCard';
import Gallery from './Gallery';
import { subgraph, toOcdfgAsset } from './graph';
import LanesCanvas, { type LanesCanvasHandle } from './LanesCanvas';
import LayoutPanel from './LayoutPanel';
import { computeLayout } from './layout';
import { LAYOUT_PANEL_WIDTH, MAP_STYLES, MAX_AUTO_LAYOUT_ARCS, type Aspect } from './options';
import type { LabGraph, LayoutOptions, LayoutResult } from './types';
import { useLayoutExtras } from './useLayoutExtras';
import { useLayoutOptions, type SaveLayout } from './useLayoutOptions';
import AnimationPanel, { type AnimationControl } from './AnimationPanel';
import { arcPaths, metroArcPaths } from './tokenAnimation';
import { metroAnimationEffects } from './metro/metroPulses';
import { lanesAnimationEffects } from './lanesFlashes';
import { useOcdfgFlows } from './useOcdfgFlows';
import MetroDfgCanvas from './metro/MetroDfgCanvas';
import { useMetroDfgLayout } from './metro/useMetroDfgLayout';

/** How far the legend column reaches from the left edge: its 16 px offset plus the panel's widest 280 px. */
const LEGEND_PANEL_REACH = 16 + 280;
const LEGEND_AUTO_COLLAPSE_WIDTH = 480;
const DETAIL_PADDING = 16;
/**
 * The box a held graph (too large to lay out unasked) asks for in a drill-down,
 * in screen pixels: room for the compact card with its "Lay out anyway".
 */
const HELD_CARD_BOX = { width: 280, height: 150 };

/**
 * The size a drill-down box takes from its graph: the laid-out graph's size,
 * which the host scales with its detail zoom, or (`screen`) a size in screen
 * pixels the host takes as is (the held graph's card).
 */
export type OcdfgBoxSize = { width: number; height: number; screen?: boolean };
/** What the DFG's exports carry below the map: nothing, or the legend (the handover also has settings). */
type OcdfgExportDetail = 'graph' | 'legend';
const OCDFG_EXPORT_DETAILS: ReadonlyArray<{ value: OcdfgExportDetail; label: string }> = [
  { value: 'graph', label: 'Graph only' },
  { value: 'legend', label: 'Legend' },
];
/** Longest video the export records (at the playback's speed). */
const MAX_VIDEO_SECONDS = 600;
function fmtVideoLength(seconds: number) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
}
/** Distance of the style switch (top right) from the canvas' edges, without a host. */
const STYLE_SWITCH_EDGE = 16;
/** Height of the style switch (h-7), as the process areas' source chip. */
const STYLE_SWITCH_HEIGHT = 28;
/** Space between the style switch and the animation card below it. */
const STYLE_SWITCH_GAP = 8;
/** Height of the legend's collapsed chip, beside which the style switch can sit. */
const LEGEND_CHIP_HEIGHT = 30;
/** The style switch's look: the process areas' source chip (ProcessArea). */
const STYLE_SWITCH_CLASS =
  'flex h-7 max-w-full items-center gap-1.5 rounded-full border bg-background/90 px-2.5 text-xs text-muted-foreground shadow-xs hover:bg-muted hover:text-foreground disabled:opacity-50';
/** Free places for the control pill: the legend holds the top left, the style switch and the animation panel the top right. */
const OCDFG_PILL_SPOTS: readonly PillSpot[] = ['bottom-left', 'bottom-right', 'left', 'right'];

export interface OcdfgViewProps {
  /** The full graph; null while there is none (yet). */
  graph: LabGraph | null;
  height?: string | number;
  /** Per-type slider of the legend: minimum arc weight, or number of variants. */
  sliderMode: 'weight' | 'variants';
  variant?: 'full' | 'detail';
  /** Shown above the legend (title, filter controls). */
  title?: ReactNode;
  showControls?: boolean;
  initialInteractionLocked?: boolean;
  /** The event log, for "save to assets" and the layouts that need the log. */
  fileId?: number;
  filterEnabled?: boolean;
  localFilterParams?: Record<string, string>;
  canSaveAsset?: boolean;
  typeColorOverrides?: Record<string, string>;
  /** Defaults of this view's layout ("Reset to defaults" returns to them). */
  layoutDefaults: LayoutOptions;
  /** Stored layout entry (undefined while it loads) and how to store a new one. */
  storedLayout?: unknown;
  saveLayout?: SaveLayout;
  layoutScope?: string;
  /** Show the layout button and panel. */
  layoutEditable?: boolean;
  /** Push conformance deviations forward; see LanesCanvas for the modes. */
  deviationEmphasis?: 'none' | 'greyscale';
  onSizeChange?: (size: OcdfgBoxSize) => void;
  /**
   * Where the animation card goes instead of the canvas' top right, e.g. an
   * overlay over the analysis card, so it sits in its header.
   */
  animationHost?: HTMLElement | null;
  /**
   * Where the quick Lanes/Metro switch goes instead of the canvas' top right,
   * e.g. the card header's action slot, as the process areas' source chip.
   */
  styleSwitchHost?: HTMLElement | null;
  /**
   * Lanes style only: no Lanes/Metro switch (quick switch or layout panel),
   * and the lanes style whatever the options say. For views whose drawing
   * only the lanes canvas knows, e.g. the conformance deviations.
   */
  lanesOnly?: boolean;
  /**
   * The event-type slider (useActivityFrequency): keeps the most frequent
   * activities through the local filter. Left out: no event type panel.
   */
  activityFrequency?: ActivityFrequencyState | null;
  /** Overlays (loading, empty state) drawn above the canvas. */
  children?: ReactNode;
}

/** The box around two boxes (either may be missing). */
function unionRect(a: FitRect | null, b: FitRect | null): FitRect | null {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function resolveHeight(height: string | number) {
  return typeof height === 'number' ? `${height}px` : height;
}

export default function OcdfgView({
  graph,
  height = 'calc(100vh - 50px)',
  sliderMode,
  variant = 'full',
  title,
  showControls = true,
  initialInteractionLocked = true,
  fileId,
  filterEnabled = true,
  localFilterParams,
  canSaveAsset = false,
  typeColorOverrides,
  layoutDefaults,
  storedLayout,
  saveLayout,
  layoutScope,
  layoutEditable = true,
  deviationEmphasis = 'none',
  onSizeChange,
  animationHost = null,
  styleSwitchHost = null,
  lanesOnly = false,
  activityFrequency = null,
  children,
}: OcdfgViewProps) {
  const detail = variant === 'detail';
  const chrome = !detail && showControls;
  const canvasRef = useRef<LanesCanvasHandle>(null);

  // --- layout options -------------------------------------------------------
  const { options: chosenOptions, update, reset } = useLayoutOptions(layoutDefaults, storedLayout, saveLayout, layoutScope);
  const options = useMemo(
    () => (lanesOnly && chosenOptions.mapStyle !== 'lanes' ? { ...chosenOptions, mapStyle: 'lanes' as const } : chosenOptions),
    [lanesOnly, chosenOptions],
  );
  const deferredOptions = useDeferredValue(options);
  const [panelOpen, setPanelOpen] = useState(false);
  const [galleryAspect, setGalleryAspect] = useState<Aspect | null>(null);
  const editable = chrome && layoutEditable;
  const { extras, trees, areas } = useLayoutExtras({
    fileId,
    filterEnabled,
    localFilterParams,
    enabled: editable && !!fileId,
    blockDetection: deferredOptions.blockDetection,
    laneOrder: deferredOptions.laneOrder,
  });

  // --- legend: object types and their sliders -------------------------------
  const types = useMemo(() => graph?.types ?? [], [graph]);
  // From the log's full type list, so a filter or a hidden type doesn't shift the colors.
  const colors = useObjectTypeColors(fileId, types, typeColorOverrides);
  const available = useMemo(() => new Set((graph?.arcs ?? []).map((a) => a.type)), [graph]);
  const [visibility, setVisibility] = useState<Record<string, boolean>>({});
  const sliderMax = useMemo(() => {
    const max: Record<string, number> = {};
    if (!graph) return max;
    if (sliderMode === 'variants') {
      for (const t of types) if (graph.variantCounts?.[t]) max[t] = graph.variantCounts[t];
    } else {
      for (const a of graph.arcs) max[a.type] = Math.max(max[a.type] ?? 0, a.weight);
    }
    return max;
  }, [graph, types, sliderMode]);
  const [sliderValue, setSliderValue] = useState<Record<string, number>>({});
  // New data: unknown types start visible, sliders start fully open.
  useEffect(() => {
    setVisibility((prev) => {
      const next: Record<string, boolean> = {};
      for (const t of types) next[t] = available.has(t) ? prev[t] !== false : false;
      return next;
    });
    setSliderValue((prev) => {
      const next: Record<string, number> = {};
      for (const t of types) {
        const max = sliderMax[t];
        if (max === undefined) continue;
        const open = sliderMode === 'variants' ? max : 0;
        next[t] = prev[t] === undefined ? open : Math.min(prev[t], max);
      }
      return next;
    });
  }, [types, available, sliderMax, sliderMode]);

  const visibleGraph = useMemo(() => {
    if (!graph) return null;
    return subgraph(graph, (a) => {
      if (visibility[a.type] === false) return false;
      const limit = sliderValue[a.type];
      if (limit === undefined) return true;
      if (sliderMode === 'weight') return a.weight >= limit;
      // Variant rank 0 (or none) marks start/end connectors: always shown.
      return !a.variantRank || a.variantRank <= limit;
    });
  }, [graph, visibility, sliderValue, sliderMode]);

  // --- event types: the slider keeping the most frequent activities ------------
  // While dragging (and after letting go, until the new graph is there), the
  // activities that drop out are greyed out; the filter itself is the local
  // filter's (useActivityFrequency).
  const [previewShare, setPreviewShare] = useState<number | null>(null);
  const [eventTypesCollapsed, setEventTypesCollapsed] = useState(true);
  useEffect(() => setPreviewShare(null), [graph]);
  const frequencyCounts = activityFrequency?.counts ?? null;
  const droppedActivities = useMemo(() => {
    if (previewShare == null || !frequencyCounts || !graph) return null;
    const kept = new Set(keptActivities(frequencyCounts, previewShare));
    const dropped = new Set(graph.nodes.filter((n) => n.kind === 'activity' && !kept.has(n.id)).map((n) => n.id));
    return dropped.size > 0 ? dropped : null;
  }, [previewShare, frequencyCounts, graph]);
  const hasEventTypes = activityFrequency != null;
  const commitActivityShare = activityFrequency?.commit;
  const onCommitShare = useCallback(
    (share: number) => {
      setPreviewShare(share);
      commitActivityShare?.(share);
    },
    [commitActivityShare],
  );

  // --- layout -----------------------------------------------------------------
  const arcCount = visibleGraph?.arcs.length ?? 0;
  const [approvedGraph, setApprovedGraph] = useState<LabGraph | null>(null);
  const held = arcCount > MAX_AUTO_LAYOUT_ARCS && approvedGraph !== graph;
  // The map style: the lanes layout (computeLayout) or the metro map (rows and columns, metroGridLayout).
  const metro = deferredOptions.mapStyle === 'metro';
  const layout = useMemo((): { result: LayoutResult | null; error?: string } => {
    if (!visibleGraph || held || metro) return { result: null };
    try {
      return { result: computeLayout(visibleGraph, deferredOptions, extras) };
    } catch (e) {
      console.error('OC-DFG layout failed', e);
      return { result: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [visibleGraph, held, metro, deferredOptions, extras]);
  const result = layout.result;
  const metroState = useMetroDfgLayout(metro && !held ? visibleGraph : null, deferredOptions, extras);
  const metroLayout = metro ? metroState.layout : null;
  const layoutError = metro ? (metroState.status === 'error' ? metroState.message : undefined) : layout.error;

  // The drill-down boxes take their size from the graph.
  const onSizeChangeRef = useRef(onSizeChange);
  onSizeChangeRef.current = onSizeChange;
  const lastSize = useRef<string>('');
  useEffect(() => {
    if (!onSizeChangeRef.current) return;
    let size: OcdfgBoxSize;
    if (held) {
      // Not laid out: the box makes room for the card instead.
      size = { ...HELD_CARD_BOX, screen: true };
    } else if (metroLayout) {
      if (metroLayout.stations.length === 0) return;
      size = {
        width: Math.ceil(metroLayout.width + 2 * DETAIL_PADDING),
        height: Math.ceil(metroLayout.height + 2 * DETAIL_PADDING),
      };
    } else {
      if (!result || result.nodes.length === 0) return;
      const b = result.bounds;
      size = {
        width: Math.ceil(b.maxX - b.minX + 2 * DETAIL_PADDING),
        height: Math.ceil(b.maxY - b.minY + 2 * DETAIL_PADDING),
      };
    }
    const key = `${size.width}x${size.height}${size.screen ? 's' : ''}`;
    if (key === lastSize.current) return;
    lastSize.current = key;
    onSizeChangeRef.current(size);
  }, [result, metroLayout, held]);

  // --- toolbar state ----------------------------------------------------------
  // The token animation's panel, opened from the pill; starts closed.
  const [animationOpen, setAnimationOpen] = useState(false);
  // The fit mode: on until the user zooms or pans, on again with the fit button.
  const [fitted, setFitted] = useState(true);
  // Where the control pill sits, so the legend (left) and the animation panel
  // (right) end above it instead of running underneath.
  const [pillRegion, setPillRegion] = useState<PillRegion | null>(null);
  const legendRoomBelow = roomBelowForPill(pillRegion, true, { reach: LEGEND_PANEL_REACH });

  // --- token animation: objects replaying the log on their arcs ---------------
  // Its steps are only loaded while it is switched on. On the lanes and on
  // the metro map alike: the tokens run along the arcs as drawn.
  const canAnimateTokens = chrome && fileId != null;
  const [tokensOn, setTokensOn] = useState(false);
  const tokenLayer = useRef<SVGGElement | null>(null);
  const flows = useOcdfgFlows({
    enabled: tokensOn && canAnimateTokens,
    fileId,
    filterEnabled,
    localFilterParams,
    variantRanks: sliderMode === 'variants',
  });
  const tokensShown = tokensOn && canAnimateTokens;
  const tokenPaths = useMemo(
    () => (!tokensShown ? null : metroLayout ? metroArcPaths(metroLayout) : result ? arcPaths(result) : null),
    [tokensShown, metroLayout, result],
  );
  const dimForTokens = tokensShown && flows.status === 'ready' && flows.tokens.count > 0;
  // The hover highlight (shared by both canvases, hoverFocus): the tokens and flashes fade with the lines.
  const [focusArcs, setFocusArcs] = useState<ReadonlySet<string> | null>(null);
  // The start and end places flash (terminalFlashes); on the metro map the self loops count too (metroPulses).
  const pulseLayer = useRef<SVGGElement | null>(null);
  const tokenEffects = useMemo(
    () =>
      !tokensShown
        ? null
        : metroLayout
          ? metroAnimationEffects(metroLayout, colors, pulseLayer)
          : result
            ? lanesAnimationEffects(result, pulseLayer)
            : null,
    [tokensShown, metroLayout, result, colors],
  );
  const [hoverType, setHoverType] = useState<string | null>(null);
  // The activity pointed at in the event type list: the canvas focuses it like a hovered node.
  const [hoverActivity, setHoverActivity] = useState<string | null>(null);

  // --- per-type filter, folded into the object type panel ----------------------
  /** The legend slider's value of a type; fully open (no filter) when untouched. */
  const sliderOf = (type: string) => sliderValue[type] ?? (sliderMode === 'variants' ? sliderMax[type] : 0);
  const renderTypeFilter = (type: string) => {
    const max = sliderMax[type];
    if (max === undefined || max <= 0) return null;
    const value = sliderOf(type);
    // Thin and in the type's colour; its value sits on the type's line (typeFilterSummary).
    // The coloured part is what stays: above the minimum weight, or the variants up to the thumb.
    // (Class names written out in full, so Tailwind finds them.)
    const colouring =
      sliderMode === 'weight'
        ? '[&_[data-slot=slider-track]]:bg-(--type-color) [&_[data-slot=slider-range]]:bg-slate-200'
        : '[&_[data-slot=slider-track]]:bg-slate-200 [&_[data-slot=slider-range]]:bg-(--type-color)';
    return (
      <Slider
        min={0}
        max={max}
        step={1}
        value={[value]}
        onValueChange={(values) => setSliderValue((prev) => ({ ...prev, [type]: values?.[0] ?? 0 }))}
        disabled={!available.has(type)}
        inverted={sliderMode === 'weight'}
        thumbAriaLabel={sliderMode === 'weight' ? `Minimum arc weight of ${type}` : `Variants of ${type}`}
        className={`${colouring} [&_[data-slot=slider-track]]:h-1 [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-(--type-color)`}
        style={{ '--type-color': colors[type] ?? '#64748b' } as React.CSSProperties}
      />
    );
  };
  /** The type's filter value for its line; `active` when it filters something. */
  const typeFilterSummary = (type: string) => {
    const max = sliderMax[type];
    if (max === undefined || max <= 0) return null;
    const value = sliderOf(type);
    return sliderMode === 'weight'
      ? { text: `≥ ${value}`, active: value > 0 }
      : { text: `${value}/${max}`, active: value < max };
  };
  /** The export's legend: the map's types (and filters) and settings. */
  const legendForExport = () => {
    const arcs = metroLayout ? metroLayout.arcs : result?.arcs;
    return arcs
      ? ocdfgExportLegend({
          types,
          colors,
          drawn: new Set(arcs.map((a) => a.type)),
          style: metroLayout ? 'metro' : 'lanes',
          sliderMode,
          slider: (t) => (sliderMax[t] === undefined ? null : { value: sliderOf(t), max: sliderMax[t] }),
          options: deferredOptions,
          // The flashes are part of the picture only while the animation runs.
          flashSeconds: canRecord ? (animationControl.current?.flashSeconds() ?? null) : null,
        })
      : null;
  };
  /** Stamp exports with the animation's moment (bottom right; in the legend strip when there is one). */
  const [includeTimestamp, setIncludeTimestamp] = useState(false);
  /** Download the map (metro or lanes) as on screen; with the legend below it. */
  const downloadView = (withLegend: boolean) => {
    const svg = canvasRef.current?.svg();
    if (!svg) return;
    const control = animationControl.current;
    downloadSvgView(svg, 'ocdfg', 'png', {
      legend: withLegend ? legendForExport() : null,
      timestamp: includeTimestamp && canRecord && control ? fmtPlaybackStamp(control.time()) : null,
    }).catch((err) => {
      console.error(err);
      toast.error('Export failed');
    });
  };

  // --- video export -------------------------------------------------------------
  const animationControl = useRef<AnimationControl | null>(null);
  const [recording, setRecording] = useState(false);
  const [videoFps, setVideoFps] = useState(30);
  /** The download panel (ExportPanel) and what its exports carry. */
  const [exportOpen, setExportOpen] = useState(false);
  const [exportDetail, setExportDetail] = useState<OcdfgExportDetail>('legend');
  /** The video's length at the playback's speed, read when the download menu opens. */
  const [videoSeconds, setVideoSeconds] = useState<number | null>(null);
  const canRecord = dimForTokens;
  /** How long the animation plays at the playback's speed: the video's length. */
  const videoLengthOf = (control: AnimationControl) =>
    (control.timeline.end - control.timeline.start) / Math.max(control.speed(), 1e-9);
  /**
   * Record the animation from its start to its end at the playback's speed, as
   * the map shows it (with the legend below it). Meanwhile the hover highlights
   * are off, so the video shows every line.
   */
  const recordVideo = async (withLegend: boolean) => {
    const svg = canvasRef.current?.svg();
    const control = animationControl.current;
    if (!svg || !control || recording) return;
    const { start, end } = control.timeline;
    const seconds = videoLengthOf(control);
    if (seconds > MAX_VIDEO_SECONDS) {
      toast.error(`At this speed the video would last ${fmtVideoLength(seconds)}: speed the animation up first.`);
      return;
    }
    const fps = videoFps;
    const frames = Math.max(2, Math.round(seconds * fps));
    const resumeAt = control.time();
    control.pause();
    const abort = new AbortController();
    // The playback card turns into the recorder: open it, and close it after if it was closed.
    const wasOpen = animationOpen;
    setAnimationOpen(true);
    setPanelOpen(false);
    const id = 'ocdfg-video';
    // Once Cancel is clicked the toast says so until the recording has stopped.
    let cancelling = false;
    const progress = (pct: number) => {
      if (cancelling) return;
      toast.loading(`Recording a ${fmtVideoLength(seconds)} video… ${pct} %`, {
        id,
        duration: Infinity,
        action: {
          label: 'Cancel',
          onClick: (e) => {
            // The toast stays open (it closes on its action otherwise).
            e.preventDefault();
            cancelling = true;
            toast.loading('Cancelling the recording…', { id, duration: Infinity, action: undefined });
            abort.abort();
          },
        },
      });
    };
    progress(0);
    setRecording(true);
    // Let the highlights clear from the map before the first frame.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    let lastPct = 0;
    try {
      const { blob, ext } = await recordSvgAnimation(svg, {
        frames,
        fps,
        drawFrame: (i) => control.drawAt(start + ((end - start) * i) / (frames - 1)),
        legend: withLegend ? legendForExport() : null,
        timestamp: includeTimestamp ? (i) => fmtPlaybackStamp(start + ((end - start) * i) / (frames - 1)) : null,
        signal: abort.signal,
        onProgress: (f) => {
          const pct = Math.floor(f * 100);
          if (pct !== lastPct) progress((lastPct = pct));
        },
      });
      downloadBlob(blob, exportFileName('ocdfg-animation', ext));
      toast.success('Video saved', { id, duration: 3000, action: undefined });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // A success toast: a plain one replacing the loading toast kept its spinner.
        toast.success('Recording cancelled', { id, duration: 3000, action: undefined });
      } else {
        console.error(err);
        toast.error(err instanceof Error ? err.message : 'Video export failed', { id, duration: 5000, action: undefined });
      }
    } finally {
      setRecording(false);
      if (!wasOpen) setAnimationOpen(false);
      control.drawAt(resumeAt);
    }
  };
  const resetTypeFilters = useCallback(
    () =>
      setSliderValue(() => {
        const next: Record<string, number> = {};
        for (const [type, max] of Object.entries(sliderMax)) next[type] = sliderMode === 'variants' ? max : 0;
        return next;
      }),
    [sliderMax, sliderMode],
  );
  /** What the saved asset's metadata records about the view it was saved from. */
  const savedViewState = useMemo(() => {
    const hidden = types.filter((t) => visibility[t] === false);
    const limits: Record<string, number> = {};
    for (const [type, max] of Object.entries(sliderMax)) {
      const value = sliderValue[type];
      if (value === undefined) continue;
      if (sliderMode === 'weight' ? value > 0 : value < max) limits[type] = value;
    }
    return {
      ...(hidden.length > 0 ? { hidden_object_types: hidden } : {}),
      ...(Object.keys(limits).length > 0 ? { [sliderMode === 'weight' ? 'min_weights' : 'variant_limits']: limits } : {}),
    };
  }, [types, visibility, sliderMax, sliderValue, sliderMode]);
  const anyTypeVisible = Object.values(visibility).some(Boolean);
  const hasActivities = (visibleGraph?.nodes ?? []).some((n) => n.kind === 'activity');
  const noActivitiesMessage =
    graph && graph.nodes.length > 0 && anyTypeVisible && !hasActivities && !held
      ? 'All activities are displayed in lower levels.'
      : null;

  const notes = [
    ...(result?.notes ?? []),
    ...(metroLayout?.notes ?? []),
    ...(metro && metroState.status === 'loading' ? ['Laying out the metro map…'] : []),
    ...(trees.status === 'loading' ? ['Running the inductive miner…'] : []),
    ...(trees.status === 'error' ? [`Inductive miner: ${trees.message}`] : []),
    ...(areas.status === 'loading' ? ['Computing the process areas…'] : []),
    ...(areas.status === 'error' ? [`Process areas: ${areas.message}`] : []),
  ];

  // The view's size, for the automatic fit and the legend's default; the
  // layout panel keeps the graph clear when there is room for that.
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // The lock: the page scrolls over the graph; Ctrl/⌘ + wheel, a pinch and a double-click still reach it.
  const lock = useCanvasLock(initialInteractionLocked);
  const locked = lock.locked;
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Until the user chooses: as the page's setting says (a dashboard's, see
  // legendStart), else by the width: in phone-sized boxes the open legend
  // would cover the whole graph, so it starts collapsed there.
  const [legendCollapsed, setLegendCollapsed] = useLegendCollapsed(width > 0 && width < LEGEND_AUTO_COLLAPSE_WIDTH);
  // Room kept free for the open layout panel where the box is wide enough;
  // in narrow boxes it lies over the graph.
  const panelRoom = editable && panelOpen && width - 24 >= 2 * LAYOUT_PANEL_WIDTH ? LAYOUT_PANEL_WIDTH + 36 : 24;

  // The boxes of the title and the legend (chip or open panel) in the
  // top-left corner, measured, for the fit.
  const chromeColumnRef = useRef<HTMLDivElement | null>(null);
  const [chromeRects, setChromeRects] = useState<{ title: FitRect | null; legend: FitRect | null; events: FitRect | null }>({
    title: null,
    legend: null,
    events: null,
  });
  const hasTitle = Boolean(title);
  // The title (with the filters) stays when the controls are switched off.
  const titleShown = !detail && hasTitle;
  useEffect(() => {
    const column = chromeColumnRef.current;
    if (!column || typeof ResizeObserver === 'undefined') return;
    const rectOf = (el: Element | null): FitRect | null =>
      el instanceof HTMLElement
        ? { x: column.offsetLeft + el.offsetLeft, y: column.offsetTop + el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }
        : null;
    const measure = () => {
      const next = {
        title: rectOf(column.querySelector('[data-testid="ocdfg-title"]')),
        legend: rectOf(column.querySelector('[data-testid="ocdfg-legend"]')),
        events: rectOf(column.querySelector('[data-testid="ocdfg-event-legend"]')),
      };
      setChromeRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    for (const child of Array.from(column.children)) observer.observe(child);
    return () => observer.disconnect();
    // The legend swaps between its chip and its panel when it collapses.
  }, [chrome, titleShown, legendCollapsed, eventTypesCollapsed, types.length, hasEventTypes]);

  // The quick style switch: in its host (a card header) or top right on the
  // canvas, where it is measured for the fit like the title.
  const styleSwitchShown = editable && graph != null && !lanesOnly;
  const styleSwitchOnCanvas = styleSwitchShown && !styleSwitchHost;
  const styleSwitchRef = useRef<HTMLButtonElement | null>(null);
  const [styleSwitchRect, setStyleSwitchRect] = useState<FitRect | null>(null);
  // Top right, in the title's row; where the title (with its filters) would
  // run under it (narrow boxes), one row lower, at the right end of the
  // legend's row, centred on its chip. Only the title's own width decides,
  // which doesn't depend on where the switch is.
  const titleRect = titleShown ? chromeRects.title : null;
  const styleSwitchBelowTitle =
    styleSwitchOnCanvas &&
    titleRect != null &&
    styleSwitchRect != null &&
    titleRect.x + titleRect.w + STYLE_SWITCH_GAP > width - STYLE_SWITCH_EDGE - styleSwitchRect.w;
  const styleSwitchTop =
    styleSwitchBelowTitle && titleRect
      ? titleRect.y + titleRect.h + TITLE_LEGEND_GAP + (LEGEND_CHIP_HEIGHT - STYLE_SWITCH_HEIGHT) / 2
      : STYLE_SWITCH_EDGE;
  useEffect(() => {
    const el = styleSwitchRef.current;
    if (!styleSwitchOnCanvas || !el || typeof ResizeObserver === 'undefined') {
      setStyleSwitchRect(null);
      return;
    }
    const measure = () => {
      const next = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
      setStyleSwitchRect((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // Its left edge follows the canvas' width.
    if (wrapRef.current) observer.observe(wrapRef.current);
    return () => observer.disconnect();
    // Measured again when it moves to the legend's row and back.
  }, [styleSwitchOnCanvas, styleSwitchTop]);
  // Both in the same card (switch in its header, animation card over it): the
  // animation card starts below the switch.
  const [hostedAnimationTop, setHostedAnimationTop] = useState<number | undefined>(undefined);
  useEffect(() => {
    const el = styleSwitchRef.current;
    if (!styleSwitchShown || !styleSwitchHost || !animationHost || !el || typeof ResizeObserver === 'undefined') {
      setHostedAnimationTop(undefined);
      return;
    }
    const measure = () => {
      const top = Math.round(el.getBoundingClientRect().bottom - animationHost.getBoundingClientRect().top + STYLE_SWITCH_GAP);
      setHostedAnimationTop((prev) => (prev === top ? prev : top));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(animationHost);
    return () => observer.disconnect();
  }, [styleSwitchShown, styleSwitchHost, animationHost]);

  // The fit mode (the fit button pressed): the graph is placed clear of the
  // canvas controls (see bestFit: only the view, never the layout), centred
  // while it has room and moved or shrunk only as far as a control would
  // cover it. Zooming or panning ends the mode.
  const legendBox = unionRect(chromeRects.legend, activityFrequency ? chromeRects.events : null);
  const legendBoxCollapsed = legendCollapsed && (!activityFrequency || eventTypesCollapsed);
  const fitPadding = detail ? { top: 4, right: 4, bottom: 4, left: 4 } : { top: FIT_GAP, bottom: FIT_GAP, left: FIT_GAP, right: panelRoom };
  const fitAvoid: FitRect[] =
    detail
      ? []
      : [
          // The header row: the title.
          ...(titleShown && chromeRects.title ? [{ ...chromeRects.title, header: true }] : []),
          // The legend: collapsed, a corner chip (the graph starts below it, or
          // beside it where it stays centred); the open panel is cleared on its
          // best side, and as it is large, it lies over the graph in narrow boxes.
          // The event type panel below it counts as part of it (one box for both).
          ...(chrome && legendBox
            ? [legendBoxCollapsed ? { ...legendBox, corner: true } : { ...legendBox, optional: true }]
            : []),
          ...(chrome && pillRegion ? [pillRect(pillRegion)] : []),
          // The style switch: a chip in the header row, top right, or (narrow
          // boxes) in the legend's row, cleared like the legend's chip.
          ...(styleSwitchOnCanvas && styleSwitchRect
            ? [styleSwitchBelowTitle ? { ...styleSwitchRect, corner: true } : { ...styleSwitchRect, header: true }]
            : []),
        ];
  const fitKey = `${options.mapStyle}|${options.direction}|${types.join(',')}`;

  // The graph fades in the first time it appears for a log (fadeIn); kept
  // here, as the canvas goes while no type is shown and comes back after.
  const { hidden: fadeHidden, hideFirstFor, reveal: revealGraph } = useFadeIn();
  const graphShown = Boolean((result && result.nodes.length > 0) || (metroLayout && metroLayout.stations.length > 0));
  // Before the paint, so a first graph never flashes unfitted.
  useLayoutEffect(() => {
    if (graphShown) hideFirstFor(fileId ?? null);
  }, [graphShown, fileId, hideFirstFor]);

  return (
    <div
      ref={wrapRef}
      style={{ height: resolveHeight(height), width: '100%', position: 'relative', overflow: 'hidden', background: '#fff' }}
      data-testid="ocdfg-view"
    >
      {metroLayout && metroLayout.stations.length > 0 && (
        <MetroDfgCanvas
          ref={canvasRef}
          layout={metroLayout}
          colors={colors}
          panZoom={!detail && lock.open}
          lockGestures={detail ? undefined : lock.gestures}
          showFrequencies={deferredOptions.showFrequencies}
          fitPadding={fitPadding}
          fitAvoid={fitAvoid}
          maxFitScale={detail ? 1 : 1.4}
          fitKey={fitKey}
          onFittedChange={setFitted}
          fadeHidden={fadeHidden}
          onSized={revealGraph}
          highlightType={recording ? null : hoverType}
          hoverFocus={!recording}
          tokenLayerRef={tokensShown ? tokenLayer : undefined}
          pulseLayerRef={tokensShown ? pulseLayer : undefined}
          dimArcs={dimForTokens}
          onFocusChange={tokensShown ? setFocusArcs : undefined}
          droppedActivities={droppedActivities}
          highlightActivity={recording ? null : hoverActivity}
        />
      )}
      {!metro && result && result.nodes.length > 0 && (
        <LanesCanvas
          ref={canvasRef}
          result={result}
          options={deferredOptions}
          colors={colors}
          panZoom={!detail && lock.open}
          lockGestures={detail ? undefined : lock.gestures}
          tokenLayerRef={tokensShown ? tokenLayer : undefined}
          pulseLayerRef={tokensShown ? pulseLayer : undefined}
          dimArcs={dimForTokens}
          onFocusChange={tokensShown ? setFocusArcs : undefined}
          hoverFocus={!recording}
          deviationEmphasis={deviationEmphasis}
          droppedActivities={droppedActivities}
          highlightActivity={recording ? null : hoverActivity}
          fitPadding={fitPadding}
          fitAvoid={fitAvoid}
          maxFitScale={detail ? 1 : 1.4}
          fitKey={fitKey}
          onFittedChange={setFitted}
          fadeHidden={fadeHidden}
          onSized={revealGraph}
          highlightType={recording ? null : hoverType}
        />
      )}

      {children}

      {!detail && <CanvasLockHint hint={lock.hint} />}

      {layoutError && (
        <div className="absolute inset-x-0 top-1/2 z-10 text-center text-sm text-red-600">The layout failed: {layoutError}</div>
      )}

      {noActivitiesMessage && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(255, 255, 255, 0.96)',
            color: '#64748B',
            fontFamily: 'var(--font-primary, Inter, sans-serif)',
            fontSize: 12,
            fontWeight: 500,
            textAlign: 'center',
            padding: 24,
            zIndex: 10,
            pointerEvents: 'none',
          }}
        >
          {noActivitiesMessage}
        </div>
      )}

      {held && (
        <OcdfgLayoutStatusCard
          state="held"
          nodes={visibleGraph?.nodes.length ?? 0}
          arcs={arcCount}
          hint={
            chrome
              ? sliderMode === 'weight'
                ? 'Hide object types or raise Min Weight in the legend for a smaller graph.'
                : 'Hide object types or lower the variant sliders in the legend for a smaller graph.'
              : undefined
          }
          compact={detail}
          graphShown={false}
          onCancel={() => undefined}
          onStart={() => setApprovedGraph(graph)}
        />
      )}

      {(chrome || titleShown) && (
        <div
          ref={chromeColumnRef}
          data-testid="ocdfg-chrome-column"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 16,
            left: 16,
            display: 'flex',
            flexDirection: 'column',
            // Close under the title, so title and legend read as one group.
            gap: TITLE_LEGEND_GAP,
            maxHeight: `calc(100% - ${16 + legendRoomBelow}px)`,
            zIndex: 15,
          }}
        >
          {/* No inset of its own: the title starts at the canvas's 16 px margin
              like on the other cards (top aligned, not centred, so it sits at the
              same height as a chart card's title); the box keeps the height of
              the panels' collapsed chips (30 px), so the legend stays put. */}
          {titleShown && (
            <div
              data-testid="ocdfg-title"
              style={{
                // As wide as the title (not the column), for the fit.
                alignSelf: 'flex-start',
                display: 'flex',
                alignItems: 'flex-start',
                minHeight: 30,
                fontFamily: 'var(--font-primary, Inter, sans-serif)',
                textAlign: 'left',
              }}
            >
              {title}
            </div>
          )}

          {/* The object and event type panels: one column, as wide as the
              object type panel (the event type panel follows its width). */}
          {chrome && (types.length > 0 || activityFrequency) && (
          <div
            style={{
              alignSelf: 'flex-start',
              display: 'flex',
              flexDirection: 'column',
              gap: TITLE_LEGEND_GAP,
              minHeight: 0,
            }}
          >
          {types.length > 0 && (
            <ObjectTypePanel
              testId="ocdfg-legend"
              types={types.map((type) => ({ type, color: colors[type], available: available.has(type) }))}
              visibility={visibility}
              onVisibilityChange={setVisibility}
              onHighlight={setHoverType}
              renderDetail={renderTypeFilter}
              detailSummary={typeFilterSummary}
              menuItems={[{ label: sliderMode === 'weight' ? 'Reset min. weights' : 'Reset variant filters', onSelect: resetTypeFilters }]}
              collapsed={legendCollapsed}
              onCollapsedChange={setLegendCollapsed}
            />
          )}

          {activityFrequency && (
            <EventTypesPanel
              testId="ocdfg-event-legend"
              matchColumnWidth
              chipWithinColumn={types.length > 0 && !legendCollapsed}
              share={activityFrequency.share}
              counts={activityFrequency.counts}
              updating={activityFrequency.pending}
              onPreview={setPreviewShare}
              onCommit={onCommitShare}
              onHighlight={setHoverActivity}
              collapsed={eventTypesCollapsed}
              onCollapsedChange={setEventTypesCollapsed}
            />
          )}
          </div>
          )}

        </div>
      )}

      {styleSwitchShown &&
        (() => {
          // Lanes or metro, quickly: the same option as the layout panel's switch, stored with this view only.
          const label = MAP_STYLES.find((st) => st.value === options.mapStyle)?.label;
          const menu = (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  ref={styleSwitchRef}
                  type="button"
                  disabled={recording}
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  aria-label={`Map style: ${label}`}
                  title="Lanes or metro map (this view only)"
                  data-testid="ocdfg-style-switch"
                  className={STYLE_SWITCH_CLASS}
                  style={
                    styleSwitchHost
                      ? undefined
                      : { position: 'absolute', top: styleSwitchTop, right: STYLE_SWITCH_EDGE, zIndex: 15 }
                  }
                >
                  <Route className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuRadioGroup value={options.mapStyle} onValueChange={(v) => update({ mapStyle: v as LayoutOptions['mapStyle'] })}>
                  {MAP_STYLES.map((st) => (
                    <DropdownMenuRadioItem key={st.value} value={st.value} className="items-start">
                      <span className="flex flex-col gap-0.5">
                        <span className="text-xs font-medium">{st.label}</span>
                        <span className="text-[11px] leading-snug text-muted-foreground">{st.hint}</span>
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          );
          return styleSwitchHost ? createPortal(menu, styleSwitchHost) : menu;
        })()}

      {/* Only with a graph (also while every type is hidden in the legend):
          before it the status in the middle holds what there is to do. */}
      {chrome && graph && (
        // The legend holds the top-left corner and the animation panel the top right.
        <ControlPill
          spots={OCDFG_PILL_SPOTS}
          storageKey={`ocdfg:${layoutScope ?? 'default'}`}
          onRegionChange={setPillRegion}
        >
            <Button type="button" variant="outline" size="icon" onClick={() => canvasRef.current?.zoom(1 / 1.25)} className="rounded-full h-9 w-9" title="Zoom in">
              <PlusIcon className="h-4 w-4" />
            </Button>
            <Button type="button" variant="outline" size="icon" onClick={() => canvasRef.current?.zoom(1.25)} className="rounded-full h-9 w-9" title="Zoom out">
              <MinusIcon className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant={fitted ? 'secondary' : 'outline'}
              size="icon"
              onClick={() => canvasRef.current?.fit()}
              className="rounded-full h-9 w-9"
              title={fitted ? 'Fitted to view: follows the panels until you zoom or pan' : 'Fit to view'}
              aria-label="Fit to view"
              aria-pressed={fitted}
            >
              <ScanIcon className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant={locked ? 'secondary' : 'outline'}
              size="icon"
              onClick={() => lock.setLocked((prev) => !prev)}
              className="rounded-full h-9 w-9"
              title={lockButtonTitle(locked)}
              aria-label={locked ? 'Unlock interactions' : 'Lock interactions'}
              aria-pressed={locked}
            >
              {locked ? <LockIcon className="h-4 w-4" /> : <UnlockIcon className="h-4 w-4" />}
            </Button>
            {canAnimateTokens && (
              // The token animation's panel (top right); one of it and the layout panel at a time.
              <PillToggle
                label="Animation"
                open={animationOpen}
                onToggle={() => {
                  // While recording the card is the recorder: it stays open.
                  if (recording) return;
                  // Opening starts the animation (no extra "Animate" click);
                  // closing leaves it running.
                  if (!animationOpen) setTokensOn(true);
                  setAnimationOpen(!animationOpen);
                  setPanelOpen(false);
                }}
                running={tokensOn}
                runningHint="the animation is on"
              >
                <Play className="h-4 w-4" />
              </PillToggle>
            )}
            {editable && (
              <Button
                type="button"
                variant={panelOpen ? 'secondary' : 'outline'}
                size="icon"
                onClick={() => {
                  setPanelOpen((prev) => !prev);
                  setAnimationOpen(false);
                }}
                disabled={recording}
                className="rounded-full h-9 w-9"
                title={panelOpen ? 'Close the layout settings' : 'Change the layout'}
                aria-label="Change the layout"
                aria-pressed={panelOpen}
              >
                <SlidersHorizontal className="h-4 w-4" />
              </Button>
            )}
            {graphShown && (
              // What the canvas shows, as a PNG or (the animation) a video; with the legend in a
              // strip below. The download panel the handover has too (ExportPanel).
              <Button
                type="button"
                variant={exportOpen ? 'secondary' : 'outline'}
                size="icon"
                className="rounded-full h-9 w-9"
                disabled={recording}
                onClick={() => {
                  if (!exportOpen) {
                    const control = animationControl.current;
                    setVideoSeconds(control ? videoLengthOf(control) : null);
                  }
                  setExportOpen(!exportOpen);
                }}
                title={recording ? 'Recording the video…' : 'Download the view'}
                aria-label="Download the view"
                aria-expanded={exportOpen}
              >
                {recording ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              </Button>
            )}
            {canSaveAsset && fileId != null && (
              // Saves the graph as shown (hidden types, sliders, filters), not a new discovery.
              <SaveModelAssetButton
                fileId={fileId}
                filterEnabled={filterEnabled}
                localFilterParams={localFilterParams}
                modelType="OCDFG"
                params={savedViewState}
                getShownContent={() => (visibleGraph ? toOcdfgAsset(visibleGraph) : undefined)}
                // Every type hidden, or nothing left by the filters: a click says nothing was saved.
                empty={!visibleGraph || visibleGraph.arcs.length === 0}
                iconOnly
                className="rounded-full h-9 w-9"
              />
            )}
        </ControlPill>
      )}

      {/* The download panel opens at the pill, as the handover's (panelAtPill); a click beside it closes it. */}
      {chrome && graph && graphShown && exportOpen && (
        <>
          <div style={{ position: 'absolute', inset: 0, zIndex: 19 }} onClick={() => setExportOpen(false)} />
          <div
            style={{
              position: 'absolute',
              ...panelAtPill(pillRegion),
              width: 272,
              zIndex: 20,
              ...CANVAS_PANEL_SHELL,
              border: '1px solid #E2E8F0',
              boxShadow: '0 10px 24px rgba(15,23,42,0.14)',
              overflow: 'hidden',
              overflowY: 'auto',
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <ExportPanel<OcdfgExportDetail>
              idPrefix="ocdfg"
              details={OCDFG_EXPORT_DETAILS}
              detail={exportDetail}
              onDetailChange={setExportDetail}
              timestamp={includeTimestamp}
              onTimestampChange={setIncludeTimestamp}
              // Each download closes the panel, as the menu it replaced did.
              onImage={() => {
                setExportOpen(false);
                downloadView(exportDetail === 'legend');
              }}
              fps={videoFps}
              onFpsChange={setVideoFps}
              onVideo={() => {
                setExportOpen(false);
                void recordVideo(exportDetail === 'legend');
              }}
              canRecord={canRecord}
              recording={recording}
              hint={
                canRecord && videoSeconds != null
                  ? `${fmtVideoLength(videoSeconds)} at the current playback speed, recorded in real time. Change the speed to change the length.`
                  : 'Start the animation to record it or to stamp its time.'
              }
              onClose={() => setExportOpen(false)}
            />
          </div>
        </>
      )}

      {canAnimateTokens && (
        <AnimationPanel
          open={animationOpen}
          onClose={() => setAnimationOpen(false)}
          pillRegion={pillRegion}
          host={animationHost}
          // Below the style switch, on the canvas or in the card holding both.
          top={
            styleSwitchOnCanvas && !animationHost
              ? styleSwitchTop + STYLE_SWITCH_HEIGHT + STYLE_SWITCH_GAP
              : animationHost
                ? hostedAnimationTop
                : undefined
          }
          highlightType={recording ? null : hoverType}
          active={tokensOn}
          onStop={() => {
            setTokensOn(false);
            setAnimationOpen(false);
          }}
          state={flows}
          layer={tokenLayer}
          paths={tokenPaths}
          effects={tokenEffects}
          focusArcs={recording ? null : focusArcs}
          controlRef={animationControl}
          recording={recording}
          colors={colors}
          variantLimit={sliderMode === 'variants' ? sliderValue : undefined}
        />
      )}

      {editable && panelOpen && (
        <LayoutPanel
          options={options}
          defaults={layoutDefaults}
          onChange={update}
          onReset={reset}
          showMapStyle={!lanesOnly}
          onClose={() => setPanelOpen(false)}
          onGallery={visibleGraph && !metro ? setGalleryAspect : undefined}
          laneOrder={result?.laneOrder ?? []}
          colors={colors}
          metrics={result?.metrics}
          notes={notes}
        />
      )}

      {galleryAspect && visibleGraph && (
        <Gallery
          graph={visibleGraph}
          extras={extras}
          options={options}
          colors={colors}
          aspect={galleryAspect}
          onPick={update}
          onClose={() => setGalleryAspect(null)}
        />
      )}
    </div>
  );
}
