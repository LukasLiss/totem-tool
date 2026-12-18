/**
 * The short note over a locked graph canvas (useCanvasLock): how to move and
 * zoom it, shown for a moment when the user scrolls or pinches over it.
 * Place it in the canvas' positioned box; it never takes the pointer.
 */
import { canvasLockHintText } from './useCanvasLock';

export function CanvasLockHint({ hint }: { hint: boolean }) {
  return (
    // Centred by the layout, not by a transform: a translate of −50 % lands on
    // half pixels for odd sizes, and the text there renders blurred.
    <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center">
      <div
        role="status"
        aria-hidden={!hint}
        data-testid="canvas-lock-hint"
        className="whitespace-nowrap rounded-full bg-slate-900/85 px-3.5 py-1.5 text-xs font-medium text-white shadow-md transition-opacity duration-200"
        style={{ opacity: hint ? 1 : 0 }}
      >
        {canvasLockHintText()}
      </div>
    </div>
  );
}

export default CanvasLockHint;
