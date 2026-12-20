/**
 * The canvas of an Object-Centric Petri Net, laid out like the other graph
 * canvases (the DFGs, the OCCN): the title (with the filters) and the shared
 * object type legend in the top left, the movable control pill (zoom, fit,
 * lock and the host's own actions), and the fit mode that keeps the net clear
 * of them. The legend only changes what is shown (hidden types, a highlighted
 * type); the net and its layout stay as they are.
 *
 * Shared by the views that show a net: OCPNVisualizer (a discovered net) and
 * the OCPN flattened replay (a stored net with the replay's results, which
 * adds controls and a results panel in the top right). The host gets the net
 * and hands it over; while there is none, it shows its own `placeholder`
 * (no log, running, an error, not started). Must sit in a ReactFlowProvider.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { glideDuration } from '@/components/canvas/viewGlide';
import { FADE_IN_TRANSITION, useFadeIn } from '@/components/canvas/fadeIn';
import {
  ConnectionMode,
  ReactFlow,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  type Node,
  type NodeChange,
  type NodeMouseHandler,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { LockIcon, MinusIcon, PlusIcon, ScanIcon, UnlockIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { WidgetTitle, type WidgetTitleProps } from '@/components/ui/WidgetTitle';
import { ControlPill, type PillRegion, type PillSpot } from '@/components/canvas/ControlPill';
import { ObjectTypePanel } from '@/components/canvas/ObjectTypePanel';
import { roomBelowForPill } from '@/components/canvas/pillSpots';
import { FIT_GAP, bestFit, pillRect } from '@/components/canvas/canvasFit';
import { useCanvasGestures } from '@/components/canvas/useCanvasGestures';
import { CanvasLockHint } from '@/components/canvas/CanvasLockHint';
import { lockButtonTitle, useCanvasLock } from '@/components/canvas/useCanvasLock';
import { useFitAvoidRects } from '@/components/canvas/useFitAvoidRects';
import { useLegendCollapsed } from '@/components/canvas/legendStart';
import { nodeTypes as ocpnNodeTypes } from '@/editors/ocpn/nodes';
import { edgeTypes } from '@/editors/ocpn/ArcEdge';
import type { ArcFlowEdge, OcpnFlowNode, OcpnObjectType } from '@/editors/ocpn/types';
import { recolorTypes } from '@/editors/ocpn/display';
import { useObjectTypeColors } from '@/hooks/useObjectTypeColors';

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
/** The canvas controls' distance from the edges. */
const INSET = 16;

/** A net ready to draw: laid out, in display form (toDisplay). */
export interface OcpnNet {
  nodes: OcpnFlowNode[];
  edges: ArcFlowEdge[];
  objectTypes: OcpnObjectType[];
}

const NO_TYPES: string[] = [];

/**
 * The net in the log's object type colors, as every other view draws them
 * (useObjectTypeColors), instead of the colors of the model's own type order.
 * The same object while net and colors stay, so the canvas keeps its view.
 */
export function useLogColoredNet(
  fileId: number | string | null | undefined,
  net: OcpnNet | null,
): OcpnNet | null {
  const typeNames = useMemo(() => net?.objectTypes.map((type) => type.name) ?? NO_TYPES, [net]);
  const colors = useObjectTypeColors(fileId, typeNames);
  return useMemo(() => (net ? recolorTypes(net, colors) : null), [net, colors]);
}

export interface OcpnNetCanvasProps {
  height?: number | string;
  /** The net; a new object is a new net (it opens fitted). */
  net: OcpnNet | null;
  /** Shown instead of the net while given (no log, running, an error, not started). */
  placeholder?: ReactNode;
  /** The legend and the control pill. */
  showControls?: boolean;
  /** The object type legend; off where the host shows the types itself (the replay's results panel). */
  showLegend?: boolean;
  /** The in-canvas title (with the filters); off where the page around shows one. */
  title?: WidgetTitleProps | null;
  /** Remembers the pill's spot and collapsed state (ControlPill). */
  pillStorageKey: string;
  /** The host's own pill buttons, after zoom, fit and lock. */
  pillExtras?: ReactNode;
  /** The log shown: the net fades in the first time per log only. */
  fadeKey?: string | number | null;
  /** Chips in the top-right corner (a row, right-anchored). */
  topRight?: ReactNode;
  /**
   * A panel in the top left, under the title (where the legend sits), e.g.
   * the replay's results. It marks its own box for the fit (`data-fit-avoid`:
   * "optional" while open, "corner" collapsed, as the legend).
   */
  leftPanel?: ReactNode;
  /** Node components instead of the editor's (e.g. the replay's places). */
  nodeTypes?: NodeTypes;
  onNodeMouseEnter?: NodeMouseHandler<Node>;
  onNodeMouseMove?: NodeMouseHandler<Node>;
  onNodeMouseLeave?: NodeMouseHandler<Node>;
  /** Panning and zooming start locked, as on the other graph canvases. */
  initialInteractionLocked?: boolean;
  /** Test id of the legend. */
  legendTestId?: string;
  /** Told the object types the legend hides, whenever they change. */
  onHiddenTypesChange?: (hidden: string[]) => void;
}

function resolveHeight(height: number | string) {
  return typeof height === 'number' ? `${height}px` : height;
}

export function OcpnNetCanvas({
  height = '100%',
  net,
  placeholder,
  showControls = true,
  showLegend = true,
  title = null,
  pillStorageKey,
  pillExtras,
  fadeKey = null,
  topRight,
  leftPanel,
  nodeTypes = ocpnNodeTypes,
  onNodeMouseEnter,
  onNodeMouseMove,
  onNodeMouseLeave,
  initialInteractionLocked = true,
  legendTestId = 'ocpn-legend',
  onHiddenTypesChange,
}: OcpnNetCanvasProps) {
  const reactFlow = useReactFlow();
  const nodesInitialized = useNodesInitialized();

  // The net's nodes, which the user may drag; the arcs and types stay as given.
  const [nodes, setNodes] = useState<OcpnFlowNode[]>(net?.nodes ?? []);
  const edges = useMemo(() => net?.edges ?? [], [net]);
  const objectTypes = useMemo(() => net?.objectTypes ?? [], [net]);

  // --- canvas state, as on the other graph canvases ---------------------------
  const containerRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  // The lock: the page scrolls over the net; Ctrl/⌘ + wheel, a pinch and a double-click still reach it.
  const lock = useCanvasLock(initialInteractionLocked);
  // Locked and no ⌘/Ctrl held (holding one opens the lock while held).
  const locked = !lock.open;
  /**
   * The fit mode (the fit button grey): the net is placed clear of the title,
   * legend and pill, and follows when they or the box change, until the user
   * zooms, pans or drags a node.
   */
  const [fitted, setFitted] = useState(true);
  // Bumped per net, so it is fitted once its nodes are measured.
  const [layoutReadyTick, setLayoutReadyTick] = useState(0);
  const [pillRegion, setPillRegion] = useState<PillRegion | null>(null);
  const [visibility, setVisibility] = useState<Record<string, boolean>>({});
  const [hoverType, setHoverType] = useState<string | null>(null);

  // A new net is hidden until fitted, then fades in (fadeIn, as the process areas).
  const { hidden: awaitingFit, hideFirstFor, reveal: revealNet } = useFadeIn();
  const fadeKeyRef = useRef(fadeKey);
  fadeKeyRef.current = fadeKey;

  // A new net: its nodes, and it opens fitted.
  useEffect(() => {
    setNodes(net?.nodes ?? []);
    if (!net) return;
    setFitted(true);
    setLayoutReadyTick((tick) => tick + 1);
    // Fades in only the first time per log (fadeIn).
    hideFirstFor(fadeKeyRef.current);
  }, [net, hideFirstFor]);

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

  // Until the user chooses: as the page's setting says (a dashboard's, see
  // legendStart), else by the width: in phone-sized boxes the open legend
  // would cover the whole net, so it starts collapsed there.
  const [legendCollapsed, setLegendCollapsed] = useLegendCollapsed(
    containerSize.width > 0 && containerSize.width < LEGEND_AUTO_COLLAPSE_WIDTH,
  );

  const showTitle = title != null;
  const legendShown = showControls && showLegend && objectTypes.length > 0;
  const avoidRects = useFitAvoidRects(containerRef, [
    legendCollapsed,
    legendShown,
    showTitle,
    Boolean(net),
    Boolean(topRight),
    Boolean(leftPanel),
  ]);
  const fitAvoid = useMemo(
    () => [...avoidRects, ...(showControls && pillRegion ? [pillRect(pillRegion)] : [])],
    [avoidRects, showControls, pillRegion],
  );

  /** Places the shown net as large as fits clear of the controls (bestFit), centred while it has room. */
  // A fit button press glides there (viewGlide): until this time, the fit
  // effect's own fit (it reacts to the fit mode switching on) continues the
  // glide instead of jumping.
  const fitGlideUntil = useRef(0);
  const remainingGlide = () => Math.max(0, fitGlideUntil.current - performance.now());

  const placeFitted = useCallback((duration = 0) => {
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
    void reactFlow.setViewport(
      { x: fit.x - graph.x * zoom, y: fit.y - graph.y * zoom, zoom },
      duration > 0 ? { duration, interpolate: 'linear' } : undefined,
    );
  }, [containerSize.width, containerSize.height, shownNodes, reactFlow, fitAvoid]);

  // In the fit mode, fit once the box has real dimensions and the nodes are
  // measured, and again whenever the box, the net, a hidden type or a control
  // changes (not per node drag, which ends the fit mode anyway).
  const hiddenKey = typeNames.filter((t) => visibility[t] === false).join('\u0000');
  useEffect(() => {
    if (!fitted) return;
    if (containerSize.width <= 0 || containerSize.height <= 0) return;
    if (nodes.length === 0 || !nodesInitialized || layoutReadyTick === 0) return;
    const frame = window.requestAnimationFrame(() => {
      placeFitted(remainingGlide());
      revealNet();
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitted, containerSize.width, containerSize.height, nodes.length, nodesInitialized, layoutReadyTick, fitAvoid, hiddenKey]);

  // The host learns which types the legend hides (e.g. to save the net as shown).
  const onHiddenTypesChangeRef = useRef(onHiddenTypesChange);
  onHiddenTypesChangeRef.current = onHiddenTypesChange;
  useEffect(() => {
    onHiddenTypesChangeRef.current?.(hiddenKey ? hiddenKey.split('\u0000') : []);
  }, [hiddenKey]);

  /**
   * Trackpad, pinch and touch, as on the other graph canvases (the shared
   * hook) instead of React Flow's own wheel handling: two fingers move the
   * net, a pinch or the mouse wheel zooms at the pointer. Dragging the
   * background stays React Flow's. The lock switches all of it off.
   */
  // The canvas only exists while a net is shown (not before the first run,
  // nor while loading or after an error), so the gestures attach anew each
  // time it appears.
  const canvasShown = net != null && placeholder == null;
  useCanvasGestures(flowRef, canvasShown ? (locked ? 'locked' : true) : false, {
    ...lock.gestures,
    // A double-click fits the view, as the fit button.
    onDoubleClick: () => fitNow(),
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

  const legendRoomBelow = roomBelowForPill(pillRegion, true, { reach: LEGEND_PANEL_REACH });

  /** Back to the fit mode, gliding there (the fit button and a double-click). */
  const fitNow = () => {
    const duration = glideDuration();
    fitGlideUntil.current = performance.now() + duration;
    setFitted(true);
    placeFitted(duration);
  };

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
      data-awaiting-fit={awaitingFit ? '' : undefined}
    >
      {/* The net's layer moves as one: without the hint the browser repaints
          every node and arc on each frame of panning or zooming, and every
          glass surface above (pill, legend) blurs that fresh paint again — it
          stuttered, and the glass could keep a stale picture. As its own
          layer the net is only shifted, like the handover graph's canvas. */}
      <style>{`
        [data-ocpn-canvas] .react-flow__viewport {
          will-change: transform;
          transition: ${FADE_IN_TRANSITION};
        }
        /* A new net waits hidden for its fit, then fades in: on this layer,
           which is its own, so the browser runs the fade undisturbed. */
        [data-ocpn-canvas][data-awaiting-fit] .react-flow__viewport {
          opacity: 0;
          transition: none;
        }
        @media (prefers-reduced-motion: reduce) {
          [data-ocpn-canvas] .react-flow__viewport {
            transition: none;
          }
        }
      `}</style>
      {canvasShown && <CanvasLockHint hint={lock.hint} />}
      {placeholder ??
        (net ? (
          <ReactFlow
            ref={flowRef}
            nodes={shownNodes}
            edges={shownEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeMouseEnter={onNodeMouseEnter}
            onNodeMouseMove={onNodeMouseMove}
            onNodeMouseLeave={onNodeMouseLeave}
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
            onNodeDragStart={(event, node) => {
              setFitted(false);
              // A hover card on the dragged node goes (the host's leave handler).
              onNodeMouseLeave?.(event, node);
            }}
            // The OCPN node components only define source handles (the editor
            // relies on loose connection mode); without it React Flow drops
            // every edge for lack of a target handle.
            connectionMode={ConnectionMode.Loose}
          />
        ) : null)}

      {(showTitle || legendShown || leftPanel) && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: INSET,
            left: INSET,
            display: 'flex',
            flexDirection: 'column',
            // Close under the title, so title and legend read as one group;
            // the legend ends above the pill when the pill is on this side.
            gap: 8,
            maxHeight: `calc(100% - ${INSET + legendRoomBelow}px)`,
            zIndex: 15,
          }}
        >
          {/* The title stays when the controls are switched off: it holds the filters. */}
          {title && (
            <div data-fit-avoid="header" style={{ alignSelf: 'flex-start' }}>
              <WidgetTitle {...title} />
            </div>
          )}

          {legendShown && (
            // The shared legend of the graph canvases: show or hide a type, hover to highlight it.
            <div
              // Collapsed: a corner chip (the net starts below it, or beside it where it stays centred).
              data-fit-avoid={legendCollapsed ? 'corner' : 'optional'}
              style={{ display: 'flex', flexDirection: 'column', minHeight: 0, alignSelf: 'flex-start' }}
            >
              <ObjectTypePanel
                testId={legendTestId}
                types={objectTypes.map((type) => ({ type: type.name, color: type.color }))}
                visibility={visibility}
                onVisibilityChange={setVisibility}
                onHighlight={setHoverType}
                collapsed={legendCollapsed}
                onCollapsedChange={setLegendCollapsed}
              />
            </div>
          )}

          {leftPanel}
        </div>
      )}

      {topRight && (
        // Right-anchored, so a chip that widens grows to the left.
        <div
          data-fit-avoid="header"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: INSET,
            right: INSET,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            zIndex: 15,
          }}
        >
          {topRight}
        </div>
      )}

      {/* Only with a net: before it (no log, not discovered, running, an
          error) the status in the middle holds what there is to do. */}
      {showControls && canvasShown && (
        <ControlPill spots={OCPN_PILL_SPOTS} storageKey={pillStorageKey} onRegionChange={setPillRegion}>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => {
              setFitted(false);
              void reactFlow.zoomIn?.({ duration: glideDuration() });
            }}
            className="rounded-full h-9 w-9"
            title="Zoom in"
            disabled={!net}
          >
            <PlusIcon className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => {
              setFitted(false);
              void reactFlow.zoomOut?.({ duration: glideDuration() });
            }}
            className="rounded-full h-9 w-9"
            title="Zoom out"
            disabled={!net}
          >
            <MinusIcon className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            // Grey while the view follows the fit; zooming, panning or dragging a node ends it.
            variant={fitted ? 'secondary' : 'outline'}
            size="icon"
            onClick={fitNow}
            className="rounded-full h-9 w-9"
            title={fitted ? 'Fitted to view: follows the panels until you zoom or pan' : 'Fit to view'}
            aria-label="Fit to view"
            aria-pressed={fitted}
            disabled={!net}
          >
            <ScanIcon className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant={lock.locked ? 'secondary' : 'outline'}
            size="icon"
            onClick={() => lock.setLocked((prev) => !prev)}
            className="rounded-full h-9 w-9"
            title={lockButtonTitle(lock.locked)}
            aria-label={lock.locked ? 'Unlock interactions' : 'Lock interactions'}
            aria-pressed={lock.locked}
          >
            {lock.locked ? <LockIcon className="h-4 w-4" /> : <UnlockIcon className="h-4 w-4" />}
          </Button>
          {pillExtras}
        </ControlPill>
      )}
    </div>
  );
}

export default OcpnNetCanvas;
