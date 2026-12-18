import type { TooltipRow } from '../MetricTooltip';
import type { ArcDeviation } from './types';

/** At most this many activity names before the rest become "+N more". */
export const MAX_LISTED_ACTIVITIES = 4;

export function listActivities(names: readonly string[]): string {
  if (names.length <= MAX_LISTED_ACTIVITIES) return names.join(', ');
  return `${names.slice(0, MAX_LISTED_ACTIVITIES).join(', ')} +${names.length - MAX_LISTED_ACTIVITIES} more`;
}

/**
 * Tooltip rows for a deviation. The arc is anchored between the activities
 * that *did* match, so without naming the offending activity the picture only
 * says "something went wrong between these two" -- and for a log move that
 * activity may not even be drawn on this layer.
 */
export function deviationRows(type: string, deviation: ArcDeviation): TooltipRow[] {
  const rows: TooltipRow[] = [
    { label: 'Deviation', value: deviation.kind === 'logMove' ? 'Log move' : 'Model move' },
    { label: 'Object type', value: type },
  ];
  if (deviation.kind === 'modelMove') {
    if (deviation.skippedNodes?.length) {
      rows.push({ label: 'Model required', value: listActivities(deviation.skippedNodes) });
    }
    rows.push({ label: 'Objects that skipped it', value: deviation.objects.toLocaleString() });
  } else {
    if (deviation.activities?.length) {
      rows.push({ label: 'Log recorded', value: listActivities(deviation.activities) });
    }
    rows.push({ label: 'Objects affected', value: deviation.objects.toLocaleString() });
    rows.push({ label: 'Events', value: deviation.events.toLocaleString() });
  }
  return rows;
}
