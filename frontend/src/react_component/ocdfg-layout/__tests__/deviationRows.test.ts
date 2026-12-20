import { describe, expect, it } from 'vitest';

import { deviationRows, listActivities, MAX_LISTED_ACTIVITIES } from '../deviationRows';

describe('listActivities', () => {
  it('lists up to four names as they are', () => {
    expect(listActivities(['a', 'b', 'c', 'd'])).toBe('a, b, c, d');
    expect(MAX_LISTED_ACTIVITIES).toBe(4);
  });

  it('caps a longer list with "+N more"', () => {
    expect(listActivities(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c, d +2 more');
  });
});

describe('deviationRows', () => {
  it('names what the model required for a model move', () => {
    expect(
      deviationRows('Container', { kind: 'modelMove', objects: 1921, events: 0, skippedNodes: ['RescheduleContainer'] }),
    ).toEqual([
      { label: 'Deviation', value: 'Model move' },
      { label: 'Object type', value: 'Container' },
      { label: 'Model required', value: 'RescheduleContainer' },
      { label: 'Objects that skipped it', value: (1921).toLocaleString() },
    ]);
  });

  it('names what the log recorded for a log move, with object and event counts', () => {
    expect(
      deviationRows('Container', { kind: 'logMove', objects: 10, events: 12, activities: ['a', 'b', 'c', 'd', 'e'] }),
    ).toEqual([
      { label: 'Deviation', value: 'Log move' },
      { label: 'Object type', value: 'Container' },
      { label: 'Log recorded', value: 'a, b, c, d +1 more' },
      { label: 'Objects affected', value: '10' },
      { label: 'Events', value: '12' },
    ]);
  });

  it('leaves the activity row out when the payload has none', () => {
    const rows = deviationRows('item', { kind: 'logMove', objects: 2, events: 2 });
    expect(rows.map((r) => r.label)).toEqual(['Deviation', 'Object type', 'Objects affected', 'Events']);
  });
});
