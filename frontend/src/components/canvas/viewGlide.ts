/**
 * The short glide of a canvas's view on a button press (zoom in, zoom out,
 * fit), shared by the graph canvases. Only buttons glide: the wheel, a pinch
 * and dragging stay immediate (and stop a glide still running), and nothing
 * glides on its own while a dashboard loads.
 *
 * React Flow canvases pass `glideDuration()` as their viewport call's
 * `duration`; the others run `createViewGlide()` with their own view setter.
 * With "reduce motion" switched on in the system the view jumps as before.
 */

/** How long a button's zoom or fit glides. */
export const VIEW_GLIDE_MS = 200;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/** The glide's duration, 0 (a jump) with reduced motion. */
export function glideDuration(ms: number = VIEW_GLIDE_MS): number {
  return prefersReducedMotion() ? 0 : ms;
}

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/** A view: an object of numbers (zoom, pan, a view box). */
type NumericView<T> = { [K in keyof T]: number };

/** Numbers of a view blended between two states. */
export function lerpView<T extends NumericView<T>>(from: T, to: T, t: number): T {
  const out = { ...from };
  for (const key of Object.keys(to) as (keyof T)[]) {
    out[key] = (from[key] + (to[key] - from[key]) * t) as T[keyof T];
  }
  return out;
}

export interface ViewGlide {
  /** Glides from `from` to `to`, handing each frame's view to `apply`; replaces a glide still running. */
  start<T extends NumericView<T>>(from: T, to: T, apply: (view: T) => void, ms?: number): void;
  /** Stops a running glide where it is (the user took over). */
  cancel(): void;
}

export function createViewGlide(): ViewGlide {
  let frame: number | null = null;
  const cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
  return {
    cancel,
    start(from, to, apply, ms = VIEW_GLIDE_MS) {
      cancel();
      const duration = glideDuration(ms);
      if (duration <= 0) {
        apply(to);
        return;
      }
      const startedAt = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / duration);
        apply(t >= 1 ? to : lerpView(from, to, easeOutCubic(t)));
        frame = t < 1 ? requestAnimationFrame(step) : null;
      };
      frame = requestAnimationFrame(step);
    },
  };
}
