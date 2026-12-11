/**
 * Whether a widget's filter pills (global and local filter, next to its
 * title) only show while the pointer is over the widget, set by the page: a
 * dashboard follows its own setting. False (no page decides, e.g. the
 * Overview and the Analysis view): always shown.
 */
import { createContext, type CSSProperties } from 'react';

export const FilterPillsOnHoverContext = createContext(false);

/** A pill's widest; only a bound for the width animation (pills are narrower). */
const PILL_MAX_WIDTH = 64;

/** Pill outline width (px) and padding (px), as the pills always had them. */
const BORDER = 1;
const PAD_Y = 3;
const PAD_X = 7;

/**
 * The box of a filter pill (fill and colors are each pill's own).
 *
 * Quiet (WidgetTitle, while the pills are hidden): a pill in its normal state
 * (`hidden`) takes no room at all, so it leaves no gap before the next one; a
 * shown icon keeps its pill's padding, so it stands where the pill will be.
 * Leaving quiet animates the hidden pill's width, padding and outline: on
 * hover it grows into place, with no jump.
 */
export function filterPillBox(quiet: boolean, hidden: boolean): CSSProperties {
  const gone = quiet && hidden;
  return {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    overflow: 'hidden',
    borderRadius: 9999,
    borderStyle: 'solid',
    borderWidth: gone ? 0 : BORDER,
    paddingTop: PAD_Y,
    paddingBottom: PAD_Y,
    paddingLeft: gone ? 0 : PAD_X,
    paddingRight: gone ? 0 : PAD_X,
    maxWidth: gone ? 0 : PILL_MAX_WIDTH,
    opacity: gone ? 0 : 1,
    cursor: 'pointer',
    transition: [
      'background-color',
      'border-color',
      'color',
      'opacity',
      'max-width',
      'padding',
      'border-width',
    ]
      .map((property) => `${property} 150ms ease`)
      .join(', '),
  };
}
