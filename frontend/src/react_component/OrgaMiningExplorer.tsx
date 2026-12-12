import { useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import TooltipBox from "@/react_component/ResourceTooltip";
import { pieSlicePath } from "@/react_component/orgamining/geometry";
import { useCluster, type TypeNMap } from "@/contexts/ClusterContext";
import { filterRequestConfig, useFilterVersion } from "@/store/filterStore";
import { fetchObjectTypeCounts } from "@/react_component/variants/variantsApi";
import {
  BUSINESS_OBJECT_FEATURE_GROUPS,
  DEFAULT_PROFILING_SETTINGS,
  PROFILING_CLUSTER_METHODS,
  PROFILING_CLUSTER_METHOD_LABELS,
  PROFILING_DISTANCE_METRICS,
  PROFILING_DISTANCE_METRIC_LABELS,
  type ProfilingClusterMethod,
  type ProfilingDistanceMetric,
  type ProfilingViewMode,
  type ProfilingPointSize,
  type ResourceProfilingSettings,
} from "@/react_component/orgamining/settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { mapTypesToColors } from "@/utils/objectColors";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Check, ChevronDown, ChevronRight, CircleDashed, Play, ScanIcon, Share2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MultiSelectPopover } from "@/react_component/variants/MultiSelectPopover";
import {
  CanvasMessage,
  CanvasStatus,
  CanvasSelect,
  CanvasShell,
  ControlPill,
  MetricChips,
} from "@/react_component/orgamining/canvas";
import { ObjectTypePanel } from "@/components/canvas/ObjectTypePanel";
import { useLegendCollapsed } from "@/components/canvas/legendStart";
import { roomBelowForPill, type PillRegion, type PillSpot } from "@/components/canvas/pillSpots";
import {
  fitBoxToAspect,
  pointsBounds,
  type Size,
  type ViewBox,
} from "@/react_component/orgamining/canvasGeometry";

/* ── Types ─────────────────────────────────────────────────── */

type ProfileMatrixData = {
  resources: string[];
  activities: string[];
  values: number[][];
  resource_object_types: Record<string, string>;
  feature_groups: string[];
  cooccurring_resources?: string[];
  collaborating_resources?: string[];
  time_bins?: number[];
  weekday_bins?: number[];
  portfolio_object_types?: string[];
  mds_positions: { x: number; y: number }[];
  mds_stress: number;
  mds_explained_variance: number;
  mds_scale?: number;
  cluster_labels?: number[];
  n_clusters?: number;
  type_totals?: Record<string, number>;
  cooc_type_n?: TypeNMap;
  collab_type_n?: TypeNMap;
  // activities / time / weekday / portfolio fractions per resource and cluster avg
  tooltip_profiles?: Record<string, { activities?: number[]; time?: number[]; weekday?: number[]; portfolio?: number[] }>;
  mds_feature_mask?: boolean[];
};

type OrgaMiningExplorerProps = {
  fileId?: number;
  /**
   * Render as a dashboard widget: one full-bleed canvas with floating chrome
   * and no settings panel — the settings are preselected in the dashboard's
   * edit mode. The analysis page uses the default, full form.
   */
  embedded?: boolean;
  /** Embedded only: the card's title (with its filters), drawn in the canvas's top-left corner. */
  title?: React.ReactNode;
  /** Preselected settings; dashboard widgets persist these. Read once on mount. */
  initialSettings?: Partial<ResourceProfilingSettings>;
  /** Start the computation as soon as the object types are known. */
  autoStart?: boolean;
  /** Send the global filter with every request (default true). */
  filterEnabled?: boolean;
  /** Per-widget local filter params to append to every request. */
  localFilterParams?: Record<string, string>;
};

type ViewMode = ProfilingViewMode;

function apiErrorMessage(e: unknown, fallback: string): string {
  if (axios.isAxiosError(e)) {
    const body = e.response?.data as { error?: string } | undefined;
    return body?.error || e.message || fallback;
  }
  return e instanceof Error && e.message ? e.message : fallback;
}

const NODE_R = 8;
// Resource radius in screen px per point size (large is NODE_R, the size the
// graph always used and still uses without a point size). In a dashboard tile
// it also follows the tile a little: scaled by the tile's shorter side
// against NODE_R_REFERENCE_SIDE, within limits.
const NODE_R_BY_SIZE: Record<ProfilingPointSize, number> = { small: 5, medium: 6.5, large: NODE_R };
const NODE_R_REFERENCE_SIDE = 420;
const NODE_R_SCALE_MIN = 0.75;
const NODE_R_SCALE_MAX = 1.35;
// Fill opacity of "transparent points": overlapping resources stay visible.
const TRANSPARENT_NODE_OPACITY = 0.45;

/**
 * The canvas the backend lays the MDS out on.
 *
 * `ProfileMatrix.mds_2d` scales its embedding *uniformly* into this box
 * (`scale = min(...)` over both axes), so the width and height only set the
 * unit of `mds_scale` — the arrangement itself is identical whatever box is
 * requested. Pinning it here means resizing a dashboard tile is a pure
 * client-side viewBox change instead of another round trip that would return
 * the same layout at a different zoom.
 */
const MDS_CANVAS = { width: 1000, height: 1000 };
// Screen pixels a press must move before it counts as a zoom drag, not a click.
const DRAG_THRESHOLD_PX = 4;
/**
 * The embedded canvas's chrome, as on the handover's: 16 px from the edges,
 * the title row (30 px) top left with the legend 8 px under it.
 */
const CHROME_INSET = 16;
const UNDER_TITLE = CHROME_INSET + 30 + 8;
/** Where the control pill may go: the top corners hold the title, the legend and the chips. */
const PROFILING_PILL_SPOTS: readonly PillSpot[] = ["bottom-right", "bottom-left", "left", "right"];
/** Padding around the point cloud in MDS canvas units. */
const MDS_VIEW_PAD = NODE_R + 26;

// Cluster colour palette — intentionally different hues from ACTIVITY_COLORS
const CLUSTER_COLORS = [
  "#f43f5e", "#f97316", "#eab308", "#22c55e",
  "#06b6d4", "#8b5cf6", "#ec4899", "#14b8a6",
];

const ACTIVITY_COLORS = [
  "#6366f1", "#f59e0b", "#10b981", "#ef4444", "#3b82f6",
  "#8b5cf6", "#ec4899", "#14b8a6", "#f97316", "#84cc16",
  "#06b6d4", "#a855f7", "#d946ef", "#0ea5e9", "#22c55e",
  "#fb923c", "#e879f9", "#34d399", "#60a5fa", "#facc15",
];


/* ── Main component ─────────────────────────────────────────── */
export default function OrgaMiningExplorer({
  fileId,
  embedded = false,
  initialSettings,
  autoStart = false,
  filterEnabled = true,
  localFilterParams,
  title,
}: OrgaMiningExplorerProps) {
  // Settings are read once; a host that changes them re-mounts the explorer.
  const [initial] = useState<ResourceProfilingSettings>(() => ({ ...DEFAULT_PROFILING_SETTINGS, ...initialSettings }));
  const [objectTypes, setObjectTypes] = useState<string[]>([]);
  const [objectTypeCounts, setObjectTypeCounts] = useState<Record<string, number>>({});
  const [resourceTypes, setResourceTypes] = useState<Set<string>>(new Set(initial.resourceTypes));
  const [data, setData] = useState<ProfileMatrixData | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  // The setup folds away once a computation started from it has a result.
  const [setupOpen, setSetupOpen] = useState(true);
  const collapseOnResultRef = useRef(false);
  const [hasStartedLoading, setHasStartedLoading] = useState(false);
  const hasStartedLoadingRef = useRef(false);
  const [viewMode, setViewMode] = useState<ViewMode>(initial.viewMode);
  const [featureGroups, setFeatureGroups] = useState<Set<string>>(new Set<string>(initial.featureGroups));
  const [tooltipFeatureGroups, setTooltipFeatureGroups] = useState<Set<string>>(new Set<string>(initial.tooltipFeatureGroups));
  const [businessObjectTypes, setBusinessObjectTypes] = useState<Set<string>>(new Set(initial.businessObjectTypes));
  const [clustersEnabled, setClustersEnabled] = useState(initial.computeClusters);
  const [nClusters, setNClusters] = useState(initial.nClusters);
  const [nClustersStr, setNClustersStr] = useState(String(initial.nClusters));
  const [clusterMethod, setClusterMethod] = useState<ProfilingClusterMethod>(initial.clusterMethod);
  const [distanceMetric, setDistanceMetric] = useState<ProfilingDistanceMetric>(initial.distanceMetric);
  const [minClusterSize, setMinClusterSize] = useState(initial.minClusterSize);
  const [minClusterSizeStr, setMinClusterSizeStr] = useState(String(initial.minClusterSize));
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);
  const { setClusterInfo } = useCluster();
  const isFirstRender = useRef(true);
  const filterEnabledRef = useRef(filterEnabled);
  useEffect(() => { filterEnabledRef.current = filterEnabled; }, [filterEnabled]);
  const localFilterParamsRef = useRef(localFilterParams);
  useEffect(() => { localFilterParamsRef.current = localFilterParams; }, [localFilterParams]);
  // Content key of the local filter: a changed filter invalidates the result
  // like a changed global filter does (see the effect on filterVersion).
  const localFilterKey = JSON.stringify(localFilterParams ?? {});
  const filterVersion = useFilterVersion();
  // Rendered size of the standalone graph; the embedded path measures its own
  // tile through CanvasShell instead.
  const [graphWidth, setGraphWidth] = useState(700);
  const graphContainerRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const viewModeRef = useRef(viewMode);
  useEffect(() => { viewModeRef.current = viewMode; }, [viewMode]);
  const fileIdRef = useRef<number | undefined>(fileId);
  useEffect(() => { fileIdRef.current = fileId; }, [fileId]);

  // Track the standalone graph's width so it keeps its page-friendly shape.
  // Zero-width measurements (hidden tab) are skipped so the 700 px default is
  // not replaced by a bogus one. Resizing never triggers a recomputation: the
  // MDS layout is canvas-independent (see MDS_CANVAS), so the graph just
  // re-fits its viewBox.
  useEffect(() => {
    const el = graphContainerRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w === 0) return;
      setGraphWidth(prev => (prev === w ? prev : w));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const standaloneSize = useMemo<Size>(() => ({
    width: graphWidth,
    height: Math.min(1000, Math.max(400, Math.round(graphWidth * 0.62))),
  }), [graphWidth]);

  // Load object types when fileId changes
  useEffect(() => {
    setObjectTypes([]);
    setObjectTypeCounts({});
    setResourceTypes(new Set(initial.resourceTypes));
    setBusinessObjectTypes(new Set(initial.businessObjectTypes));
    setData(null);
    setStatus("idle");
    hasStartedLoadingRef.current = false;
    setHasStartedLoading(false);
    if (!fileId) return;

    const currentFileId = fileId;
    let cancelled = false;

    (async () => {
      if (fileIdRef.current !== currentFileId) return;
      try {
        const typeCounts = await fetchObjectTypeCounts(currentFileId);
        if (fileIdRef.current !== currentFileId || cancelled) return;
        const types = typeCounts.map(e => e.name);
        setObjectTypes(types);
        setObjectTypeCounts(Object.fromEntries(typeCounts.map(e => [e.name, e.count])));
        const known = new Set(types);
        // Preselected types that no longer exist in this log are dropped.
        setResourceTypes(prev => new Set([...prev].filter(t => known.has(t))));
        // Default: all types are potential business objects; the selector will
        // show only the non-resource subset, all pre-selected. A preselection
        // narrows that down.
        setBusinessObjectTypes(prev => {
          const kept = [...prev].filter(t => known.has(t));
          return new Set(kept.length > 0 ? kept : types);
        });
      } catch (e: unknown) {
        if (fileIdRef.current !== currentFileId || cancelled) return;
        setStatus("error");
        setErrorMsg(apiErrorMessage(e, "Failed to load object types"));
      }
    })();

    return () => { cancelled = true; };
  }, [fileId, initial]);

  // Compute matrix when triggered
  useEffect(() => {
    if (!fileId || !hasStartedLoadingRef.current) return;

    const currentFileId = fileId;
    const params: Record<string, string> = { file_id: String(currentFileId) };
    if (resourceTypes.size > 0) params.resource_types = [...resourceTypes].join(",");
    params.width      = String(MDS_CANVAS.width);
    params.height     = String(MDS_CANVAS.height);
    params.feature_groups = [...featureGroups].join(",");

    const tooltipOnly = [...tooltipFeatureGroups].filter(g => !featureGroups.has(g));
    if (tooltipOnly.length > 0) params.tooltip_feature_groups = tooltipOnly.join(",");

    // Collaboration and portfolio fractions (also as tooltip-only groups) are
    // computed over the business object types.
    if ([...featureGroups, ...tooltipFeatureGroups].some(g => (BUSINESS_OBJECT_FEATURE_GROUPS as string[]).includes(g))) {
      // Send only business object types that are not currently resource types.
      const activeBizTypes = [...businessObjectTypes].filter(t => !resourceTypes.has(t));
      if (activeBizTypes.length > 0)
        params.business_object_types = activeBizTypes.join(",");
    }

    params.distance_metric = distanceMetric;

    if (clustersEnabled) {
      params.cluster_method = clusterMethod;
      if (clusterMethod === "hdbscan") {
        params.min_cluster_size = String(minClusterSize);
      } else {
        params.n_clusters = String(nClusters);
      }
    } else {
      params.compute_clusters = "false";
    }

    let cancelled = false;

    (async () => {
      if (fileIdRef.current !== currentFileId) return;
      setStatus("loading");
      setErrorMsg("");

      try {
        const filterConfig = filterRequestConfig(localFilterParamsRef.current, filterEnabledRef.current);
        const { data: result } = await axios.get<ProfileMatrixData>("/api/profile-matrix/", {
          ...filterConfig,
          params: { ...params, ...filterConfig.params },
        });
        if (fileIdRef.current !== currentFileId || cancelled) return;
        setData(result);
        setStatus("ready");
      } catch (e: unknown) {
        if (fileIdRef.current !== currentFileId || cancelled) return;
        setStatus("error");
        setErrorMsg(apiErrorMessage(e, "Computation failed"));
      }
    })();

    return () => { cancelled = true; };
  }, [fileId, hasStartedLoading]);

  // Lock height after graph loads
  useEffect(() => {
    if (status !== "ready" || lockedHeight !== null) return;
    const id = setTimeout(() => {
      if (viewModeRef.current !== "graph") return;
      const h = resultsRef.current?.offsetHeight;
      if (h && h > 0) setLockedHeight(h);
    }, 50);
    return () => clearTimeout(id);
  }, [status, lockedHeight]);

  useEffect(() => { setLockedHeight(null); setViewMode(initial.viewMode); }, [data, initial.viewMode]);

  // Sync cluster assignments into ClusterContext whenever a new result arrives.
  // Clears the context when data is reset or clustering was disabled.
  useEffect(() => {
    if (!data?.cluster_labels) { setClusterInfo(null); return; }
    const labels = data.cluster_labels;
    const clusterMap: Record<string, string> = {};
    data.resources.forEach((r, i) => {
      if (labels[i] >= 0) clusterMap[r] = `Cluster ${labels[i] + 1}`;
    });
    setClusterInfo({
      resources: data.resources,
      resourceObjectTypes: data.resource_object_types,
      clusterLabels: labels,
      nClusters: data.n_clusters ?? 0,
      hasOutliers: labels.includes(-1),
      clusterMap,
      activities: data.activities,
      cooccurringResources: data.cooccurring_resources ?? [],
      collaboratingResources: data.collaborating_resources ?? [],
      timeBins: data.time_bins ?? [],
      weekdayBins: data.weekday_bins ?? [],
      portfolioObjectTypes: data.portfolio_object_types ?? [],
      tooltipProfiles: data.tooltip_profiles ?? {},
      typeTotals: data.type_totals ?? {},
      coocTypeN: data.cooc_type_n ?? {},
      collabTypeN: data.collab_type_n ?? {},
    });
  }, [data, setClusterInfo]);

  const handleCompute = () => {
    collapseOnResultRef.current = true;
    hasStartedLoadingRef.current = false;
    setHasStartedLoading(false);
    setTimeout(() => { hasStartedLoadingRef.current = true; setHasStartedLoading(true); }, 0);
  };

  const canCompute = resourceTypes.size > 0;
  const hasResult = status === "ready" && !!data;
  useEffect(() => {
    if (status === "ready" && collapseOnResultRef.current) setSetupOpen(false);
    if (status !== "loading") collapseOnResultRef.current = false;
  }, [status]);

  // Auto start: once per file, as soon as the object types are known and a
  // resource type is preselected. The computation no longer depends on the
  // container's size, so there is nothing to wait for it to settle.
  const autoStartedForRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!autoStart || !fileId || objectTypes.length === 0 || !canCompute) return;
    if (autoStartedForRef.current === fileId) return;
    autoStartedForRef.current = fileId;
    collapseOnResultRef.current = true;
    hasStartedLoadingRef.current = true;
    setHasStartedLoading(true);
  }, [autoStart, fileId, objectTypes, canCompute]);

  // A changed global filter (or toggling it for this explorer) invalidates the
  // result; an auto-starting host recomputes, everyone else gets the button back.
  useEffect(() => {
    if (isFirstRender.current) return;
    setData(null);
    setStatus("idle");
    setErrorMsg("");
    hasStartedLoadingRef.current = false;
    setHasStartedLoading(false);
    if (autoStart && canCompute) {
      setTimeout(() => { hasStartedLoadingRef.current = true; setHasStartedLoading(true); }, 0);
    }
  // Only the filter is a trigger here; the other values are read when it fires.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterVersion, filterEnabled, localFilterKey]);

  // Must stay the last effect: everything above checks isFirstRender.
  useEffect(() => { isFirstRender.current = false; }, []);

  const typeColorMap = useMemo(() => mapTypesToColors(objectTypes), [objectTypes]);

  // Dashboard widget: one full-bleed canvas, every control floating over it.
  // Compute settings are not reachable here at all — they are preselected in
  // the dashboard's edit mode, the same contract the OCCN widget follows.
  if (embedded) {
    return (
      <CanvasShell title={title}>
        {(size) => {
          // The tile has not been laid out yet; drawing against a zero box
          // would flash a collapsed graph before the first real measurement.
          if (size.width === 0 || size.height === 0) return null;
          if (!fileId) {
            return <CanvasMessage>Select an event log to profile its resources.</CanvasMessage>;
          }
          if (status === "error") {
            return <CanvasMessage tone="error">{errorMsg}</CanvasMessage>;
          }
          if (status !== "ready" || !data) {
            if (status === "loading") {
              return <CanvasStatus kind="running" label="Computing profile matrix…" fileId={fileId} urlIncludes="/profile-matrix/" />;
            }
            if (!canCompute && objectTypes.length > 0) {
              return <CanvasStatus kind="empty" message="No resource types preselected — configure this widget in the dashboard's edit mode." />;
            }
            return (
              <CanvasStatus
                kind="idle"
                message="Not computed yet."
                action={{ label: "Compute", icon: Play, onClick: handleCompute, disabled: !canCompute }}
              />
            );
          }
          const viewSelect = (
            <CanvasSelect<ProfilingViewMode>
              label="View"
              value={viewMode}
              options={[
                { value: "graph", label: "Graph" },
                { value: "table", label: "Table" },
              ]}
              onChange={setViewMode}
            />
          );
          if (viewMode === "table") {
            return (
              <>
                <div className="absolute inset-0 flex flex-col p-4" style={{ paddingTop: UNDER_TITLE }}>
                  <ProfileTable data={data} maxHeight={null} fill />
                </div>
                <div style={{ position: "absolute", top: CHROME_INSET, right: CHROME_INSET, zIndex: 14 }}>{viewSelect}</div>
              </>
            );
          }
          return (
            <ResourceGraph
              data={data}
              typeColorMap={typeColorMap}
              size={size}
              clusterColors={CLUSTER_COLORS}
              showClusters={data.cluster_labels !== undefined}
              embedded
              topRight={viewSelect}
              legendTop={title ? UNDER_TITLE : CHROME_INSET}
              nodeSize={initial.pointSize}
              transparentNodes={initial.transparentPoints}
            />
          );
        }}
      </CanvasShell>
    );
  }

  return (
    <Card className="w-full gap-4">
      <CardHeader className="gap-0">
        <CardTitle className="text-lg">Resource Profiling</CardTitle>
      </CardHeader>

      <CardContent className="relative space-y-4">
        {!fileId && (
          <p className="text-sm text-muted-foreground">Select a file to start.</p>
        )}

        {/* Measures the content width for the graph; out of the flow, so it adds no gap. */}
        {fileId && <div ref={graphContainerRef} className="pointer-events-none absolute inset-x-6 top-0 h-0" />}

        {fileId && objectTypes.length > 0 && (() => {
          const featureOptions = [
            { key: "activity_fractions",             label: "Activity fractions" },
            { key: "cooccurrence_fractions",         label: "Co-occurrence" },
            { key: "object_collaboration_fractions", label: "Object collaboration" },
            { key: "object_portfolio_fractions",     label: "BO type fractions" },
            { key: "time_fractions",                 label: "Time binning (hourly)" },
            { key: "weekday_fractions",              label: "Time binning (weekly)" },
          ];
          const tooltipOptions = [
            { key: "activity_fractions",             label: "Activities" },
            { key: "cooccurrence_fractions",         label: "Co-occurrence" },
            { key: "object_collaboration_fractions", label: "Object collaboration" },
            { key: "object_portfolio_fractions",     label: "BO type fractions" },
            { key: "time_fractions",                 label: "Time binning (hourly)" },
            { key: "weekday_fractions",              label: "Time binning (weekly)" },
          ];
          // Tooltip extras: features computed for the tooltip only, excluded from MDS / clustering.
          const extras = tooltipOptions.filter(f => !featureGroups.has(f.key));
          const selectedExtras = extras.filter(f => tooltipFeatureGroups.has(f.key));
          // Business object types: only when a business-object feature group
          // (collaboration or portfolio, also as tooltip-only group) is active.
          const nonResourceTypes = objectTypes.filter(t => !resourceTypes.has(t));
          const showBusinessObjects = nonResourceTypes.length > 0
            && [...featureGroups, ...tooltipFeatureGroups].some(g => (BUSINESS_OBJECT_FEATURE_GROUPS as string[]).includes(g));
          return (
            // Laid out like the dashboard widget's settings popup: the settings
            // as label / control rows and the computation started from the footer.
            <div className="overflow-hidden rounded-lg border">
              {hasResult && (
                // Once there is a result the settings fold into this bar; it opens them again.
                <button
                  type="button"
                  onClick={() => setSetupOpen(o => !o)}
                  aria-expanded={setupOpen}
                  className={`flex w-full items-center gap-2 px-6 py-3 text-left text-sm hover:bg-muted/50${setupOpen ? " border-b" : ""}`}
                >
                  <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform${setupOpen ? " rotate-90" : ""}`} />
                  <span className="font-medium">Settings</span>
                  {!setupOpen && <span className="min-w-0 truncate text-muted-foreground">{`Resources: ${objectTypes.filter(t => resourceTypes.has(t)).join(", ")} · ${featureGroups.size} feature group${featureGroups.size !== 1 ? "s" : ""} · ${clustersEnabled ? `${PROFILING_CLUSTER_METHOD_LABELS[clusterMethod]}, ${clusterMethod === "hdbscan" ? `min. size ${minClusterSize}` : `k = ${nClusters}`}` : "No clustering"}`}</span>}
                </button>
              )}
              {(!hasResult || setupOpen) && (
                <>
                <div className="space-y-4 px-6 py-4 text-left">
                  <p className="text-sm text-muted-foreground">
                    Profiles every resource by what it does, when, and with whom; similar resources form organizational units.
                  </p>

                  <SetupRow label="Resource types">
                    <MultiSelectPopover
                      label="Resource types"
                      options={objectTypes}
                      selected={objectTypes.filter(t => resourceTypes.has(t))}
                      onChange={list => setResourceTypes(new Set(list))}
                      counts={objectTypeCounts}
                      placeholder="Select…"
                      className="w-[200px]"
                    />
                  </SetupRow>

                  <div className="space-y-2">
                    <Label>Features</Label>
                    <div className="space-y-1.5 pl-3 border-l">
                      {featureOptions.map(({ key, label }) => (
                        <div key={key} className="flex items-center justify-between gap-4">
                          <Label htmlFor={`pm-fg-${key}`} className="font-normal cursor-pointer">{label}</Label>
                          <Switch
                            id={`pm-fg-${key}`}
                            checked={featureGroups.has(key)}
                            onCheckedChange={() =>
                              setFeatureGroups(prev => {
                                const n = new Set(prev);
                                if (n.has(key)) n.delete(key); else n.add(key);
                                return n;
                              })
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  {extras.length > 0 && (
                    <SetupRow
                      label="Tooltip extras"
                      hint={selectedExtras.length > 0
                        ? selectedExtras.map(f => f.label).join(", ")
                        : "Computed for the tooltips only; excluded from distances and clustering."}
                    >
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button variant="outline" className="w-[200px] justify-between font-normal">
                            <span className="truncate">
                              {selectedExtras.length === 0
                                ? "None"
                                : selectedExtras.length === 1
                                  ? selectedExtras[0].label
                                  : `${selectedExtras.length} of ${extras.length} selected`}
                            </span>
                            <ChevronDown className="h-4 w-4 opacity-50 shrink-0" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[220px] p-1" align="end">
                          {extras.map(({ key, label }) => {
                            const checked = tooltipFeatureGroups.has(key);
                            return (
                              <button
                                key={key}
                                type="button"
                                role="option"
                                aria-selected={checked}
                                onClick={() => setTooltipFeatureGroups(prev => {
                                  const n = new Set(prev);
                                  if (n.has(key)) n.delete(key); else n.add(key);
                                  return n;
                                })}
                                className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent${checked ? " font-medium" : ""}`}
                              >
                                <span
                                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${checked ? "border-primary bg-primary text-primary-foreground" : "border-input"}`}
                                  aria-hidden
                                >
                                  {checked ? <Check className="h-3 w-3" /> : null}
                                </span>
                                <span className="truncate">{label}</span>
                              </button>
                            );
                          })}
                        </PopoverContent>
                      </Popover>
                    </SetupRow>
                  )}

                  {showBusinessObjects && (
                    <SetupRow label="Business object types" hint="Empty = every non-resource type.">
                      <MultiSelectPopover
                        label="Business object types"
                        options={nonResourceTypes}
                        selected={nonResourceTypes.filter(t => businessObjectTypes.has(t))}
                        // Types hidden from the list (now resource types) keep their state.
                        onChange={list => setBusinessObjectTypes(prev => new Set([
                          ...[...prev].filter(t => !nonResourceTypes.includes(t)),
                          ...list,
                        ]))}
                        counts={objectTypeCounts}
                        placeholder="All other types"
                        className="w-[200px]"
                      />
                    </SetupRow>
                  )}

                  <SetupRow label="Clustering" htmlFor="pm-clusters-enabled">
                    <Switch
                      id="pm-clusters-enabled"
                      checked={clustersEnabled}
                      onCheckedChange={setClustersEnabled}
                    />
                  </SetupRow>
                  {clustersEnabled && (
                    <div className="space-y-3 pl-3 border-l">
                      <SetupRow label="Method">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="outline" className="w-[200px] justify-between font-normal">
                              <span className="truncate">{PROFILING_CLUSTER_METHOD_LABELS[clusterMethod]}</span>
                              <ChevronDown className="h-4 w-4 opacity-50 shrink-0" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent className="w-[200px]">
                            <DropdownMenuRadioGroup value={clusterMethod} onValueChange={v => setClusterMethod(v as ProfilingClusterMethod)}>
                              {PROFILING_CLUSTER_METHODS.map(m => (
                                <DropdownMenuRadioItem key={m} value={m}>{PROFILING_CLUSTER_METHOD_LABELS[m]}</DropdownMenuRadioItem>
                              ))}
                            </DropdownMenuRadioGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </SetupRow>
                      {clusterMethod === "hdbscan" ? (
                        <SetupRow label="Min. cluster size" htmlFor="pm-min-cluster-size">
                          <Input
                            id="pm-min-cluster-size"
                            type="text"
                            inputMode="numeric"
                            value={minClusterSizeStr}
                            onChange={e => {
                              const raw = e.target.value;
                              setMinClusterSizeStr(raw);
                              const n = parseInt(raw, 10);
                              if (!isNaN(n) && n >= 2) setMinClusterSize(n);
                            }}
                            onBlur={() => setMinClusterSizeStr(String(minClusterSize))}
                            className="w-24 text-center"
                          />
                        </SetupRow>
                      ) : (
                        <SetupRow label="Clusters (k)" htmlFor="pm-n-clusters">
                          <Input
                            id="pm-n-clusters"
                            type="text"
                            inputMode="numeric"
                            value={nClustersStr}
                            onChange={e => {
                              const raw = e.target.value;
                              setNClustersStr(raw);
                              const n = parseInt(raw, 10);
                              if (!isNaN(n) && n >= 1) setNClusters(n);
                            }}
                            onBlur={() => setNClustersStr(String(nClusters))}
                            className="w-24 text-center"
                          />
                        </SetupRow>
                      )}
                      <SetupRow label="Distance">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="outline" className="w-[200px] justify-between font-normal">
                              <span className="truncate">{PROFILING_DISTANCE_METRIC_LABELS[distanceMetric]}</span>
                              <ChevronDown className="h-4 w-4 opacity-50 shrink-0" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent className="w-[200px]">
                            <DropdownMenuRadioGroup value={distanceMetric} onValueChange={v => setDistanceMetric(v as ProfilingDistanceMetric)}>
                              {PROFILING_DISTANCE_METRICS.map(d => (
                                <DropdownMenuRadioItem key={d} value={d}>{PROFILING_DISTANCE_METRIC_LABELS[d]}</DropdownMenuRadioItem>
                              ))}
                            </DropdownMenuRadioGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </SetupRow>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-4 border-t px-6 py-4">
                  <div className="mr-auto text-sm text-muted-foreground">
                    {status === "loading" ? (
                      <span className="flex items-center gap-2">
                        <span className="animate-spin h-4 w-4 border-2 border-primary border-t-transparent rounded-full" />
                        Computing profile matrix…
                      </span>
                    ) : !canCompute
                      ? "Select at least one resource type."
                      : null}
                  </div>
                  <Button onClick={handleCompute} disabled={status === "loading" || !canCompute} className="min-w-[200px]">
                    <Play className="h-4 w-4" />
                    {status === "loading" ? "Computing…" : "Compute profile matrix"}
                  </Button>
                </div>
                </>
              )}
            </div>
          );
        })()}

        {status === "error" && (
          <div className="text-sm text-destructive">Error: {errorMsg}</div>
        )}

        {status === "ready" && data && (
          <>
            <div className="flex gap-2">
              <Button size="sm" variant={viewMode === "graph" ? "default" : "outline"} onClick={() => setViewMode("graph")}>
                Graph
              </Button>
              <Button size="sm" variant={viewMode === "table" ? "default" : "outline"} onClick={() => setViewMode("table")}>
                Table
              </Button>
            </div>

            <div ref={resultsRef} style={lockedHeight ? { height: lockedHeight, overflow: "hidden" } : undefined}>
              {viewMode === "graph" && (
                <ResourceGraph data={data} typeColorMap={typeColorMap} size={standaloneSize} clusterColors={CLUSTER_COLORS} showClusters={data.cluster_labels !== undefined} />
              )}

              {viewMode === "table" && <ProfileTable data={data} maxHeight={lockedHeight} />}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/* ── ProfileTable ───────────────────────────────────────────── */
/**
 * The raw profile matrix.
 *
 * `fill` makes the scroll box fill its parent instead of capping at
 * `maxHeight`. The scroll box has to be the element with the bounded height,
 * or the sticky header pins to a container that never scrolls.
 */
function ProfileTable({ data, maxHeight, fill = false }: {
  data: ProfileMatrixData;
  maxHeight: number | null;
  fill?: boolean;
}) {
  const MAX_ROWS = 500;
  const truncated = data.resources.length > MAX_ROWS;
  const visibleResources = truncated ? data.resources.slice(0, MAX_ROWS) : data.resources;
  return (
                  <div className={fill ? "flex flex-col gap-2 h-full min-h-0" : "space-y-2"}>
                    {truncated && (
                      <div className="text-xs text-muted-foreground px-1">
                        Showing first {MAX_ROWS} of {data.resources.length} resources.
                      </div>
                    )}
                    <div
                      className={`overflow-auto rounded-md border${fill ? " flex-1 min-h-0" : ""}`}
                      style={!fill && maxHeight ? { maxHeight } : undefined}
                    >
                      <table className="w-full text-sm border-collapse">
                        <thead>
                          {/* Group header row — only shown when multiple feature groups exist */}
                          {((data.cooccurring_resources?.length ?? 0) > 0 || (data.collaborating_resources?.length ?? 0) > 0 || (data.time_bins?.length ?? 0) > 0 || (data.weekday_bins?.length ?? 0) > 0 || (data.portfolio_object_types?.length ?? 0) > 0) && (
                            <tr className="bg-muted/60 border-b">
                              <th className="sticky top-0 left-0 bg-muted/60 z-30 border-r" />
                              {data.activities.length > 0 && (
                                <th colSpan={data.activities.length}
                                  className="px-3 py-1 text-left text-xs font-semibold text-muted-foreground sticky top-0 bg-muted/60 z-20 border-r whitespace-nowrap">
                                  Activity fractions
                                </th>
                              )}
                              {(data.cooccurring_resources?.length ?? 0) > 0 && (
                                <th colSpan={data.cooccurring_resources!.length}
                                  className="px-3 py-1 text-left text-xs font-semibold text-muted-foreground sticky top-0 bg-muted/60 z-20 border-r whitespace-nowrap">
                                  Co-occurrence
                                </th>
                              )}
                              {(data.collaborating_resources?.length ?? 0) > 0 && (
                                <th colSpan={data.collaborating_resources!.length}
                                  className="px-3 py-1 text-left text-xs font-semibold text-muted-foreground sticky top-0 bg-muted/60 z-20 border-r whitespace-nowrap">
                                  Object collaboration
                                </th>
                              )}
                              {(data.time_bins?.length ?? 0) > 0 && (
                                <th colSpan={data.time_bins!.length}
                                  className="px-3 py-1 text-left text-xs font-semibold text-muted-foreground sticky top-0 bg-muted/60 z-20 border-r whitespace-nowrap">
                                  Time (hourly)
                                </th>
                              )}
                              {(data.weekday_bins?.length ?? 0) > 0 && (
                                <th colSpan={data.weekday_bins!.length}
                                  className="px-3 py-1 text-left text-xs font-semibold text-muted-foreground sticky top-0 bg-muted/60 z-20 border-r whitespace-nowrap">
                                  Time (weekly)
                                </th>
                              )}
                              {(data.portfolio_object_types?.length ?? 0) > 0 && (
                                <th colSpan={data.portfolio_object_types!.length}
                                  className="px-3 py-1 text-left text-xs font-semibold text-muted-foreground sticky top-0 bg-muted/60 z-20 border-r whitespace-nowrap">
                                  BO type fractions
                                </th>
                              )}
                            </tr>
                          )}
                          <tr className="border-b bg-muted">
                            <th className="px-3 py-2 text-left font-medium sticky top-0 left-0 bg-muted z-30 border-r whitespace-nowrap">
                              Resource
                            </th>
                            {data.activities.map(act => (
                              <th key={act} className="px-3 py-2 text-left font-medium sticky top-0 bg-muted z-20 whitespace-nowrap">
                                {act}
                              </th>
                            ))}
                            {(data.cooccurring_resources ?? []).map(r => (
                              <th key={`cooc-${r}`} className="px-3 py-2 text-left font-medium sticky top-0 bg-muted z-20 whitespace-nowrap border-l font-mono text-xs">
                                {r}
                              </th>
                            ))}
                            {(data.collaborating_resources ?? []).map(r => (
                              <th key={`collab-${r}`} className="px-3 py-2 text-left font-medium sticky top-0 bg-muted z-20 whitespace-nowrap border-l font-mono text-xs">
                                {r}
                              </th>
                            ))}
                            {(data.time_bins ?? []).map(h => (
                              <th key={`time-${h}`} className="px-3 py-2 text-left font-medium sticky top-0 bg-muted z-20 whitespace-nowrap border-l font-mono text-xs">
                                {String(h).padStart(2, "0")}h
                              </th>
                            ))}
                            {(data.weekday_bins ?? []).map(d => (
                              <th key={`wd-${d}`} className="px-3 py-2 text-left font-medium sticky top-0 bg-muted z-20 whitespace-nowrap border-l font-mono text-xs">
                                {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][d]}
                              </th>
                            ))}
                            {(data.portfolio_object_types ?? []).map(t => (
                              <th key={`po-${t}`} className="px-3 py-2 text-left font-medium sticky top-0 bg-muted z-20 whitespace-nowrap border-l font-mono text-xs">
                                {t}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {visibleResources.map((resource, ri) => (
                            <tr key={ri} className="border-b hover:bg-muted/30">
                              <td className="px-3 py-2 font-mono font-medium sticky left-0 bg-background border-r whitespace-nowrap z-10">
                                {resource}
                              </td>
                              {data.values[ri].map((val, ai) => (
                                <td key={ai} className="px-3 py-2 tabular-nums text-right">
                                  {val === 0 ? (
                                    <span className="text-muted-foreground">0</span>
                                  ) : (
                                    val.toFixed(3)
                                  )}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
  );
}

type NodeGroup = {
  key: string;
  resources: string[];
  profile: number[];
  typeCounts: { objType: string; count: number }[];
};

/* ── Convex hull helpers ────────────────────────────────────── */
type Pt = { x: number; y: number };

/** Gift-wrapping convex hull. Returns vertices in CCW order. */
function convexHull(pts: Pt[]): Pt[] {
  if (pts.length <= 2) return pts;
  const cross = (o: Pt, a: Pt, b: Pt) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const lower: Pt[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0)
      lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0)
      upper.pop();
    upper.push(p);
  }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

/** Expand each hull vertex outward from the centroid by `pad` pixels. */
function expandHull(hull: Pt[], pad: number): Pt[] {
  if (hull.length === 0) return hull;
  const cx = hull.reduce((s, p) => s + p.x, 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p.y, 0) / hull.length;
  return hull.map(p => {
    const dx = p.x - cx, dy = p.y - cy;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    return { x: p.x + (dx / len) * pad, y: p.y + (dy / len) * pad };
  });
}

/* ── PieNode ────────────────────────────────────────────────── */

function PieNode({ r, strokeWidth, typeCounts, colorMap, opacity = 1 }: {
  r: number;
  strokeWidth: number;
  typeCounts: { objType: string; count: number }[];
  colorMap: Record<string, string>;
  /** Fill opacity, below 1 for see-through resources. */
  opacity?: number;
}) {
  const total = typeCounts.reduce((s, t) => s + t.count, 0);
  if (typeCounts.length === 1) {
    return (
      <circle
        r={r}
        fill={colorMap[typeCounts[0].objType] ?? "#94a3b8"}
        fillOpacity={opacity}
        stroke="white"
        strokeWidth={strokeWidth}
      />
    );
  }
  let angle = -Math.PI / 2;
  return (
    <>
      {typeCounts.map(({ objType, count }) => {
        const sweep = (count / total) * 2 * Math.PI;
        const path = pieSlicePath(r, angle, angle + sweep);
        angle += sweep;
        return (
          <path
            key={objType}
            d={path}
            fill={colorMap[objType] ?? "#94a3b8"}
            fillOpacity={opacity}
            stroke="white"
            strokeWidth={strokeWidth}
          />
        );
      })}
    </>
  );
}

/** Perpendicular distance from point P to line segment AB (in the same coordinate space). */
function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  if (dx === 0 && dy === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/* ── ResourceGraph ──────────────────────────────────────────── */
type ZoomedView = { x: number; y: number; w: number; h: number };

function ResourceGraph({
  data,
  typeColorMap,
  size: canvasSize,
  clusterColors,
  showClusters,
  embedded = false,
  topRight,
  nodeSize,
  transparentNodes = false,
  legendTop = CHROME_INSET,
}: {
  data: ProfileMatrixData;
  typeColorMap: Record<string, string>;
  size: Size;
  clusterColors: string[];
  showClusters: boolean;
  /** Fill the parent and float every control over the canvas (dashboard tile). */
  embedded?: boolean;
  /** Rendered beside the metric chips, top right (the explorer's view select). */
  topRight?: React.ReactNode;
  /** Size of the resources; without one they keep the graph's usual size (NODE_R). */
  nodeSize?: ProfilingPointSize;
  /** See-through resources, so overlapping ones stay visible. */
  transparentNodes?: boolean;
  /** Embedded: where the legend starts (under the card's title, when there is one). */
  legendTop?: number;
}) {
  const size: Size = canvasSize;
  const containerRef = useRef<HTMLDivElement>(null);
  // The shared legend (collapsed at first, as before) and where the movable pill sits.
  // Collapsed at first, unless the page's setting says otherwise (a dashboard's, see legendStart).
  const [legendCollapsed, setLegendCollapsed] = useLegendCollapsed(true);
  const [pillRegion, setPillRegion] = useState<PillRegion | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const rbRef = useRef<SVGRectElement>(null);
  const [zoomed, setZoomed] = useState<ZoomedView | null>(null);
  const [showClusterOverlay, setShowClusterOverlay] = useState(true);
  // null = off; "cooccurrence" | "collaboration" = edge overlay mode
  const [edgeMode, setEdgeMode] = useState<null | "cooccurrence" | "collaboration">(null);
  const [tooltip, setTooltip] = useState<{
    x: number; y: number;
    resources: string[];
    profile: number[];
    clusterLabel: number;
    isCluster: boolean;   // true = cluster hull tooltip, false = individual node tooltip
    pinned: boolean;
    cw: number; ch: number;
  } | null>(null);
  const [highlightedActivity, setHighlightedActivity] = useState<string | null>(null);
  const [edgeTooltip, setEdgeTooltip] = useState<{
    x: number; y: number;
    nearby: { ai: number; bi: number; wij: number; wji: number; weight: number }[];
    cw: number; ch: number;
  } | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activityColorMap = useMemo(() =>
    Object.fromEntries(data.activities.map((act, i) => [act, ACTIVITY_COLORS[i % ACTIVITY_COLORS.length]])),
  [data.activities]);

  const resourceColorMap = useMemo(() =>
    Object.fromEntries(
      Object.entries(data.resource_object_types).map(([rid, typ]) => [rid, typeColorMap[typ] ?? "#94a3b8"])
    ),
  [data.resource_object_types, typeColorMap]);

  // Individual profile vector per resource — needed by the cluster tooltip
  // to compute avg-n (average count of collaborators per type across cluster members).
  const allProfiles = useMemo(() =>
    Object.fromEntries(data.resources.map((r, i) => [r, data.values[i]])),
  [data.resources, data.values]);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  // Screen position where the press started; the press becomes a zoom drag
  // (and takes pointer capture) once it moves more than DRAG_THRESHOLD_PX.
  const dragStartClient = useRef<{ x: number; y: number } | null>(null);
  const dragMoved = useRef(false);
  // Swallow the click the browser fires after a zoom drag, so it does not
  // pin a node, open a cluster tooltip or close a pinned one.
  const suppressClick = useRef(false);

  const scheduleHide = () => {
    hideTimerRef.current = setTimeout(
      () => setTooltip(t => (t?.pinned ? t : null)),
      150,
    );
  };
  const cancelHide = () => {
    if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
  };

  // Escape to close tooltip / clear highlight
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setTooltip(null); setHighlightedActivity(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); cancelHide(); };
  }, []);

  // Current viewBox — always normalized to the container aspect ratio so
  // preserveAspectRatio="meet" never letterboxes and toUser stays a simple linear map.
  const BADGE_R = 5;
  // The MDS positions live in the fixed MDS_CANVAS space, which has nothing to
  // do with the size this graph is rendered at. The base view is the point
  // cloud's own bounds grown to the rendered aspect ratio, so the plot fills
  // whatever shape the tile has without ever scaling the axes differently.
  const baseView = useMemo<ViewBox>(() => {
    const bounds = pointsBounds(data.mds_positions) ?? {
      minX: 0, minY: 0, maxX: MDS_CANVAS.width, maxY: MDS_CANVAS.height,
    };
    return fitBoxToAspect(bounds, size.width / (size.height || 1), MDS_VIEW_PAD, NODE_R * 10);
  }, [data.mds_positions, size.width, size.height]);
  // A stored zoom region is re-fitted to the current aspect ratio too, so
  // resizing the tile while zoomed in never letterboxes the view.
  const vb = useMemo<ViewBox>(() => {
    if (!zoomed) return baseView;
    return fitBoxToAspect(
      { minX: zoomed.x, minY: zoomed.y, maxX: zoomed.x + zoomed.w, maxY: zoomed.y + zoomed.h },
      size.width / (size.height || 1),
      0,
      0,
    );
  }, [zoomed, baseView, size.width, size.height]);
  // Because vb is always aspect-ratio-matched, both axes have the same scale factor.
  const effectiveScale = size.width / vb.w;
  // In a dashboard tile the resources follow the tile's size a little.
  const tileScale = embedded
    ? Math.min(NODE_R_SCALE_MAX, Math.max(NODE_R_SCALE_MIN, Math.min(size.width, size.height) / NODE_R_REFERENCE_SIDE))
    : 1;
  const nodeR  = ((nodeSize ? NODE_R_BY_SIZE[nodeSize] : NODE_R) * tileScale) / effectiveScale;
  const badgeR = BADGE_R / effectiveScale;

  // Convert screen coords → SVG user coords using the current viewBox.
  // Works at every zoom level because vb is always aspect-matched to the SVG element.
  const toUser = (clientX: number, clientY: number) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / rect.width  * vb.w + vb.x,
      y: (clientY - rect.top)  / rect.height * vb.h + vb.y,
    };
  };

  const cancelDrag = () => {
    dragStart.current = null;
    dragStartClient.current = null;
    rbRef.current?.setAttribute("display", "none");
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const { x, y } = toUser(e.clientX, e.clientY);
    dragStart.current = { x, y };
    dragStartClient.current = { x: e.clientX, y: e.clientY };
    dragMoved.current = false;
    suppressClick.current = false;
    // Dismiss any unpinned tooltip the moment a drag begins
    setTooltip(t => (t?.pinned ? t : null));
    const el = rbRef.current;
    if (el) { el.setAttribute("x", String(x)); el.setAttribute("y", String(y)); el.setAttribute("width", "0"); el.setAttribute("height", "0"); el.setAttribute("display", "block"); }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragStart.current) {
      // Once the press really moves it is a zoom drag: capture the pointer so
      // every further move and the release reach the SVG, even over a node,
      // a cluster hull, the pinned tooltip, the floating panels or outside
      // the canvas. Capturing only now keeps a plain click on its target.
      const start = dragStartClient.current;
      if (!dragMoved.current && start
          && Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_THRESHOLD_PX) {
        dragMoved.current = true;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      }
      const { x, y } = toUser(e.clientX, e.clientY);
      const rx = Math.min(dragStart.current.x, x), ry = Math.min(dragStart.current.y, y);
      const rw = Math.abs(x - dragStart.current.x), rh = Math.abs(y - dragStart.current.y);
      const el = rbRef.current;
      if (el) { el.setAttribute("x", String(rx)); el.setAttribute("y", String(ry)); el.setAttribute("width", String(rw)); el.setAttribute("height", String(rh)); }
      setEdgeTooltip(null);
      return;
    }
    // Edge proximity: collect all edges within 8 screen-px of the cursor.
    if (edgeMode && edges.length > 0) {
      const { x, y } = toUser(e.clientX, e.clientY);
      // Suppress edge tooltip while hovering any node — nodeR is already in user-space.
      const onNode = data.mds_positions.some(
        pos => Math.hypot(x - pos.x, y - pos.y) <= nodeR + 4 / effectiveScale,
      );
      if (onNode) { setEdgeTooltip(null); return; }
      const threshold = 8 / effectiveScale;
      const nearby = edges.filter(edge => {
        const pa = data.mds_positions[edge.ai];
        const pb = data.mds_positions[edge.bi];
        return pa && pb && distToSegment(x, y, pa.x, pa.y, pb.x, pb.y) <= threshold;
      });
      const el = containerRef.current;
      if (!el) { setEdgeTooltip(null); return; }
      const rect = el.getBoundingClientRect();
      setEdgeTooltip(nearby.length > 0 ? {
        x: e.clientX - rect.left, y: e.clientY - rect.top,
        nearby, cw: el.offsetWidth, ch: el.offsetHeight,
      } : null);
    } else {
      setEdgeTooltip(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragStart.current) return;
    const { x, y } = toUser(e.clientX, e.clientY);
    const x0 = dragStart.current.x, y0 = dragStart.current.y;
    suppressClick.current = dragMoved.current;
    cancelDrag();
    let rw = Math.abs(x - x0), rh = Math.abs(y - y0);
    // Minimum selection of 10 screen pixels in each direction
    if (rw * effectiveScale < 10 || rh * effectiveScale < 10) return;
    // Expand the shorter side to match the container aspect ratio so the next
    // viewBox is also aspect-matched → no letterboxing at any zoom depth.
    const aspect = size.width / size.height;
    const cx = Math.min(x0, x) + rw / 2;
    const cy = Math.min(y0, y) + rh / 2;
    if (rw / rh > aspect) { rh = rw / aspect; } else { rw = rh * aspect; }
    setZoomed({ x: cx - rw / 2, y: cy - rh / 2, w: rw, h: rh });
  };

  // Group resources with identical profiles into one node
  const groups = useMemo<NodeGroup[]>(() => {
    const map = new Map<string, NodeGroup>();
    data.resources.forEach((resource, i) => {
      const mask = data.mds_feature_mask;
      const key = mask
        ? JSON.stringify(data.values[i].filter((_, j) => mask[j]))
        : JSON.stringify(data.values[i]);
      const objType = data.resource_object_types[resource] ?? "";
      if (map.has(key)) {
        const group = map.get(key)!;
        group.resources.push(resource);
        const existing = group.typeCounts.find(t => t.objType === objType);
        if (existing) existing.count++;
        else group.typeCounts.push({ objType, count: 1 });
      } else {
        map.set(key, {
          key,
          resources: [resource],
          profile: data.values[i],
          typeCounts: [{ objType, count: 1 }],
        });
      }
    });
    return [...map.values()];
  }, [data]);

  // Map each group to its MDS position using the first resource in the group.
  // All resources in a group share an identical profile so their positions are identical.
  const positions = useMemo(() =>
    groups.map(g => {
      const idx = data.resources.indexOf(g.resources[0]);
      return idx >= 0 ? data.mds_positions[idx] : { x: MDS_CANVAS.width / 2, y: MDS_CANVAS.height / 2 };
    }),
  [groups, data.resources, data.mds_positions]);

  // Map each group key → cluster label (via first resource index)
  const groupClusterLabel = useMemo(() => {
    const map = new Map<string, number>();
    const labels = data.cluster_labels;
    if (!labels) return map;
    groups.forEach(g => {
      const idx = data.resources.indexOf(g.resources[0]);
      if (idx >= 0) map.set(g.key, labels[idx] ?? 0);
    });
    return map;
  }, [groups, data.resources, data.cluster_labels]);

  // Average profile + full resource list per cluster
  const clusterData = useMemo(() => {
    // Use the full profile length (activities + cooccurrence + collaboration columns).
    const nFeatures = data.values[0]?.length ?? data.activities.length;
    const acc = new Map<number, { sum: number[]; resources: string[] }>();
    groups.forEach(g => {
      const label = groupClusterLabel.get(g.key) ?? -1;
      if (label < 0) return;   // skip noise points
      if (!acc.has(label)) acc.set(label, { sum: new Array(nFeatures).fill(0), resources: [] });
      const c = acc.get(label)!;
      g.resources.forEach(() => g.profile.forEach((v, i) => { c.sum[i] += v; }));
      c.resources.push(...g.resources);
    });
    return new Map([...acc.entries()].map(([label, { sum, resources }]) => [
      label,
      { avgProfile: sum.map(v => v / resources.length), resources },
    ]));
  }, [groups, groupClusterLabel, data.values, data.activities.length]);

  // Compute an expanded convex hull (in SVG pixel space) for each cluster
  const clusterHulls = useMemo(() => {
    const k = data.n_clusters;
    if (!k) return [];
    const buckets: Pt[][] = Array.from({ length: k }, () => []);
    groups.forEach((g, i) => {
      const label = groupClusterLabel.get(g.key) ?? -1;
      const pos   = positions[i];
      if (label >= 0 && pos) buckets[label].push(pos);   // skip noise (label -1)
    });
    return buckets.map(pts => {
      if (pts.length === 0) return null;
      const pad = NODE_R + 16;
      if (pts.length === 1) return { type: "circle" as const, cx: pts[0].x, cy: pts[0].y, r: pad };
      if (pts.length === 2) {
        // Capsule: return expanded hull of the two points
        const hull = expandHull(convexHull([
          { x: pts[0].x - 1, y: pts[0].y },
          { x: pts[0].x + 1, y: pts[0].y },
          { x: pts[1].x - 1, y: pts[1].y },
          { x: pts[1].x + 1, y: pts[1].y },
        ]), pad);
        return { type: "polygon" as const, pts: hull };
      }
      return { type: "polygon" as const, pts: expandHull(convexHull(pts), pad) };
    });
  }, [groups, positions, groupClusterLabel, data.n_clusters]);

  // Whether co-occurrence / collaboration edge data is available
  const hasCoocEdges   = (data.cooccurring_resources?.length  ?? 0) > 0;
  const hasCollabEdges = (data.collaborating_resources?.length ?? 0) > 0;

  // Pairwise edges: average(fraction A→B, fraction B→A) for the active overlay mode.
  // Self-pairs are skipped. Only pairs whose average fraction ≥ MIN_WEIGHT are kept,
  // and results are capped at 300 to avoid rendering thousands of lines.
  const edges = useMemo(() => {
    if (!edgeMode) return [];
    const nAct  = data.activities.length;
    const nCooc = (data.cooccurring_resources ?? []).length;

    const isCooc      = edgeMode === "cooccurrence";
    const resourceList = isCooc
      ? (data.cooccurring_resources ?? [])
      : (data.collaborating_resources ?? []);
    const offset = isCooc ? nAct : nAct + nCooc;

    if (resourceList.length === 0) return [];

    // Column index within this feature block for each resource name
    const listIdx = new Map(resourceList.map((r, i) => [r, i]));
    const result: { ai: number; bi: number; weight: number; wij: number; wji: number }[] = [];
    const n = data.resources.length;
    for (let i = 0; i < n; i++) {
      const ci = listIdx.get(data.resources[i]);
      if (ci === undefined) continue;
      for (let j = i + 1; j < n; j++) {
        const cj = listIdx.get(data.resources[j]);
        if (cj === undefined) continue;
        const wij = (data.values[i]?.[offset + cj]) ?? 0; // fraction i→j
        const wji = (data.values[j]?.[offset + ci]) ?? 0; // fraction j→i
        const avg = (wij + wji) / 2;
        if (avg > 0) result.push({ ai: i, bi: j, weight: avg, wij, wji });
      }
    }

    result.sort((a, b) => b.weight - a.weight);
    return result.slice(0, 300);
  }, [edgeMode, data]);

  // Scale bar: the nicest round distance that renders closest to 80 screen px.
  // `mds_scale` is user units per distance unit, so a distance d covers
  // d * mds_scale * effectiveScale screen px — the step has to be re-picked
  // per zoom level, otherwise the bar keeps its length and starts lying about
  // the distance it represents.
  const scaleBar = useMemo(() => {
    const s = data.mds_scale;
    if (!s || s <= 0 || !Number.isFinite(effectiveScale) || effectiveScale <= 0) return null;
    const niceSteps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0, 2.0, 5.0];
    const target = 80; // desired rendered length in screen px
    const screenPx = (step: number) => step * s * effectiveScale;
    const best = niceSteps.reduce((b, v) =>
      Math.abs(screenPx(v) - target) < Math.abs(screenPx(b) - target) ? v : b, niceSteps[0]);
    const label = best < 0.01 ? best.toFixed(3) : best < 0.1 ? best.toFixed(2) : best < 1 ? best.toFixed(1) : best.toFixed(0);
    // Length in SVG user units: constant per zoom level, so the bar is drawn
    // in the same space as the points it measures.
    return { userLength: best * s, label };
  }, [data.mds_scale, effectiveScale]);

  // Whether the current data contains any HDBSCAN noise points
  const hasOutliers = useMemo(
    () => data.cluster_labels?.includes(-1) ?? false,
    [data.cluster_labels],
  );

  // Legend: unique resource object types present in this data
  const legendTypes = useMemo(() => {
    const types = new Set(Object.values(data.resource_object_types));
    return [...types].sort();
  }, [data.resource_object_types]);

  return (
    <div className={embedded ? "absolute inset-0" : "space-y-3"}>
      <div
        ref={containerRef}
        className={
          embedded
            ? "w-full h-full relative bg-background overflow-hidden"
            : "w-full border rounded-md bg-background relative flex justify-center"
        }
      >
        <svg
          ref={svgRef}
          width={size.width}
          height={size.height}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          style={{ cursor: "crosshair", userSelect: "none", display: "block" }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          // A drag that is cancelled by the browser or loses its capture
          // never zooms. After a normal release dragStart is already null.
          onPointerCancel={cancelDrag}
          onLostPointerCapture={() => { if (dragStart.current) cancelDrag(); }}
          onPointerLeave={() => {
            // A captured drag keeps running outside the canvas; a press that
            // leaves before it became a drag is dropped.
            if (dragStart.current && !dragMoved.current) cancelDrag();
            setEdgeTooltip(null);
          }}
          onClickCapture={e => {
            if (suppressClick.current) {
              suppressClick.current = false;
              e.stopPropagation();
            }
          }}
          onClick={() => { setTooltip(t => t?.pinned ? null : t); setHighlightedActivity(null); }}
        >
          {/* Cluster hulls — rendered behind all nodes; hovering/clicking shows cluster tooltip.
              Sorted largest-first so smaller (inner) hulls paint on top and receive clicks first. */}
          {showClusters && showClusterOverlay && clusterHulls
            .map((hull, ci) => ({ hull, ci }))
            .filter(({ hull }) => hull !== null)
            .sort((a, b) => {
              const area = (h: NonNullable<typeof a.hull>) =>
                h.type === "circle"
                  ? Math.PI * h.r * h.r
                  : Math.abs(h.pts.reduce((s, p, i, arr) => {
                      const q = arr[(i + 1) % arr.length];
                      return s + (p.x * q.y - q.x * p.y);
                    }, 0)) / 2;
              return area(b.hull!) - area(a.hull!);
            })
            .map(({ hull, ci }) => {
            const color = clusterColors[ci % clusterColors.length];

            const onHullClick = (e: React.MouseEvent) => {
              e.stopPropagation();
              const el = containerRef.current;
              if (!el) return;
              const rect = el.getBoundingClientRect();
              setTooltip(prev => {
                // Second click on same cluster → dismiss
                if (prev?.pinned && prev.isCluster && prev.clusterLabel === ci) return null;
                const cluster = clusterData.get(ci);
                return {
                  x: e.clientX - rect.left, y: e.clientY - rect.top,
                  resources: cluster?.resources ?? [],
                  profile: cluster?.avgProfile ?? [],
                  clusterLabel: ci,
                  isCluster: true,
                  pinned: true,
                  cw: el.offsetWidth, ch: el.offsetHeight,
                };
              });
            };

            const sharedProps = {
              fill: `${color}18`, stroke: color,
              strokeWidth: 1 / effectiveScale,
              strokeDasharray: `${6 / effectiveScale} ${3 / effectiveScale}`,
              style: { cursor: "pointer" } as React.CSSProperties,
              onClick: onHullClick,
            };

            if (hull.type === "circle") {
              return <circle key={ci} cx={hull.cx} cy={hull.cy} r={hull.r} {...sharedProps} />;
            }
            return (
              <polygon key={ci} points={hull.pts.map(p => `${p.x},${p.y}`).join(" ")} {...sharedProps} />
            );
          })}

          {/* Edge overlay — drawn behind nodes, above cluster hulls.
              Hover detection is handled by the SVG's onMouseMove (distToSegment),
              so these lines are purely visual (pointerEvents: none). */}
          {edgeMode && edges.map((edge, ei) => {
            const pa = data.mds_positions[edge.ai];
            const pb = data.mds_positions[edge.bi];
            if (!pa || !pb) return null;
            const maxSW = 7 / effectiveScale;
            const minSW = 0.5 / effectiveScale;
            const sw    = minSW + Math.sqrt(edge.weight) * (maxSW - minSW);
            const opacity = 0.5;
            return (
              <line
                key={ei}
                x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y}
                stroke="#94a3b8" strokeWidth={sw} strokeOpacity={opacity}
                style={{ pointerEvents: "none" }}
              />
            );
          })}

          {groups.map((group, i) => {
            const pos = positions[i];
            if (!pos) return null;
            const count = group.resources.length;
            const actIdx = highlightedActivity ? data.activities.indexOf(highlightedActivity) : -1;
            const dimmed = actIdx >= 0 && (group.profile[actIdx] ?? 0) === 0;
            return (
              <g
                key={group.key}
                transform={`translate(${pos.x},${pos.y})`}
                opacity={dimmed ? 0.15 : 1}
                style={{ cursor: "pointer" }}
                onMouseEnter={e => {
                  if (dragStart.current) return;   // suppress during rubber-band drag
                  setEdgeTooltip(null);
                  cancelHide();
                  const el = containerRef.current;
                  if (!el) return;
                  const rect = el.getBoundingClientRect();
                  setTooltip(prev => {
                    if (prev?.pinned) return prev;
                    const label = groupClusterLabel.get(group.key) ?? 0;
                    return {
                      x: e.clientX - rect.left, y: e.clientY - rect.top,
                      resources: group.resources,
                      profile: group.profile,
                      clusterLabel: label,
                      isCluster: false,
                      pinned: false,
                      cw: el.offsetWidth, ch: el.offsetHeight,
                    };
                  });
                }}
                onMouseMove={e => {
                  const rect = containerRef.current?.getBoundingClientRect();
                  if (!rect) return;
                  setTooltip(t => t && !t.pinned ? { ...t, x: e.clientX - rect.left, y: e.clientY - rect.top } : t);
                }}
                onMouseLeave={() => scheduleHide()}
                onClick={e => {
                  e.stopPropagation();
                  setTooltip(t => t ? { ...t, pinned: !t.pinned } : null);
                }}
              >
                {/* Cluster ring — solid+coloured for cluster members, dashed+grey for outliers */}
                {showClusters && showClusterOverlay && (() => {
                  const label = groupClusterLabel.get(group.key) ?? -1;
                  const r = nodeR + 2.5 / effectiveScale;
                  const sw = 2 / effectiveScale;
                  if (label < 0) {
                    return (
                      <circle r={r} fill="none" stroke="#94a3b8" strokeWidth={sw}
                        strokeDasharray={`${4 / effectiveScale} ${3 / effectiveScale}`}
                        style={{ pointerEvents: "none" }} />
                    );
                  }
                  const color = clusterColors[label % clusterColors.length];
                  return <circle r={r} fill="none" stroke={color} strokeWidth={sw} style={{ pointerEvents: "none" }} />;
                })()}
                <PieNode
                  r={nodeR}
                  strokeWidth={0.5 / effectiveScale}
                  typeCounts={group.typeCounts}
                  colorMap={typeColorMap}
                  opacity={transparentNodes ? TRANSPARENT_NODE_OPACITY : 1}
                />
                {count > 1 && (
                  <>
                    <circle r={badgeR} cx={nodeR} cy={-nodeR} fill="#1e293b" stroke="white" strokeWidth={0.5 / effectiveScale} />
                    <text x={nodeR} y={-nodeR} textAnchor="middle" dominantBaseline="central"
                      fontSize={5 / effectiveScale} fill="white" fontWeight="700"
                      style={{ pointerEvents: "none", userSelect: "none" }}>
                      {count}
                    </text>
                  </>
                )}
              </g>
            );
          })}

          {/* Scale bar — anchored to bottom-left of the visible viewBox */}
          {scaleBar && (() => {
            const margin = 20 / effectiveScale;
            const bx = vb.x + margin;
            const by = vb.y + vb.h - margin;
            const len = scaleBar.userLength;
            const tick = 5 / effectiveScale;
            const sw = 1 / effectiveScale;
            const fs = 9 / effectiveScale;
            return (
              <g style={{ pointerEvents: "none" }}>
                <line x1={bx} y1={by} x2={bx + len} y2={by} stroke="#94a3b8" strokeWidth={sw} />
                <line x1={bx} y1={by - tick} x2={bx} y2={by + tick} stroke="#94a3b8" strokeWidth={sw} />
                <line x1={bx + len} y1={by - tick} x2={bx + len} y2={by + tick} stroke="#94a3b8" strokeWidth={sw} />
                <text x={bx + len / 2} y={by - tick - 3 / effectiveScale}
                  textAnchor="middle" fontSize={fs} fill="#94a3b8"
                  style={{ fontFamily: "sans-serif", userSelect: "none" }}>
                  {scaleBar.label}
                </text>
              </g>
            );
          })()}

          {/* Rubber band — DOM-mutated directly, no React state */}
          <rect ref={rbRef} display="none" fill="rgba(99,102,241,0.08)"
            stroke="#6366f1" strokeWidth={1 / effectiveScale} strokeDasharray={`${4 / effectiveScale} ${2 / effectiveScale}`}
            style={{ pointerEvents: "none" }} />
        </svg>

        {/* Control pill: movable like the handover's and the DFG's. Only the
            pill moves; the graph's view stays as it is (no re-fit). */}
        <ControlPill
          spots={PROFILING_PILL_SPOTS}
          storageKey={embedded ? "resourceprofiling:dashboard" : "resourceprofiling"}
          onRegionChange={setPillRegion}
        >
          {zoomed && (
            <Button type="button" variant="outline" size="icon" onClick={() => setZoomed(null)}
              className="rounded-full h-9 w-9" title="Reset zoom">
              <ScanIcon className="h-4 w-4" />
            </Button>
          )}
          {showClusters && (
            <Button
              type="button"
              variant={showClusterOverlay ? "secondary" : "outline"}
              size="icon"
              onClick={() => setShowClusterOverlay(v => !v)}
              className="rounded-full h-9 w-9"
              title={showClusterOverlay ? "Hide cluster overlay" : "Show cluster overlay"}
            >
              <CircleDashed className="h-4 w-4" />
            </Button>
          )}
          {/* Edge overlay toggle — only shown when co-occurrence or collaboration data is present */}
          {(hasCoocEdges || hasCollabEdges) && (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <Button
                type="button"
                variant={edgeMode !== null ? "secondary" : "outline"}
                size="icon"
                onClick={() => {
                  if (edgeMode !== null) {
                    setEdgeMode(null);
                  } else {
                    setEdgeMode(hasCoocEdges ? "cooccurrence" : "collaboration");
                  }
                }}
                className="rounded-full h-9 w-9"
                title={edgeMode !== null ? "Hide relationship edges" : "Show relationship edges"}
              >
                <Share2 className="h-4 w-4" />
              </Button>
              {edgeMode !== null && (
                <div style={{ display: "flex", gap: 3 }}>
                  {hasCoocEdges && (
                    <button
                      onClick={() => setEdgeMode("cooccurrence")}
                      style={{
                        padding: "2px 8px", fontSize: 10, borderRadius: 9999,
                        border: "1px solid #6366f1", cursor: "pointer", lineHeight: "16px",
                        background: edgeMode === "cooccurrence" ? "#6366f1" : "transparent",
                        color:      edgeMode === "cooccurrence" ? "white"   : "#6366f1",
                      }}
                    >
                      Co-occ
                    </button>
                  )}
                  {hasCollabEdges && (
                    <button
                      onClick={() => setEdgeMode("collaboration")}
                      style={{
                        padding: "2px 8px", fontSize: 10, borderRadius: 9999,
                        border: "1px solid #6366f1", cursor: "pointer", lineHeight: "16px",
                        background: edgeMode === "collaboration" ? "#6366f1" : "transparent",
                        color:      edgeMode === "collaboration" ? "white"   : "#6366f1",
                      }}
                    >
                      Collab
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </ControlPill>

        {embedded && (
          <>
            {/* The shared legend of the graph canvases, as on the handover: under
                the title, down to just above the pill when the pill is on this side. */}
            <div
              style={{
                position: "absolute", top: legendTop, left: CHROME_INSET, zIndex: 12,
                display: "flex", flexDirection: "column",
                maxHeight: `calc(100% - ${legendTop + roomBelowForPill(pillRegion, true, { reach: 280 })}px)`,
              }}
            >
              <ObjectTypePanel
                testId="profiling-legend"
                types={legendTypes.map(t => ({ type: t, color: typeColorMap[t] ?? "#94a3b8" }))}
                sections={
                  showClusters && (data.n_clusters || hasOutliers)
                    ? [{
                        title: "Clusters",
                        entries: [
                          ...Array.from({ length: data.n_clusters ?? 0 }, (_, ci) => ({
                            key: `c-${ci}`, label: `Cluster ${ci + 1}`, color: clusterColors[ci % clusterColors.length],
                          })),
                          ...(hasOutliers ? [{ key: "outlier", label: "Outlier", color: "#94a3b8", dashed: true }] : []),
                        ],
                      }]
                    : []
                }
                collapsed={legendCollapsed}
                onCollapsedChange={setLegendCollapsed}
              />
            </div>
            {/* Top-right cluster: the metrics sit beside the view select, the
                same arrangement the handover canvas uses. Right anchored, so
                expanding the metrics grows the row leftwards. */}
            <div style={{
              position: "absolute", top: CHROME_INSET, right: CHROME_INSET, zIndex: 14,
              display: "flex", alignItems: "flex-start", gap: 8,
            }}>
            <MetricChips
              // Always starts collapsed: the readouts are a detail to check,
              // not something to keep on screen beside the view select.
              narrow
              metrics={[
                {
                  label: "stress",
                  value: data.mds_stress.toFixed(3),
                  title:
                    "Normalised stress-1 — how much the 2D embedding distorts the original distances. " +
                    "0 = perfect, 1 = complete distortion; below 0.1 is good, above 0.2 is poor. " +
                    "Computed on unique profiles only.",
                },
                {
                  label: "explained var.",
                  value: `${(data.mds_explained_variance * 100).toFixed(1)}%`,
                  title:
                    "Fraction of total variance captured by the 2D projection, from the eigenvalue spectrum " +
                    "of the distance matrix. Low values mean the data has more intrinsic dimensions than 2 can show.",
                },
              ]}
            />
            {topRight}
            </div>
          </>
        )}

        {edgeTooltip && (() => {
          const isCooc = edgeMode === "cooccurrence";
          const label  = isCooc ? "Co-occurrence" : "Object collaboration";
          const n      = edgeTooltip.nearby.length;
          // Each edge: ~52px (2 resource rows + avg row); header: 26px
          const estW = 230, estH = 26 + n * 58;
          const left = Math.min(edgeTooltip.x + 14, edgeTooltip.cw - estW - 4);
          const top  = Math.max(4, Math.min(edgeTooltip.y - estH / 2, edgeTooltip.ch - estH - 4));
          return (
            <div style={{
              position: "absolute", left, top, pointerEvents: "none",
              // Above the canvas's floating chrome, like the profile tooltip.
              background: "white", borderRadius: 8, zIndex: 40,
              border: "1px solid #e2e8f0",
              boxShadow: "0 4px 12px rgba(0,0,0,0.12)",
              padding: "8px 10px", minWidth: estW, maxWidth: estW,
            }}>
              <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "#94a3b8", marginBottom: 6 }}>
                {label}{n > 1 ? ` — ${n} pairs` : ""}
              </div>
              {edgeTooltip.nearby.map((edge, idx) => {
                const rA = data.resources[edge.ai];
                const rB = data.resources[edge.bi];
                const colorA = resourceColorMap[rA] ?? "#94a3b8";
                const colorB = resourceColorMap[rB] ?? "#94a3b8";
                return (
                  <div key={idx} style={{
                    borderTop: idx > 0 ? "1px solid #f1f5f9" : "none",
                    paddingTop: idx > 0 ? 6 : 0,
                    marginTop: idx > 0 ? 4 : 0,
                  }}>
                    {([
                      { color: colorA, from: rA, to: rB, val: edge.wij },
                      { color: colorB, from: rB, to: rA, val: edge.wji },
                    ] as const).map(({ color, from, to, val }) => (
                      <div key={from} style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 3, fontSize: 11 }}>
                        <div style={{ width: 6, height: 6, borderRadius: "50%", background: color, flexShrink: 0 }} />
                        <span style={{ fontFamily: "monospace", fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }} title={from}>
                          {from}
                        </span>
                        <span style={{ color: "#cbd5e1", fontSize: 11, flexShrink: 0, lineHeight: 1 }}>│</span>
                        <span style={{ fontFamily: "monospace", fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: 55 }} title={to}>
                          {to}
                        </span>
                        <span style={{ marginLeft: 4, fontVariantNumeric: "tabular-nums", color: "#334155", flexShrink: 0, fontSize: 11 }}>
                          {(val * 100).toFixed(1)}%
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          );
        })()}

        {tooltip && (
          <TooltipBox
            tooltip={tooltip}
            activities={data.activities}
            cooccurringResources={data.cooccurring_resources ?? []}
            collaboratingResources={data.collaborating_resources ?? []}
            timeBins={data.time_bins ?? []}
            weekdayBins={data.weekday_bins ?? []}
            portfolioObjectTypes={data.portfolio_object_types ?? []}
            resourceObjectTypes={data.resource_object_types}
            typeTotals={data.type_totals ?? {}}
            coocTypeN={data.cooc_type_n ?? {}}
            collabTypeN={data.collab_type_n ?? {}}
            activityColorMap={activityColorMap}
            resourceColorMap={resourceColorMap}
            typeColorMap={typeColorMap}
            clusterColors={clusterColors}
            allProfiles={allProfiles}
            highlightedActivity={highlightedActivity}
            onActivityClick={act => setHighlightedActivity(prev => prev === act ? null : act)}
            onPin={() => setTooltip(t => t ? { ...t, pinned: true } : null)}
            onTooltipMouseEnter={cancelHide}
            onTooltipMouseLeave={scheduleHide}
            onClose={() => { setTooltip(null); setHighlightedActivity(null); }}
          />
        )}
      </div>

      {/* Legend */}
      <div className="flex gap-8 text-xs flex-wrap">
        <div>
          <p className="font-semibold mb-1.5 text-muted-foreground uppercase tracking-wide" style={{ fontSize: 10 }}>
            Resources
          </p>
          <div className="space-y-1">
            {legendTypes.map(t => (
              <div key={t} className="flex items-center gap-2">
                <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: typeColorMap[t] ?? "#94a3b8" }} />
                <span>{t}</span>
              </div>
            ))}
          </div>
        </div>
        {showClusters && (data.n_clusters || hasOutliers) && (
          <div>
            <p className="font-semibold mb-1.5 text-muted-foreground uppercase tracking-wide" style={{ fontSize: 10 }}>
              Clusters
            </p>
            <div className="space-y-1">
              {Array.from({ length: data.n_clusters ?? 0 }, (_, ci) => (
                <div key={ci} className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: clusterColors[ci % clusterColors.length] }} />
                  <span>Cluster {ci + 1}</span>
                </div>
              ))}
              {hasOutliers && (
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full flex-shrink-0 border-2 border-dashed" style={{ borderColor: "#94a3b8" }} />
                  <span>Outlier</span>
                </div>
              )}
            </div>
          </div>
        )}
        <div>
          <p className="font-semibold mb-1.5 text-muted-foreground uppercase tracking-wide" style={{ fontSize: 10 }}>
            MDS Stress
          </p>
          <Tooltip delayDuration={600}>
            <TooltipTrigger asChild>
              <span className="tabular-nums cursor-default">{data.mds_stress.toFixed(3)}</span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-[260px] text-xs">
              Normalised stress-1 — measures how much the 2D embedding distorts the original distances.
              0 = perfect preservation, 1 = complete distortion. Values below 0.1 are good, above 0.2 are poor.
              Computed on unique profiles only; resources sharing an identical profile are deduplicated before
              MDS so their trivial zero distance does not artificially lower the stress.
            </TooltipContent>
          </Tooltip>
        </div>
        <div>
          <p className="font-semibold mb-1.5 text-muted-foreground uppercase tracking-wide" style={{ fontSize: 10 }}>
            Explained Variance
          </p>
          <Tooltip delayDuration={600}>
            <TooltipTrigger asChild>
              <span className="tabular-nums cursor-default">{(data.mds_explained_variance * 100).toFixed(1)}%</span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-[260px] text-xs">
              Fraction of total variance captured by the 2D projection, computed from the eigenvalue spectrum
              of the distance matrix — independent of the MDS result. High values mean the 2D layout
              faithfully represents the data's structure; low values indicate the data has more intrinsic
              dimensions than 2 can show. Computed on unique profiles only; duplicate resources do not affect
              this value because identical profiles contribute zero eigenvalues.
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

/* ── SetupRow ───────────────────────────────────────────────── */
/** One setting of the setup panel: label left, control right, hint below. */
function SetupRow({ label, htmlFor, hint, children }: {
  label: string; htmlFor?: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={htmlFor}>{label}</Label>
        {children}
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
