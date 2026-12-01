import { isPlaceNode, type ArcFlowEdge, type OcpnFlowNode } from "@/editors/ocpn/types";

/** Ids of the places that are in the preset of more than one transition. */
export function findDecisionPoints(nodes: OcpnFlowNode[], edges: ArcFlowEdge[]): Set<string> {
  const placeIds = new Set(nodes.filter(isPlaceNode).map((n) => n.id));

  // Count the outgoing arcs of each place (place → transition)
  const outgoing = new Map<string, number>();
  for (const edge of edges) {
    if (placeIds.has(edge.source)) {
      outgoing.set(edge.source, (outgoing.get(edge.source) ?? 0) + 1);
    }
  }
  
  // Keep the places with more than one
  const decisionPoints = new Set<string>();
  for (const [placeId, count] of outgoing) {
    if (count > 1) decisionPoints.add(placeId);
  }
  return decisionPoints;
}