import { EdgeLabelRenderer, useInternalNode, type Edge, type EdgeProps } from "@xyflow/react";
import { ArcEdge } from "@/editors/ocpn/ArcEdge";
import { arcPathPoints, internalNodeBox } from "@/editors/ocpn/geometry";
import type { ArcEdgeData, ArcFlowEdge, OcpnFlowNode } from "@/editors/ocpn/types";
import type { DecisionRule } from "@/api/decisionPointApi";

/** The rules to draw: on the arcs from `placeId`, per target transition id. */
export type ArcRules = {
  placeId: string;
  byTransition: Record<string, DecisionRule[]>;
};

/** A normal OCPN arc that also carries the rules leading to its transition. */
export type RuleArcFlowEdge = Edge<ArcEdgeData & { rules: DecisionRule[] }, "ruleArc">;

const percent = (x: number) => `${Math.round(x * 100)}%`;

export function RuleArcEdge(props: EdgeProps<RuleArcFlowEdge>) {
  const sourceNode = useInternalNode<OcpnFlowNode>(props.source);
  const targetNode = useInternalNode<OcpnFlowNode>(props.target);
  const rules = props.data?.rules ?? [];

  // The middle of the arc, computed the same way ArcEdge draws it
  let middle: { x: number; y: number } | null = null;
  if (sourceNode && targetNode) {
    const points = arcPathPoints(
      internalNodeBox(sourceNode),
      sourceNode.type === "place",
      internalNodeBox(targetNode),
      targetNode.type === "place",
      props.data?.waypoints ?? []
    );
    const i = Math.floor((points.length - 1) / 2);
    middle = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
  }

  return (
    <>
      {/* The arc itself, exactly as everywhere else */}
      <ArcEdge {...(props as unknown as EdgeProps<ArcFlowEdge>)} />

      {middle && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan absolute max-w-64 rounded-md border bg-background/95 px-2 py-1 text-[10px] leading-snug shadow-sm"
            style={{
              transform: `translate(-50%, -50%) translate(${middle.x}px, ${middle.y}px)`,
              pointerEvents: "all",
            }}
          >
            {rules.length === 0 ? (
              <span className="text-muted-foreground">No rule leads here (never predicted)</span>
            ) : (
              rules.map((rule, index) => (
                <div key={index} className={index > 0 ? "mt-1 border-t pt-1" : undefined}>
                  {index > 0 && <span className="font-semibold text-muted-foreground">OR </span>}
                  <span className="font-semibold">IF </span>
                  {rule.conditions.length === 0 ? "always" : rule.conditions.join(" AND ")}
                  <span className="text-muted-foreground">
                    {" "}({rule.rows} rows, {percent(rule.confidence)})
                  </span>
                </div>
              ))
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}