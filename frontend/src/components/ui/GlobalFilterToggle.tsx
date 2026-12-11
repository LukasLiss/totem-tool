import React from 'react';
import { Filter, Globe2 } from 'lucide-react';
import { filterPillBox } from '@/components/ui/filterPillsOnHover';

const stopPointerDown = (e: React.PointerEvent) => e.stopPropagation();

interface GlobalFilterToggleProps {
  filterEnabled: boolean;
  onToggle: () => void;
  stopPropagation?: boolean;
  /**
   * Only the icon, without the pill: shown when the filter is off (the
   * exception), taking no room when it is on. For a dashboard that shows its
   * pills on hover only (see WidgetTitle).
   */
  quiet?: boolean;
}

/** On: filled in the widget title's font color. Off: a faint outline, struck through. */
const ON_COLORS = {
  backgroundColor: 'var(--foreground)',
  borderColor: 'var(--foreground)',
  color: 'var(--background)',
} as const;
const OFF_COLORS = {
  backgroundColor: 'transparent',
  borderColor: '#cbd5e1',
  color: '#94a3b8',
} as const;

/** Quiet: the pill's fill and outline gone, its icon left as it is. */
const QUIET_COLORS = { backgroundColor: 'transparent', borderColor: 'transparent' } as const;

export function GlobalFilterToggle({ filterEnabled, onToggle, stopPropagation = false, quiet = false }: GlobalFilterToggleProps) {
  return (
    <button
      onClick={onToggle}
      onPointerDown={stopPropagation ? stopPointerDown : undefined}
      title={filterEnabled ? 'Global filter active — click to disable' : 'Global filter off — click to enable'}
      style={{
        // On is the normal state: nothing to show while quiet.
        ...filterPillBox(quiet, filterEnabled),
        gap: 2,
        position: 'relative',
        ...(filterEnabled ? ON_COLORS : OFF_COLORS),
        ...(quiet && QUIET_COLORS),
      }}
    >
      <Filter size={12} strokeWidth={2.5} className="shrink-0" />
      <Globe2 size={10} strokeWidth={2} className="shrink-0" />
      {!filterEnabled && (
        <svg
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          <line x1="10" y1="90" x2="90" y2="10" stroke="currentColor" strokeWidth="10" />
        </svg>
      )}
    </button>
  );
}
