// The net type and color hook of the OCPN canvas, split out of OcpnNetCanvas.tsx
// so that file exports only components (react-refresh/only-export-components).
import { useMemo } from 'react';

import type { ArcFlowEdge, OcpnFlowNode, OcpnObjectType } from '@/editors/ocpn/types';
import { recolorTypes } from '@/editors/ocpn/display';
import { useObjectTypeColors } from '@/hooks/useObjectTypeColors';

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
