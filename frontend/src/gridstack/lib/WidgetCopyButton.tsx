import React, { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { GridStackNode } from "gridstack";
import { CLIPBOARD_OMIT_ATTR, copyWidgetToClipboard } from "./dashboardClipboard";

/** How long the icon shows a check mark after copying. */
const COPIED_FEEDBACK_MS = 1200;

/**
 * The copy icon in a widget's top-right corner in edit mode: puts the widget
 * into the side panel's clipboard (see dashboardClipboard.ts), from where it
 * is dragged onto the dashboard. Shown while the pointer is over the widget
 * or the icon has keyboard focus.
 */
const WidgetCopyButton: React.FC<{ node: GridStackNode }> = ({ node }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      aria-label="Copy widget to the clipboard"
      title="Copy to the clipboard, then drag it from there onto the dashboard"
      // GridStack never starts a drag from a button, so pressing the icon
      // leaves the widget in place. A quick second click must not reach the
      // tile below either, where a double-click opens the settings.
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        // The widget's frame on the grid, for the clipboard's picture.
        copyWidgetToClipboard(node, e.currentTarget.closest<HTMLElement>(".grid-stack-item-content"));
        setCopied(true);
      }}
      {...{ [CLIPBOARD_OMIT_ATTR]: "" }}
      className={
        "absolute top-1.5 right-1.5 z-20 flex size-7 items-center justify-center rounded-md border " +
        "bg-background/90 text-muted-foreground shadow-sm backdrop-blur-sm transition-opacity " +
        "hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring " +
        (copied ? "opacity-100" : "opacity-0 [.grid-stack-item-content:hover>&]:opacity-100")
      }
    >
      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
    </button>
  );
};

export default WidgetCopyButton;
