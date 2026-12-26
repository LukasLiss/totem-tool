import { getEffectiveFilterConfig, mergeFilterParamsIntersection } from '@/store/filterStore';

import { detailActivityRestriction } from './detailActivities';

export type DetailRequestConfig = {
  params: Record<string, string>;
  _skipGlobalFilter: boolean;
};

/**
 * The filter parameters an opened area's model is discovered with: the
 * area's object types and activities, within the local and the global filter.
 * `null` when nothing is left to show (every activity of the area is claimed
 * by a lower one, or the filters leave none of it).
 *
 * The area's restriction goes in as part of the local filter, so it is
 * intersected with the global one here. Left to the request interceptor, the
 * global filter's object types and activities would replace the area's.
 */
export function detailRequestConfig(
  area: { objectTypes: string[]; activities: string[] },
  detailedView: boolean,
  localFilterParams: Record<string, string> | undefined,
  filterEnabled: boolean,
): DetailRequestConfig | null {
  const local = localFilterParams ?? {};
  const activities = detailActivityRestriction(area, detailedView, local.activities);
  // An empty request parameter would mean "no restriction".
  if (area.objectTypes.length === 0 || activities?.length === 0) return null;

  const { merged, noResults } = mergeFilterParamsIntersection(local, {
    object_types: area.objectTypes.join(','),
    ...(activities ? { activities: activities.join(',') } : {}),
  });
  if (noResults) return null;

  const config = getEffectiveFilterConfig(merged, filterEnabled);
  if (config._noResults) return null;
  return { params: config.params ?? merged, _skipGlobalFilter: config._skipGlobalFilter };
}
