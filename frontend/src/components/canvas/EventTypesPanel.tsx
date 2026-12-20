/**
 * The event type panel of the OC-DFGs, below the object type panel and in
 * its look: a slider that keeps the most frequent activities.
 *
 * Dragging only previews (`onPreview`: the view greys out the activities
 * that would drop out); letting go commits (`onCommit`), which the view
 * turns into the local filter's activity-frequency entry. Which activities a
 * share keeps is `keptActivities` (ties stay together).
 *
 * Open, it lists the activities with their counts, the most (or least)
 * frequent first; those the slider drops are greyed out as it moves. The
 * list can be folded away.
 *
 * Collapsed, the panel is a chip with the kept count when it filters.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, BarChart3, ChevronDown, ChevronRight, MoreHorizontal, X } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Slider } from '@/components/ui/slider';
import { keptActivities } from '@/lib/activityFrequency';
import {
  CANVAS_PANEL_SHELL,
  PANEL_CHIP_CHEVRON_CLASS,
  PANEL_CHIP_CLASS,
  PANEL_HEADER_CLASS,
  PANEL_ICON_BUTTON_CLASS,
  PANEL_TITLE_CLASS,
} from './panelHeader';

export interface EventTypesPanelProps {
  /** The committed share in percent; 100: every activity kept (no filter). */
  share: number;
  /** Frequency per activity, of the data without this filter; null while unknown. */
  counts: Record<string, number> | null;
  /** While dragging: the share under the thumb; null when the drag ends. */
  onPreview: (share: number | null) => void;
  /** On letting go (or a key press): the share to keep. */
  onCommit: (share: number) => void;
  /** The share is being matched to changed filters. */
  updating?: boolean;
  /** Called with the activity pointed at in the list, and null when the pointer leaves it. */
  onHighlight?: (activity: string | null) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /**
   * Open, take the width of the column it sits in (the object type panel's)
   * instead of its own, at least the panels' 220 px: dragging the slider
   * never changes the legend's width.
   */
  matchColumnWidth?: boolean;
  /**
   * Collapsed, at most as wide as the column (the open object type panel),
   * its text cut short if need be, so the chip never widens the legend.
   */
  chipWithinColumn?: boolean;
  testId?: string;
}

const TITLE = 'Event types';

export function EventTypesPanel({
  share,
  counts,
  onPreview,
  onCommit,
  updating = false,
  onHighlight,
  collapsed,
  onCollapsedChange,
  matchColumnWidth = false,
  chipWithinColumn = false,
  testId,
}: EventTypesPanelProps) {
  const [drag, setDrag] = useState<number | null>(null);
  const [listOpen, setListOpen] = useState(true);
  const [order, setOrder] = useState<'desc' | 'asc'>('desc');
  // The list goes away (folded, or the panel collapsed) under the pointer: no leave event comes, so the highlight ends here.
  const listShown = listOpen && !collapsed;
  useEffect(() => {
    if (!listShown) onHighlight?.(null);
  }, [listShown, onHighlight]);
  const value = drag ?? share;
  const total = counts ? Object.keys(counts).length : 0;
  const keptSet = useMemo(() => new Set(counts ? keptActivities(counts, value) : []), [counts, value]);
  const kept = keptSet.size;
  // The list: by count, the most or the least frequent first; equal counts by name.
  const ranked = useMemo(
    () =>
      counts
        ? Object.entries(counts).sort(
            (a, b) => (order === 'desc' ? b[1] - a[1] : a[1] - b[1]) || a[0].localeCompare(b[0]),
          )
        : [],
    [counts, order],
  );
  // More kept than the share asks for: a tie at the cut.
  const tie = total > 0 && kept > Math.max(1, Math.ceil((value / 100) * total - 1e-9));
  const filtering = share < 100;

  const stop = {
    onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
    onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
  };

  if (collapsed) {
    // Short, to fit beside the open object type panel: the kept count only; share and tie on hover.
    const detail = filtering ? (total > 0 ? ` · ${kept}/${total}` : ` · top ${Math.round(share)}%`) : '';
    const hover = filtering
      ? `Top ${Math.round(share)}%` +
        (total > 0 ? ` · ${kept} of ${total} activities kept` : '') +
        (tie ? ' (tie: ties kept together, every activity as frequent as the last one kept stays)' : '')
      : 'Show event types';
    const chip = (
      <button
        type="button"
        {...stop}
        onClick={() => onCollapsedChange(false)}
        title={hover}
        aria-label="Show event types"
        data-testid={testId}
        style={{ ...CANVAS_PANEL_SHELL, alignSelf: 'flex-start', maxWidth: '100%' }}
        className={PANEL_CHIP_CLASS}
      >
        <BarChart3 className="h-3 w-3 shrink-0 text-slate-500" />
        <span className="min-w-0 truncate tabular-nums">
          {TITLE}
          {detail && <span className="font-normal text-slate-500">{detail}</span>}
        </span>
        <ChevronDown className={PANEL_CHIP_CHEVRON_CLASS} />
      </button>
    );
    // Adds no width to the column (width 0), and takes at most its width.
    return chipWithinColumn ? <div style={{ width: 0, minWidth: '100%' }}>{chip}</div> : chip;
  }

  // One line, so the panel keeps its height; the tie explained on hover.
  const caption =
    total === 0
      ? 'No activities'
      : kept >= total
        ? `Keeps all ${total} activit${total === 1 ? 'y' : 'ies'}`
        : `Keeps ${kept} of ${total} activities${tie ? ' (tie)' : ''}`;
  const captionTitle = tie
    ? `${caption}: ties kept together, every activity as frequent as the last one kept stays`
    : caption;

  return (
    <div
      {...stop}
      data-testid={testId}
      style={{
        ...CANVAS_PANEL_SHELL,
        ...(matchColumnWidth ? { width: 0, minWidth: 'max(100%, 220px)' } : { minWidth: 220, maxWidth: 280 }),
        alignSelf: 'flex-start',
        display: 'flex',
        flexDirection: 'column',
        // May shrink to the room the legend column has; the list then scrolls.
        minHeight: 0,
      }}
    >
      <div className={PANEL_HEADER_CLASS}>
        <span className={PANEL_TITLE_CLASS}>{TITLE}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={PANEL_ICON_BUTTON_CLASS} title="More" aria-label={`${TITLE} options`}>
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!filtering} onSelect={() => onCommit(100)}>
              Keep all activities
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          type="button"
          className={PANEL_ICON_BUTTON_CLASS}
          onClick={() => onCollapsedChange(true)}
          title="Hide event types"
          aria-label="Hide event types"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="flex flex-col gap-2 px-3.5 pb-3 pt-2.5">
        <div className="flex items-baseline justify-between text-[13px] text-slate-700">
          <span>Most frequent</span>
          <span className="text-[12px] font-medium tabular-nums text-slate-900">{Math.round(value)}%</span>
        </div>
        <Slider
          min={0}
          max={100}
          step={1}
          value={[value]}
          disabled={total === 0}
          onValueChange={(values) => {
            const next = values?.[0] ?? 100;
            setDrag(next);
            onPreview(next);
          }}
          onValueCommit={(values) => {
            const next = values?.[0] ?? 100;
            setDrag(null);
            onCommit(next);
          }}
          thumbAriaLabel="Share of the most frequent activities to keep"
          className="[&_[data-slot=slider-track]]:h-1 [&_[data-slot=slider-track]]:bg-slate-200 [&_[data-slot=slider-range]]:bg-slate-600 [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-slate-600"
        />
        <div
          className="truncate text-[11px] leading-snug text-slate-500"
          title={updating ? undefined : captionTitle}
          data-testid={testId ? `${testId}-caption` : undefined}
        >
          {updating ? 'Matching the current filter…' : caption}
        </div>
      </div>
      {ranked.length > 0 && (
        <div className="flex shrink-0 items-center gap-1 border-t border-slate-100 py-1 pl-2 pr-2">
          <button
            type="button"
            onClick={() => setListOpen((o) => !o)}
            aria-expanded={listOpen}
            aria-label={listOpen ? 'Hide the activities' : 'Show the activities'}
            title={listOpen ? 'Hide the activities' : 'Show the activities'}
            className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-1 text-left text-[11px] font-medium text-slate-500 hover:bg-slate-100/70 hover:text-slate-800"
          >
            <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${listOpen ? 'rotate-90' : ''}`} />
            <span className="truncate">Activities</span>
          </button>
          {listOpen && (
            <button
              type="button"
              className={PANEL_ICON_BUTTON_CLASS}
              onClick={() => setOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
              aria-label={order === 'desc' ? 'Most frequent first: show the least frequent first' : 'Least frequent first: show the most frequent first'}
              title={order === 'desc' ? 'Most frequent first · click: least frequent first' : 'Least frequent first · click: most frequent first'}
              data-testid={testId ? `${testId}-order` : undefined}
            >
              {order === 'desc' ? <ArrowDownWideNarrow className="h-3.5 w-3.5" /> : <ArrowUpNarrowWide className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      )}
      {ranked.length > 0 && listOpen && (
        // Every activity, so the list keeps its length while dragging; dropped ones greyed out.
        <ul
          className="flex max-h-[392px] min-h-0 flex-col overflow-y-auto px-1.5 pb-1.5"
          aria-label="Activities by frequency"
          data-testid={testId ? `${testId}-list` : undefined}
        >
          {ranked.map(([activity, count]) => {
            const isKept = keptSet.has(activity);
            return (
              <li
                key={activity}
                data-activity={activity}
                data-kept={isKept ? '' : undefined}
                title={`${activity}: ${count.toLocaleString()}${isKept ? '' : ' · filtered out'}`}
                onMouseEnter={onHighlight ? () => onHighlight(activity) : undefined}
                onMouseLeave={onHighlight ? () => onHighlight(null) : undefined}
                className={`flex min-h-7 items-center gap-2 rounded-md px-2 ${onHighlight ? 'hover:bg-slate-100/70' : ''}`}
              >
                <span className={`min-w-0 flex-1 truncate text-[13px] ${isKept ? 'text-slate-700' : 'text-slate-400'}`}>
                  {activity}
                </span>
                <span className={`shrink-0 text-[11px] tabular-nums ${isKept ? 'text-slate-500' : 'text-slate-300'}`}>
                  {count.toLocaleString()}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default EventTypesPanel;
