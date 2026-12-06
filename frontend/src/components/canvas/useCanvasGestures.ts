/**
 * Trackpad, pinch and touch gestures for a graph canvas, for any canvas that
 * can move and zoom its content (see canvasGestures for what each gesture
 * means). The canvas keeps its own one-pointer drag (grab and move); this
 * adds:
 *  - the wheel: two fingers move, a pinch or the mouse wheel zooms,
 *  - Safari's pinch, which arrives as gesture events instead of the wheel,
 *  - two fingers on a touch screen: move and pinch together.
 *
 * The canvas gets screen-space requests only: move the content by dx/dy px,
 * zoom by a scale at a point (client coordinates).
 *
 * Locked (mode 'locked' or `isLocked`, see useCanvasLock), the wheel and two
 * fingers on a touch screen are the page's again; a pinch does nothing (nor
 * zooms the page). Holding ⌘ or Ctrl opens the lock while held. A held ⌘ or
 * Ctrl never changes a gesture, locked or not: two fingers move, they don't
 * zoom. A double-click on the canvas fits the view (`onDoubleClick`), like the
 * pill's fit button.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { newWheelStream, wheelIntent, type WheelLike } from './canvasGestures';
import { ctrlHeld, modifierHeld } from './modifierKeys';

export interface CanvasGestureHandlers {
  /** Move the content by dx/dy screen px (it follows the fingers). */
  onPan: (dx: number, dy: number) => void;
  /** Zoom by `scale` (> 1: in) around the point at clientX/clientY. */
  onZoom: (scale: number, clientX: number, clientY: number) => void;
  /** A second finger touched down: a one-finger drag going on should stop. */
  onMultiTouchStart?: () => void;
  /** Locked: a plain wheel went to the page (show how to zoom). */
  onLockedWheel?: () => void;
  /** A double-click on the canvas (not on its controls): fit the view. */
  onDoubleClick?: () => void;
  /** Whether the lock is switched on (the gestures then follow the rules above). */
  isLocked?: () => boolean;
}

/** The canvas' own controls (overlays inside the canvas element): a double-click there is theirs. */
const CONTROLS = 'button, a, input, select, textarea, label, [role="button"], [role="menu"], [role="dialog"], [data-totem-control], [data-canvas-control]';

/** Safari's (non-standard) GestureEvent. */
type GestureLike = Event & { scale: number; clientX: number; clientY: number };

/**
 * `mode`: true, every gesture; 'locked', only zooming with Ctrl/⌘ or a pinch
 * (plus the double-click); false, none.
 */
export function useCanvasGestures(
  ref: RefObject<Element | null>,
  mode: boolean | 'locked',
  handlers: CanvasGestureHandlers,
) {
  // The latest handlers, without re-attaching the listeners on every render.
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const el = ref.current;
    if (!el || mode === false) return;
    const locked = () => mode === 'locked' || (latest.current.isLocked?.() ?? false);
    // ⌘ or Ctrl held (opens a locked canvas while held). Not a wheel's ctrlKey alone: that is a pinch.
    const held = (e: MouseEvent) => e.metaKey || ctrlHeld();

    // --- wheel: trackpad, pinch, mouse wheel ---------------------------------
    const stream = newWheelStream();
    const onWheel = (e: Event) => {
      const w = e as WheelEvent & { wheelDeltaY?: number };
      // A held ⌘ or Ctrl changes no gesture, locked or not (⌘ + two fingers
      // moves, as two fingers do); it only opens a locked canvas. Ctrl + wheel
      // without the key is a pinch and stays one.
      const like: WheelLike = held(w)
        ? {
            deltaX: w.deltaX,
            deltaY: w.deltaY,
            deltaMode: w.deltaMode,
            wheelDeltaY: w.wheelDeltaY,
            shiftKey: w.shiftKey,
            metaKey: false,
            ctrlKey: w.ctrlKey && !ctrlHeld(),
          }
        : w;
      if (locked() && !held(w)) {
        // A pinch (Ctrl + wheel without the key) zooms nothing, not the page either;
        // the wheel scrolls the page on.
        if (w.ctrlKey) w.preventDefault();
        latest.current.onLockedWheel?.();
        return;
      }
      // Non-passive: the page must neither scroll nor zoom.
      w.preventDefault();
      const intent = wheelIntent(like, stream, w.timeStamp);
      if (intent.kind === 'pan') latest.current.onPan(intent.dx, intent.dy);
      else latest.current.onZoom(intent.scale, w.clientX, w.clientY);
    };

    // --- Safari's pinch --------------------------------------------------------
    let gestureScale = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureScale = 1;
    };
    const onGestureChange = (e: Event) => {
      const g = e as GestureLike;
      g.preventDefault();
      // Locked: the pinch zooms nothing (held ⌘ or Ctrl opens it).
      if (locked() && !modifierHeld()) {
        latest.current.onLockedWheel?.();
        return;
      }
      if (gestureScale > 0 && g.scale > 0) latest.current.onZoom(g.scale / gestureScale, g.clientX, g.clientY);
      gestureScale = g.scale;
    };

    // --- two fingers on a touch screen: move and pinch ------------------------
    const touches = new Map<number, { x: number; y: number }>();
    let pair: { cx: number; cy: number; d: number } | null = null;
    const pairNow = () => {
      const [a, b] = [...touches.values()];
      return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    const onPointerDown = (e: Event) => {
      const p = e as PointerEvent;
      if (p.pointerType !== 'touch' || (locked() && !held(p))) return;
      touches.set(p.pointerId, { x: p.clientX, y: p.clientY });
      if (touches.size === 2) {
        pair = pairNow();
        latest.current.onMultiTouchStart?.();
      }
    };
    const onPointerMove = (e: Event) => {
      const p = e as PointerEvent;
      if (!touches.has(p.pointerId)) return;
      touches.set(p.pointerId, { x: p.clientX, y: p.clientY });
      if (touches.size !== 2 || !pair) return;
      const now = pairNow();
      latest.current.onPan(now.cx - pair.cx, now.cy - pair.cy);
      if (pair.d > 0 && now.d > 0) latest.current.onZoom(now.d / pair.d, now.cx, now.cy);
      pair = now;
    };
    const onPointerEnd = (e: Event) => {
      touches.delete((e as PointerEvent).pointerId);
      if (touches.size < 2) pair = null;
    };

    // --- double-click: fit the view ----------------------------------------------
    const onCanvas = (e: Event) => latest.current.onDoubleClick != null && !(e.target instanceof Element && e.target.closest(CONTROLS));
    // The second press of a double-click selects no word of a label.
    const onMouseDown = (e: Event) => {
      if ((e as MouseEvent).detail > 1 && onCanvas(e)) e.preventDefault();
    };
    const onDoubleClick = (e: Event) => {
      if (!onCanvas(e)) return;
      window.getSelection()?.removeAllRanges();
      latest.current.onDoubleClick?.();
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('dblclick', onDoubleClick);
    el.addEventListener('gesturestart', onGestureStart);
    el.addEventListener('gesturechange', onGestureChange);
    // Capture: before the canvas' own (one-pointer) drag sees the second finger.
    el.addEventListener('pointerdown', onPointerDown, true);
    el.addEventListener('pointermove', onPointerMove, true);
    el.addEventListener('pointerup', onPointerEnd, true);
    el.addEventListener('pointercancel', onPointerEnd, true);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('mousedown', onMouseDown);
      el.removeEventListener('dblclick', onDoubleClick);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('pointerdown', onPointerDown, true);
      el.removeEventListener('pointermove', onPointerMove, true);
      el.removeEventListener('pointerup', onPointerEnd, true);
      el.removeEventListener('pointercancel', onPointerEnd, true);
    };
  }, [ref, mode]);
}

export default useCanvasGestures;
