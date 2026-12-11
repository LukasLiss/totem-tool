/**
 * The dashboard's clipboard: one widget, copied in edit mode with the copy
 * icon on it, shown in the side panel's clipboard slot and dragged from there
 * onto the dashboard as often as wanted. Each drop is a new widget with the
 * copied widget's size and all its settings (its widget filter included).
 * Cleared when edit mode ends or another dashboard opens. The slot shows a
 * miniature of the copied widget, so it is told apart from the panel's tiles.
 *
 * A plain module store (useSyncExternalStore), not a React context: every
 * widget is rendered in a React root of its own (GridStack.renderCB), outside
 * any provider the side panel shares.
 */
import { useSyncExternalStore } from "react";
import type { GridStackNode } from "gridstack";

/**
 * A still picture of the copied widget for the clipboard slot: a copy of its
 * element as it looked when copied (in edit mode that is its draft tile),
 * with its size on screen so the slot can scale it down. Static: no React,
 * no events, not focusable.
 */
export type ClipboardPreview = { element: HTMLElement; width: number; height: number };

export type ClipboardWidget = {
  /** What a drop creates: the widget's settings, size and type, no position or id. */
  template: Record<string, unknown>;
  componentName: string;
  /** Null when the widget had no size on screen to take a picture of. */
  preview: ClipboardPreview | null;
  /** Counts up with every copy, so the panel can tell a new copy from the last. */
  stamp: number;
};

/**
 * Marks what the clipboard's picture leaves out: things that do nothing
 * there, like the copy icon itself or a tile's "Double-click to edit".
 */
export const CLIPBOARD_OMIT_ATTR = "data-clipboard-omit";

function previewOf(source: HTMLElement | null | undefined): ClipboardPreview | null {
  if (!source) return null;
  // Layout size, unaffected by any transform on the way up.
  const width = source.offsetWidth;
  const height = source.offsetHeight;
  if (!width || !height) return null;
  const element = source.cloneNode(true) as HTMLElement;
  element.querySelectorAll(`[${CLIPBOARD_OMIT_ATTR}]`).forEach((node) => node.remove());
  // A picture, nothing to click or tab into.
  element.setAttribute("inert", "");
  element.setAttribute("aria-hidden", "true");
  Object.assign(element.style, {
    position: "absolute",
    top: "0",
    left: "0",
    margin: "0",
    width: `${width}px`,
    height: `${height}px`,
    transformOrigin: "0 0",
    pointerEvents: "none",
    // The clipboard slot draws the frame itself (see ClipboardMiniature).
    border: "none",
    borderRadius: "0",
    boxShadow: "none",
  });
  return { element, width, height };
}

// GridStack's bookkeeping on a node, and what places or identifies it: a copy
// gets its own position where it is dropped and its own id when it is saved.
// GridStack's internal fields all start with "_" and are left out too.
const NOT_COPIED = new Set([
  "el",
  "grid",
  "subGrid",
  "subGridOpts",
  "id",
  "component_id",
  "x",
  "y",
  "autoPosition",
]);

let current: ClipboardWidget | null = null;
let stamp = 0;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());

/**
 * Copies the widget of this node into the clipboard, replacing what was
 * there. `shown` is the widget's element on screen, for the picture.
 */
export function copyWidgetToClipboard(node: GridStackNode, shown?: HTMLElement | null) {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("_") || NOT_COPIED.has(key) || typeof value === "function") continue;
    data[key] = value;
  }
  const componentName = typeof data.component_name === "string" ? data.component_name : "";
  // A deep copy: nested settings (chart styles, rich text, type lists) must
  // not stay shared with the original widget, whose edits would show up in
  // the copy otherwise.
  const template = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  current = { template, componentName, preview: previewOf(shown), stamp: ++stamp };
  emit();
}

export function clearDashboardClipboard() {
  if (current === null) return;
  current = null;
  emit();
}

/**
 * A fresh deep copy of the clipboard's template, for one drop. GridStack only
 * copies a dragged-in template's top level, so two drops would otherwise
 * share their nested settings.
 */
export function clipboardTemplateCopy(): Record<string, unknown> | null {
  return current ? (JSON.parse(JSON.stringify(current.template)) as Record<string, unknown>) : null;
}

export function useDashboardClipboard(): ClipboardWidget | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
