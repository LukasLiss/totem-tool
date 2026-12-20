import { describe, expect, it } from 'vitest';

import type { OcpnModelFile } from '@/editors/shared/model-types';
import { projectOcpnModel, toTotemAsset } from './shownModelAssets';

// order: p1 → place → p2; item: p3 → place, p3 → pick → p4; a lone transition without arcs.
const NET: OcpnModelFile = {
  format: 'ocpn',
  version: 1,
  name: 'net',
  objectTypes: [{ name: 'order' }, { name: 'item' }],
  places: [
    { id: 'p1', objectType: 'order', initial: true },
    { id: 'p2', objectType: 'order', final: true },
    { id: 'p3', objectType: 'item', initial: true },
    { id: 'p4', objectType: 'item', final: true },
  ],
  transitions: [
    { id: 'place', label: 'place order' },
    { id: 'pick', label: 'pick item' },
    { id: 'lone', label: null, silent: true },
  ],
  arcs: [
    { id: 'a1', source: 'p1', target: 'place' },
    { id: 'a2', source: 'place', target: 'p2' },
    { id: 'a3', source: 'p3', target: 'place' },
    { id: 'a4', source: 'p3', target: 'pick' },
    { id: 'a5', source: 'pick', target: 'p4' },
  ],
};

describe('projectOcpnModel', () => {
  it('keeps the net unchanged while no type is hidden', () => {
    expect(projectOcpnModel(NET, [])).toBe(NET);
  });

  it('drops a hidden type as the canvas hides it: its places, arcs and the transitions left without arcs', () => {
    const shown = projectOcpnModel(NET, ['item']);
    expect(shown.objectTypes).toEqual([{ name: 'order' }]);
    expect(shown.places.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(shown.arcs.map((a) => a.id)).toEqual(['a1', 'a2']);
    // "place" keeps its order arcs, "pick" had only item arcs, "lone" never had any.
    expect(shown.transitions.map((t) => t.id)).toEqual(['place', 'lone']);
  });
});

describe('toTotemAsset', () => {
  const discovered = {
    tempgraph: { nodes: ['order', 'item'] },
    type_relations: [['item', 'order']],
    all_event_types: ['place order', 'pick item'],
    object_type_to_event_types: { order: ['place order'], item: ['pick item', 'place order'] },
  };

  it('stores the relations and cardinalities the view drew, in the canonical totem schema', () => {
    const asset = toTotemAsset(
      discovered,
      ['item', 'order'],
      { I: [['order', 'item'], ['order', 'item']], D: [], P: [] },
      [
        { from: 'order', to: 'item', log_cardinality: '1..*', event_cardinality: null },
        { from: 'item', to: 'order', log_cardinality: '1', event_cardinality: '1' },
      ],
    );
    expect(asset.schema).toBe('totem');
    expect(asset.version).toBe(1);
    expect(asset.tempgraph).toEqual({ nodes: ['item', 'order'], D: [], Di: [], I: [['order', 'item']], Ii: [], P: [] });
    expect(asset.cardinalities).toEqual([
      { from: 'item', to: 'order', log_cardinality: '1', event_cardinality: '1' },
      { from: 'order', to: 'item', log_cardinality: '1..*', event_cardinality: 'None' },
    ]);
    expect(asset.type_relations).toEqual(discovered.type_relations);
    expect(asset.object_type_to_event_types).toEqual(discovered.object_type_to_event_types);
  });
});
