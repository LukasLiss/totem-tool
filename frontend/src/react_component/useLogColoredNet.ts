import { useMemo } from 'react';
import { recolorTypes } from '@/editors/ocpn/display';
import { useObjectTypeColors } from '@/hooks/useObjectTypeColors';
import type { OcpnNet } from './OcpnNetCanvas';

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
