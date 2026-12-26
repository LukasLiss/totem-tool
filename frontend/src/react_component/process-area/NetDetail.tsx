/**
 * The object-centric Petri net or causal net of one process area inside the
 * process-area view: the net only, as OCDFGDetailVisualizer does for the
 * directly-follows graph. It reports its size so the area's box can follow it
 * and is drawn to fill that box. Panning and zooming are the process-area
 * canvas' own, so React Flow only draws here.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ConnectionMode,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeChange,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import type { XY } from '@/editors/shared/model-types';
import { computeIncidentTypes, computeParallelOffsets } from '@/editors/occn/derive';
import { arcCubic, type Box } from '@/editors/occn/geometry';
import MarkerOverlay from '@/editors/occn/MarkerOverlay';
import { elkLayeredPositions } from '@/editors/occn/model';
import OccnEdgeComponent from '@/editors/occn/OccnEdge';
import OccnNodeComponent from '@/editors/occn/OccnNode';
import {
  OccnRenderContext,
  type OccnEdge,
  type OccnNode,
} from '@/editors/occn/types';
import { edgeTypes as ocpnEdgeTypes } from '@/editors/ocpn/ArcEdge';
import { recolorTypes, toDisplay } from '@/editors/ocpn/display';
import { layoutOcpn } from '@/editors/ocpn/layout';
import { modelToFlow } from '@/editors/ocpn/model';
import { nodeTypes as ocpnNodeTypes } from '@/editors/ocpn/nodes';
import type { OcpnModelFile } from '@/editors/shared/model-types';
import {
  DEFAULT_MAX_MARKER_GROUPS_PER_SIDE,
  occnNetToEditorGraph,
  type OccnEditorGraph,
  type OccnNet,
} from '@/utils/occnTransform';

import OccnOverflowBadges from '../OccnOverflowBadges';

type Size = { width: number; height: number };

/** Room around the nodes for what is drawn below or beside them: place names, marker counts, arrowheads. */
const PADDING = 32;
const OCCN_NODE_TYPES: NodeTypes = { occn: OccnNodeComponent };
const OCCN_EDGE_TYPES: EdgeTypes = { occnArc: OccnEdgeComponent };
const NO_POINTS = () => [];

/** The box around the nodes and further points (arcs that leave it), with the padding. */
function netBounds(boxes: Box[], points: XY[]): Box {
  const xs = [...boxes.flatMap((b) => [b.x, b.x + b.width]), ...points.map((p) => p.x)];
  const ys = [...boxes.flatMap((b) => [b.y, b.y + b.height]), ...points.map((p) => p.y)];
  const min = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
  const max = (values: number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);
  const x = min(xs) - PADDING;
  const y = min(ys) - PADDING;
  return { x, y, width: max(xs) + PADDING - x, height: max(ys) + PADDING - y };
}

type StaticNetProps<N extends Node, E extends Edge> = {
  /** Laid out nodes; a new array is a new net. */
  initialNodes: N[];
  edges: E[];
  nodeTypes: NodeTypes;
  edgeTypes: EdgeTypes;
  /** The box to fill, in the process-area canvas' own pixels. */
  box: Size;
  /** Points of the arcs that may lie outside the nodes' bounds; stable. */
  arcPoints?: (boxes: Map<string, Box>) => XY[];
  onSizeChange: (size: Size) => void;
  children?: (nodes: N[]) => ReactNode;
};

function StaticNet<N extends Node, E extends Edge>({
  initialNodes,
  edges,
  nodeTypes,
  edgeTypes,
  box,
  arcPoints = NO_POINTS,
  onSizeChange,
  children,
}: StaticNetProps<N, E>) {
  // React Flow measures the nodes (their width follows the labels) and
  // reports it as changes.
  const [nodes, setNodes] = useState(initialNodes);
  useEffect(() => setNodes(initialNodes), [initialNodes]);
  const onNodesChange = useCallback(
    (changes: NodeChange<N>[]) => setNodes((current) => applyNodeChanges(changes, current)),
    [],
  );

  const bounds = useMemo(() => {
    const boxes = new Map<string, Box>();
    for (const { id, position, measured } of nodes) {
      if (!measured?.width || !measured.height) return null;
      boxes.set(id, { ...position, width: measured.width, height: measured.height });
    }
    return boxes.size > 0 ? netBounds([...boxes.values()], arcPoints(boxes)) : null;
  }, [nodes, arcPoints]);

  const onSizeChangeRef = useRef(onSizeChange);
  onSizeChangeRef.current = onSizeChange;
  const width = bounds ? Math.ceil(bounds.width) : 0;
  const height = bounds ? Math.ceil(bounds.height) : 0;
  useEffect(() => {
    if (width > 0 && height > 0) onSizeChangeRef.current({ width, height });
  }, [width, height]);

  const viewport = useMemo(() => {
    if (!bounds) return { x: 0, y: 0, zoom: 1 };
    const zoom = Math.min(box.width / bounds.width, box.height / bounds.height);
    return {
      x: (box.width - bounds.width * zoom) / 2 - bounds.x * zoom,
      y: (box.height - bounds.height * zoom) / 2 - bounds.y * zoom,
      zoom,
    };
  }, [bounds, box.width, box.height]);

  return (
    <div
      data-process-area-net
      style={{ width: box.width, height: box.height, opacity: bounds ? 1 : 0 }}
    >
      {/* The nodes are the editors'; there is nothing to connect here. */}
      <style>{`
        [data-process-area-net] .react-flow__handle {
          opacity: 0 !important;
          pointer-events: none !important;
        }
        [data-process-area-net] .react-flow__pane {
          cursor: inherit;
        }
      `}</style>
      <ReactFlow<N, E>
        // Several areas may be open at once.
        id={useId()}
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        viewport={viewport}
        minZoom={0.001}
        maxZoom={10}
        // The Petri net's nodes only have source handles (see OcpnNetCanvas).
        connectionMode={ConnectionMode.Loose}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        panOnDrag={false}
        panOnScroll={false}
        zoomOnScroll={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: true }}
      >
        {children?.(nodes)}
      </ReactFlow>
    </div>
  );
}

type NetDetailProps<T> = {
  net: T;
  typeColors: Record<string, string>;
  box: Size;
  onSizeChange: (size: Size) => void;
  /** The net could not be laid out. */
  onError: (message: string) => void;
};

/** Runs an async layout for its input; the result of an outdated input is dropped. */
function useLayoutOf<T, R>(input: T, layout: (input: T) => Promise<R>, onError: (message: string) => void) {
  const [result, setResult] = useState<R | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    let cancelled = false;
    setResult(null);
    layout(input).then(
      (next) => {
        if (!cancelled) setResult(next);
      },
      (error) => {
        console.error('Process area net layout failed', error);
        if (!cancelled) onErrorRef.current('Layout failed');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [input, layout]);
  return result;
}

async function layoutOcpnModel(model: OcpnModelFile) {
  const flow = modelToFlow(model);
  const nodes = await layoutOcpn(flow.nodes, flow.edges);
  return { objectTypes: flow.objectTypes, ...toDisplay({ ...flow, nodes }) };
}

export function OcpnDetail({ net: model, typeColors, box, onSizeChange, onError }: NetDetailProps<OcpnModelFile>) {
  const laidOut = useLayoutOf(model, layoutOcpnModel, onError);
  const net = useMemo(() => (laidOut ? recolorTypes(laidOut, typeColors) : null), [laidOut, typeColors]);
  if (!net) return null;
  return (
    <ReactFlowProvider>
      <StaticNet
        initialNodes={net.nodes}
        edges={net.edges}
        nodeTypes={ocpnNodeTypes}
        edgeTypes={ocpnEdgeTypes}
        box={box}
        onSizeChange={onSizeChange}
      />
    </ReactFlowProvider>
  );
}

async function layoutOccnNet(net: OccnNet): Promise<OccnEditorGraph> {
  const graph = occnNetToEditorGraph(net);
  // The causal net view's spacing: the arcs carry the binding markers.
  const positions = await elkLayeredPositions(
    graph.nodes.map((node) => ({ id: node.id, kind: node.data.kind })),
    graph.edges,
    { direction: 'RIGHT', layerGap: 220, nodeGap: 100, edgeNodeGap: 60 },
  );
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({ ...node, position: positions[node.id] ?? node.position })),
  };
}

export function OccnDetail({ net, typeColors, box, onSizeChange, onError }: NetDetailProps<OccnNet>) {
  const graph = useLayoutOf(net, layoutOccnNet, onError);
  const context = useMemo(
    () => ({
      typeColors,
      incidentTypes: computeIncidentTypes(graph?.edges ?? [], net.object_types),
      parallelOffset: computeParallelOffsets(graph?.edges ?? []),
      activeType: null,
    }),
    [typeColors, graph, net],
  );
  // Self-loops and parallel arcs bend out of the nodes' bounds; a curve
  // stays within its control points.
  const arcPoints = useCallback(
    (boxes: Map<string, Box>) =>
      (graph?.edges ?? []).flatMap((edge) => {
        const source = boxes.get(edge.source);
        const target = boxes.get(edge.target);
        if (!source || !target) return [];
        const { p1, p2 } = arcCubic(source, target, context.parallelOffset[edge.id] ?? 0);
        return [p1, p2];
      }),
    [graph, context.parallelOffset],
  );
  if (!graph) return null;
  return (
    <ReactFlowProvider>
      <OccnRenderContext.Provider value={context}>
        <StaticNet<OccnNode, OccnEdge>
          initialNodes={graph.nodes}
          edges={graph.edges}
          nodeTypes={OCCN_NODE_TYPES}
          edgeTypes={OCCN_EDGE_TYPES}
          box={box}
          arcPoints={arcPoints}
          onSizeChange={onSizeChange}
        >
          {(nodes) => (
            <>
              <MarkerOverlay
                nodes={nodes}
                edges={graph.edges}
                bindings={graph.bindings}
                typeColors={typeColors}
                parallelOffset={context.parallelOffset}
                focusedGroup={null}
                interactive={false}
              />
              <OccnOverflowBadges
                nodes={nodes}
                overflow={graph.overflow}
                cap={DEFAULT_MAX_MARKER_GROUPS_PER_SIDE}
              />
            </>
          )}
        </StaticNet>
      </OccnRenderContext.Provider>
    </ReactFlowProvider>
  );
}
