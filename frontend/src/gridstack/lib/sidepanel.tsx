import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { GridStack, type GridItemHTMLElement } from "gridstack";
import { Copy, X } from "lucide-react";
import { useGrid } from "./gridContext";
import {
  clearDashboardClipboard,
  clipboardTemplateCopy,
  useDashboardClipboard,
  type ClipboardPreview,
} from "./dashboardClipboard";
import {
  ImageTile,
  SqlEditorTile,
  TextBoxTile,
  TrashTile,
} from "@/components/tiles/tile-previews";
import VariantsSketch from "@/components/VariantsSketch";
import ProcessAreaSketch from "@/components/ProcessAreaSketch";
import TotemModelSketch from "@/components/TotemModelSketch";
import LogStatisticsSketch from "@/components/LogStatisticsSketch";
import DottedChartSketch from "@/components/DottedChartSketch";
import {
  AlignmentThumbnail,
  DfgThumbnail,
  HandoverThumbnail,
  OccnThumbnail,
  OcpnThumbnail,
} from "@/components/tiles/graph-thumbnails";
import PieChartSketch from "@/components/PieChartSketch";
import KpiSketch from "@/components/sql-widgets/KpiSketch";
import BarChartSketch from "@/components/sql-widgets/BarChartSketch";
import ScatterPlotSketch from "@/components/sql-widgets/ScatterPlotSketch";
import ResourceProfilingSketch from "@/components/ResourceProfilingSketch";
import { mapTypesToColors } from "@/utils/objectColors";
import { previewColors } from "@/components/sql-widgets/chartColors";
import { selectionFromNode } from "@/components/logStatisticsUtils";
import type { DottedChartConfig } from "@/react_component/dottedChart/DottedChartControls";
import { axisOptionLabel } from "@/react_component/dottedChart/dottedChartAxisOptions";
import { TEXT_BOX_FORMAT_DEFAULTS } from "@/components/text-box/textBoxFormat";

// The statistics a newly dragged-in Log Statistics widget shows.
const DEFAULT_LOG_STATISTICS = selectionFromNode({});

// The configuration a newly dragged-in dotted chart starts with (its drag-in
// fields below: time × activity, colored by activity, first occurrence).
const DEFAULT_DOTTED_CHART: DottedChartConfig = {
  xAxis: { type: "time" },
  yAxis: { type: "activity" },
  colorBy: { type: "activity" },
  shapeBy: { type: "none" },
  rowOrder: "first_occurrence",
  rowOrderDirection: "asc",
  maxPoints: 10000,
};

/**
 * The purple "SQL" mark of the panel's schematic thumbnails, in the box's
 * top-right corner: marks the widgets that run an SQL query (pie, KPI, bar
 * and scatter), which is why their names carry no "(by SQL)".
 */
const SqlTag: React.FC = () => (
  <span className="absolute right-2 top-1.5 font-mono text-[10px] leading-none text-violet-500">SQL</span>
);

/**
 * The thumbnail box of a panel tile: the full tile width at a fixed height,
 * content centered. Holds either the widget's edit-mode draft (its sketch,
 * fitted into the box) or, for widgets without one, the small schematic
 * thumbnail from `tile-previews`. It has no background of its own: the
 * tile's shows through, so normally and on hover it looks the same.
 *
 * The panel is as wide as its widest tile. A sketch (an SVG with only a
 * viewBox) has no width of its own, so it is laid out absolutely (`fill`):
 * it fills the box without widening the panel; the panel keeps the width its
 * labels and the 100 px thumbnails give it.
 *
 * A sketch is drawn for the larger edit tile; shrunk into this box, its lines
 * turn hairline-thin. Here only (the sketch components are untouched, so the
 * edit tiles look as before), lines keep their stroke width instead of
 * shrinking with the drawing.
 */
const SKETCH_EMPHASIS = "[&_*]:[vector-effect:non-scaling-stroke]";

const Thumb: React.FC<{ children: React.ReactNode; fill?: boolean; zoom?: number; sql?: boolean }> = ({
  children,
  fill = false,
  zoom,
  sql = false,
}) => (
  <div className="relative flex h-[90px] w-full items-center justify-center overflow-hidden rounded-md">
    {fill ? (
      <div
        className={`absolute inset-0 flex items-center justify-center p-1 ${SKETCH_EMPHASIS}`}
        // `zoom` enlarges a sketch with empty space around its content; the box cuts the space off.
        style={zoom ? { transform: `scale(${zoom})` } : undefined}
      >
        {children}
      </div>
    ) : (
      children
    )}
    {sql && <SqlTag />}
  </div>
);

// The pie chart as a donut with its slices labelled beside them (callouts),
// in the default chart colors: no title, no center text, no category count.
// Without them the draft leaves empty space above and below the donut (it
// spans about y 40..150 of 190), so the tile shows it enlarged.
const PIE_CHART_SKETCH = (
  <PieChartSketch
    title=""
    chartType="donut"
    showCenterText={false}
    showLegend
    legendPosition="callouts"
    legendValues="none"
    showCategoryCount={false}
    colors={previewColors(undefined)}
    className="h-full w-full"
  />
);

// Resource profiling with one sample resource type, in the palette's green
// (every point that color), clustering on, large points, and a tooltip with
// three sections (activity fractions, hourly and weekly time binning) so it
// shows what a profile holds. The tile shows the draft enlarged just enough
// to use the box's full height (82 px inside its padding to 90), so the
// tooltip in the top-right corner is not cut off.
const PROFILING_SAMPLE_TYPE = "resource";
const PROFILING_GREEN = Object.values(mapTypesToColors(["a", "b"]))[1];
const RESOURCE_PROFILING_SKETCH = (
  <ResourceProfilingSketch
    resourceTypes={[PROFILING_SAMPLE_TYPE]}
    typeColors={{ [PROFILING_SAMPLE_TYPE]: PROFILING_GREEN }}
    computeClusters
    tooltipGroups={["activity_fractions", "time_fractions", "weekday_fractions"]}
    pointSize="large"
    className="h-full w-full"
  />
);

// The DFGs, the OCCN, the OCPN, the OCPN replay (the same net with a
// deviation halo) and the handover show a small graph of their own in the
// style of their drafts: their full drafts turn too busy here (see
// components/tiles/graph-thumbnails.tsx). Both DFG widgets draw the same
// graph; a subline under each label names what their sliders
// filter by, the one thing that differs.

/**
 * Each widget type's thumbnail and name, keyed by component name: shown by
 * its tile in the panel, and by the clipboard while it holds such a widget.
 */
const PANEL_WIDGETS: Record<string, { thumb: React.ReactNode; label: string }> = {
  TextBoxComponent: { label: "Text Box", thumb: <Thumb><TextBoxTile /></Thumb> },
  ImageComponent: { label: "Image Component", thumb: <Thumb><ImageTile /></Thumb> },
  VariantsComponent: {
    label: "Variants Explorer",
    thumb: <Thumb fill><VariantsSketch className="h-full w-full" /></Thumb>,
  },
  ProcessAreaComponent: {
    label: "Process Area",
    thumb: <Thumb fill><ProcessAreaSketch showLevels={false} className="h-full w-full" /></Thumb>,
  },
  TotemMinerComponent: {
    label: "TOTeM Miner",
    thumb: <Thumb fill><TotemModelSketch className="h-full w-full" /></Thumb>,
  },
  LogStatisticsComponent: {
    label: "Log Statistics",
    thumb: (
      <Thumb fill><LogStatisticsSketch selection={DEFAULT_LOG_STATISTICS} className="h-full w-full" /></Thumb>
    ),
  },
  OCDottedChartComponent: {
    label: "Object-Centric Dotted Chart",
    thumb: (
      <Thumb fill>
        <DottedChartSketch
          config={DEFAULT_DOTTED_CHART}
          xLabel={axisOptionLabel([], DEFAULT_DOTTED_CHART.xAxis)}
          yLabel={axisOptionLabel([], DEFAULT_DOTTED_CHART.yAxis)}
          className="h-full w-full"
        />
      </Thumb>
    ),
  },
  NewOCDFGComponent: {
    label: "Object-Centric DFG (Arc Weight)",
    thumb: <Thumb fill><DfgThumbnail className="h-full w-full" /></Thumb>,
  },
  NewOCDFGVariantsComponent: {
    label: "Object-Centric DFG (Variants)",
    thumb: <Thumb fill><DfgThumbnail className="h-full w-full" /></Thumb>,
  },
  OCCNComponent: {
    label: "Object-Centric Causal Net (OCCN)",
    thumb: <Thumb fill><OccnThumbnail className="h-full w-full" /></Thumb>,
  },
  OCPNComponent: {
    label: "Object-Centric Petri Net",
    thumb: <Thumb fill><OcpnThumbnail className="h-full w-full" /></Thumb>,
  },
  OCPNFlattenedReplayComponent: {
    label: "OCPN Flattened Replay",
    thumb: <Thumb fill><OcpnThumbnail deviation className="h-full w-full" /></Thumb>,
  },
  SqlQueryComponent: { label: "SQL Editor", thumb: <Thumb><SqlEditorTile /></Thumb> },
  PieChartComponent: { label: "Pie Chart", thumb: <Thumb fill sql zoom={1.55}>{PIE_CHART_SKETCH}</Thumb> },
  KpiComponent: {
    label: "KPI",
    thumb: (
      <Thumb fill sql>
        <KpiSketch title="" prefix="" suffix="" decimals={0} className="h-full w-full" />
      </Thumb>
    ),
  },
  BarChartComponent: {
    label: "Bar Chart",
    thumb: (
      <Thumb fill sql>
        <BarChartSketch
          title=""
          horizontal={false}
          showValues={false}
          // Bar charts default to a single color.
          colors={previewColors({ mode: "single" })}
          className="h-full w-full"
        />
      </Thumb>
    ),
  },
  ScatterPlotComponent: {
    label: "Scatter Plot",
    thumb: (
      <Thumb fill sql>
        <ScatterPlotSketch
          title=""
          xLabel=""
          yLabel=""
          hasSeries={false}
          legendPosition="bottom"
          pointSize="medium"
          transparentPoints={false}
          // Without a series column the points take a single color.
          colors={previewColors({ mode: "single" })}
          className="h-full w-full"
        />
      </Thumb>
    ),
  },
  OCHandoverComponent: {
    label: "Handover of Work",
    thumb: <Thumb fill><HandoverThumbnail className="h-full w-full" /></Thumb>,
  },
  ResourceProfilingComponent: {
    label: "Resource Profiling",
    thumb: <Thumb fill zoom={1.09}>{RESOURCE_PROFILING_SKETCH}</Thumb>,
  },
  OCAlignmentComponent: {
    label: "Object-Centric Alignment",
    thumb: <Thumb fill><AlignmentThumbnail className="h-full w-full" /></Thumb>,
  },
};

const thumbOf = (componentName: string) => PANEL_WIDGETS[componentName].thumb;

// The panel's own markup: every tile is the same box, differing only in its
// GridStack class, its thumbnail and its label. A tile has no background of
// its own (the panel's shows through), so the copy GridStack drags over the
// dashboard (`ui-draggable-dragging`) gets one, with a shadow, to stay legible.
const TILE_CLASS =
  "grid-stack-item sidepanel-item flex flex-col justify-center items-center border p-2 m-2 gap-2 rounded-md text-sm font-medium hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 [&.ui-draggable-dragging]:bg-background [&.ui-draggable-dragging]:shadow-lg";

/**
 * The clipboard's dashed border. Darker than the tiles' solid one: in the
 * same light grey, the gaps between the dashes made it look much lighter.
 */
const CLIPBOARD_BORDER = "border-dashed border-muted-foreground/45";

/** The miniature's height at most; wider than tall widgets fill the width instead. */
const MINIATURE_MAX_HEIGHT = 140;

/**
 * The copied widget as it looked when copied (its edit-mode draft), scaled
 * down to the slot's width, keeping its proportions. The picture is laid out
 * absolutely, so it never widens the panel.
 */
const ClipboardMiniature: React.FC<{ preview: ClipboardPreview }> = ({ preview }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(0);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    setBoxWidth(box.clientWidth);
    const observer = new ResizeObserver(([entry]) => setBoxWidth(entry.contentRect.width));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.appendChild(preview.element);
    return () => preview.element.remove();
  }, [preview]);

  const scale = boxWidth
    ? Math.min(boxWidth / preview.width, MINIATURE_MAX_HEIGHT / preview.height)
    : 0;

  useLayoutEffect(() => {
    // Centered when the height cap leaves room at the sides.
    preview.element.style.left = `${Math.max(0, (boxWidth - preview.width * scale) / 2)}px`;
    preview.element.style.transform = `scale(${scale})`;
  }, [preview, scale, boxWidth]);

  return (
    // The frame is drawn here at full strength: the widget's own border,
    // scaled down with it, would be a barely visible hairline.
    <div
      ref={boxRef}
      aria-hidden="true"
      className="relative w-full self-stretch overflow-hidden rounded-md border border-muted-foreground/40 bg-card shadow-sm"
      // Border-box: the picture's height plus the 1 px border above and below.
      style={{ height: Math.round(preview.height * scale) + 2 }}
    />
  );
};

/**
 * The clipboard slot under the drop target: only there while it holds a
 * widget (copied with the icon on it, see dashboardClipboard.ts), as that
 * widget's tile, dragged onto the dashboard as often as wanted; the × in its
 * corner empties it again. Dashed, so it reads as a holding place rather than
 * one of the widget types below.
 */
const ClipboardSlot: React.FC = () => {
  const clip = useDashboardClipboard();
  const tileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = tileRef.current as GridItemHTMLElement | null;
    if (!el || !clip) return;
    GridStack.setupDragIn([el], { helper: "clone", appendTo: "body" });
    // Every drag starts from a fresh deep copy of the template, so widgets
    // dropped from one copy never share nested settings (see
    // clipboardTemplateCopy). Pointer-down comes before GridStack reads it.
    const arm = () => {
      el.gridstackNode = (clipboardTemplateCopy() ?? undefined) as GridItemHTMLElement["gridstackNode"];
    };
    arm();
    el.addEventListener("pointerdown", arm, true);
    el.addEventListener("mousedown", arm, true);
    return () => {
      el.removeEventListener("pointerdown", arm, true);
      el.removeEventListener("mousedown", arm, true);
    };
  }, [clip]);

  if (!clip) return null;

  const known = PANEL_WIDGETS[clip.componentName];
  const label = known?.label ?? (typeof clip.template.content === "string" ? clip.template.content : "Widget");
  // A title of the widget's own, when it has one (charts, KPIs, SQL editor).
  const ownTitle = [clip.template.title, clip.template.name].find(
    (value): value is string => typeof value === "string" && value.trim() !== "",
  );

  const size = [clip.template.w, clip.template.h].every((v) => typeof v === "number")
    ? `${clip.template.w} × ${clip.template.h}`
    : null;

  return (
    <div
      // A new element per copy: GridStack sets up dragging once per element.
      key={clip.stamp}
      ref={tileRef}
      className={`${TILE_CLASS} shrink-0 cursor-grab ${CLIPBOARD_BORDER}`}
      title="Drag onto the dashboard to place a copy, with all its settings"
    >
      <div className="flex items-center justify-between gap-2 self-stretch text-left text-xs font-normal text-muted-foreground">
        <span>Copied{size && ` · ${size}`}</span>
        {/* A button: GridStack starts no drag from inside one. */}
        <button
          type="button"
          onClick={clearDashboardClipboard}
          aria-label="Remove from clipboard"
          title="Remove from clipboard"
          className="-my-1 -mr-1 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {clip.preview ? (
        <ClipboardMiniature preview={clip.preview} />
      ) : known ? (
        known.thumb
      ) : (
        <Thumb><Copy className="size-6 text-muted-foreground" /></Thumb>
      )}
      <div className="self-stretch text-center">
        <div>{label}</div>
        {/* As wide as the tile, cut off with … beyond it. `w-0 min-w-full`:
            takes the tile's width without adding its own, so a long title
            cannot widen the panel. */}
        {ownTitle && (
          <div className="w-0 min-w-full truncate text-xs font-normal text-muted-foreground" title={ownTitle}>
            “{ownTitle}”
          </div>
        )}
      </div>
    </div>
  );
};

const SidePanel: React.FC = () => {
  const { grid } = useGrid();

  // The clipboard lasts one edit session: the panel is only there in edit mode.
  useEffect(() => clearDashboardClipboard, []);

  useEffect(() => {
    if (!grid) return;

    GridStack.setupDragIn(
      ".sidepanel .text-box",
      {
        helper: "clone",
        appendTo: "body",
      },
      // Spread the shared defaults so a dragged-in text box starts out
      // identical to one loaded from the database (#373).
      [{ h: 1, w: 6, content: "Text Box", component_name: "TextBoxComponent", text: "", order: 0, rich_text: null, ...TEXT_BOX_FORMAT_DEFAULTS }]
    );

    GridStack.setupDragIn(
      ".sidepanel .image-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{ h: 2, w: 2, content: "Image Component", component_name: "ImageComponent", font_size: 14, text: "", order: 0 }]  // Ensure consistency
    );

    GridStack.setupDragIn(
      ".sidepanel .variants-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{ h: 4, w: 6, content: "Variants Explorer", component_name: "VariantsComponent", automatic_loading: false, leading_object_type: '', business_object_types: [], business_activities: [], variants_mode: 'process_areas', order: 0 }]
    );

    GridStack.setupDragIn(
      ".sidepanel .process-area-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{ h: 6, w: 8, content: "Process Area", component_name: "ProcessAreaComponent", order: 0 }]
    );

    GridStack.setupDragIn(
      ".sidepanel .totem-miner-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{ h: 6, w: 8, content: "TOTeM Miner", component_name: "TotemMinerComponent", tau: 0.8, order: 0 }]
    );

    GridStack.setupDragIn(
      ".sidepanel .log-statistics-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 2,
        w: 4,
        content: "Log Statistics",
        component_name: "LogStatisticsComponent",
        show_num_events: true,
        show_num_activities: true,
        show_num_objects: true,
        show_num_object_types: true,
        show_earliest_timestamp: false,
        show_newest_timestamp: false,
        show_duration: false,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .oc-dotted-chart-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 7,
        w: 10,
        content: "Object-Centric Dotted Chart",
        component_name: "OCDottedChartComponent",
        x_axis: "time",
        y_axis: "activity",
        color_by: "activity",
        shape_by: "none",
        row_order: "first_occurrence",
        row_order_direction: "asc",
        max_points: 10000,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .new-ocdfg-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 6,
        w: 8,
        content: "Object-Centric DFG (Arc Weight)",
        component_name: "NewOCDFGComponent",
        show_controls: true,
        initial_interaction_locked: true,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .new-ocdfg-variants-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 6,
        w: 8,
        content: "Object-Centric DFG (Variants)",
        component_name: "NewOCDFGVariantsComponent",
        show_controls: true,
        initial_interaction_locked: true,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .occn-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 6,
        w: 8,
        content: "Object-Centric Causal Net (OCCN)",
        component_name: "OCCNComponent",
        relative_occurrence_threshold: 0,
        object_types: "",
        show_controls: true,
        initial_interaction_locked: true,
        layout_direction: "LR",
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .ocpn-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 6,
        w: 8,
        content: "Object-Centric Petri Net",
        component_name: "OCPNComponent",
        automatic_loading: false,
        timeout_s: 30,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .ocpn-replay-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 7,
        w: 8,
        content: "OCPN Flattened Replay",
        component_name: "OCPNFlattenedReplayComponent",
        ocpn_asset_id: null,
        automatic_loading: false,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .sql-query-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 8,
        w: 10,
        content: "SQL Editor",
        component_name: "SqlQueryComponent",
        name: "",
        query: "SELECT activity, count(*) AS n FROM events GROUP BY activity",
        query_asset: null,
        row_limit: 25,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .kpi-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 2,
        w: 3,
        content: "KPI",
        component_name: "KpiComponent",
        title: "",
        query: "SELECT count(*) AS value FROM events",
        query_asset: null,
        value_column: "",
        prefix: "",
        suffix: "",
        decimals: 0,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .bar-chart-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 5,
        w: 6,
        content: "Bar Chart",
        component_name: "BarChartComponent",
        title: "",
        query: "SELECT activity AS label, count(*) AS value FROM events GROUP BY activity ORDER BY value DESC",
        query_asset: null,
        label_column: "",
        value_column: "",
        horizontal: false,
        show_values: false,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .scatter-plot-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 5,
        w: 6,
        content: "Scatter Plot",
        component_name: "ScatterPlotComponent",
        title: "",
        query: "SELECT count(*) AS x, count(DISTINCT activity) AS y, obj_id AS series\nFROM event_object JOIN events USING (event_id)\nGROUP BY obj_id LIMIT 500",
        query_asset: null,
        x_column: "",
        y_column: "",
        series_column: "",
        x_label: "",
        y_label: "",
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .pie-chart-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 6,
        w: 4,
        content: "Pie Chart",
        component_name: "PieChartComponent",
        query: '',
        query_asset: null,
        ring_text: '',
        chart_type: 'donut',
        title: '',
        label_column: '',
        value_column: '',
        show_legend: true,
        show_tooltip: true,
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .oc-handover-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 8,
        w: 10,
        content: "Handover of Work",
        component_name: "OCHandoverComponent",
        show_controls: true,
        automatic_loading: false,
        resource_types: [],
        businessobject_types: [],
        max_gap: null,
        normalization: "by_arcs_in_eog",
        normalization_scope: "global",
        parallel_filter_enabled: false,
        parallel_threshold: 0.5,
        min_parallel_observations: 1,
        cluster_by_ot: false,
        view_mode: "graph",
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .resource-profiling-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 8,
        w: 10,
        content: "Resource Profiling",
        component_name: "ResourceProfilingComponent",
        show_controls: true,
        automatic_loading: false,
        resource_types: [],
        business_object_types: [],
        feature_groups: ["activity_fractions"],
        tooltip_feature_groups: [],
        compute_clusters: true,
        cluster_method: "hdbscan",
        n_clusters: 3,
        min_cluster_size: 2,
        distance_metric: "euclidean",
        view_mode: "graph",
        order: 0
      }]
    );

    GridStack.setupDragIn(
      ".sidepanel .oc-alignment-component",
      {
        helper: "clone",
        appendTo: "body",
      },
      [{
        h: 10,
        w: 12,
        content: "Object-Centric Alignment",
        component_name: "OCAlignmentComponent",
        show_controls: true,
        automatic_loading: false,
        model_asset: null,
        execution_source: "area",
        execution_column: "",
        business_object_types: [],
        business_activities: [],
        execution_id: "",
        max_states: 200000,
        timeout_s: 60,
        show_silent_moves: false,
        order: 0
      }]
    );

  }, [grid]);

  return (
    // Two rows: the drop target and the clipboard stay put, the component
    // list scrolls under them. Deleting means dragging a widget onto the
    // target, which is impossible while it can scroll out of sight.
    <div className="sidepanel col-md-2 d-none d-md-block p-2 max-h-screen flex flex-col">
      <div id="trash" className="sidepanel-item shrink-0 flex flex-col justify-center items-center border p-2 m-2 gap-2 rounded-md text-sm font-medium hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50">
        <TrashTile />
        <div>Drop here to remove!</div>
      </div>

      <ClipboardSlot />

      <div className="min-h-0 flex-1 overflow-y-auto">

      <div className={`${TILE_CLASS} text-box`}>
        {thumbOf("TextBoxComponent")}
        <div>Text Box</div>
      </div>

      <div className={`${TILE_CLASS} image-component`}>
        {thumbOf("ImageComponent")}
        <div>Image Component</div>
      </div>

      <div className={`${TILE_CLASS} variants-component`}>
        {thumbOf("VariantsComponent")}
        <div>Variants Explorer</div>
      </div>

      <div className={`${TILE_CLASS} process-area-component`}>
        {thumbOf("ProcessAreaComponent")}
        <div>Process Area</div>
      </div>

      <div className={`${TILE_CLASS} totem-miner-component`}>
        {thumbOf("TotemMinerComponent")}
        <div>TOTeM Miner</div>
      </div>

      <div className={`${TILE_CLASS} log-statistics-component`}>
        {thumbOf("LogStatisticsComponent")}
        <div>Log Statistics</div>
      </div>

      <div className={`${TILE_CLASS} oc-dotted-chart-component`}>
        {thumbOf("OCDottedChartComponent")}
        <div>Object-Centric Dotted Chart</div>
      </div>

      <div className={`${TILE_CLASS} new-ocdfg-component`}>
        {thumbOf("NewOCDFGComponent")}
        <div className="text-center">
          <div>Object-Centric DFG (Arc Weight)</div>
          <div className="text-xs font-normal text-muted-foreground">filters by arc frequency</div>
        </div>
      </div>

      <div className={`${TILE_CLASS} new-ocdfg-variants-component`}>
        {thumbOf("NewOCDFGVariantsComponent")}
        <div className="text-center">
          <div>Object-Centric DFG (Variants)</div>
          <div className="text-xs font-normal text-muted-foreground">filters by top variants</div>
        </div>
      </div>

      <div className={`${TILE_CLASS} occn-component`}>
        {thumbOf("OCCNComponent")}
        <div>Object-Centric Causal Net (OCCN)</div>
      </div>

      <div className={`${TILE_CLASS} ocpn-component`}>
        {thumbOf("OCPNComponent")}
        <div>Object-Centric Petri Net</div>
      </div>

      <div className={`${TILE_CLASS} ocpn-replay-component`}>
        {thumbOf("OCPNFlattenedReplayComponent")}
        <div>OCPN Flattened Replay</div>
      </div>

      <div className={`${TILE_CLASS} sql-query-component`}>
        {thumbOf("SqlQueryComponent")}
        <div>SQL Editor</div>
      </div>

      <div className={`${TILE_CLASS} pie-chart-component`}>
        {thumbOf("PieChartComponent")}
        <div>Pie Chart</div>
      </div>

      <div className={`${TILE_CLASS} kpi-component`}>
        {thumbOf("KpiComponent")}
        <div>KPI</div>
      </div>

      <div className={`${TILE_CLASS} bar-chart-component`}>
        {thumbOf("BarChartComponent")}
        <div>Bar Chart</div>
      </div>

      <div className={`${TILE_CLASS} scatter-plot-component`}>
        {thumbOf("ScatterPlotComponent")}
        <div>Scatter Plot</div>
      </div>

      <div className={`${TILE_CLASS} oc-handover-component`}>
        {thumbOf("OCHandoverComponent")}
        <div>Handover of Work</div>
      </div>

      <div className={`${TILE_CLASS} resource-profiling-component`}>
        {thumbOf("ResourceProfilingComponent")}
        <div>Resource Profiling</div>
      </div>

      <div className={`${TILE_CLASS} oc-alignment-component`}>
        {thumbOf("OCAlignmentComponent")}
        <div>Object-Centric Alignment</div>
      </div>
      </div>
    </div>
  );
};

export default SidePanel;
