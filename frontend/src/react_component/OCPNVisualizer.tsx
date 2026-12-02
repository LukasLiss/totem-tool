/**
 * OCPNVisualizer — discovers an Object-Centric Petri Net for the selected
 * event log via the backend (`/api/files/<id>/discover_ocpn/`) and renders
 * it read-only with the same place/transition/arc components the OCPN
 * editor uses. Supports a configurable discovery timeout, re-runs, and
 * downloading the discovered net as a model JSON file.
 *
 * The canvas is laid out like the other graph canvases (the DFGs, the OCCN):
 * the title (with the filters) and the shared object type legend in the top
 * left, the movable control pill (zoom, fit, lock and this view's actions),
 * and the fit mode that keeps the net clear of them. The legend only changes
 * what is shown (hidden types, a highlighted type); the discovered net and
 * its layout stay as they are.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { useFilterVersion, getEffectiveFilterConfig } from '@/store/filterStore';
import {
  ConnectionMode,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Download,
  Loader2,
  LockIcon,
  MinusIcon,
  Play,
  PlusIcon,
  RefreshCw,
  ScanIcon,
  UnlockIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { VisualizerEmptyState } from '@/components/ui/VisualizerEmptyState';
import { WidgetTitle } from '@/components/ui/WidgetTitle';
import SaveModelAssetButton from '@/components/SaveModelAssetDialog';
import { ControlPill, type PillRegion, type PillSpot } from '@/components/canvas/ControlPill';
import { ObjectTypePanel } from '@/components/canvas/ObjectTypePanel';
import { roomBelowForPill } from '@/components/canvas/pillSpots';
import { FIT_GAP, bestFit, pillRect } from '@/components/canvas/canvasFit';
import { useCanvasGestures } from '@/components/canvas/useCanvasGestures';
import { useFitAvoidRects } from '@/components/canvas/useFitAvoidRects';
import {
  parseOcpnModelFile,
  type OcpnModelFile,
} from '@/editors/shared/model-types';
import { downloadJson, toFilename } from '@/editors/shared/io';
import { modelToFlow } from '@/editors/ocpn/model';
import { toDisplay } from '@/editors/ocpn/display';
import { toast } from 'sonner';
import { layoutOcpn } from '@/editors/ocpn/layout';
import { nodeTypes } from '@/editors/ocpn/nodes';
import { edgeTypes } from '@/editors/ocpn/ArcEdge';
import {
  type ArcFlowEdge,
  type OcpnFlowNode,
  type OcpnObjectType,
} from '@/editors/ocpn/types';

export const DEFAULT_OCPN_TIMEOUT_S = 30;

/** Free places for the control pill, as on the DFG: the legend holds the top left. */
const OCPN_PILL_SPOTS: readonly PillSpot[] = ['bottom-left', 'bottom-right', 'left', 'right'];
/** React Flow's zoom limits of this view (as before). */
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 2;
/** Largest zoom of the fit, so a small net is not blown up. */
const FIT_MAX_ZOOM = 1.5;
/** Room around the nodes' boxes for the arcs' heads and labels. */
const FIT_MARGIN = 30;
/** How far the open legend reaches down, so it ends above a pill below it. */
const LEGEND_PANEL_REACH = 16 + 280;
/** Below this width the legend starts collapsed (it would cover the net). */
const LEGEND_AUTO_COLLAPSE_WIDTH = 480;
/** Elements of a type other than the highlighted one fade to this. */
const DIMMED_OPACITY = 0.15;

export interface OCPNVisualizerProps {
  height?: number | string;
  fileId?: number | string;
  /** Start discovery automatically once a file is available. */
  autoStart?: boolean;
  /** Initial timeout budget in seconds. */
  defaultTimeoutS?: number;
  /** Show the canvas controls (legend and control pill with the timeout, discover and download). */
  showControls?: boolean;
  /** Called when the user edits the timeout (e.g. to persist it). */
  onTimeoutSChange?: (timeoutS: number) => void;
  filterEnabled?: boolean;
  localFilterParams?: Record<string, string>;
  /** The in-canvas title; off where the surrounding page renders one. */
  showTitle?: boolean;
  onToggleFilter?: () => void;
  /** Given: the title shows the local filter. */
  onLocalFilterChange?: (params: Record<string, string>) => void;
  /** Panning and zooming start locked, as on the other graph canvases. */
  initialInteractionLocked?: boolean;
}

function resolveHeight(height: number | string) {
  return typeof height === 'number' ? `${height}px` : height;
}

const OCPNCanvas: React.FC<OCPNVisualizerProps> = ({
  height = '100%',
  fileId,
  autoStart = false,
  defaultTimeoutS = DEFAULT_OCPN_TIMEOUT_S,
  showControls = true,
  onTimeoutSChange,
  filterEnabled = true,
  localFilterParams,
  showTitle = false,
  onToggleFilter,
  onLocalFilterChange,
  initialInteractionLocked = true,
}) => {
  const reactFlow = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const filterVersion = useFilterVersion();
  const effectiveFilterVersion = filterEnabled ? filterVersion : 0;
  const [model, setModel] = useState<OcpnModelFile | null>(null);
  const [objectTypes, setObjectTypes] = useState<OcpnObjectType[]>([]);
  const [nodes, setNodes] = useState<OcpnFlowNode[]>([]);
  const [edges, setEdges] = useState<ArcFlowEdge[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeoutS, setTimeoutS] = useState<number>(defaultTimeoutS);
  const [timeoutInput, setTimeoutInput] = useState<string>(String(defaultTimeoutS));

  const requestSeq = useRef(0);
  const autoStartedFor = useRef<number | string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // --- canvas state, as on the other graph canvases ---------------------------
  const containerRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [locked, setLocked] = useState(initialInteractionLocked);
  /**
   * The fit mode (the fit button grey): the net is placed clear of the title,
   * legend and pill, and follows when they or the box change, until the user
   * zooms, pans or drags a node.
   */
  const [fitted, setFitted] = useState(true);
  // Bumped per discovered net, so it is fitted once its nodes are measured.
  const [layoutReadyTick, setLayoutReadyTick] = useState(0);
  const [pillRegion, setPillRegion] = useState<PillRegion | null>(null);
  // null = not chosen by the user yet; the default then follows the width.
  const [legendCollapsedChoice, setLegendCollapsed] = useState<boolean | null>(null);
  const [visibility, setVisibility] = useState<Record<string, boolean>>({});
  const [hoverType, setHoverType] = useState<string | null>(null);

  // Keep the timeout in sync when the persisted setting changes.
  useEffect(() => {
    setTimeoutS(defaultTimeoutS);
    setTimeoutInput(String(defaultTimeoutS));
  }, [defaultTimeoutS]);

  const cancelDiscovery = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setLoading(false);
  }, []);

  // Reset and abort when the selected log changes.
  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    requestSeq.current += 1;
    setModel(null);
    setObjectTypes([]);
    setNodes([]);
    setEdges([]);
    setError(null);
    setLoading(false);
  }, [fileId]);

  // Abort in-flight requests on unmount.
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const timeoutRef = useRef(timeoutS);
  timeoutRef.current = timeoutS;

  const filterEnabledRef = useRef(filterEnabled);
  filterEnabledRef.current = filterEnabled;

  const localFilterParamsRef = useRef(localFilterParams);
  localFilterParamsRef.current = localFilterParams;

  const discover = useCallback(async () => {
    if (!fileId) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const filterConfig = getEffectiveFilterConfig(localFilterParamsRef.current, filterEnabledRef.current);
      if (filterConfig._noResults) { setLoading(false); setNodes([]); setEdges([]); return; }
      const { data } = await axios.get(`/api/files/${fileId}/discover_ocpn/`, {
        params: { timeout_s: timeoutRef.current, ...(filterConfig.params ?? {}) },
        _skipGlobalFilter: filterConfig._skipGlobalFilter,
        signal: controller.signal,
      });
      const parsed = parseOcpnModelFile(data?.ocpn);
      if (parsed.ok === false) throw new Error(parsed.error);
      const flow = modelToFlow(parsed.model);
      const laidOutNodes = await layoutOcpn(flow.nodes, flow.edges);
      if (seq !== requestSeq.current) return;
      const display = toDisplay({ ...flow, nodes: laidOutNodes });
      setModel(parsed.model);
      setObjectTypes(flow.objectTypes);
      setNodes(display.nodes);
      setEdges(display.edges);
      // A new net opens fitted.
      setFitted(true);
      setLayoutReadyTick((tick) => tick + 1);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (axios.isCancel(err) || (err instanceof Error && err.name === 'CanceledError')) {
        return;
      }
      if (axios.isAxiosError(err) && err.response?.status === 408) {
        const info = err.response.data as { timeout_s?: number } | undefined;
        setError(
          `Discovery timed out after ${info?.timeout_s ?? timeoutRef.current} s. ` +
            'Increase the timeout and try again.',
        );
      } else if (axios.isAxiosError(err) && err.response?.data?.error) {
        setError(String(err.response.data.error));
      } else {
        setError(err instanceof Error ? err.message : 'OCPN discovery failed.');
      }
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [fileId]);

  // Re-discover when filter is toggled, version changes, or local filter changes.
  useEffect(() => {
    if (!fileId || !autoStart) return;
    discover();
  }, [filterEnabled, effectiveFilterVersion, localFilterParams]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-start discovery (once per file).
  useEffect(() => {
    if (!autoStart || !fileId) return;
    if (autoStartedFor.current === fileId) return;
    autoStartedFor.current = fileId;
    discover();
  }, [autoStart, fileId, discover]);

  const handleTimeoutChange = (raw: string) => {
    setTimeoutInput(raw);
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) {
      setTimeoutS(value);
      onTimeoutSChange?.(value);
    }
  };

  const handleTimeoutBlur = () => {
    const value = Number(timeoutInput);
    if (!Number.isFinite(value) || value <= 0) {
      setTimeoutInput(String(timeoutS));
    } else {
      setTimeoutS(value);
      onTimeoutSChange?.(value);
    }
  };

  const handleDownload = () => {
    if (!model) return;
    downloadJson(toFilename(model.name, 'discovered-ocpn'), model).catch(() => {
      toast.error('Could not save the model.');
    });
  };

  const onNodesChange = useCallback(
    (changes: NodeChange<OcpnFlowNode>[]) =>
      setNodes((current) => applyNodeChanges(changes, current) as OcpnFlowNode[]),
    [],
  );

  // --- legend: object types shown or hidden, one highlighted --------------------
  const typeNames = useMemo(() => objectTypes.map((t) => t.name), [objectTypes]);
  // New net: unknown types start visible.
  useEffect(() => {
    setVisibility((prev) => {
      const next: Record<string, boolean> = {};
      for (const t of typeNames) next[t] = prev[t] !== false;
      return next;
    });
  }, [typeNames]);

  // The object types of each node: a place has its own, a transition those of its arcs.
  const nodeTypesOf = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const add = (id: string, type: string | undefined) => {
      if (!type) return;
      if (!map.has(id)) map.set(id, new Set());
      map.get(id)!.add(type);
    };
    for (const node of nodes) {
      const own = (node.data as { objectType?: string }).objectType;
      if (own) add(node.id, own);
    }
    for (const edge of edges) {
      const type = edge.data?.objectType;
      add(edge.source, type);
      add(edge.target, type);
    }
    return map;
  }, [nodes, edges]);

  // What is drawn: the net itself unchanged, hidden types left out and, while
  // a type is highlighted in the legend, the others faded.
  const shownNodes = useMemo(
    () =>
      nodes.map((node) => {
        const types = [...(nodeTypesOf.get(node.id) ?? [])];
        const hidden = types.length > 0 && types.every((t) => visibility[t] === false);
        const dimmed = hoverType != null && !types.includes(hoverType);
        return hidden || dimmed
          ? { ...node, hidden, style: { ...node.style, opacity: dimmed ? DIMMED_OPACITY : node.style?.opacity } }
          : node;
      }),
    [nodes, nodeTypesOf, visibility, hoverType],
  );
  const shownEdges = useMemo(
    () =>
      edges.map((edge) => {
        const type = edge.data?.objectType;
        const hidden = type != null && visibility[type] === false;
        const dimmed = hoverType != null && type !== hoverType;
        return hidden || dimmed
          ? { ...edge, hidden, style: { ...edge.style, opacity: dimmed ? DIMMED_OPACITY : edge.style?.opacity } }
          : edge;
      }),
    [edges, visibility, hoverType],
  );

  // --- the box, the controls the fit keeps clear of, and the fit -------------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const updateSize = () => {
      const width = Math.max(0, container.clientWidth);
      const height = Math.max(0, container.clientHeight);
      setContainerSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => updateSize());
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Phone-sized boxes: the open legend would cover the whole net, so it starts
  // collapsed there until the user expands it.
  const legendCollapsed =
    legendCollapsedChoice ?? (containerSize.width > 0 && containerSize.width < LEGEND_AUTO_COLLAPSE_WIDTH);

  const avoidRects = useFitAvoidRects(containerRef, [legendCollapsed, showControls, showTitle, Boolean(model)]);
  const fitAvoid = useMemo(
    () => [...avoidRects, ...(showControls && pillRegion ? [pillRect(pillRegion)] : [])],
    [avoidRects, showControls, pillRegion],
  );

  /** Places the shown net as large as fits clear of the controls (bestFit), centred while it has room. */
  const placeFitted = useCallback(() => {
    const visible = shownNodes.filter((node) => !node.hidden);
    if (containerSize.width <= 0 || containerSize.height <= 0 || visible.length === 0) return;
    const bounds = reactFlow.getNodesBounds(visible);
    const graph = {
      x: bounds.x - FIT_MARGIN,
      y: bounds.y - FIT_MARGIN,
      w: bounds.width + 2 * FIT_MARGIN,
      h: bounds.height + 2 * FIT_MARGIN,
    };
    const fit = bestFit(
      { w: containerSize.width, h: containerSize.height },
      { w: graph.w, h: graph.h },
      { top: FIT_GAP, right: FIT_GAP, bottom: FIT_GAP, left: FIT_GAP },
      fitAvoid,
      FIT_MAX_ZOOM,
    );
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fit.scale));
    void reactFlow.setViewport({ x: fit.x - graph.x * zoom, y: fit.y - graph.y * zoom, zoom });
  }, [containerSize.width, containerSize.height, shownNodes, reactFlow, fitAvoid]);

  // In the fit mode, fit once the box has real dimensions and the nodes are
  // measured, and again whenever the box, the net, a hidden type or a control
  // changes (not per node drag, which ends the fit mode anyway).
  const hiddenKey = typeNames.filter((t) => visibility[t] === false).join('\u0000');
  useEffect(() => {
    if (!fitted) return;
    if (containerSize.width <= 0 || containerSize.height <= 0) return;
    if (nodes.length === 0 || !nodesInitialized || layoutReadyTick === 0) return;
    const frame = window.requestAnimationFrame(placeFitted);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitted, containerSize.width, containerSize.height, nodes.length, nodesInitialized, layoutReadyTick, fitAvoid, hiddenKey]);

  /**
   * Trackpad, pinch and touch, as on the other graph canvases (the shared
   * hook) instead of React Flow's own wheel handling: two fingers move the
   * net, a pinch or the mouse wheel zooms at the pointer. Dragging the
   * background stays React Flow's. The lock switches all of it off.
   */
  // The canvas only exists while a net is shown (not before the first run,
  // nor while loading or after an error), so the gestures attach anew each
  // time it appears.
  const canvasShown = Boolean(fileId) && Boolean(model) && !loading && !error;
  useCanvasGestures(flowRef, !locked && canvasShown, {
    onPan: (dx, dy) => {
      setFitted(false);
      const vp = reactFlow.getViewport();
      void reactFlow.setViewport({ x: vp.x + dx, y: vp.y + dy, zoom: vp.zoom });
    },
    onZoom: (scale, clientX, clientY) => {
      const rect = flowRef.current?.getBoundingClientRect();
      if (!rect) return;
      setFitted(false);
      const vp = reactFlow.getViewport();
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vp.zoom * scale));
      // The point under the pointer stays where it is.
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const k = zoom / vp.zoom;
      void reactFlow.setViewport({ x: px - (px - vp.x) * k, y: py - (py - vp.y) * k, zoom });
    },
  });

  const renderBody = () => {
    if (!fileId) {
      return (
        <VisualizerEmptyState
          label="Object-Centric Petri Net"
          message="Select an event log to discover its Petri net."
          overlay={false}
        />
      );
    }
    if (loading) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" />
          <p>Discovering Object-Centric Petri Net…</p>
          <Button size="sm" variant="outline" onClick={cancelDiscovery}>
            Cancel
          </Button>
        </div>
      );
    }
    if (error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
          <p className="text-sm text-destructive">{error}</p>
          <Button size="sm" variant="outline" onClick={discover}>
            <RefreshCw className="mr-1 h-4 w-4" /> Try again
          </Button>
        </div>
      );
    }
    if (!model) {
      return (
        <div className="flex h-full items-center justify-center">
          <Button onClick={discover}>
            <Play className="mr-1 h-4 w-4" /> Discover OC Petri Net
          </Button>
        </div>
      );
    }
    return (
      <ReactFlow
        ref={flowRef}
        nodes={shownNodes}
        edges={shownEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        nodesConnectable={false}
        nodesDraggable={!locked}
        elementsSelectable={!locked}
        panOnDrag={!locked}
        // Wheel and pinch are the shared gestures' (useCanvasGestures above).
        zoomOnPinch={false}
        zoomOnScroll={false}
        panOnScroll={false}
        zoomOnDoubleClick={false}
        preventScrolling={!locked}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        proOptions={{ hideAttribution: true }}
        // The user moving the view or a node ends the fit mode; the fit's own moves come without an event.
        onMoveStart={(event) => {
          if (event) setFitted(false);
        }}
        onNodeDragStart={() => setFitted(false)}
        // The OCPN node components only define source handles (the editor
        // relies on loose connection mode); without it React Flow drops
        // every edge for lack of a target handle.
        connectionMode={ConnectionMode.Loose}
      />
    );
  };

  const legendRoomBelow = roomBelowForPill(pillRegion, true, { reach: LEGEND_PANEL_REACH });

  return (
    <div
      ref={containerRef}
      // The box in which the fit looks for the controls (data-fit-avoid).
      data-canvas-shell
      // Not clipped, as the OCCN's canvas: the pill's soft shadow reaches past
      // the edge and would be cut off along a straight line (React Flow clips
      // the net itself).
      className="relative h-full w-full bg-white"
      style={{ height: resolveHeight(height) }}
      data-ocpn-canvas
    >
      {/* The net's layer moves as one: without the hint the browser repaints
          every node and arc on each frame of panning or zooming, and every
          glass surface above (pill, legend) blurs that fresh paint again — it
          stuttered, and the glass could keep a stale picture. As its own
          layer the net is only shifted, like the handover graph's canvas. */}
      <style>{`
        [data-ocpn-canvas] .react-flow__viewport {
          will-change: transform;
        }
      `}</style>
      {renderBody()}

      {(showTitle || (showControls && objectTypes.length > 0)) && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 16,
            left: 16,
            display: 'flex',
            flexDirection: 'column',
            // Close under the title, so title and legend read as one group;
            // the legend ends above the pill when the pill is on this side.
            gap: 8,
            maxHeight: `calc(100% - ${16 + legendRoomBelow}px)`,
            zIndex: 15,
          }}
        >
          {/* The title stays when the controls are switched off: it holds the filters. */}
          {showTitle && (
            <div data-fit-avoid="header" style={{ alignSelf: 'flex-start' }}>
              <WidgetTitle
                label="Object-Centric Petri Net"
                fileId={fileId == null ? undefined : Number(fileId)}
                filterEnabled={filterEnabled}
                onToggleFilter={onToggleFilter}
                localFilterParams={localFilterParams}
                onLocalFilterChange={onLocalFilterChange}
              />
            </div>
          )}

          {showControls && objectTypes.length > 0 && (
            // The shared legend of the graph canvases: show or hide a type, hover to highlight it.
            <div
              // Collapsed: a corner chip (the net starts below it, or beside it where it stays centred).
              data-fit-avoid={legendCollapsed ? 'corner' : 'optional'}
              style={{ display: 'flex', flexDirection: 'column', minHeight: 0, alignSelf: 'flex-start' }}
            >
              <ObjectTypePanel
                testId="ocpn-legend"
                types={objectTypes.map((type) => ({ type: type.name, color: type.color }))}
                visibility={visibility}
                onVisibilityChange={setVisibility}
                onHighlight={setHoverType}
                collapsed={legendCollapsed}
                onCollapsedChange={setLegendCollapsed}
              />
            </div>
          )}
        </div>
      )}

      {showControls && (
        <ControlPill spots={OCPN_PILL_SPOTS} storageKey="ocpn" onRegionChange={setPillRegion}>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => {
              setFitted(false);
              void reactFlow.zoomIn?.();
            }}
            className="rounded-full h-9 w-9"
            title="Zoom in"
            disabled={!model}
          >
            <PlusIcon className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => {
              setFitted(false);
              void reactFlow.zoomOut?.();
            }}
            className="rounded-full h-9 w-9"
            title="Zoom out"
            disabled={!model}
          >
            <MinusIcon className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            // Grey while the view follows the fit; zooming, panning or dragging a node ends it.
            variant={fitted ? 'secondary' : 'outline'}
            size="icon"
            onClick={() => {
              setFitted(true);
              placeFitted();
            }}
            className="rounded-full h-9 w-9"
            title={fitted ? 'Fitted to view: follows the panels until you zoom or pan' : 'Fit to view'}
            aria-label="Fit to view"
            aria-pressed={fitted}
            disabled={!model}
          >
            <ScanIcon className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant={locked ? 'secondary' : 'outline'}
            size="icon"
            onClick={() => setLocked((prev) => !prev)}
            className="rounded-full h-9 w-9"
            title={locked ? 'Unlock interactions' : 'Lock interactions'}
          >
            {locked ? <UnlockIcon className="h-4 w-4" /> : <LockIcon className="h-4 w-4" />}
          </Button>
          {/* This view's own: the discovery's time budget and a new run. */}
          <label
            className="flex h-9 shrink-0 items-center gap-1 rounded-full border border-input bg-background px-2.5 text-xs text-muted-foreground"
            title="Discovery timeout (seconds)"
          >
            <Input
              type="number"
              min={1}
              max={600}
              step={1}
              value={timeoutInput}
              onChange={(event) => handleTimeoutChange(event.target.value)}
              onBlur={handleTimeoutBlur}
              aria-label="Discovery timeout (seconds)"
              className="h-6 w-12 border-0 bg-transparent px-0 text-right text-xs shadow-none focus-visible:ring-0"
            />
            s
          </label>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={discover}
            className="rounded-full h-9 w-9"
            title={model ? 'Re-discover the Petri net' : 'Discover the Petri net'}
            aria-label={model ? 'Re-discover' : 'Discover'}
            disabled={!fileId || loading}
          >
            {model ? <RefreshCw className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={handleDownload}
            className="rounded-full h-9 w-9"
            title="Download the discovered OCPN as JSON"
            aria-label="Download as JSON"
            disabled={!model}
          >
            <Download className="h-4 w-4" />
          </Button>
          <SaveModelAssetButton
            fileId={fileId}
            filterEnabled={filterEnabled}
            modelType="OCPN"
            params={{ timeout_s: timeoutS }}
            disabled={!model}
            iconOnly
            className="rounded-full h-9 w-9"
          />
        </ControlPill>
      )}
    </div>
  );
};

/** The canvas needs React Flow's context (zoom, viewport, measured nodes). */
const OCPNVisualizer: React.FC<OCPNVisualizerProps> = (props) => (
  <ReactFlowProvider>
    <OCPNCanvas {...props} />
  </ReactFlowProvider>
);

export default OCPNVisualizer;
