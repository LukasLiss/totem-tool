import React, { useCallback, useContext, useEffect, useRef, useState } from "react";
import axios from "axios";
import GridProvider from "../gridstack/lib/gridstackprovider"
import DashboardGrid from "../gridstack/lib/dashboard_grid";
import SidePanel from "../gridstack/lib/sidepanel";
import { clearDashboardClipboard } from "../gridstack/lib/dashboardClipboard";
import "../styles/grid_demo.css";
import {
  SidebarInset,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { Button } from "@/components/ui/button";
import GridContainer from "../gridstack/lib/grid_container";
import { useGrid } from "../gridstack/lib/gridContext";
import { saveLayout, getLayout } from "../api/componentsApi";
import {
  DashboardContext,
  type ViewMode,
} from "@/contexts/DashboardContext";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SelectedFileContext } from "../contexts/SelectedFileContext";
import { useGridMode } from '../gridstack/lib/gridContext';
import {
  Save, Pencil, X, Undo2, Redo2, Loader2, Settings2
} from "lucide-react"
import { useLayoutHistory } from "../gridstack/lib/useLayoutHistory";
import {
  getDashboardSettings,
  updateDashboardSettings,
  type DashboardSettings,
} from "../api/dashboardApi";
import { DashboardSettingsDialog } from "@/components/DashboardSettingsDialog";
import { toast } from "sonner"
import FilterChipStack from "@/components/FilterChipStack";
import CommandField from "@/components/CommandField";
import { useIsMobile } from "@/hooks/use-mobile";
import { useExampleProject } from "@/components/example-project/exampleProjectContext";
// Type-safe layout items
// Removed initialWidgets - grid starts empty now

/**
 * Fingerprint of a dashboard layout, used to spot unsaved edits.
 *
 * Only what edit mode actually manipulates — which widgets are on the grid and
 * where they sit. The rest of a saved component is deliberately ignored:
 *
 *  - `component_id` is minted fresh on every getLayout() call for widgets that
 *    carry none, because GridStack's save() hands back copies of its nodes and
 *    the id never sticks.
 *  - Component props are rewritten by the widgets themselves at runtime (a
 *    VariantsComponent re-publishes its leading object type after each render),
 *    so they change with no user edit behind them.
 *
 * Both would report a change where none was made, and a warning that cries
 * wolf is worse than no warning.
 */
type LayoutFingerprintItem = {
  component_name?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
};

const layoutFingerprint = (layout: LayoutFingerprintItem[]): string =>
  JSON.stringify(
    layout.map((item) => ({
      component_name: item.component_name,
      x: item.x,
      y: item.y,
      w: item.w,
      h: item.h,
    }))
  );

/**
 * Empty rows added below the last widget while one is dragged or resized, so
 * there is room to put it at the very bottom (gravity then pulls it up to
 * the widgets above).
 */
const EXTRA_DROP_ROWS = 4;

/** Typing in a field (a text box, a dialog) keeps ⌘Z / ⌘⇧Z for the text. */
const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

const DEFAULT_DASHBOARD_SETTINGS: DashboardSettings = {
  pills_collapsed: false,
  legends_collapsed: true,
  filter_pills_on_hover: true,
};

const GridContent: React.FC<{
  /** The open dashboard's own settings (edit mode: the settings button). */
  dashboardSettings: DashboardSettings;
  onApplyDashboardSettings: (settings: DashboardSettings) => Promise<boolean>;
}> = ({ dashboardSettings, onApplyDashboardSettings }) => {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { grid, getLayout: getGridLayout, loadLayout, placeLayoutItem, resetGrid } = useGrid();
  const {
    viewMode,
    setViewMode,
    registerNavigationGuard,
    registerUnsavedChangesProbe,
  } = useContext(DashboardContext);
  const { isEditMode, setIsEditMode } = useGridMode();
  const { requireOwnProject } = useExampleProject();
  // A phone shows the dashboard as one stacked column. Editing there would
  // save that column as the dashboard's layout, so it is view-only.
  const isMobile = useIsMobile();
  useEffect(() => {
    if (isMobile) setIsEditMode(false);
  }, [isMobile, setIsEditMode]);

  // Extract dashboard ID when in dashboard mode
  const selectedDashboard = viewMode.type === 'dashboard' ? viewMode.id : null;

  // A copied widget is placed within its own dashboard only; leaving edit
  // mode empties the clipboard too (see SidePanel).
  useEffect(() => {
    clearDashboardClipboard();
  }, [selectedDashboard]);

  // The layout as it was when edit mode was entered (or last saved). Null
  // while not editing. Everything below compares against this to decide
  // whether leaving edit mode would throw work away.
  const savedLayoutRef = useRef<string | null>(null);
  const getGridLayoutRef = useRef(getGridLayout);
  const loadLayoutRef = useRef(loadLayout);
  const resetGridRef = useRef(resetGrid);
  // Set while a confirmed navigation is being re-issued, so the guard we are
  // still registered with lets that one through.
  const allowNavigationRef = useRef(false);
  const [pendingNavigation, setPendingNavigation] = useState<ViewMode | null>(null);
  const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false);

  useEffect(() => {
    getGridLayoutRef.current = getGridLayout;
    loadLayoutRef.current = loadLayout;
    resetGridRef.current = resetGrid;
  });

  // A save on its way to the server: the layout it sends and its outcome.
  // Leaving edit mode meanwhile waits for it (see leaveAfterSave), so a
  // failed save keeps the editor open with the changes instead of losing them.
  const pendingSaveRef = useRef<{ fingerprint: string; done: Promise<boolean> } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const hasUnsavedChanges = useCallback(() => {
    if (savedLayoutRef.current === null) return false;
    return layoutFingerprint(getGridLayoutRef.current()) !== savedLayoutRef.current;
  }, []);

  /**
   * Leaving edit mode (X or another page) while a save of exactly what is on
   * screen is still running: wait for it, then `leave` if it was saved; if it
   * failed, stay (its error says so) with the changes still there. Returns
   * false when no such save is running, so the caller goes on as usual.
   */
  const leaveAfterSave = useCallback((leave: () => void): boolean => {
    const pending = pendingSaveRef.current;
    if (!pending || layoutFingerprint(getGridLayoutRef.current()) !== pending.fingerprint) return false;
    void pending.done.then((saved) => {
      if (saved) leave();
    });
    return true;
  }, []);

  // Whether entering edit mode closed gaps in the stored layout (see below).
  const compactedOnEnterRef = useRef(false);

  // Editing has gravity: a widget moves up as far as it can, so removing or
  // moving one closes the gap instead of leaving empty space behind (also
  // gaps left in the stored layout, closed when edit mode starts). Viewing
  // keeps float, so a dashboard shows exactly as stored. The unsaved-changes
  // check starts from the layout after that first closing, so merely
  // entering edit mode doesn't count as a change.
  useEffect(() => {
    if (isEditMode) {
      const before = layoutFingerprint(getGridLayoutRef.current());
      grid?.float(false);
      const after = layoutFingerprint(getGridLayoutRef.current());
      compactedOnEnterRef.current = before !== after;
      savedLayoutRef.current = after;
    } else {
      grid?.float(true);
      savedLayoutRef.current = null;
    }
  }, [isEditMode, grid]);

  // A few empty rows below the last widget, only while a widget is being
  // dragged or resized (on the grid, or in from the side panel): room to put
  // it at the very bottom, the way dragging to the top pushes the others
  // down. Gone again when it is let go; gravity has pulled everything up by
  // then.
  useEffect(() => {
    if (!grid) return;
    grid.updateOptions({ minRow: 0 });
    if (!isEditMode) return;
    // What is being moved: a widget on the grid ("drag"), its size
    // ("resize"), or a component from the side panel ("dragin"). Null when
    // nothing is.
    let mode: "drag" | "resize" | "dragin" | null = null;
    // The grid's current minimum rows; changed only when it has to (each
    // change makes the browser lay the page out again).
    let minRow = 0;
    const setMinRow = (rows: number) => {
      if (rows === minRow) return;
      minRow = rows;
      grid.updateOptions({ minRow: rows });
    };
    /** Keeps the drop rows below the widgets, also as a widget grows into them. */
    const keepDropRowsAhead = () => {
      const needed = grid.engine.getRow() + EXTRA_DROP_ROWS;
      if (needed > minRow) setMinRow(needed);
    };
    const showDropRows = (next: "drag" | "resize" | "dragin") => {
      if (mode) return;
      mode = next;
      keepDropRowsAhead();
    };
    const hideDropRows = () => {
      stopAutoScroll();
      if (!mode) return;
      mode = null;
      // After GridStack has placed the dropped widget (it does so on the
      // same pointer-up).
      window.setTimeout(() => setMinRow(0), 0);
    };

    // The dashboard scrolls when the pointer nears its top or bottom edge, so
    // rows below what is on screen can be reached. Dragging a widget on the
    // grid, GridStack does that itself; resizing doesn't scroll at all, and a
    // component dragged in from the side panel hangs off <body>, where
    // GridStack only knows the window to scroll. For those two, this does.
    // After each step GridStack is told the pointer position again (a mouse
    // move where it already is), so it works out the new size / drop spot
    // with the scrolled content right away.
    const EDGE = 64; // px from the edge where scrolling starts
    const MAX_SPEED = 18; // px per frame, right at the edge
    let pointer: { x: number; y: number } | null = null;
    let frame: number | null = null;
    const scrollArea = () => grid.el.closest<HTMLElement>("[data-dashboard-scroll]");
    const step = () => {
      frame = null;
      const area = scrollArea();
      if (!area || !pointer || !mode || mode === "drag") return;
      const { top, bottom } = area.getBoundingClientRect();
      let delta = 0;
      if (pointer.y > bottom - EDGE) delta = Math.min(1, (pointer.y - (bottom - EDGE)) / EDGE) * MAX_SPEED;
      else if (pointer.y < top + EDGE) delta = -Math.min(1, (top + EDGE - pointer.y) / EDGE) * MAX_SPEED;
      if (delta === 0) return;
      // The grid (and its squared background) stays a few rows ahead of the
      // widget growing into the scrolled-in space.
      if (delta > 0) keepDropRowsAhead();
      const before = area.scrollTop;
      area.scrollTop += delta;
      if (area.scrollTop !== before) {
        document.dispatchEvent(
          new MouseEvent("mousemove", { clientX: pointer.x, clientY: pointer.y, buttons: 1, bubbles: true }),
        );
      }
      frame = window.requestAnimationFrame(step);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!mode) return;
      pointer = { x: event.clientX, y: event.clientY };
      if (frame === null) frame = window.requestAnimationFrame(step);
    };
    function stopAutoScroll() {
      pointer = null;
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
    }
    // A widget on the grid: GridStack's own drag or resize start (resizing
    // the last widget needs the room below it just the same).
    grid.on("dragstart", () => showDropRows("drag"));
    grid.on("resizestart", () => showDropRows("resize"));
    // A component in the side panel: pressing on it starts its drag.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".sidepanel .grid-stack-item")) showDropRows("dragin");
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", hideDropRows, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", hideDropRows, true);
      stopAutoScroll();
      // Leaving the dashboard while editing: the provider has destroyed the
      // grid already (its cleanup runs before this one), and touching it then
      // threw, which blanked the whole page. Nothing is left to reset.
      if (!grid.el) return;
      grid.off("dragstart resizestart");
      grid.updateOptions({ minRow: 0 });
    };
  }, [isEditMode, grid]);

  // Undo / redo of moving, resizing, adding and removing widgets (arrows
  // next to Save; ⌘Z and ⌘⇧Z). Declared after the effect above, so its
  // history starts from the layout with the gaps already closed.
  const history = useLayoutHistory({
    grid,
    active: isEditMode,
    getLayout: getGridLayout,
    placeLayoutItem,
  });
  const historyRef = useRef(history);
  historyRef.current = history;

  useEffect(() => {
    if (!isEditMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || isTypingTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        historyRef.current.undo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        historyRef.current.redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isEditMode]);

  // While editing, a sidebar click has to ask before it drops the layout.
  useEffect(() => {
    if (!isEditMode || !registerNavigationGuard) return;
    registerNavigationGuard((next) => {
      if (allowNavigationRef.current || !hasUnsavedChanges()) return true;
      // Saving what is on screen right now: go once it is saved.
      const waiting = leaveAfterSave(() => {
        allowNavigationRef.current = true;
        setViewMode(next);
        allowNavigationRef.current = false;
      });
      if (waiting) return false;
      setPendingNavigation(next);
      setIsConfirmingDiscard(true);
      return false;
    });
    return () => registerNavigationGuard(null);
  }, [isEditMode, registerNavigationGuard, hasUnsavedChanges, leaveAfterSave, setViewMode]);

  // Lets the sidebar's Export say when it is about to write the last saved
  // layout rather than what is on screen.
  useEffect(() => {
    if (!isEditMode || !registerUnsavedChangesProbe) return;
    registerUnsavedChangesProbe(hasUnsavedChanges);
    return () => registerUnsavedChangesProbe(null);
  }, [isEditMode, registerUnsavedChangesProbe, hasUnsavedChanges]);

  const setViewModeRef = useRef(setViewMode);
  useEffect(() => {
    setViewModeRef.current = setViewMode;
  });

  useEffect(() => {
    // Set when another dashboard is opened before this load answers, so a
    // late "not found" cannot throw the user off the one they moved on to.
    let superseded = false;

    const loadSelectedDashboard = async () => {

      // Completely reset the grid instance
      resetGridRef.current();

      if (!selectedDashboard) {
        return;
      }
      
      try {
        const response = await getLayout(selectedDashboard);
        
        if (Array.isArray(response) && response.length > 0) {
          // Small delay to ensure grid is fully initialized after reset
          setTimeout(() => loadLayoutRef.current(response), 50);
        }
      } catch (err) {
        if (superseded) return;
        // Not found: deleted (e.g. in another tab) or no longer in one of the
        // user's projects. There is nothing to show or save, so leave it,
        // forced past the unsaved-changes guard like deleting the open one.
        if (axios.isAxiosError(err) && err.response?.status === 404) {
          toast.error("This dashboard no longer exists");
          setViewModeRef.current({ type: "overview" }, { force: true });
          return;
        }
        toast.error("Dashboard layout could not be loaded");
      }
    };

    loadSelectedDashboard();
    return () => {
      superseded = true;
    };
    // Only a different dashboard should tear the grid down and rebuild it.
  }, [selectedDashboard]);

  /** Saves what is on screen; resolves to whether it was saved. */
  const handleSave = async (): Promise<boolean> => {
    if (!selectedDashboard) {
      toast.error("No dashboard selected!");
      return false;
    }
    const layout = getGridLayout();
    const fingerprint = layoutFingerprint(layout);
    const done = (async () => {
      try {
        await saveLayout(selectedDashboard, layout);
        savedLayoutRef.current = fingerprint;
        // Stored now as it is on screen, gaps closed.
        compactedOnEnterRef.current = false;
        toast.success("Layout saved!");
        return true;
      } catch {
        toast.error("Save failed!");
        return false;
      }
    })();
    const pending = { fingerprint, done };
    pendingSaveRef.current = pending;
    setIsSaving(true);
    const saved = await done;
    if (pendingSaveRef.current === pending) {
      pendingSaveRef.current = null;
      setIsSaving(false);
    }
    return saved;
  };

  /**
   * Throw away the unsaved edits by reloading the dashboard as stored.
   * `loadLayout` clears the grid itself, so this must not reset it first —
   * resetting empties the container GridStack renders into and the widgets
   * then fail to come back.
   */
  const reloadSavedLayout = useCallback(async () => {
    if (!selectedDashboard) {
      resetGridRef.current();
      return;
    }
    try {
      const response = await getLayout(selectedDashboard);
      loadLayoutRef.current(Array.isArray(response) ? response : []);
    } catch {
      toast.error("Dashboard layout could not be reloaded");
    }
  }, [selectedDashboard]);

  const requestExitEditMode = () => {
    if (!hasUnsavedChanges()) {
      setIsEditMode(false);
      // Entering edit mode closed gaps of the stored layout, but nothing was
      // saved: show the dashboard as stored again.
      if (compactedOnEnterRef.current) {
        compactedOnEnterRef.current = false;
        void reloadSavedLayout();
      }
      return;
    }
    // Saving what is on screen right now: close once it is saved.
    if (leaveAfterSave(() => setIsEditMode(false))) return;
    setPendingNavigation(null);
    setIsConfirmingDiscard(true);
  };

  const keepEditing = () => {
    setIsConfirmingDiscard(false);
    setPendingNavigation(null);
  };

  const discardChanges = () => {
    setIsConfirmingDiscard(false);
    setIsEditMode(false);
    const next = pendingNavigation;
    setPendingNavigation(null);

    if (next) {
      // The grid unmounts with the view, so there is nothing to reload.
      allowNavigationRef.current = true;
      setViewMode(next);
      allowNavigationRef.current = false;
      return;
    }
    void reloadSavedLayout();
  };

  /**
   * Save, then leave: to the page that was clicked, or out of edit mode. If
   * the save fails the dialog stays open (the error toast says so) and the
   * changes stay on screen.
   */
  const saveAndLeave = async () => {
    if (!(await handleSave())) return;
    setIsConfirmingDiscard(false);
    setIsEditMode(false);
    const next = pendingNavigation;
    setPendingNavigation(null);
    if (next) {
      allowNavigationRef.current = true;
      setViewMode(next);
      allowNavigationRef.current = false;
    }
  };

  return (
    // Fills the page's content area (as tall as the window, see
    // ProcessOverview) as its flex child: the top bar stays, only the grid
    // below it scrolls.
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-3 px-4 p-2 border-b bg-background" style={{ minHeight: 60 }}>
        {/* Phones only: there the sidebar is a drawer with no icon strip.
            From md up, the logo in the sidebar opens it. */}
        <SidebarTrigger className="shrink-0 md:hidden" style={{ width: 36, height: 36 }} />
        <div className="w-px h-7 bg-border shrink-0 md:hidden" />
        <div className="flex-1 overflow-x-auto">
          <FilterChipStack />
        </div>
        <CommandField />
        {isEditMode ? (
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSettingsOpen(true)}
              title="Dashboard settings"
            >
              <Settings2 />
              <span className="sr-only">Dashboard settings</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={history.undo}
              disabled={!history.canUndo}
              title="Undo (⌘Z)"
            >
              <Undo2 />
              <span className="sr-only">Undo</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={history.redo}
              disabled={!history.canRedo}
              title="Redo (⌘⇧Z)"
            >
              <Redo2 />
              <span className="sr-only">Redo</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleSave}
              disabled={isSaving}
              title={isSaving ? "Saving…" : "Save layout"}
            >
              {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
              <span className="sr-only">{isSaving ? "Saving…" : "Save layout"}</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={requestExitEditMode}
              title="Leave edit mode"
            >
              <X />
              <span className="sr-only">Leave edit mode</span>
            </Button>
          </>
        ) : isMobile ? null : (
          <Button
            variant="ghost"
            size="icon"
            // In an example project: add it to the user's projects first.
            onClick={() => requireOwnProject(() => setIsEditMode(true))}
            title="Edit dashboard"
          >
            <Pencil />
            <span className="sr-only">Edit dashboard</span>
          </Button>
        )}

      </div>
      <div className="flex min-h-0 flex-row flex-grow overflow-hidden">
        {/* The dashboard's scroll area (data-dashboard-scroll). The wrapper
            inside gets no overflow of its own (it never scrolls), so
            GridStack, looking for the nearest `overflow: auto` element,
            finds this one: dragging scrolls it, resizing accounts for its
            scroll. */}
        <div className="min-h-0 flex-grow overflow-auto" data-dashboard-scroll="">
          {/* p-2 plus the widgets' own 8 px margin: 16 px from the page's
              edges, as the overview page's p-4. The canvas (grey, or the
              edit pattern) is drawn here rather than on the grid, so it
              covers that strip too (see .dashboard-canvas). */}
          <GridContainer className={`dashboard-canvas flex-grow p-2${isEditMode ? " editing" : ""}`}>
            <DashboardGrid />
          </GridContainer>
        </div>
        {isEditMode ? <SidePanel /> : null}
      </div>

      <DashboardSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={dashboardSettings}
        onApply={onApplyDashboardSettings}
      />

      <Dialog
        open={isConfirmingDiscard}
        onOpenChange={(open) => {
          if (!open) keepEditing();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save layout changes?</DialogTitle>
            <DialogDescription>
              This dashboard has layout changes that have not been saved.
              {pendingNavigation
                ? " Save them before you go, or leave without them."
                : " Save them before leaving edit mode, or discard them."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={keepEditing} disabled={isSaving}>
              Keep editing
            </Button>
            <Button variant="destructive" onClick={discardChanges} disabled={isSaving}>
              Discard changes
            </Button>
            <Button onClick={() => void saveAndLeave()} disabled={isSaving}>
              {isSaving ? "Saving…" : "Save and leave"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

const Grid: React.FC = () => {
  const { selectedFile } = useContext(SelectedFileContext); // 👈 ADD THIS
  const { viewMode } = useContext(DashboardContext);
  const dashboardId = viewMode.type === 'dashboard' ? viewMode.id : null;

  // The open dashboard's own settings. Until they are loaded the widgets'
  // pills start as before (undefined: no page default).
  const [settings, setSettings] = useState<{ id: number; value: DashboardSettings } | null>(null);
  useEffect(() => {
    if (!dashboardId) return;
    let cancelled = false;
    getDashboardSettings(dashboardId)
      .then((value) => {
        if (!cancelled) setSettings({ id: dashboardId, value });
      })
      .catch(() => {
        // Not fatal: the dashboard shows with the defaults.
        if (!cancelled) setSettings({ id: dashboardId, value: DEFAULT_DASHBOARD_SETTINGS });
      });
    return () => {
      cancelled = true;
    };
  }, [dashboardId]);
  const current = settings && settings.id === dashboardId ? settings.value : null;

  const applySettings = useCallback(
    async (next: DashboardSettings) => {
      if (!dashboardId) return false;
      try {
        const stored = await updateDashboardSettings(dashboardId, next);
        setSettings({ id: dashboardId, value: stored });
        toast.success("Dashboard settings saved");
        return true;
      } catch {
        toast.error("Dashboard settings could not be saved");
        return false;
      }
    },
    [dashboardId],
  );

  return (
  // Limited to the page's content area (min-h-0): by default a flex child
  // grows to its content, and the whole dashboard would be taller than the
  // window — then the bar scrolls away with it instead of the grid scrolling.
  <SidebarInset className="min-h-0 overflow-hidden">
    <GridProvider
      selectedFile={selectedFile}
      dashboardId={dashboardId}
      pillsCollapsed={current?.pills_collapsed}
      legendsCollapsed={current?.legends_collapsed}
      // Not known yet while the settings load: hidden, as the default is.
      filterPillsOnHover={current?.filter_pills_on_hover ?? DEFAULT_DASHBOARD_SETTINGS.filter_pills_on_hover}
    >
      <GridContent
        dashboardSettings={current ?? DEFAULT_DASHBOARD_SETTINGS}
        onApplyDashboardSettings={applySettings}
      />
    </GridProvider>
  </SidebarInset>
  );
};

export default Grid;
