/**
 * Whether the graph canvases' legends (ObjectTypePanel) start collapsed, set
 * by the page: a dashboard follows its own setting. Undefined (no page
 * decides, e.g. the Overview and the Analysis view): each widget starts its
 * legend as it always did. Collapsing or opening a legend by hand works either
 * way and wins until the setting changes.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';

export const LegendStartCollapsedContext = createContext<boolean | undefined>(undefined);

/**
 * A legend's collapsed state: the user's click, else the page's setting
 * (LegendStartCollapsedContext), else `widgetDefault` (how the widget starts
 * by itself).
 */
export function useLegendCollapsed(widgetDefault: boolean): [boolean, (collapsed: boolean) => void] {
  const start = useContext(LegendStartCollapsedContext);
  // null: not chosen by the user (since the page's setting last changed).
  const [choice, setChoice] = useState<boolean | null>(null);
  const lastStart = useRef(start);
  useEffect(() => {
    if (lastStart.current === start) return;
    lastStart.current = start;
    setChoice(null);
  }, [start]);
  return [choice ?? start ?? widgetDefault, setChoice];
}
