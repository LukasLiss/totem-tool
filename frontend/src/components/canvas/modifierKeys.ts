/**
 * Whether ⌘ or Ctrl is held down right now, for the canvas lock: holding one
 * opens a locked canvas for as long as it is held (useCanvasLock).
 *
 * Tracked from the keyboard and from pointer events (which carry the keys
 * reliably, also when a key went down while the window had no focus). Not
 * from wheel events: the browser sends a trackpad pinch as Ctrl + wheel
 * without any key held.
 */

let meta = false;
let ctrl = false;
const listeners = new Set<() => void>();
let installed = false;

function set(nextMeta: boolean, nextCtrl: boolean) {
  if (nextMeta === meta && nextCtrl === ctrl) return;
  meta = nextMeta;
  ctrl = nextCtrl;
  for (const l of listeners) l();
}

function install() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const fromKeys = (e: KeyboardEvent | PointerEvent) => set(e.metaKey, e.ctrlKey);
  window.addEventListener('keydown', fromKeys, true);
  window.addEventListener('keyup', fromKeys, true);
  window.addEventListener('pointerdown', fromKeys, true);
  window.addEventListener('pointermove', fromKeys, true);
  // A key let go while the window had no focus never sends its keyup.
  window.addEventListener('blur', () => set(false, false));
}

/** ⌘ or Ctrl held. */
export const modifierHeld = () => meta || ctrl;
/** Ctrl itself held (a pinch's Ctrl + wheel comes without it). */
export const ctrlHeld = () => ctrl;

export function subscribeModifiers(listener: () => void): () => void {
  install();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget the keys. */
export function resetModifiers() {
  set(false, false);
}
