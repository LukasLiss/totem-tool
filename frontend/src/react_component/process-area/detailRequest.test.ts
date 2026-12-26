import { afterEach, describe, expect, it } from 'vitest';

import { useFilterStore } from '@/store/filterStore';

import { detailRequestConfig } from './detailRequest';

const area = { objectTypes: ['Truck', 'Forklift'], activities: ['Weigh', 'Depart'] };
const initial = useFilterStore.getState();

function applyGlobal(type: 'activity' | 'object_types', include: string[]) {
  useFilterStore.setState({
    isApplied: true,
    appliedRules: [{ id: 'r', type, enabled: true, params: { include } }] as never,
  });
}

afterEach(() => useFilterStore.setState(initial, true));

describe('detailRequestConfig', () => {
  it('restricts to the area', () => {
    expect(detailRequestConfig(area, false, undefined, true)?.params).toEqual({
      object_types: 'Truck,Forklift',
      activities: 'Weigh,Depart',
    });
  });

  it('leaves the activities open in the detailed view', () => {
    expect(detailRequestConfig(area, true, undefined, true)?.params).toEqual({
      object_types: 'Truck,Forklift',
    });
  });

  it('keeps the area restriction under a global filter', () => {
    applyGlobal('activity', ['Depart', 'Load']);
    expect(detailRequestConfig(area, false, undefined, true)).toEqual({
      params: { object_types: 'Truck,Forklift', activities: 'Depart' },
      _skipGlobalFilter: true,
    });
    applyGlobal('object_types', ['Truck', 'Container']);
    expect(detailRequestConfig(area, false, undefined, true)?.params.object_types).toBe('Truck');
  });

  it('ignores the global filter when it is switched off', () => {
    applyGlobal('activity', ['Load']);
    expect(detailRequestConfig(area, false, undefined, false)?.params.activities).toBe('Weigh,Depart');
  });

  it('combines with the local filter', () => {
    const local = { after: '5', object_types: 'Truck', activities: 'Weigh' };
    expect(detailRequestConfig(area, false, local, true)?.params).toEqual({
      after: '5',
      object_types: 'Truck',
      activities: 'Weigh',
    });
  });

  it('is null when nothing is left', () => {
    expect(detailRequestConfig({ ...area, activities: [] }, false, undefined, true)).toBeNull();
    expect(detailRequestConfig(area, false, { activities: 'Load' }, true)).toBeNull();
    applyGlobal('activity', ['Load']);
    expect(detailRequestConfig(area, false, undefined, true)).toBeNull();
  });
});
