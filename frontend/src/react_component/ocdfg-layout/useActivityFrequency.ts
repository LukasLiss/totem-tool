/**
 * The event-type slider of the OC-DFGs: keeps the most frequent activities
 * through the local filter (see lib/activityFrequency for the entry).
 *
 * The share is taken of the activities left after the global filter and
 * the rest of the local filter (the user's own activities included), with
 * the frequencies the DFG shows on its nodes:
 *  - without an entry the shown graph is exactly that data, so its node
 *    frequencies are used;
 *  - with one, the graph lacks the dropped activities, so the counts come
 *    from `/api/new-ocdfg/activity-counts/` for the data without the entry.
 *    When that data changes (global filter, the rest of the local filter),
 *    the entry's activities are matched to the share again; meanwhile
 *    `pending` holds the DFG's request back, so the graph is computed once,
 *    for the right activities.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { getEffectiveFilterConfig, useFilterVersion } from '@/store/filterStore';
import {
  ACTIVITY_FREQUENCY_PARAM,
  encodeActivityFrequency,
  keptActivities,
  parseActivityFrequency,
  sameActivitySet,
  withoutActivityFrequency,
} from '@/lib/activityFrequency';
import type { LabGraph } from './types';

const EMPTY: Record<string, string> = {};

export interface ActivityFrequencyState {
  /** The committed share in percent (100 without an entry). */
  share: number;
  /** Frequency per activity of the data without the entry; null while loading. */
  counts: Record<string, number> | null;
  /** The entry is being matched to changed data: the DFG waits. */
  pending: boolean;
  /** Keep `share` percent (100 removes the entry). */
  commit: (share: number) => void;
}

export function useActivityFrequency({
  enabled,
  fileId,
  filterEnabled,
  localFilterParams,
  onLocalFilterChange,
  graph,
}: {
  /** Off: no slider (no log, given data, or no local filter to write to). */
  enabled: boolean;
  fileId?: number;
  filterEnabled: boolean;
  localFilterParams?: Record<string, string>;
  onLocalFilterChange?: (params: Record<string, string>) => void;
  /** The graph as shown, for the frequencies while there is no entry. */
  graph: LabGraph | null;
}): ActivityFrequencyState | null {
  const params = localFilterParams ?? EMPTY;
  const rawEntry = params[ACTIVITY_FREQUENCY_PARAM];
  const entry = useMemo(() => (enabled ? parseActivityFrequency(rawEntry) : null), [enabled, rawEntry]);
  const baseParams = useMemo(() => withoutActivityFrequency(params), [params]);
  const baseJson = JSON.stringify(baseParams);
  const filterVersion = useFilterVersion();
  const effectiveVersion = filterEnabled ? filterVersion : 0;
  const key = `${fileId}|${filterEnabled}|${effectiveVersion}|${baseJson}`;

  // Counts of the data without the entry: only fetched while there is one.
  const [loaded, setLoaded] = useState<{ key: string; counts: Record<string, number> | null } | null>(null);
  const needCounts = enabled && entry != null && fileId != null;
  useEffect(() => {
    if (!needCounts) return;
    const base = JSON.parse(baseJson) as Record<string, string>;
    const filterConfig = getEffectiveFilterConfig(Object.keys(base).length > 0 ? base : undefined, filterEnabled);
    if (filterConfig._noResults) {
      setLoaded({ key, counts: {} });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    axios
      .get<{ counts: Record<string, number> }>(`/api/new-ocdfg/activity-counts/?file_id=${fileId}`, {
        ...filterConfig,
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (!cancelled) setLoaded({ key, counts: data?.counts ?? {} });
      })
      .catch(() => {
        // Unknown: the entry stays as it is and the DFG goes ahead with it.
        if (!cancelled) setLoaded({ key, counts: null });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
    // `key` covers the file, the filter switch, the global filter's version and the base params.
  }, [needCounts, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const graphCounts = useMemo(() => {
    if (!graph) return null;
    const counts: Record<string, number> = {};
    for (const n of graph.nodes) if (n.kind === 'activity') counts[n.id] = n.frequency;
    return counts;
  }, [graph]);

  const fresh = loaded != null && loaded.key === key;
  const counts = !enabled ? null : entry ? (fresh ? loaded.counts : null) : graphCounts;

  // With fresh counts: the activities the share keeps now.
  const matched = useMemo(() => {
    if (!entry || !fresh || !loaded.counts || Object.keys(loaded.counts).length === 0) return null;
    return keptActivities(loaded.counts, entry.share);
  }, [entry, fresh, loaded]);
  const stale = entry != null && matched != null && !sameActivitySet(matched, entry.keep);
  const pending = needCounts && (!fresh || stale);

  const onChangeRef = useRef(onLocalFilterChange);
  onChangeRef.current = onLocalFilterChange;
  const paramsRef = useRef(params);
  paramsRef.current = params;

  // Changed data: the entry follows its share.
  useEffect(() => {
    if (!stale || !entry || !matched) return;
    onChangeRef.current?.({
      ...paramsRef.current,
      [ACTIVITY_FREQUENCY_PARAM]: encodeActivityFrequency({ share: entry.share, keep: matched }),
    });
  }, [stale, entry, matched]);

  const commit = useCallback(
    (share: number) => {
      const change = onChangeRef.current;
      if (!change) return;
      const current = paramsRef.current;
      const rest = withoutActivityFrequency(current);
      if (share >= 100) {
        if (ACTIVITY_FREQUENCY_PARAM in current) change(rest);
        return;
      }
      if (!counts || Object.keys(counts).length === 0) return;
      const value = encodeActivityFrequency({ share: Math.round(share), keep: keptActivities(counts, share) });
      if (current[ACTIVITY_FREQUENCY_PARAM] === value) return;
      change({ ...rest, [ACTIVITY_FREQUENCY_PARAM]: value });
    },
    [counts],
  );

  if (!enabled) return null;
  return { share: entry ? entry.share : 100, counts, pending, commit };
}
