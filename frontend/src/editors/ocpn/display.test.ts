import { describe, expect, it } from 'vitest';

import { modelToFlow } from './model';
import { recolorTypes, toDisplay } from './display';
import { isPlaceNode, type PlaceFlowNode } from './types';
import type { OcpnModelFile } from '@/editors/shared/model-types';

const model = {
  objectTypes: [{ name: 'orders' }, { name: 'items' }],
  places: [
    { id: 'p1', objectType: 'orders' },
    { id: 'p2', objectType: 'items' },
  ],
  transitions: [{ id: 't1', label: 'confirm order' }],
  arcs: [
    { source: 'p1', target: 't1' },
    { source: 'p2', target: 't1' },
  ],
} as unknown as OcpnModelFile;

function displayed() {
  const flow = modelToFlow(model);
  return { ...flow, ...toDisplay(flow) };
}

describe('recolorTypes', () => {
  it('draws places, arcs and type dots in the given colors', () => {
    const net = recolorTypes(displayed(), { orders: '#111111', items: '#222222' });
    expect(net.objectTypes.map((t) => t.color)).toEqual(['#111111', '#222222']);
    const places = net.nodes.filter(isPlaceNode) as PlaceFlowNode[];
    expect(places.map((p) => p.data.color)).toEqual(['#111111', '#222222']);
    expect(net.edges.map((e) => e.data?.color)).toEqual(['#111111', '#222222']);
    const transition = net.nodes.find((n) => n.id === 't1')!;
    expect((transition.data as { typeDotColors: string[] }).typeDotColors).toEqual(['#111111', '#222222']);
  });

  it('keeps the colors of types it gets none for', () => {
    const before = displayed();
    const net = recolorTypes(before, { items: '#222222' });
    expect(net.objectTypes[0].color).toBe(before.objectTypes[0].color);
  });

  it('returns the same net when nothing changes, so the canvas keeps its view', () => {
    const before = displayed();
    const same = Object.fromEntries(before.objectTypes.map((t) => [t.name, t.color]));
    expect(recolorTypes(before, same)).toBe(before);
  });
});
