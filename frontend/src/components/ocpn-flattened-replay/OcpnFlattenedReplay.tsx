/**
 * OCPN flattened replay — token-based replay of every object type of a stored
 * object-centric Petri net on its own projection of the net (each object is a
 * case), shown on the combined net.
 *
 * Places with missing or remaining tokens get a red halo whose strength
 * follows their deviation; hovering a place shows its produced / consumed /
 * missing / remaining token counts.
 *
 * The canvas is the OC Petri net's (OcpnNetCanvas): the control pill and the
 * fit, and in the top left the title with, under it, the results panel in
 * the legend's place (the fitness of each object type, their average and the
 * key to the marks; no separate legend, the panel lists the types). In the
 * top right: re-running and the stored net to replay on (chips).
 *
 * Used by the Conformance page and the dashboard widget.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { ReactFlowProvider, type Node } from "@xyflow/react";
import { Loader2, Play, RefreshCw } from "lucide-react";

import { listAssets, extractAssetApiError, type ProjectAsset } from "@/api/assetsApi";
import {
  extractReplayError,
  runOcpnFlattenedReplay,
  type OcpnFlattenedReplayResponse,
} from "@/api/ocpnFlattenedReplayApi";
import { Button } from "@/components/ui/button";
import { VisualizerEmptyState } from "@/components/ui/VisualizerEmptyState";
import { CANVAS_PANEL_SHELL, PANEL_CHIP_ICON_CLASS } from "@/components/canvas/panelHeader";
import { CanvasSelect } from "@/react_component/orgamining/canvas";
import { OcpnNetCanvas, type OcpnNet } from "@/react_component/OcpnNetCanvas";
import { parseOcpnModelFile } from "@/editors/shared/model-types";
import { modelToFlow } from "@/editors/ocpn/model";
import { layoutOcpn } from "@/editors/ocpn/layout";
import { toDisplay } from "@/editors/ocpn/display";
import { TransitionNode } from "@/editors/ocpn/nodes";
import { isPlaceNode, type OcpnFlowNode } from "@/editors/ocpn/types";
import { getEffectiveFilterConfig, useFilterVersion } from "@/store/filterStore";
import { HoverTooltip } from "@/react_component/MetricTooltip";

import { ReplayPlaceNode, type ReplayPlaceFlowNode } from "./ReplayPlaceNode";
import { ReplayResultsPanel, type ReplayHover } from "./ReplayResultsPanel";
import { placeStatsById, placeTooltip } from "./replayPresentation";

type HoverState = ReplayHover;

const nodeTypes = {
  place: ReplayPlaceNode,
  transition: TransitionNode,
};

export interface OcpnFlattenedReplayProps {
  fileId?: number | null;
  projectId?: number | null;
  /** Preselected OCPN asset (e.g. persisted by a dashboard widget). */
  initialAssetId?: number | null;
  /** Called when the user picks another OCPN asset. */
  onAssetChange?: (assetId: number | null) => void;
  /** Run the replay as soon as log and model are available. */
  autoStart?: boolean;
  filterEnabled?: boolean;
  localFilterParams?: Record<string, string>;
  height?: number | string;
  /** Opens the Model Assets view (shown when the project has no OCPN). */
  onOpenModelAssets?: () => void;
  /** The in-canvas title (dashboard); off where the page around shows one. */
  showTitle?: boolean;
  onToggleFilter?: () => void;
  /** Given: the title shows the local filter. */
  onLocalFilterChange?: (params: Record<string, string>) => void;
}

type ReplayState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "error"; message: string }
  | { status: "done"; result: OcpnFlattenedReplayResponse };

async function buildFlow(result: OcpnFlattenedReplayResponse): Promise<OcpnNet> {
  const parsed = parseOcpnModelFile(result.model);
  if (parsed.ok === false) throw new Error(parsed.error);
  const flow = modelToFlow(parsed.model);
  // Keep a hand-made layout (every node positioned); otherwise lay out.
  const positioned =
    parsed.model.places.every((p) => p.position) &&
    parsed.model.transitions.every((t) => t.position);
  const nodes = positioned ? flow.nodes : await layoutOcpn(flow.nodes, flow.edges);
  const display = toDisplay({ ...flow, nodes });
  const stats = placeStatsById(result.places);
  const withStats = display.nodes.map((node) =>
    isPlaceNode(node)
      ? { ...node, data: { ...node.data, stats: stats.get(node.id) } }
      : node
  ) as OcpnFlowNode[];
  return { nodes: withStats, edges: display.edges, objectTypes: flow.objectTypes };
}

const OcpnFlattenedReplayInner: React.FC<OcpnFlattenedReplayProps> = ({
  fileId,
  projectId,
  initialAssetId = null,
  onAssetChange,
  autoStart = false,
  filterEnabled = true,
  localFilterParams,
  height = "100%",
  onOpenModelAssets,
  showTitle = false,
  onToggleFilter,
  onLocalFilterChange,
}) => {
  const filterVersion = useFilterVersion();
  const effectiveFilterVersion = filterEnabled ? filterVersion : 0;

  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<number | null>(initialAssetId);
  const [state, setState] = useState<ReplayState>({ status: "idle" });
  // The replayed net with its place statistics; the canvas (OcpnNetCanvas) draws it.
  const [net, setNet] = useState<OcpnNet | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [resultsCollapsed, setResultsCollapsed] = useState(false);
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const filterEnabledRef = useRef(filterEnabled);
  filterEnabledRef.current = filterEnabled;
  const localFilterParamsRef = useRef(localFilterParams);
  localFilterParamsRef.current = localFilterParams;

  // Load the project's OCPN assets.
  useEffect(() => {
    setAssets([]);
    setAssetsError(null);
    if (!projectId) return;
    let cancelled = false;
    setAssetsLoading(true);
    listAssets({ projectId, assetType: "OCPN" })
      .then((response) => {
        if (cancelled) return;
        const list = (Array.isArray(response) ? response : [])
          .filter((asset) => asset.asset_type === "OCPN" && asset.project === projectId)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.name.localeCompare(b.name));
        setAssets(list);
      })
      .catch((error: unknown) => {
        if (!cancelled) setAssetsError(extractAssetApiError(error).message);
      })
      .finally(() => {
        if (!cancelled) setAssetsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // Follow a changed preselection (e.g. dashboard reload).
  useEffect(() => {
    setSelectedAssetId(initialAssetId ?? null);
  }, [initialAssetId]);

  const assetAvailable =
    selectedAssetId !== null && assets.some((asset) => asset.id === selectedAssetId);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    requestSeq.current += 1;
    setState({ status: "idle" });
    setNet(null);
    setHover(null);
  }, []);

  // A new log or model invalidates the result.
  useEffect(() => {
    reset();
  }, [fileId, selectedAssetId, reset]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(async () => {
    if (!fileId || selectedAssetId === null) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeq.current;
    setState({ status: "running" });
    try {
      const filterConfig = getEffectiveFilterConfig(
        localFilterParamsRef.current,
        filterEnabledRef.current
      );
      if (filterConfig._noResults) {
        setState({ status: "error", message: "The active filters leave no events to replay." });
        return;
      }
      const result = await runOcpnFlattenedReplay(fileId, selectedAssetId, {
        params: filterConfig.params,
        skipGlobalFilter: filterConfig._skipGlobalFilter,
        signal: controller.signal,
      });
      const flow = await buildFlow(result);
      if (seq !== requestSeq.current) return;
      // A new net (it opens fitted).
      setNet(flow);
      setState({ status: "done", result });
    } catch (error) {
      if (seq !== requestSeq.current) return;
      if (axios.isCancel(error) || (error instanceof Error && error.name === "CanceledError")) {
        setState({ status: "idle" });
        return;
      }
      setState({ status: "error", message: extractReplayError(error) });
    }
  }, [fileId, selectedAssetId]);

  const cancel = useCallback(() => {
    reset();
  }, [reset]);

  // Auto start once log and model are known.
  const autoStartedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!autoStart || !fileId || !assetAvailable) return;
    const key = `${fileId}:${selectedAssetId}`;
    if (autoStartedFor.current === key) return;
    autoStartedFor.current = key;
    void run();
  }, [autoStart, fileId, assetAvailable, selectedAssetId, run]);

  // Re-run on filter changes when a result is shown (or auto start is on).
  const hasResult = state.status === "done";
  const hasResultRef = useRef(hasResult);
  hasResultRef.current = hasResult;
  const firstFilterRun = useRef(true);
  useEffect(() => {
    if (firstFilterRun.current) {
      firstFilterRun.current = false;
      return;
    }
    if (!fileId || !assetAvailable) return;
    if (hasResultRef.current || autoStart) void run();
  }, [filterEnabled, effectiveFilterVersion, localFilterParams]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelect = (value: string) => {
    const id = Number(value);
    setSelectedAssetId(id);
    onAssetChange?.(id);
  };

  /**
   * Place hover card, drawn with the tool's shared HoverTooltip (the white
   * card the other visualizers use). The handlers sit on the ReactFlow, like
   * the OCCN arc hover, and the card follows the pointer.
   */
  const showPlaceHover = useCallback(
    (event: React.MouseEvent, node: Node) => {
      if (!isPlaceNode(node as OcpnFlowNode)) {
        setHover(null);
        return;
      }
      const data = (node as ReplayPlaceFlowNode).data;
      setHover({
        x: event.clientX,
        y: event.clientY,
        ...placeTooltip(node.id, data.objectType, data.stats),
      });
    },
    []
  );
  const hidePlaceHover = useCallback(() => setHover(null), []);

  const objectTypes = net?.objectTypes;
  const typeColors = useMemo(
    () => Object.fromEntries((objectTypes ?? []).map((t) => [t.name, t.color])),
    [objectTypes]
  );

  const result = state.status === "done" ? state.result : null;

  // Shown instead of the net: no log, running, an error, not started yet.
  const renderPlaceholder = () => {
    if (!fileId) {
      return (
        <VisualizerEmptyState
          label="OCPN Flattened Replay"
          message="Select an event log to replay it on an OC Petri net."
          overlay={false}
        />
      );
    }
    if (state.status === "running") {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" />
          <p>Replaying every object type…</p>
          <Button size="sm" variant="outline" onClick={cancel}>
            Cancel
          </Button>
        </div>
      );
    }
    if (state.status === "error") {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
          <p role="alert" className="max-w-xl text-sm text-destructive">
            {state.message}
          </p>
          <Button size="sm" variant="outline" onClick={run} disabled={!assetAvailable}>
            <RefreshCw className="mr-1 h-4 w-4" /> Try again
          </Button>
        </div>
      );
    }
    if (state.status === "idle") {
      // Without a model to choose, say why and where to get one.
      const noModels = Boolean(projectId) && !assetsLoading && !assetsError && assets.length === 0;
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted-foreground">
          <p className="max-w-md">
            Each object type of the selected OC Petri net is replayed separately
            (token-based replay, one case per object). Deviations are shown on the
            combined net.
          </p>
          {assetsError ? (
            <p className="text-xs text-destructive">{assetsError}</p>
          ) : noModels ? (
            <span className="flex items-center gap-2 text-xs">
              No OCPN models in this project.
              {onOpenModelAssets && (
                <Button size="sm" variant="outline" onClick={onOpenModelAssets}>
                  Model Assets
                </Button>
              )}
            </span>
          ) : !assetAvailable && !assetsLoading ? (
            <p className="text-xs">Choose the stored OC Petri net in the top right.</p>
          ) : null}
          <Button onClick={run} disabled={!assetAvailable}>
            <Play className="mr-1 h-4 w-4" /> Run replay
          </Button>
        </div>
      );
    }
    return null;
  };

  // Top right: re-running (once there is a result; before, the big button
  // starts it) and the stored net to replay on.
  const topRight = (
    <>
      {result && (
        <button
          type="button"
          onClick={run}
          disabled={!fileId || !assetAvailable}
          title="Re-run the replay"
          aria-label="Re-run replay"
          style={CANVAS_PANEL_SHELL}
          className={`${PANEL_CHIP_ICON_CLASS} disabled:opacity-40`}
        >
          <RefreshCw className="h-3.5 w-3.5 text-slate-500" />
        </button>
      )}
      {projectId ? (
        <CanvasSelect<string>
          label="OCPN model"
          value={assetAvailable ? String(selectedAssetId) : ""}
          options={assets.map((asset) => ({ value: String(asset.id), label: asset.name }))}
          onChange={handleSelect}
          placeholder={
            assetsLoading
              ? "Loading models…"
              : assets.length === 0
                ? "No OCPN models"
                : "Choose a model"
          }
          disabled={state.status === "running" || assetsLoading || assets.length === 0}
        />
      ) : null}
    </>
  );

  return (
    <>
      <OcpnNetCanvas
        height={height}
        net={net}
        placeholder={renderPlaceholder()}
        title={
          showTitle
            ? {
                label: "OCPN Flattened Replay",
                fileId: fileId ?? undefined,
                filterEnabled,
                onToggleFilter,
                localFilterParams,
                onLocalFilterChange,
              }
            : null
        }
        pillStorageKey="ocpnReplay"
        // The results panel lists the types with their colours: no legend besides it.
        showLegend={false}
        topRight={topRight}
        leftPanel={
          result ? (
            <ReplayResultsPanel
              result={result}
              typeColors={typeColors}
              collapsed={resultsCollapsed}
              onCollapsedChange={setResultsCollapsed}
              onHover={setHover}
            />
          ) : undefined
        }
        nodeTypes={nodeTypes}
        onNodeMouseEnter={showPlaceHover}
        onNodeMouseMove={showPlaceHover}
        onNodeMouseLeave={hidePlaceHover}
      />
      {/* Left-aligned: a dashboard tile centres its text, which the card would take over. */}
      {hover && (
        <div style={{ textAlign: "left" }}>
          <HoverTooltip {...hover} />
        </div>
      )}
    </>
  );
};

const OcpnFlattenedReplay: React.FC<OcpnFlattenedReplayProps> = (props) => (
  <ReactFlowProvider>
    <OcpnFlattenedReplayInner {...props} />
  </ReactFlowProvider>
);

export default OcpnFlattenedReplay;
