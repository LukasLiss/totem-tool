import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_FREQUENCY_PARAM,
  encodeActivityFrequency,
  keptActivities,
  parseActivityFrequency,
  resolveActivityFrequency,
} from './activityFrequency';
import { getEffectiveFilterConfig } from '@/store/filterStore';

const counts = { A: 100, B: 80, C: 50, D: 50, E: 10 };

describe('keptActivities', () => {
  it('keeps the share of activities, the most frequent first, rounded up', () => {
    expect(keptActivities(counts, 40).sort()).toEqual(['A', 'B']);
    expect(keptActivities(counts, 41).sort()).toEqual(['A', 'B', 'C', 'D']); // 2.05 → 3, tie with D
  });

  it('keeps ties together', () => {
    // 60% of 5 = 3: C is third, D as frequent as C stays as well.
    expect(keptActivities(counts, 60).sort()).toEqual(['A', 'B', 'C', 'D']);
  });

  it('keeps at least the most frequent activity, and everything at 100%', () => {
    expect(keptActivities(counts, 0)).toEqual(['A']);
    expect(keptActivities(counts, 100).sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(keptActivities({}, 50)).toEqual([]);
  });

  it('keeps a whole tie at the top at 0%', () => {
    expect(keptActivities({ X: 5, Y: 5, Z: 1 }, 0).sort()).toEqual(['X', 'Y']);
  });
});

describe('resolveActivityFrequency', () => {
  const entry = encodeActivityFrequency({ share: 60, keep: ['A', 'B', 'C', 'D'] });

  it('leaves params without an entry alone', () => {
    const params = { activities: 'A,B' };
    expect(resolveActivityFrequency(params)).toEqual({ params, noResults: false });
  });

  it('turns the entry into the activities list when the user set none', () => {
    const { params, noResults } = resolveActivityFrequency({ after: '1', [ACTIVITY_FREQUENCY_PARAM]: entry });
    expect(noResults).toBe(false);
    expect(params).toEqual({ after: '1', activities: 'A,B,C,D' });
  });

  it("keeps the user's own activities as far as the entry keeps them", () => {
    const { params } = resolveActivityFrequency({ activities: 'B,E', [ACTIVITY_FREQUENCY_PARAM]: entry });
    expect(params).toEqual({ activities: 'B' });
  });

  it('reports no results when nothing is left', () => {
    expect(resolveActivityFrequency({ activities: 'E', [ACTIVITY_FREQUENCY_PARAM]: entry }).noResults).toBe(true);
  });

  it('drops an unreadable entry', () => {
    expect(resolveActivityFrequency({ activities: 'E', [ACTIVITY_FREQUENCY_PARAM]: 'nonsense' })).toEqual({
      params: { activities: 'E' },
      noResults: false,
    });
    expect(parseActivityFrequency('{"share":"x"}')).toBeNull();
  });

  it('is resolved by getEffectiveFilterConfig, so the backend never sees the entry', () => {
    const config = getEffectiveFilterConfig({ [ACTIVITY_FREQUENCY_PARAM]: entry }, false);
    expect(config.params).toEqual({ activities: 'A,B,C,D' });
    expect(config._noResults).toBe(false);
  });
});
