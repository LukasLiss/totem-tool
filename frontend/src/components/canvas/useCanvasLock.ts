/**
 * The interaction lock of a graph canvas, shared by every canvas with the
 * lock button. Locked, the plain wheel scrolls the page (the graph sits in a
 * scrolling page or dashboard). Holding ⌘ or Ctrl opens it while held: the
 * graph then moves and zooms as unlocked (dragging, two fingers, the wheel,
 * a pinch; useCanvasGestures). Scrolling or pinching over it shows how.
 * The lock only changes by the button: it is never switched on by itself
 * (leaving the graph, another window), only set at the start.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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

export function useCanvasLock(initialLocked: boolean): CanvasLock {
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

  const isLocked = useCallback(() => lockedRef.current, []);
  const gestures = useMemo(() => ({ onLockedWheel, isLocked }), [onLockedWheel, isLocked]);
  const held = useSyncExternalStore(subscribeModifiers, modifierHeld, () => false);

  return { locked, open: !locked || held, setLocked, hint, gestures };
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The hint's text; a double-click fits the view on every canvas with the hint, locked or not (useCanvasGestures). */
export const canvasLockHintText = () => `Hold ${isMac() ? '⌘' : 'Ctrl'} to move and zoom · Double-click to fit`;

/** The lock button's tooltip. */
export const lockButtonTitle = (locked: boolean) =>
  locked
    ? `Locked: the page scrolls over the graph. Hold ${isMac() ? '⌘' : 'Ctrl'} to move and zoom, or click to unlock`
    : 'Unlocked: dragging and scrolling move the graph. Click to lock';
