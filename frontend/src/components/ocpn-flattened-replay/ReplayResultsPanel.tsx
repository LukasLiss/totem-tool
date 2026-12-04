/**
 * The replay's results as a canvas panel in the object type legend's style
 * (same frame, header and rows), in the legend's place under the title: the
 * average fitness, each replayed object type's fitness (hover: its details),
 * the log's types the model has not, and a key to the marks on the net (the
 * red halo, the −missing / +remaining counts under a place). Collapsed, a
 * chip with the average fitness.
 */
import type React from "react";
import { AlertTriangle, ChevronDown, X } from "lucide-react";

import type { OcpnFlattenedReplayResponse } from "@/api/ocpnFlattenedReplayApi";
import type { TooltipRow } from "@/react_component/MetricTooltip";
import {
  CANVAS_PANEL_SHELL,
  PANEL_CHIP_CHEVRON_CLASS,
  PANEL_CHIP_CLASS,
  PANEL_HEADER_CLASS,
  PANEL_ICON_BUTTON_CLASS,
  PANEL_TITLE_CLASS,
} from "@/components/canvas/panelHeader";

import {
  DEVIATION_RGB,
  fitnessTone,
  formatFitness,
  objectTypeTooltip,
  unmappedEventCount,
} from "./replayPresentation";

export type ReplayHover = { x: number; y: number; title: string; rows: TooltipRow[] };

const TITLE = "Replay results";

export function ReplayResultsPanel({
  result,
  typeColors,
  collapsed,
  onCollapsedChange,
  onHover,
}: {
  result: OcpnFlattenedReplayResponse;
  typeColors: Record<string, string>;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /** The hover card of a type's row (drawn by the host). */
  onHover: (hover: ReplayHover | null) => void;
}) {
  return (
    <div
      // As the legend: collapsed a corner chip, open a panel the net only makes room for where it can.
      data-fit-avoid={collapsed ? "corner" : "optional"}
      style={{ display: "flex", flexDirection: "column", minHeight: 0, alignSelf: "flex-start" }}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={() => onCollapsedChange(false)}
          title={`Show ${TITLE.toLowerCase()}`}
          aria-label={`Show ${TITLE.toLowerCase()}`}
          style={CANVAS_PANEL_SHELL}
          className={PANEL_CHIP_CLASS}
        >
          <span>Fitness</span>
          <span className={`tabular-nums ${fitnessTone(result.average_fitness)}`}>
            {formatFitness(result.average_fitness)}
          </span>
          <ChevronDown className={PANEL_CHIP_CHEVRON_CLASS} />
        </button>
      ) : (
        <div
          data-testid="replay-summary"
          style={{
            ...CANVAS_PANEL_SHELL,
            minWidth: 220,
            maxWidth: 280,
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
          }}
        >
          <div className={PANEL_HEADER_CLASS}>
            <span className={PANEL_TITLE_CLASS}>{TITLE}</span>
            <button
              type="button"
              className={PANEL_ICON_BUTTON_CLASS}
              onClick={() => onCollapsedChange(true)}
              title={`Hide ${TITLE.toLowerCase()}`}
              aria-label={`Hide ${TITLE.toLowerCase()}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex min-h-0 flex-col overflow-y-auto p-1.5">
            <div className="flex items-baseline justify-between gap-3 px-2 pb-1.5 pt-1">
              <span className="text-[12px] text-slate-500">Average fitness</span>
              <span
                className={`text-base font-semibold tabular-nums ${fitnessTone(result.average_fitness)}`}
                data-testid="replay-average-fitness"
              >
                {formatFitness(result.average_fitness)}
              </span>
            </div>

            {result.object_types.map((typeResult) => {
              // Informational notes stay in the hover card; the icon marks real issues.
              const hasWarning =
                unmappedEventCount(typeResult) > 0 || typeResult.silent_search_limit_hits > 0;
              const show = (event: React.MouseEvent) =>
                onHover({ x: event.clientX, y: event.clientY, ...objectTypeTooltip(typeResult) });
              return (
                <div
                  key={typeResult.object_type}
                  data-testid={`replay-type-${typeResult.object_type}`}
                  className="flex min-h-8 items-center gap-2.5 rounded-md px-2 hover:bg-slate-100/70"
                  onMouseEnter={show}
                  onMouseMove={show}
                  onMouseLeave={() => onHover(null)}
                >
                  <span
                    aria-hidden
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ background: typeColors[typeResult.object_type] ?? "#64748B" }}
                  />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-slate-700">
                    {typeResult.object_type}
                  </span>
                  {hasWarning && <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />}
                  <span className={`shrink-0 font-mono text-xs tabular-nums ${fitnessTone(typeResult.fitness)}`}>
                    {formatFitness(typeResult.fitness)}
                  </span>
                </div>
              );
            })}

            {result.log_object_types_not_in_model.length > 0 && (
              <p className="px-2 pt-1.5 text-[11px] leading-snug text-slate-500">
                Not in model (not replayed): {result.log_object_types_not_in_model.join(", ")}
              </p>
            )}
          </div>

          {/* The key to the marks on the net. */}
          <div className="flex flex-col gap-1 border-t border-slate-100 px-3.5 py-2 text-[11px] text-slate-500">
            <span className="flex items-center gap-2">
              <span
                aria-hidden
                className="inline-block h-3 w-3 shrink-0 rounded-full border border-slate-300 bg-white"
                style={{ boxShadow: `0 0 0 3px rgba(${DEVIATION_RGB}, 0.5)` }}
              />
              Missing or remaining tokens
            </span>
            <span>
              Under a place: <span style={{ color: "#B91C1C" }}>−missing</span>{" "}
              <span style={{ color: "#B45309" }}>+remaining</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
