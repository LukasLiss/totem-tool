/**
 * An animated change of page with the browser's View Transitions: the browser
 * takes a picture of the page, `update` changes it, and the two are animated
 * into each other. Elements named alike on both pages (CSS
 * view-transition-name) move and resize into each other; the rest cross-fades.
 * The animation itself is in styles/app.css.
 *
 * React Router renders the new page in a transition, not right away, so the
 * browser is told to wait until `isUpdated` says the new page is there (at
 * most 1.5 s; then it animates to whatever is shown). Without View
 * Transitions, or with reduced motion, `update` just runs.
 */
import { useSyncExternalStore } from "react";
export function startPageTransition(update: () => void, isUpdated: () => boolean) {
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (typeof document.startViewTransition !== "function" || reduceMotion) {
    update();
    return;
  }
  // Set before the new page renders, so its heavy parts see it on their first
  // render (usePageTransitionDone) and wait.
  setRunning(true);
  const transition = document.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        update();
        // Not requestAnimationFrame: the browser does not render (so runs no
        // animation frames) while it waits for this promise.
        const observer = new MutationObserver(() => {
          if (isUpdated()) done();
        });
        const timeout = window.setTimeout(() => done(), 1500);
        function done() {
          observer.disconnect();
          window.clearTimeout(timeout);
          resolve();
        }
        if (isUpdated()) done();
        else observer.observe(document.body, { childList: true, subtree: true });
      }),
  );
  // Finished, skipped or failed: either way the heavy parts may come now.
  transition.finished.finally(() => setRunning(false)).catch(() => {});
}

/*
 * Whether a page transition is running. The heavy parts of the new page (the
 * overview's visualizers) mount only once it has finished: rendering them in
 * the transition's first frame delays its start, and their layout work while
 * it plays makes it stutter. Only the moment they mount changes, not what
 * they do.
 */
let running = false;
const listeners = new Set<() => void>();

function setRunning(next: boolean) {
  running = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** False while a page transition runs; true otherwise (and right away when none ran). */
export function usePageTransitionDone(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !running,
    () => true,
  );
}
