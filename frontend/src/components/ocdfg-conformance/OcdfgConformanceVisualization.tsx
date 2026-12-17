import { useMemo } from "react";

import type { ProjectAsset } from "@/api/assetsApi";
import type { OcdfgConformanceResponse } from "@/api/ocdfgConformanceApi";
import OcdfgView from "@/react_component/ocdfg-layout/OcdfgView";
import { DEFAULT_OPTIONS } from "@/react_component/ocdfg-layout/options";

import {
  DEVIATION_DESCRIPTIONS,
  DEVIATION_LABELS,
} from "./conformancePresentation";
import { assetToLabGraph, type OcdfgAssetContent } from "./modelGraph";

/**
 * The stored model carries no frequencies — it is a structural document — so
 * the node counters are switched off. Leaving them on prints "0" under every
 * activity, which reads as "this never happened" rather than "not recorded".
 */
const CONFORMANCE_LAYOUT = { ...DEFAULT_OPTIONS, showFrequencies: false };

export interface OcdfgConformanceVisualizationProps {
  asset: ProjectAsset;
  result: OcdfgConformanceResponse;
  eventLogId: number;
  height?: string | number;
}

/**
 * The stored model drawn by the ordinary OC-DFG canvas, with the deviations
 * laid on top: dotted arcs for log moves, solid arcs with a dark casing for
 * model moves, each in a brightened version of its object type's colour. The
 * model is drawn in grey so the deviations carry.
 *
 * Remounted per (log, model) so no pan, zoom or layout tweak survives a
 * switch to a different result — the same `key` trick the TOTeM conformance
 * visualization uses.
 */
export function OcdfgConformanceVisualization({
  asset,
  result,
  eventLogId,
  height = "clamp(575px, 78vh, 850px)",
}: OcdfgConformanceVisualizationProps) {
  return (
    <OcdfgConformanceContent
      key={`${result.file_id}:${result.asset_id}`}
      asset={asset}
      result={result}
      eventLogId={eventLogId}
      height={height}
    />
  );
}

function OcdfgConformanceContent({
  asset,
  result,
  eventLogId,
  height,
}: OcdfgConformanceVisualizationProps) {
  const graph = useMemo(
    () =>
      assetToLabGraph(
        (asset.content_json ?? {}) as OcdfgAssetContent,
        result.deviation_arcs,
        result.object_counts
      ),
    [asset.content_json, result.deviation_arcs, result.object_counts]
  );

  return (
    <div
      className="flex flex-col gap-3"
      data-asset-id={result.asset_id}
      aria-label={`OC-DFG conformance for model ${result.asset_id}`}
    >
      <OcdfgView
        graph={graph}
        height={height}
        sliderMode="weight"
        fileId={eventLogId}
        showControls
        layoutDefaults={CONFORMANCE_LAYOUT}
        canSaveAsset={false}
        // The deviations are drawn by the lanes canvas only (Metro: later).
        lanesOnly
        deviationEmphasis="greyscale"
        title={<DeviationLegend />}
      />
    </div>
  );
}

/** Says what the two line styles mean; the colours are the type legend's job. */
export function DeviationLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">Deviations</span>

      <span className="flex items-center gap-2" title={DEVIATION_DESCRIPTIONS.logMove}>
        <svg width="34" height="10" aria-hidden="true">
          <path
            d="M1 5 H33"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeDasharray="2 3.5"
            fill="none"
          />
        </svg>
        {DEVIATION_LABELS.logMove}
      </span>

      <span className="flex items-center gap-2" title={DEVIATION_DESCRIPTIONS.modelMove}>
        <svg width="34" height="10" aria-hidden="true">
          {/* The canvas' model move: a coloured line with a dark casing. */}
          <path d="M2 5 H32" stroke="#1e293b" strokeWidth="5.2" strokeLinecap="round" fill="none" />
          <path d="M2 5 H32" stroke="#94a3b8" strokeWidth="2.6" strokeLinecap="round" fill="none" />
        </svg>
        {DEVIATION_LABELS.modelMove}
      </span>

      <span className="opacity-80">
        The number on a deviation counts the objects it affects.
      </span>

    </div>
  );
}

export default OcdfgConformanceVisualization;
