/**
 * Runs the metro layout for the OC-DFG view: the rows-and-columns layout
 * (metroGridLayout), or the previous one (metroDfgLayout) with ELK in its
 * worker; text measured with the canvas's font, a running layout aborted when
 * the graph or an option it depends on changes. The last layout stays shown
 * while the next one is computed.
 */
import { useEffect, useMemo, useState } from 'react';
import { elkLayout, isLayoutAbort } from '@/utils/elk';
import type { LabGraph, LayoutExtras, LayoutOptions } from '../types';
import { estimateText, layoutMetroDfg, type MeasureText, type MetroDfgLayout } from './metroDfgLayout';
import { layoutMetroGrid } from './metroGridLayout';

export const METRO_FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Width of a station's label (11 px, semibold) or second line (9.5 px), as MetroDfgSvg draws them. */
export const measureMetroText: MeasureText = (text, font) => {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document !== 'undefined' ? (document.createElement('canvas').getContext?.('2d') ?? null) : null;
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return estimateText(text, font);
  measureCtx.font = font === 'label' ? `600 11px ${METRO_FONT}` : `9.5px ${METRO_FONT}`;
  return measureCtx.measureText(text).width;
};

export type MetroLayoutState =
  | { status: 'idle'; layout: null }
  | { status: 'loading'; layout: MetroDfgLayout | null }
  | { status: 'ready'; layout: MetroDfgLayout }
  | { status: 'error'; layout: null; message: string };

/** `graph` null: nothing to lay out (another style, or a held graph). */
export function useMetroDfgLayout(graph: LabGraph | null, options: LayoutOptions, extras: LayoutExtras): MetroLayoutState {
  // Only the options the metro layout reads start a new layout.
  const { metroEngine, blockDetection, blockNoise, flowMethod, parallelArcs, hiddenTypes, variantCoverage, arcThreshold, showFrequencies, metroWidthScope } =
    options;
  const opts = useMemo(
    () => ({ blockDetection, blockNoise, flowMethod, parallelArcs, hiddenTypes, variantCoverage, arcThreshold, showFrequencies, metroWidthScope }),
    // hiddenTypes by content: the options object is rebuilt on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blockDetection, blockNoise, flowMethod, parallelArcs, JSON.stringify(hiddenTypes), variantCoverage, arcThreshold, showFrequencies, metroWidthScope],
  );
  const [state, setState] = useState<MetroLayoutState>({ status: 'idle', layout: null });

  useEffect(() => {
    if (!graph) {
      setState({ status: 'idle', layout: null });
      return;
    }
    const controller = new AbortController();
    setState((prev) => ({ status: 'loading', layout: prev.layout }));
    const run =
      metroEngine === 'grid'
        ? Promise.resolve().then(() => layoutMetroGrid(graph, opts, extras, measureMetroText))
        : layoutMetroDfg(graph, opts, elkLayout, extras, measureMetroText, controller.signal);
    run
      .then((layout) => {
        if (!controller.signal.aborted) setState({ status: 'ready', layout });
      })
      .catch((err) => {
        if (controller.signal.aborted || isLayoutAbort(err)) return;
        console.error('OC-DFG metro layout failed', err);
        setState({ status: 'error', layout: null, message: err instanceof Error ? err.message : String(err) });
      });
    return () => controller.abort();
  }, [graph, opts, extras, metroEngine]);

  return state;
}
