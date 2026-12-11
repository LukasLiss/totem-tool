/**
 * Undo / redo for editing a dashboard's layout: moving, resizing, adding and
 * removing widgets.
 *
 * Every layout change GridStack reports (change / added / removed) records a
 * snapshot: the layout as it is saved (getLayout, with each widget's
 * settings), each entry tagged with a key that follows its widget. Going back
 * or forward puts the grid into that snapshot: widgets that are not in it are
 * taken off, missing ones are placed again from their saved settings
 * (placeLayoutItem), and all get their position and size. Widgets that stay
 * are only moved, never re-created, so their content doesn't reload.
 *
 * Settings changed inside a widget are not steps of their own (widgets
 * rewrite some of them by themselves); a re-placed widget comes back with the
 * settings it had when it was removed.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { GridStack, GridStackNode } from "gridstack";
import type { Root } from "react-dom/client";
import type { GridLayoutItem } from "./gridContext";

type Entry = { key: number; item: GridLayoutItem };
type Snapshot = Entry[];

/** Steps kept; older ones are dropped. */
const MAX_STEPS = 100;
/** One user action fires several GridStack events; they become one step. */
const RECORD_DEBOUNCE_MS = 60;
/** The GridStack events (dispatched on the grid element) that change the layout. */
export const LAYOUT_EVENTS = ["change", "added", "removed"] as const;

/** Which widgets sit where: what a step is about (settings left out, see above). */
const fingerprint = (snapshot: Snapshot) =>
  JSON.stringify(
    snapshot.map(({ key, item }) => [key, item.component_name, item.x, item.y, item.w, item.h]),
  );

export function useLayoutHistory({
  grid,
  active,
  getLayout,
  placeLayoutItem,
}: {
  grid: GridStack | null;
  /** Recording only while editing; leaving edit mode clears the history. */
  active: boolean;
  getLayout: () => GridLayoutItem[];
  placeLayoutItem: (item: GridLayoutItem) => HTMLElement | undefined;
}) {
  // A key per widget, held outside its GridStack node so nothing is saved with it.
  const keys = useRef(new WeakMap<GridStackNode, number>());
  const nextKey = useRef(1);
  // past's last entry is the layout on screen.
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  // The events a restore itself fires must not record a new step.
  const ignoreUntil = useRef(0);
  const [steps, setSteps] = useState({ canUndo: false, canRedo: false });

  const getLayoutRef = useRef(getLayout);
  const placeRef = useRef(placeLayoutItem);
  useEffect(() => {
    getLayoutRef.current = getLayout;
    placeRef.current = placeLayoutItem;
  });

  const publish = useCallback(() => {
    setSteps({ canUndo: past.current.length > 1, canRedo: future.current.length > 0 });
  }, []);

  const keyOf = useCallback((node: GridStackNode) => {
    let key = keys.current.get(node);
    if (key === undefined) {
      key = nextKey.current++;
      keys.current.set(node, key);
    }
    return key;
  }, []);

  const take = useCallback((): Snapshot | null => {
    if (!grid) return null;
    // getLayout saves through GridStack, which sorts its nodes first and then
    // lists them in that order: item i is node i.
    const items = getLayoutRef.current();
    const nodes = grid.engine.nodes;
    if (items.length !== nodes.length) return null;
    return items.map((item, i) => ({ key: keyOf(nodes[i]), item }));
  }, [grid, keyOf]);

  /** Starts the history afresh from what is on screen. */
  const reset = useCallback(() => {
    const snapshot = take();
    past.current = snapshot ? [snapshot] : [];
    future.current = [];
    publish();
  }, [take, publish]);

  // Record each change while editing; start afresh on entering, clear on leaving.
  useEffect(() => {
    if (!grid || !active) {
      past.current = [];
      future.current = [];
      publish();
      return;
    }
    reset();
    let timer: number | undefined;
    const record = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (performance.now() < ignoreUntil.current) return;
        const snapshot = take();
        if (!snapshot) return;
        const top = past.current[past.current.length - 1];
        if (top && fingerprint(top) === fingerprint(snapshot)) {
          // Same layout, maybe newer settings: keep those.
          past.current[past.current.length - 1] = snapshot;
          return;
        }
        past.current.push(snapshot);
        if (past.current.length > MAX_STEPS) past.current.shift();
        future.current = [];
        publish();
      }, RECORD_DEBOUNCE_MS);
    };
    // The grid element's own events, not grid.on(): GridStack keeps one
    // handler per event name, so grid.on/off here would replace or remove
    // another part's handler.
    const el = grid.el;
    LAYOUT_EVENTS.forEach((name) => el.addEventListener(name, record));
    // A resize does not reliably end in a "change" event on the dashboard
    // (GridStack can reset its "before" position mid-gesture, and then sees
    // nothing to report), so the end of every pointer gesture records too.
    // Harmless when nothing moved: record() keeps no step for an unchanged
    // layout. Capture phase on the document, so a release outside the grid
    // counts as well.
    document.addEventListener("pointerup", record, true);
    return () => {
      window.clearTimeout(timer);
      LAYOUT_EVENTS.forEach((name) => el.removeEventListener(name, record));
      document.removeEventListener("pointerup", record, true);
    };
  }, [grid, active, take, reset, publish]);

  const restore = useCallback(
    (target: Snapshot) => {
      if (!grid) return;
      ignoreUntil.current = performance.now() + RECORD_DEBOUNCE_MS * 3;
      const wasFloat = grid.getFloat();
      grid.batchUpdate();
      // Put everything exactly where the snapshot has it; gravity (if on)
      // applies again afterwards and finds a layout it produced itself.
      grid.float(true);
      const current = new Map(grid.engine.nodes.map((node) => [keyOf(node), node]));
      const wanted = new Set(target.map((entry) => entry.key));
      current.forEach((node, key) => {
        if (wanted.has(key) || !node.el) return;
        const content = node.el.querySelector(".grid-stack-item-content") as
          | (HTMLElement & { _reactRoot?: Root })
          | null;
        const root = content?._reactRoot;
        grid.removeWidget(node.el, true);
        // Not synchronously: React may still be finishing the click.
        if (root) queueMicrotask(() => root.unmount());
      });
      target.forEach(({ key, item }) => {
        let node = current.get(key);
        if (!node) {
          const el = placeRef.current(item) as (HTMLElement & { gridstackNode?: GridStackNode }) | undefined;
          node = el?.gridstackNode;
          if (node) keys.current.set(node, key);
        }
        if (node?.el) grid.update(node.el, { x: item.x, y: item.y, w: item.w, h: item.h });
      });
      grid.float(wasFloat);
      grid.batchUpdate(false);
    },
    [grid, keyOf],
  );

  const undo = useCallback(() => {
    if (past.current.length < 2) return;
    future.current.push(past.current.pop()!);
    restore(past.current[past.current.length - 1]);
    publish();
  }, [restore, publish]);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    restore(next);
    past.current.push(next);
    publish();
  }, [restore, publish]);

  return { ...steps, undo, redo, reset };
}
