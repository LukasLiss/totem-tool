/**
 * The fade-in of a graph canvas when its graph first appears: the graph
 * stays hidden until it is fitted into view, shows a frame later (once drawn
 * in place) and fades in. Once per widget and log (the dashboard loading,
 * another log chosen): later graphs of the same log (legend, sliders, a
 * threshold, a filter, a re-run, a re-layout) replace it at once.
 *
 * The fading element should be its own layer (React Flow's viewport, or
 * `fadeInStyle`, which promotes it while hidden): the browser then runs the
 * fade by itself, undisturbed by the rendering going on meanwhile. Opacity only, so
 * every measurement stays as it is. With "reduce motion" there is no fade.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import { prefersReducedMotion } from "./viewGlide";

export const FADE_IN_MS = 200;
export const FADE_IN_DELAY_MS = 0;
/** A hidden graph is shown after this long at the latest, even without a fit. */
const REVEAL_FALLBACK_MS = 1500;

/** The CSS transition of the fade (for canvases that fade by a style rule). */
export const FADE_IN_TRANSITION = `opacity ${FADE_IN_MS}ms ease-out ${FADE_IN_DELAY_MS}ms`;

const NOT_YET = Symbol("not yet faded");

/**
 * `hideFirstFor(log)` when a graph arrives (it hides only the first time for
 * that log), `reveal()` once it is fitted (fine to call on every fit: it only
 * acts while hidden). Call it in the component that stays mounted while the
 * graph comes and goes, so it remembers the log.
 */
export function useFadeIn() {
  const [hidden, setHidden] = useState(false);
  const frame = useRef(0);
  const fadedFor = useRef<unknown>(NOT_YET);

  const hideFirstFor = useCallback((log: unknown) => {
    if (fadedFor.current === log) return;
    fadedFor.current = log;
    cancelAnimationFrame(frame.current);
    setHidden(true);
  }, []);

  const reveal = useCallback(() => {
    cancelAnimationFrame(frame.current);
    // A frame after the fit, once the placed graph is drawn.
    frame.current = requestAnimationFrame(() => setHidden(false));
  }, []);

  // Never stays hidden (a box without size, the fit mode switched off meanwhile).
  useEffect(() => {
    if (!hidden) return;
    const timer = window.setTimeout(() => setHidden(false), REVEAL_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [hidden]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return { hidden, hideFirstFor, reveal };
}

export type FadeIn = ReturnType<typeof useFadeIn>;

/**
 * The style of the fading element: the opacity, its transition, and its own
 * layer while hidden. Not for good: a large SVG kept on a layer of its own
 * was sometimes left half repainted (an older frame of the opening glide in
 * a strip of it). The running fade is composited by the browser anyway.
 */
export function fadeInStyle(hidden: boolean): CSSProperties {
  return {
    willChange: hidden ? "opacity" : "auto",
    opacity: hidden ? 0 : 1,
    transition: hidden || prefersReducedMotion() ? "none" : FADE_IN_TRANSITION,
  };
}
