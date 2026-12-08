/**
 * The "Animation" card of the graph canvases (the DFG's tokens, the
 * handover's dots), opened from the control pill (PillToggle), top right, in
 * the canvas panels' frosted frame; or, given a `host`, top right in that
 * (e.g. the analysis card's header, the card reaching down over the canvas).
 * Compact by default:
 *  - play / pause and stop, the moment (date, and the clock with the day),
 *    the speed (a chip opening its slider), loop and a chevron that expands the card;
 *  - the time slider, with a faint activity strip behind it (`strip`): the
 *    part already played darker; dragging or clicking anywhere on it jumps.
 *    It is inset as the chart's plot, so its thumb sits above the playhead.
 * Expanded (kept per viewer under `sizeKey`) it adds the activity chart (the
 * visualizer renders it, ActivityChart, at the height the card gives it) and
 * an optional extra row (e.g. the handover's connectors). A grip in the
 * bottom-left corner makes the card wider, and expanded the chart taller;
 * with less room (a small box, the pill below it) the chart is shown only as
 * tall as fits.
 *
 * The card is only the controls: the visualizer runs the playback and draws
 * the animation, so hiding the card (the pill button, Escape) keeps it
 * running. During playback the visualizer moves the slider and the chart's
 * playhead every frame through `moverRef`, without a render.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Gauge, Loader2, Pause, Play, Repeat, Square } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Slider } from '@/components/ui/slider';
import { cn } from '@/lib/utils';
import { CANVAS_PANEL_SHELL, PANEL_ICON_BUTTON_CLASS } from './panelHeader';
import { roomBelowForPill, type PillRegion } from './pillSpots';
import {
  PLAYBACK_PANEL_MIN,
  SPEED_STEPS,
  FLASH_STEPS,
  flashIndex,
  fmtFlash,
  clampPlaybackPanelSize,
  fmtPlaybackClock,
  fmtPlaybackDate,
  fmtSpeed,
  loadPlaybackPanelSize,
  savePlaybackPanelSize,
  speedIndex,
  timelineKeyTarget,
  type PlaybackPanelSize,
} from './playback';

/** Distance of the panel from the canvas' right edge, and from its bottom without the pill below it. */
const EDGE = 16;
/** Card padding and border around its content, for its reach from the right edge. */
const PANEL_CHROME_WIDTH = 30;

/**
 * The thin slider of the canvas panels (as the object type panel's filters):
 * thin slate track, the part up to the thumb darker, a small round thumb.
 * (Class names written out in full, so Tailwind finds them.)
 */
const THIN_SLIDER =
  '[&_[data-slot=slider-track]]:h-1 [&_[data-slot=slider-track]]:bg-slate-200 [&_[data-slot=slider-range]]:bg-slate-600 [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-slate-600';

/**
 * Drag grip in the panel's bottom-left corner. The panel is pinned top right,
 * so dragging left widens it and dragging down makes the chart taller (not
 * in the compact card, which has none), until the panel reaches the room's
 * bottom. The size is stored when the drag ends.
 */
function ResizeGrip({
  size,
  onResize,
  top,
  bottomClearance,
  sizeKey,
  widthOnly = false,
}: {
  /** The compact card has no chart: only its width changes. */
  widthOnly?: boolean;
  size: PlaybackPanelSize;
  onResize: (size: PlaybackPanelSize) => void;
  top: number;
  /** Room kept free below the panel (the canvas edge, or the control pill). */
  bottomClearance: number;
  sizeKey: string;
}) {
  const drag = useRef<{ x: number; y: number; start: PlaybackPanelSize; last: PlaybackPanelSize; maxChart: number } | null>(null);
  const endDrag = () => {
    const d = drag.current;
    drag.current = null;
    if (d) savePlaybackPanelSize(sizeKey, d.last);
  };
  return (
    <div
      role="separator"
      aria-label="Resize animation panel"
      title={widthOnly ? 'Drag to change the width' : 'Drag to resize'}
      className={cn(
        'absolute left-0 bottom-0 h-3.5 w-3.5 touch-none text-muted-foreground/60 hover:text-muted-foreground',
        widthOnly ? 'cursor-ew-resize' : 'cursor-nesw-resize',
      )}
      onPointerDown={(e) => {
        e.preventDefault(); // no text selection while dragging
        e.currentTarget.setPointerCapture(e.pointerId);
        // The grip sits in the panel, the panel in the canvas: the chart may
        // grow by whatever room is left below the panel.
        const panel = e.currentTarget.offsetParent as HTMLElement | null;
        const canvas = panel?.offsetParent as HTMLElement | null;
        const room = panel && canvas ? canvas.clientHeight - top - bottomClearance - panel.scrollHeight : Infinity;
        drag.current = { x: e.clientX, y: e.clientY, start: size, last: size, maxChart: size.chartHeight + Math.max(0, room) };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.last = clampPlaybackPanelSize({
          width: d.start.width + (d.x - e.clientX),
          chartHeight: widthOnly ? d.start.chartHeight : Math.min(d.maxChart, d.start.chartHeight + (e.clientY - d.y)),
        });
        onResize(d.last);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <svg viewBox="0 0 14 14" className="h-full w-full" aria-hidden>
        <path d="M3 4 L10 11 M3 8 L6 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    </div>
  );
}

/** What the panel shows: the loading line, a message (with Stop), or the controls. */
export type PlaybackStatus =
  | { kind: 'loading'; text: string }
  | { kind: 'message'; text: string; error?: boolean }
  | { kind: 'ready' };

type Mover = (time: number) => void;

export interface PlaybackPanelProps {
  /** Whether the card is shown (the pill button); the animation runs on while it is not. */
  open: boolean;
  /** Hide the card (Escape); the animation runs on. */
  onClose: () => void;
  status: PlaybackStatus;
  /** The log's time span (null until it is loaded). */
  timeline: { start: number; end: number } | null;
  /** The current moment (seconds), as rendered; playback moves it in between through `moverRef`. */
  time: number;
  /** Jump to a moment (the slider). */
  onScrub: (time: number) => void;
  /**
   * Set by the card to a function moving its slider, readout and the chart's
   * playhead to a moment without a render: playback calls it every frame.
   */
  moverRef?: RefObject<Mover | null>;
  /** The activity strip behind the slider, 0..1 per bin (activityStrip). */
  strip?: number[];
  /** The chart at the height the card has for it; it sets `chartMover` to its playhead mover (ActivityChart's moverRef). */
  renderChart: (height: number, chartMover: RefObject<Mover | null>) => ReactNode;
  playing: boolean;
  onPlay: () => void;
  onPause: () => void;
  loop: boolean;
  onLoopChange: (loop: boolean) => void;
  /** Stop: the animation ends (the visualizer also closes the card). */
  onStop: () => void;
  /** Seconds of the log per second; the slider snaps to SPEED_STEPS. */
  speed: number;
  onSpeedChange: (speed: number) => void;
  /**
   * How long the map's flashes last on screen (the metro map's start and end
   * places), set under the speed in its popover. Without, no flash slider.
   */
  flash?: { seconds: number; onChange: (seconds: number) => void } | null;
  /** In the expanded card below loop and stop, e.g. the handover's connectors. */
  extraRow?: ReactNode;
  /** Where the canvas' control pill sits: the card ends above it when it is below the card. */
  pillRegion?: PillRegion | null;
  /** Distance from the canvas' top (below chips there, if any). */
  top?: number;
  /**
   * Where the card goes instead of the canvas: positioned top right in it.
   * It should cover the canvas' bottom and right edges too (the pill's room
   * and the chart's are taken from it), e.g. an overlay over a card holding a
   * header and the canvas.
   */
  host?: HTMLElement | null;
  /** localStorage key of the card's size (and, with ".expanded", whether it is expanded). */
  sizeKey: string;
  /** Prefix of the test ids (`${prefix}-animation-panel`). */
  testIdPrefix?: string;
  /**
   * While a video of the animation is recorded: the card follows the recording
   * (moved through `moverRef`), compact, its controls off, and a red record
   * mark in place of play and stop (cancelling is the progress toast's).
   */
  recording?: boolean;
}

const loadExpanded = (key: string) => {
  try {
    return localStorage.getItem(`${key}.expanded`) === '1';
  } catch {
    return false;
  }
};
const saveExpanded = (key: string, expanded: boolean) => {
  try {
    localStorage.setItem(`${key}.expanded`, expanded ? '1' : '0');
  } catch {
    /* not persisted */
  }
};

/** Where `time` lies on the timeline, 0..1. */
const fractionOf = (time: number, timeline: { start: number; end: number }) => {
  const span = timeline.end - timeline.start;
  return span > 0 ? Math.min(1, Math.max(0, (time - timeline.start) / span)) : 0;
};

/** Height (px) of the activity strip's tallest bar. */
const STRIP_H = 14;
/** A strip bar's colour: darker up to the moment `frac` (0–1). */
const stripBarColor = (i: number, count: number, frac: number) => ((i + 0.5) / count <= frac ? '#94a3b8' : '#e2e8f0');

export function PlaybackPanel({
  open,
  onClose,
  status,
  timeline,
  time,
  onScrub,
  moverRef,
  strip,
  renderChart,
  playing,
  onPlay,
  onPause,
  loop,
  onLoopChange,
  onStop,
  speed,
  onSpeedChange,
  flash = null,
  extraRow,
  pillRegion = null,
  top = EDGE,
  host = null,
  sizeKey,
  testIdPrefix = 'playback',
  recording = false,
}: PlaybackPanelProps) {
  const [panelSize, setPanelSize] = useState(() => loadPlaybackPanelSize(sizeKey));
  const [expanded, setExpanded] = useState(() => loadExpanded(sizeKey));
  const toggleExpanded = () => {
    saveExpanded(sizeKey, !expanded);
    setExpanded(!expanded);
  };
  const bottomClearance = roomBelowForPill(pillRegion, false, {
    fallback: EDGE,
    reach: EDGE + panelSize.width + PANEL_CHROME_WIDTH,
  });

  // --- the chart gives way ------------------------------------------------------
  // With less room (the pill below the card, a small box) the chart is shown
  // only as tall as fits, so the card does not scroll; with room again it is
  // back at the height chosen with the grip (panelSize, which stays as it is).
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [chartRoom, setChartRoom] = useState<number | null>(null);
  const chartHeight = Math.max(PLAYBACK_PANEL_MIN.chartHeight, Math.min(panelSize.chartHeight, chartRoom ?? Infinity));
  const chartHeightRef = useRef(chartHeight);
  chartHeightRef.current = chartHeight;
  const ready = status.kind === 'ready' && timeline != null;
  useEffect(() => {
    const panel = panelRef.current;
    const canvas = panel?.offsetParent as HTMLElement | null;
    if (!open || !ready || !expanded || !panel || !canvas || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      // Room the canvas leaves the card, less everything in it but the chart (borders included).
      const room = canvas.clientHeight - top - bottomClearance;
      const rest = panel.scrollHeight + (panel.offsetHeight - panel.clientHeight) - chartHeightRef.current;
      const next = Math.floor(room - rest);
      setChartRoom((prev) => (prev === next ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open, ready, expanded, bottomClearance, top]);

  // --- every frame: the slider, the readout and the chart's playhead ------------
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const dateRef = useRef<HTMLDivElement | null>(null);
  const clockRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const chartMover = useRef<Mover | null>(null);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const move = useCallback((t: number) => {
    const tl = timelineRef.current;
    if (tl) {
      const pct = `${fractionOf(t, tl) * 100}%`;
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (dateRef.current) dateRef.current.textContent = fmtPlaybackDate(t);
      if (clockRef.current) clockRef.current.textContent = fmtPlaybackClock(t, tl);
      // The strip's bars up to the moment, as it is rendered (stripBarColor).
      const bars = stripRef.current?.children;
      if (bars) {
        const f = fractionOf(t, tl);
        for (let i = 0; i < bars.length; i++) (bars[i] as HTMLElement).style.background = stripBarColor(i, bars.length, f);
      }
    }
    chartMover.current?.(t);
  }, []);
  useEffect(() => {
    if (!moverRef) return;
    moverRef.current = move;
    return () => {
      moverRef.current = null;
    };
  }, [moverRef, move]);

  if (!open) return null;

  const playButtons = recording ? (
    // Recording: the red record mark (as tall as the play button, so the row keeps its height).
    <div
      className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-red-600 px-3 text-[11px] font-semibold tracking-wide text-white"
      title="Recording the video"
      role="status"
      aria-label="Recording the video"
      data-testid={`${testIdPrefix}-recording`}
    >
      <span className="h-2 w-2 animate-pulse rounded-full bg-white" aria-hidden />
      REC
    </div>
  ) : (
    <div className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        className={ROUND_BUTTON}
        onClick={playing ? onPause : onPlay}
        title={playing ? 'Pause' : 'Play'}
        aria-label={playing ? 'Pause' : 'Play'}
        disabled={!ready}
      >
        {playing ? <Pause className="h-3.5 w-3.5" fill="currentColor" /> : <Play className="ml-0.5 h-3.5 w-3.5" fill="currentColor" />}
      </button>
      <button type="button" className={ROUND_BUTTON} onClick={onStop} title="Stop" aria-label="Stop">
        <Square className="h-3 w-3" fill="currentColor" />
      </button>
    </div>
  );

  let body: ReactNode;
  if (status.kind === 'loading' || (status.kind === 'ready' && !timeline)) {
    body = (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label={status.kind === 'loading' ? status.text : 'Loading'} />
        {status.kind === 'loading' ? status.text : 'Loading…'}
      </div>
    );
  } else if (status.kind === 'message') {
    body = (
      <div className="flex items-center gap-2">
        <span className={cn('flex-1 text-xs', status.error ? 'text-red-600' : 'text-muted-foreground')}>{status.text}</span>
        <button type="button" className={PANEL_ICON_BUTTON_CLASS} onClick={onStop} title="Stop">
          <Square className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  } else {
    const tl = timeline!;
    const frac = fractionOf(time, tl);
    const scrubFromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const f = rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
      onScrub(tl.start + f * (tl.end - tl.start));
    };
    body = (
      <>
        {/* Play, the moment, the speed and the chevron. */}
        <div className="flex items-center gap-2.5">
          {playButtons}
          <div className="min-w-0 flex-1 leading-tight">
            <div ref={dateRef} className="truncate text-[13px] font-semibold tabular-nums text-slate-900" data-testid={`${testIdPrefix}-animation-date`}>
              {fmtPlaybackDate(time)}
            </div>
            <div ref={clockRef} className="truncate text-[11px] tabular-nums text-slate-500">
              {fmtPlaybackClock(time, tl)}
            </div>
          </div>
          {/* While recording the speed and loop are fixed: the video plays at the speed it started with. */}
          <div className={cn('flex shrink-0 items-center gap-1', recording && 'opacity-40')} inert={recording}>
            <SpeedChip speed={speed} onSpeedChange={onSpeedChange} flash={flash} />
            <button
              type="button"
              // As tall as the speed chip beside it.
              className={cn(ROUND_BUTTON, 'h-7 w-7', loop ? 'bg-slate-100 text-slate-900 hover:bg-slate-200' : 'text-slate-400')}
              onClick={() => onLoopChange(!loop)}
              title={loop ? 'Loop on' : 'Loop off'}
              aria-label="Loop"
              aria-pressed={loop}
            >
              <Repeat className="h-3.5 w-3.5" />
            </button>
          </div>
          {/* While recording the card stays compact: the chart could move the playhead. */}
          <button
            type="button"
            className={cn(PANEL_ICON_BUTTON_CLASS, recording && 'opacity-40')}
            inert={recording}
            onClick={toggleExpanded}
            title={expanded ? 'Hide the chart' : 'Show the chart'}
            aria-label={expanded ? 'Hide the chart' : 'Show the chart'}
            aria-expanded={expanded}
          >
            <ChevronDown className={cn('h-4 w-4 transition-transform', expanded && 'rotate-180')} />
          </button>
        </div>

        {/* The time slider over the activity strip; inset as the chart's plot (px-2), so the thumb sits above its playhead. */}
        <div
          className={cn('group relative mx-2 h-7 touch-none rounded-sm outline-none', recording ? 'cursor-default' : 'cursor-pointer')}
          // While recording it only shows how far the recording is.
          inert={recording}
          role="slider"
          tabIndex={0}
          aria-label="Point in time"
          aria-valuemin={tl.start}
          aria-valuemax={tl.end}
          aria-valuenow={time}
          aria-valuetext={`${fmtPlaybackDate(time)} ${fmtPlaybackClock(time, tl)}`}
          onKeyDown={(e) => {
            const next = timelineKeyTarget(e.key, time, tl);
            if (next == null) return;
            e.preventDefault();
            onScrub(next);
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            scrubFromPointer(e);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) scrubFromPointer(e);
          }}
        >
          {strip && strip.length > 0 && (
            <div ref={stripRef} aria-hidden className="absolute inset-x-0 bottom-3.5 flex items-end gap-px" style={{ height: STRIP_H }}>
              {strip.map((v, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-[1px]"
                  style={{ height: Math.max(2, Math.round(v * STRIP_H)), background: stripBarColor(i, strip.length, frac) }}
                />
              ))}
            </div>
          )}
          <div className="absolute inset-x-0 bottom-2 h-1 rounded-full bg-slate-200" />
          <div
            ref={fillRef}
            className={cn('absolute bottom-2 left-0 h-1 rounded-full', recording ? 'bg-red-600' : 'bg-slate-700')}
            style={{ width: `${frac * 100}%` }}
          />
          <div
            ref={thumbRef}
            aria-hidden
            // Centred half a pixel right of its moment: the chart's playhead is a 1 px line starting there.
            className={cn(
              'pointer-events-none absolute bottom-[3px] h-3 w-3 rounded-full border-2 bg-white group-focus-visible:ring-2 group-focus-visible:ring-slate-400',
              recording ? 'border-red-600' : 'border-slate-700',
            )}
            style={{ left: `${frac * 100}%`, marginLeft: -5.5 }}
          />
        </div>

        {expanded && !recording && (
          <>
            {renderChart(chartHeight, chartMover)}
            {extraRow && <div className="flex justify-end">{extraRow}</div>}
          </>
        )}
      </>
    );
  }

  const card = (
    <div
      ref={panelRef}
      // The canvas below pans on pointer drags; the card is not part of it.
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !recording) onClose();
      }}
      role="group"
      aria-label={recording ? 'Animation, recording a video' : 'Animation'}
      style={{
        ...CANVAS_PANEL_SHELL,
        // Recording: framed in red, as a recorder.
        ...(recording ? { outline: '2px solid #dc2626', outlineOffset: -1 } : {}),
        position: 'absolute',
        top,
        right: EDGE,
        zIndex: 13,
        overflowY: 'auto',
        maxHeight: `calc(100% - ${top + bottomClearance}px)`,
        padding: '10px 12px',
        // In a host overlay that lets the pointer through to what is below.
        pointerEvents: 'auto',
      }}
    >
      <div className="flex flex-col gap-1.5" style={{ width: panelSize.width }} data-testid={`${testIdPrefix}-animation-panel`}>
        {body}
      </div>
      {ready && (
        // Resizing starts from the chart as shown; compact, only the width.
        <ResizeGrip
          widthOnly={!expanded}
          size={expanded ? { ...panelSize, chartHeight } : panelSize}
          onResize={setPanelSize}
          top={top}
          bottomClearance={bottomClearance}
          sizeKey={sizeKey}
        />
      )}
    </div>
  );
  return host ? createPortal(card, host) : card;
}

/** Play, stop and loop: round, as the speed chip. */
const ROUND_BUTTON =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-40';

/** The speed chip: icon and multiplier. */
const CHIP =
  'flex h-7 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50';

/**
 * The speed as a chip; it opens the speed slider (log steps, a multiplier of
 * real time) and, given `flash`, the flash length's below it.
 */
function SpeedChip({
  speed,
  onSpeedChange,
  flash,
}: {
  speed: number;
  onSpeedChange: (speed: number) => void;
  flash: PlaybackPanelProps['flash'];
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  // Closes on a press anywhere else. Listened to before the page sees it: the
  // card and the canvas stop pointer presses, so the popover's own outside
  // check never hears them.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (triggerRef.current?.contains(target) || contentRef.current?.contains(target))) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button ref={triggerRef} type="button" className={cn(CHIP, 'shrink-0 tabular-nums')} title="Playback speed" aria-label={`Playback speed: ${fmtSpeed(speed)}`}>
          <Gauge className="h-3.5 w-3.5" />
          {fmtSpeed(speed)}
        </button>
      </PopoverTrigger>
      <PopoverContent ref={contentRef} align="end" className="w-60 p-3" onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <span className="w-8 shrink-0 text-[11px] text-slate-500">Speed</span>
          <Slider
            min={0}
            max={SPEED_STEPS.length - 1}
            step={1}
            value={[speedIndex(speed)]}
            onValueChange={([i]) => onSpeedChange(SPEED_STEPS[i])}
            thumbAriaLabel="Playback speed"
            className={cn('flex-1', THIN_SLIDER)}
          />
          <span className="w-10 shrink-0 whitespace-nowrap text-right text-[11px] font-medium tabular-nums text-slate-700">{fmtSpeed(speed)}</span>
        </div>
        {flash && (
          // How long a start or end place stays lit, on screen at any speed.
          <div className="mt-2.5 flex items-center gap-2" title="How long a start or end place lights up">
            <span className="w-8 shrink-0 text-[11px] text-slate-500">Flash</span>
            <Slider
              min={0}
              max={FLASH_STEPS.length - 1}
              step={1}
              value={[flashIndex(flash.seconds)]}
              onValueChange={([i]) => flash.onChange(FLASH_STEPS[i])}
              thumbAriaLabel="Flash length"
              className={cn('flex-1', THIN_SLIDER)}
            />
            <span className="w-10 shrink-0 whitespace-nowrap text-right text-[11px] font-medium tabular-nums text-slate-700">{fmtFlash(flash.seconds)}</span>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export default PlaybackPanel;
