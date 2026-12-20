/**
 * Activities about to drop out (the event-type slider's preview, while it is
 * dragged): they and their arcs are greyed out on both canvases, the lanes
 * and the metro map, until the filter is applied (DroppedGroup).
 */
import type { CSSProperties } from 'react';
import { FOCUS_FADE } from './hoverFocus';

export const DROPPED_OPACITY = 0.3;
/** Grey, softly (as the hover fade). */
export const DROPPED_STYLE: CSSProperties = { ...FOCUS_FADE, filter: 'grayscale(1)' };

/** An arc drops out with either of its activities. */
export function dropsArc(dropped: ReadonlySet<string> | null | undefined, arc: { source: string; target: string }): boolean {
  return dropped != null && dropped.size > 0 && (dropped.has(arc.source) || dropped.has(arc.target));
}
