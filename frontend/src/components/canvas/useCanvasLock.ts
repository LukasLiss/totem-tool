/**
 * The interaction lock of a graph canvas, shared by every canvas with the
 * lock button. Locked, the plain wheel scrolls the page (the graph sits in a
 * scrolling page or dashboard). Holding ⌘ or Ctrl opens it while held: the
 * graph then moves and zooms as unlocked (dragging, two fingers, the wheel,
 * a pinch; useCanvasGestures). Scrolling or pinching over it shows how.
 * A graph that starts locked locks itself again once the pointer has left it.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { modifierHeld, subscribeModifiers } from './modifierKeys';

/** How long the hint stays (ms). */
const WHEEL_HINT_MS = 1600;

export interface CanvasLock {
  /** The switch (the button). */
  locked: boolean;
  /** Whether the graph moves and zooms now: unlocked, or ⌘/Ctrl held. */
  open: boolean;
  setLocked: (next: boolean | ((prev: boolean) => boolean)) => void;
  /** Show the hint (how to move and zoom while locked): scrolled or pinched over the locked graph just now. */
  hint: boolean;
  /** For useCanvasGestures. */
  gestures: { onLockedWheel: () => void; isLocked: () => boolean };
}

/**
 * `areaRef`: the whole component, controls included: leaving it locks the
 * graph again (only if it starts locked).
 */
export function useCanvasLock(initialLocked: boolean, areaRef: RefObject<HTMLElement | null>): CanvasLock {
  const [locked, setLocked] = useState(initialLocked);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const [hint, setHint] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const onLockedWheel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setHint(true);
    timer.current = setTimeout(() => setHint(false), WHEEL_HINT_MS);
  }, []);

  // Lock again once the pointer has been over the component and left it (not
  // while a button is held: a drag may run out of the box). Only after it was
  // inside, so a switch outside the box (a host's toolbar) still unlocks.
  useEffect(() => {
    if (!initialLocked || locked) return;
    let entered = false;
    const onMove = (e: PointerEvent) => {
      const el = areaRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (inside) entered = true;
      else if (entered && e.buttons === 0) setLocked(true);
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [initialLocked, locked, areaRef]);

  const isLocked = useCallback(() => lockedRef.current, []);
  const gestures = useMemo(() => ({ onLockedWheel, isLocked }), [onLockedWheel, isLocked]);
  const held = useSyncExternalStore(subscribeModifiers, modifierHeld, () => false);

  return { locked, open: !locked || held, setLocked, hint, gestures };
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The hint's text. */
export const canvasLockHintText = () => (isMac() ? 'Hold ⌘ to move and zoom' : 'Hold Ctrl to move and zoom');

/** The lock button's tooltip. */
export const lockButtonTitle = (locked: boolean) =>
  locked
    ? `Locked: the page scrolls over the graph. Hold ${isMac() ? '⌘' : 'Ctrl'} to move and zoom, or click to unlock`
    : 'Unlocked: dragging and scrolling move the graph. Click to lock';
