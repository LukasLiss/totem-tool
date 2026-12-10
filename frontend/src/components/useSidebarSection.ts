/**
 * A section of the sidebar that unfolds (Dashboards, Analysis, Editor, …).
 *
 * - One section open at a time: opening one folds the others (the sidebar
 *   provides which one is open through SidebarSectionContext; without it,
 *   e.g. a section rendered alone in a test, each keeps its own state).
 * - In the collapsed icon strip, a section's icon opens the sidebar with that
 *   section unfolded, instead of folding the (hidden) section in or out.
 *   Expanded, the row folds and unfolds as before.
 */
import { createContext, useContext, useState, type MouseEvent } from "react";
import { useSidebar } from "@/components/ui/sidebar";

type SidebarSectionState = {
  /** The id of the unfolded section, or null when all are folded. */
  openSection: string | null;
  setOpenSection: (id: string | null) => void;
};

export const SidebarSectionContext = createContext<SidebarSectionState | null>(null);

export function useSidebarSection(id: string, defaultOpen = false) {
  const { state, isMobile, setOpen } = useSidebar();
  const shared = useContext(SidebarSectionContext);
  const [ownOpen, setOwnOpen] = useState(defaultOpen);

  const open = shared ? shared.openSection === id : ownOpen;
  const onOpenChange = (next: boolean) => {
    if (shared) {
      // Folding this one only clears it if it is still the open one.
      if (next) shared.setOpenSection(id);
      else if (shared.openSection === id) shared.setOpenSection(null);
    } else {
      setOwnOpen(next);
    }
  };

  /** For the section's CollapsibleTrigger button. */
  const onTriggerClick = (event: MouseEvent) => {
    if (isMobile || state !== "collapsed") return;
    // Keeps Radix's trigger from toggling the section: it is opened, not toggled.
    event.preventDefault();
    onOpenChange(true);
    setOpen(true);
  };

  return { open, onOpenChange, onTriggerClick };
}
