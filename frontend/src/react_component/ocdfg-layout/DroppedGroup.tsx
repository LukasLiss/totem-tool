import type { ReactNode } from 'react';
import { DROPPED_OPACITY, DROPPED_STYLE } from './dropped';

/** Wraps what drops out (dropped.ts) in a grey, faded group; the rest as it is. */
export function Dropped({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return (
    <g opacity={DROPPED_OPACITY} style={DROPPED_STYLE} data-dropped="">
      {children}
    </g>
  );
}
