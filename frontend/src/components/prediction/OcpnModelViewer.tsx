import { useCallback, useEffect, useMemo, useState } from "react";
import { ReactFlow, Background, BackgroundVariant, Controls, ConnectionMode, applyNodeChanges, type NodeChange, } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { parseOcpnModelFile } from "@/editors/shared/model-types";
import { modelToFlow } from "@/editors/ocpn/model";
import { layoutOcpn } from "@/editors/ocpn/layout";
import { toDisplay } from "@/editors/ocpn/display";
import { nodeTypes } from "@/editors/ocpn/nodes";
import { edgeTypes } from "@/editors/ocpn/ArcEdge";
import { isPlaceNode, type ArcFlowEdge, type OcpnFlowNode, type OcpnObjectType } from "@/editors/ocpn/types";
import { findDecisionPoints } from "./decisionPoints";
import { RuleArcEdge, type ArcRules, type RuleArcFlowEdge } from "./RuleArcEdge";

// The editor's arc types, plus the arc that shows rules
const viewerEdgeTypes = { ...edgeTypes, ruleArc: RuleArcEdge };

const FADED_OPACITY = 0.3;
const mix = (color: string, percent: number, base: "transparent" | "white") =>
    `color-mix(in srgb, ${color} ${percent}%, ${base})`;

export function OcpnModelViewer({
  model,
  onNodeClick,
  highlightDecisionPoints = false,
  onDecisionPointFocus,
  arcRules,
}: {
  model: unknown;
  onNodeClick?: (node: OcpnFlowNode) => void;
  highlightDecisionPoints?: boolean;
  onDecisionPointFocus?: (placeId: string | null) => void;
  arcRules?: ArcRules;
}) {
    const [nodes, setNodes] = useState<OcpnFlowNode[]>([]);
    const [edges, setEdges] = useState<ArcFlowEdge[]>([]);
    const [objectTypes, setObjectTypes] = useState<OcpnObjectType[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [decisionPointIds, setDecisionPointIds] = useState<Set<string>>(new Set());
    const [focusedId, setFocusedId] = useState<string | null>(null);

    // Rebuild the drawing whenever another model is selected
    useEffect(() => {
        let cancelled = false;
        setError(null);

        (async () => {
            // 1. Check the saved JSON is a valid OC Petri Net
            const parsed = parseOcpnModelFile(model);
            if (parsed.ok === false) {
                if (!cancelled) setError(parsed.error);
                return;
            }
            // 2. Turn it into nodes and arcs
            const flow = modelToFlow(parsed.model);
            // 3. Use saved positions if every node has one, otherwise lay it out
            const positioned =
                parsed.model.places.every((p) => p.position) &&
                parsed.model.transitions.every((t) => t.position);
            const laidOut = positioned ? flow.nodes : await layoutOcpn(flow.nodes, flow.edges);
            // 4. Add the colours per object type
            const display = toDisplay({ ...flow, nodes: laidOut });
            // 5. Mark the decision points with an orange ring
            const decisionPoints = highlightDecisionPoints
                ? findDecisionPoints(display.nodes, display.edges)
                : new Set<string>();
            const marked = display.nodes.map((node) => {
                if (!decisionPoints.has(node.id) || !isPlaceNode(node)) return node;
                const color = node.data.color;
                const tintCenter = !node.data.initial && !node.data.final;
                return {
                    ...node,
                    className:
                        "rounded-full cursor-pointer transition-shadow duration-150 " +
                        "shadow-[0_0_0_7px_var(--dp-halo)] hover:shadow-[0_0_0_11px_var(--dp-halo-hover)]"  +
                        (tintCenter ? " [&>div>div:first-child]:bg-[var(--dp-fill)]!" : ""),
                    style: {
                        "--dp-halo": `color-mix(in srgb, ${color} 30%, transparent)`,
                        "--dp-halo-hover": `color-mix(in srgb, ${color} 45%, transparent)`,
                        "--dp-fill": `color-mix(in srgb, ${color} 30%, white)`,
                    } as React.CSSProperties,
                };
            }) as OcpnFlowNode[];


            if (!cancelled) {
                setNodes(marked);
                setEdges(display.edges);
                setObjectTypes(flow.objectTypes);
                setDecisionPointIds(decisionPoints);
                setFocusedId(null);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [model, highlightDecisionPoints]);

    const onNodesChange = useCallback(
        (changes: NodeChange<OcpnFlowNode>[]) =>
            setNodes((current) => applyNodeChanges(changes, current) as OcpnFlowNode[]),
        []
    );

    // When a decision point is focused, fade everything else
    const shownNodes = useMemo(
        () =>
            focusedId === null
                ? nodes
                : nodes.map((node) => {
                      // A transition the rules lead to: keep it visible
                      if (arcRules?.byTransition[node.id] !== undefined) return node;
                      // The focused decision point: a bit less transparent
                      if (node.id === focusedId && isPlaceNode(node)) {
                          const color = node.data.color;
                          return {
                              ...node,
                              style: {
                                  ...node.style,
                                  "--dp-halo": mix(color, 70, "transparent"),
                                  "--dp-halo-hover": mix(color, 70, "transparent"),
                                  "--dp-fill": mix(color, 70, "white"),
                              } as React.CSSProperties,
                          };
                      }
                      // Everything else: faded
                      return { ...node, style: { ...node.style, opacity: FADED_OPACITY } };
                  }),
        [nodes, focusedId, arcRules]
    );
    const shownEdges = useMemo(
        () =>
            edges.map((edge): ArcFlowEdge | RuleArcFlowEdge => {
                // An arc from the decision point with rules: draw it with its rules, not faded
                const rules =
                    arcRules && edge.source === arcRules.placeId
                        ? arcRules.byTransition[edge.target]
                        : undefined;
                if (rules) {
                    return { ...edge, type: "ruleArc", data: { ...edge.data!, rules } };
                }
                if (focusedId === null) return edge;
                return { ...edge, style: { ...edge.style, opacity: FADED_OPACITY } };
            }),
        [edges, focusedId, arcRules]
    );

    // Clicking a decision point focuses it; clicking it again un-focuses it
    const handleNodeClick = (node: OcpnFlowNode) => {
        if (decisionPointIds.has(node.id)) {
            const next = focusedId === node.id ? null : node.id;
            setFocusedId(next);
            onDecisionPointFocus?.(next);
        }
        onNodeClick?.(node);
    };

    if (error) {
        return (
            <div className="h-full flex items-center justify-center text-sm text-destructive">
                Could not show this model: {error}
            </div>
        );
    }

    // 5. Draw it
    return (
        <div className="flex h-full flex-col">
            {objectTypes.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
                    {objectTypes.map((type) => (
                        <span key={type.name} className="flex items-center gap-1 text-xs text-muted-foreground">
                            <span
                                className="inline-block h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: type.color }}
                            />
                            {type.name}
                        </span>
                    ))}
                </div>
            )}

            <div className="min-h-0 flex-1">
                <ReactFlow
                    nodes={shownNodes}
                    edges={shownEdges}
                    nodeTypes={nodeTypes}
                    edgeTypes={viewerEdgeTypes}
                    onNodesChange={onNodesChange}
                    onNodeClick={(_event, node) => handleNodeClick(node as OcpnFlowNode)}
                    onPaneClick={() => {setFocusedId(null); onDecisionPointFocus?.(null);}}
                    fitView
                    nodesConnectable={false}
                    minZoom={0.1}
                    proOptions={{ hideAttribution: true }}
                    connectionMode={ConnectionMode.Loose}
                >
                    <Background variant={BackgroundVariant.Dots} gap={18} size={1.4} color="#CBD5E1" />
                    <Controls showInteractive={false} />
                </ReactFlow>
            </div>
        </div>
    );
}