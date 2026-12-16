/**
 * The OC-DFG's animation: the tokens drawn into the canvas' token layer, the
 * playback, and its panel (the shared PlaybackPanel with the shared
 * ActivityChart, as the handover's). The panel is opened from a button of the
 * control pill (PillToggle). The playback state lives here, outside the
 * panel, so closing the panel keeps the animation running.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { ActivityChart } from '@/components/canvas/ActivityChart';
import { PlaybackPanel, type PlaybackStatus } from '@/components/canvas/PlaybackPanel';
import { activityStrip, defaultSpeed, fmtPlaybackTime, loadFlashSeconds, saveFlashSeconds } from '@/components/canvas/playback';
import type { PillRegion } from '@/components/canvas/pillSpots';
import {
  ACTIVITY_METRICS,
  computeAgeSeries,
  computeBalanceSeries,
  computeObjectSeries,
  type ActivityMetric,
} from './animationCharts';
import { FLASH_SECONDS, tokensAt, type AnimationEffects, type TokenPath } from './tokenAnimation';
import type { FlowsState } from './useOcdfgFlows';

const DOT_RADIUS = 4;
/** Opacity of the tokens of the other types while one type is highlighted (as their arcs). */
const FADED_TOKEN_OPACITY = 0.15;
const SVG_NS = 'http://www.w3.org/2000/svg';
const PANEL_SIZE_KEY = 'ocdfg.animationPanelSize';
const FLASH_KEY = 'ocdfg.flashSeconds';

// --- the panel -----------------------------------------------------------------
export interface AnimationPanelProps {
  /** Whether the panel is shown (the pill button); the animation runs on while it is not. */
  open: boolean;
  onClose: () => void;
  /** Whether the animation is on (its steps are loaded while it is). */
  active: boolean;
  /** Stop: the animation ends and the panel closes. */
  onStop: () => void;
  state: FlowsState;
  /** The canvas' token layer (inside its SVG, in layout coordinates). */
  layer: RefObject<SVGGElement | null>;
  /** The drawn arcs' paths by arc id (arcPaths, metroArcPaths); steps on other arcs don't move. */
  paths: Map<string, TokenPath> | null;
  colors: Record<string, string>;
  /** Variants view: the legend's number of variants per type; objects of later variants are not animated. */
  variantLimit?: Record<string, number>;
  /** Where the view's control pill sits: the panel ends above it when it is below the panel. */
  pillRegion?: PillRegion | null;
  /** The object type highlighted in the legend (hover): the other types' tokens fade. */
  highlightType?: string | null;
  /** The arcs kept in view while hovering the map (the hover highlight, both styles): tokens on the others fade, as the arcs. */
  focusArcs?: ReadonlySet<string> | null;
  /** Where the panel goes instead of the canvas' top right (PlaybackPanel's `host`). */
  host?: HTMLElement | null;
  /** Distance from the canvas' top (PlaybackPanel's `top`), e.g. below the style switch; its default without. */
  top?: number;
  /** What the map draws besides the tokens (the metro map's flashes and self loop counts). */
  effects?: AnimationEffects | null;
  /** Set to the playback's handle while there are tokens to show (the video export), else null. */
  controlRef?: MutableRefObject<AnimationControl | null>;
  /** While a video is recorded (PlaybackPanel's `recording`): the card follows it, its controls off. */
  recording?: boolean;
}

/** The playback, for drawing its moments elsewhere than in the playback (the video export). */
export interface AnimationControl {
  timeline: { start: number; end: number };
  /** Log seconds per second of playback. */
  speed(): number;
  /** How long a flash lasts on screen, in seconds (the speed popover). */
  flashSeconds(): number;
  time(): number;
  pause(): void;
  /** Draws the moment `time` into the layers, as the playback does, and moves the card's playhead there. */
  drawAt(time: number): void;
}

export default function AnimationPanel({
  open,
  onClose,
  pillRegion = null,
  highlightType = null,
  focusArcs = null,
  host = null,
  top,
  effects = null,
  controlRef,
  recording = false,
  active,
  onStop,
  state,
  layer,
  paths,
  colors,
  variantLimit,
}: AnimationPanelProps) {
  const tokens = state.status === 'ready' ? state.tokens : null;

  // Only what is drawn moves and counts: arcs the layout draws, objects of shown variants.
  const pathByArc = useMemo((): Array<TokenPath | null> => {
    if (!tokens || !paths) return [];
    return tokens.arcKeys.map((k) => paths.get(k) ?? null);
  }, [tokens, paths]);

  const showObject = useMemo(() => {
    if (!tokens?.objectRank || !variantLimit) return undefined;
    const rank = tokens.objectRank;
    const limitByType = tokens.objectTypes.map((t) => variantLimit[t]);
    return (object: number) => {
      const limit = limitByType[tokens.objectType[object]];
      const r = rank[object];
      return limit === undefined || r === 0 || r <= limit;
    };
  }, [tokens, variantLimit]);

  const shownNow = useMemo(() => {
    const mask = new Uint8Array(tokens?.count ?? 0);
    if (!tokens) return mask;
    for (let i = 0; i < tokens.count; i++) {
      mask[i] = pathByArc[tokens.arc[i]] && (!showObject || showObject(tokens.object[i])) ? 1 : 0;
    }
    return mask;
  }, [tokens, pathByArc, showObject]);
  // The chart follows legend changes without holding up the sliders.
  const shown = useDeferredValue(shownNow);

  // --- drawing --------------------------------------------------------------
  const frameEffects = useMemo(() => (tokens && effects ? effects.prepare(tokens, showObject) : null), [tokens, effects, showObject]);
  useEffect(() => () => frameEffects?.clear(), [frameEffects]);
  const drawRef = useRef<(time: number) => void>(() => undefined);
  drawRef.current = (time: number) => {
    const g = layer.current;
    if (!g) return;
    while (g.firstChild) g.removeChild(g.firstChild);
    if (!tokens) return;
    // While a type is highlighted (legend hover) or the map keeps some lines in
    // view (hovering it), the other tokens and flashes fade like their arcs.
    const fade = (type: string, arc: string) =>
      (highlightType != null && type !== highlightType) || (focusArcs != null && !focusArcs.has(arc)) ? FADED_TOKEN_OPACITY : 1;
    // The effects first, so the tokens lie on top; a flash lasts the same on screen at any speed.
    frameEffects?.draw(g, time, flashRef.current * speedRef.current, fade);
    // The faded tokens in one layer faded as a whole, so where they overlap
    // they don't add up to a stronger colour; the tokens in view after it, on top.
    const dots = tokensAt(tokens, pathByArc, time, showObject);
    const faded = (dot: { type: string; arc: number }) => fade(dot.type, tokens.arcKeys[dot.arc]) < 1;
    let fadedLayer: SVGGElement | null = null;
    for (const pass of [true, false]) {
      for (const dot of dots) {
        if (faded(dot) !== pass) continue;
        if (pass && !fadedLayer) {
          fadedLayer = document.createElementNS(SVG_NS, 'g');
          fadedLayer.setAttribute('opacity', String(FADED_TOKEN_OPACITY));
          fadedLayer.setAttribute('data-faded-tokens', '');
          g.appendChild(fadedLayer);
        }
        const c = document.createElementNS(SVG_NS, 'circle');
        c.setAttribute('cx', String(dot.x));
        c.setAttribute('cy', String(dot.y));
        c.setAttribute('r', String(DOT_RADIUS));
        c.setAttribute('fill', colors[dot.type] ?? '#64748b');
        c.setAttribute('stroke', '#ffffff');
        c.setAttribute('stroke-width', '1.2');
        (pass ? fadedLayer! : g).appendChild(c);
      }
    }
  };

  // --- playback ---------------------------------------------------------------
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(100);
  const [loop, setLoop] = useState(true);
  const [playing, setPlaying] = useState(false);
  const timeRef = useRef(0);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const loopRef = useRef(loop);
  loopRef.current = loop;
  /** How long a flash lasts on screen (the speed popover; kept per browser). */
  const [flashSeconds, setFlashSeconds] = useState(() => loadFlashSeconds(FLASH_KEY, FLASH_SECONDS));
  const flashRef = useRef(flashSeconds);
  flashRef.current = flashSeconds;
  const changeFlash = useCallback((seconds: number) => {
    setFlashSeconds(seconds);
    saveFlashSeconds(FLASH_KEY, seconds);
  }, []);
  const frame = useRef<number | null>(null);
  /** Moves the slider and the chart's playhead without a render (set by the PlaybackPanel). */
  const playheadMover = useRef<((time: number) => void) | null>(null);
  const lastWall = useRef<number | null>(null);
  const frameCount = useRef(0);

  const pause = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setPlaying(false);
  }, []);

  // New data: back to its start, paused, at a speed that plays it in ~30 s.
  useEffect(() => {
    pause();
    const t = tokens ? tokens.timeline.start : 0;
    timeRef.current = t;
    setTime(t);
    if (tokens) setSpeed(defaultSpeed(tokens.timeline.end - tokens.timeline.start));
  }, [tokens, pause]);

  // Redraw the current moment when anything but the time changes (the speed: the flashes' length).
  useEffect(() => {
    if (!playing) drawRef.current(timeRef.current);
  }, [tokens, pathByArc, showObject, colors, highlightType, focusArcs, playing, frameEffects, speed, flashSeconds]);

  // Stop the frames and leave an empty layer behind.
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      const g = layer.current;
      if (g) while (g.firstChild) g.removeChild(g.firstChild);
    },
    [layer],
  );

  const play = useCallback(() => {
    if (!tokens || tokens.count === 0) return;
    const { start, end } = tokens.timeline;
    if (timeRef.current >= end) timeRef.current = start;
    lastWall.current = null;
    setPlaying(true);
    const tick = (wall: number) => {
      if (lastWall.current === null) lastWall.current = wall;
      const delta = (wall - lastWall.current) / 1000;
      lastWall.current = wall;
      let next = Math.min(timeRef.current + delta * speedRef.current, end);
      if (next >= end && loopRef.current) next = start;
      timeRef.current = next;
      drawRef.current(next);
      playheadMover.current?.(next);
      frameCount.current = (frameCount.current + 1) % 4;
      if (frameCount.current === 0 || next >= end) setTime(next);
      if (next < end) frame.current = requestAnimationFrame(tick);
      else {
        frame.current = null;
        setPlaying(false);
      }
    };
    frame.current = requestAnimationFrame(tick);
  }, [tokens]);

  useEffect(() => {
    if (!controlRef) return;
    controlRef.current =
      tokens && tokens.count > 0
        ? {
            timeline: tokens.timeline,
            speed: () => speedRef.current,
            flashSeconds: () => flashRef.current,
            time: () => timeRef.current,
            pause,
            drawAt: (t) => {
              drawRef.current(t);
              playheadMover.current?.(t);
            },
          }
        : null;
    return () => {
      controlRef.current = null;
    };
  }, [controlRef, tokens, pause]);

  const scrub = (t: number) => {
    timeRef.current = t;
    setTime(t);
    if (!playing) drawRef.current(t);
  };

  const stop = () => {
    pause();
    onStop();
  };

  const seriesFor = useCallback(
    (metric: ActivityMetric) => {
      // Only drawn once there are tokens (status ready).
      if (!tokens) return { kind: 'step' as const, lines: [], valueAt: () => ({}), format: String };
      const mask = shown.length === tokens.count ? shown : shownNow;
      if (metric === 'rate') return computeBalanceSeries(tokens, mask);
      if (metric === 'age') return computeAgeSeries(tokens, mask);
      return computeObjectSeries(tokens, mask, colors);
    },
    [tokens, shown, shownNow, colors],
  );

  // The faint strip behind the time slider: the objects between events over the log.
  const strip = useMemo(
    () => (tokens ? activityStrip(seriesFor(ACTIVITY_METRICS[0].value), tokens.timeline) : undefined),
    [tokens, seriesFor],
  );

  let status: PlaybackStatus;
  if (!active || state.status === 'idle' || state.status === 'loading') {
    // Opening the panel starts the animation; until its steps are there.
    status = { kind: 'loading', text: "Loading the objects' steps…" };
  } else if (state.status === 'error') {
    status = { kind: 'message', text: state.message, error: true };
  } else if (!tokens || tokens.count === 0) {
    status = { kind: 'message', text: 'No object moves between two activities here.' };
  } else {
    status = { kind: 'ready' };
  }

  return (
    <PlaybackPanel
      open={open}
      onClose={onClose}
      status={status}
      timeline={tokens?.timeline ?? null}
      time={time}
      onScrub={scrub}
      moverRef={playheadMover}
      strip={strip}
      renderChart={(height, chartMover) =>
        tokens && (
          <ActivityChart
            metrics={ACTIVITY_METRICS}
            seriesFor={seriesFor}
            timeline={tokens.timeline}
            time={time}
            onScrub={scrub}
            height={height}
            moverRef={chartMover}
            timeLabel={fmtPlaybackTime(time)}
            testIdPrefix="ocdfg"
          />
        )
      }
      playing={playing}
      onPlay={play}
      onPause={pause}
      loop={loop}
      onLoopChange={setLoop}
      onStop={stop}
      speed={speed}
      onSpeedChange={setSpeed}
      flash={effects ? { seconds: flashSeconds, onChange: changeFlash } : null}
      pillRegion={pillRegion}
      host={host}
      top={top}
      sizeKey={PANEL_SIZE_KEY}
      testIdPrefix="ocdfg"
      recording={recording}
    />
  );
}
