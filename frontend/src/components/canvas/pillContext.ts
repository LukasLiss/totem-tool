/**
 * Whether the control pill stands upright (at the middle of the left or right
 * edge), for controls inside it that change their shape then, e.g. a slider
 * turning vertical. Kept apart from ControlPill.tsx, which exports components
 * only (Fast Refresh).
 */
import { createContext } from 'react';

export const PillVerticalContext = createContext(false);

/**
 * Whether the movable control pills on a page start collapsed, set by the
 * page: the Overview collapses them, the Analysis view shows them open, a
 * dashboard follows its own setting. Undefined (no page decides): each pill
 * starts as its viewer last left it, as before. Collapsing or opening a pill
 * by hand still works either way.
 */
export const PillStartCollapsedContext = createContext<boolean | undefined>(undefined);
