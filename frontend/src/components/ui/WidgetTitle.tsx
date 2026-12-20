/**
 * The title of a dashboard card, the same on every card: the name (cut off
 * with an ellipsis when too long, the full name on hover), then the global
 * filter switch and the card's local filter when the host hands over their
 * handlers. On a dashboard set to it, those two only show as pills while the
 * pointer is over the card, or on touch screens after a tap on it
 * (FilterPillsOnHoverContext); meanwhile a filter
 * that differs from normal (global off, local set) shows just its icon.
 *
 * Canvas cards (the DFGs, the OCCN) draw `WidgetTitle` on the canvas, 16 px
 * from its top-left corner. Cards without a canvas put it into a
 * `WidgetHeader`, which places it at the same 16 px, so both read alike.
 */
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { FilterPillsOnHoverContext } from '@/components/ui/filterPillsOnHover';
import { GlobalFilterToggle } from '@/components/ui/GlobalFilterToggle';
import { LocalFilterDropdown } from '@/components/ui/LocalFilterDropdown';
import { cn } from '@/lib/utils';

export interface WidgetTitleProps {
  label: string;
  fileId?: number | string | null;
  filterEnabled?: boolean;
  /** Given: the title shows the global filter switch. */
  onToggleFilter?: () => void;
  localFilterParams?: Record<string, string>;
  /** Given: the title shows the local filter. */
  onLocalFilterChange?: (params: Record<string, string>) => void;
}

/**
 * Whether the dashboard card this element sits in is "hovered" (only tracked
 * when `track`): with a mouse, while the pointer is over it; on touch
 * screens, which have no hover, from a tap on it until a touch outside it or
 * the page scrolls. The tap counts once it is done (on its click), so the
 * pills growing can't move another pill under the finger: a tap on a quiet
 * filter icon works that filter right away.
 */
function useCardHovered(ref: RefObject<HTMLElement | null>, track: boolean): boolean {
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (!track) return;
    const card = ref.current?.closest<HTMLElement>('.grid-stack-item-content');
    if (!card) return;
    let lastPointer = 'mouse';
    const enter = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') setHovered(true);
    };
    const leave = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') setHovered(false);
    };
    const down = (e: PointerEvent) => {
      lastPointer = e.pointerType;
    };
    const tap = () => {
      if (lastPointer !== 'mouse') setHovered(true);
    };
    // A touch elsewhere (another card, the page) ends this card's turn.
    const downOutside = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && !card.contains(e.target as Node)) setHovered(false);
    };
    // So does scrolling the page; scrolling inside the card doesn't.
    const scroll = (e: Event) => {
      if (!card.contains(e.target as Node)) setHovered(false);
    };
    setHovered(card.matches(':hover'));
    card.addEventListener('pointerenter', enter);
    card.addEventListener('pointerleave', leave);
    card.addEventListener('pointerdown', down);
    card.addEventListener('click', tap);
    document.addEventListener('pointerdown', downOutside, true);
    document.addEventListener('scroll', scroll, true);
    return () => {
      card.removeEventListener('pointerenter', enter);
      card.removeEventListener('pointerleave', leave);
      card.removeEventListener('pointerdown', down);
      card.removeEventListener('click', tap);
      document.removeEventListener('pointerdown', downOutside, true);
      document.removeEventListener('scroll', scroll, true);
    };
  }, [ref, track]);
  return hovered;
}

export function WidgetTitle({
  label,
  fileId,
  filterEnabled = true,
  onToggleFilter,
  localFilterParams,
  onLocalFilterChange,
}: WidgetTitleProps) {
  const onHover = useContext(FilterPillsOnHoverContext);
  const pillsRef = useRef<HTMLSpanElement>(null);
  const cardHovered = useCardHovered(pillsRef, onHover);
  // Keyboard focus on a pill, not a click (a clicked button may keep focus).
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Quiet (the dashboard's setting, while nothing calls for the pills): no
  // pills, only the icon of a filter that differs from normal (global off,
  // local set), where its pill is; the pill forms around it on hover.
  const quiet = onHover && !cardHovered && !keyboardFocus && !menuOpen;

  return (
    <div
      className="-mt-1 flex min-h-[22px] min-w-0 items-center gap-1.5 text-left"
      style={{ fontFamily: 'var(--font-primary, Inter, sans-serif)' }}
    >
      {label && (
        <span className="truncate text-[15px] font-bold text-(--foreground)" title={label}>
          {label}
        </span>
      )}
      {(onToggleFilter || onLocalFilterChange) && (
        <span
          ref={pillsRef}
          className="flex shrink-0 items-center"
          // The space between the pills goes with a global pill that takes
          // no room (quiet and on), so a local icon sits right after the
          // title; it comes back as the pills grow on hover.
          style={{
            columnGap: quiet && filterEnabled && onToggleFilter ? 0 : 6,
            transition: 'column-gap 150ms ease',
          }}
          onFocus={(e) => setKeyboardFocus(e.target.matches(':focus-visible'))}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeyboardFocus(false);
          }}
        >
          {/* Clicks stay with the controls, so they start no canvas drag. */}
          {onToggleFilter && (
            <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={onToggleFilter} stopPropagation quiet={quiet} />
          )}
          {onLocalFilterChange && (
            <LocalFilterDropdown
              fileId={fileId}
              onFilterChange={onLocalFilterChange}
              value={localFilterParams}
              stopPropagation
              quiet={quiet}
              onOpenChange={setMenuOpen}
            />
          )}
        </span>
      )}
    </div>
  );
}

/**
 * The header row of a card without a canvas: the `WidgetTitle` 16 px from
 * the card's top-left corner and, on the right, the card's own controls
 * (`children`). The card must not pad its top itself (shadcn's `Card` does:
 * give it `pt-0 gap-0`).
 */
export function WidgetHeader({
  children,
  className,
  ...title
}: WidgetTitleProps & { children?: ReactNode; className?: string }) {
  return (
    <div
      data-testid="widget-header"
      className={cn(
        'relative z-10 flex flex-shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-card px-4 pt-4 pb-2',
        className,
      )}
    >
      <WidgetTitle {...title} />
      {children && <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>}
    </div>
  );
}
