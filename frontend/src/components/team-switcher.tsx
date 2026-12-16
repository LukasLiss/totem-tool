"use client"

import { useState, useEffect, useContext, useCallback } from "react";
import { ChevronsUpDown, Plus } from "lucide-react"
import { TotemLogo } from "@/components/TotemLogo"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { SelectedFileContext } from "../contexts/SelectedFileContext.tsx";
import { getUserFiles } from "../api/fileApi"
import { useNavigate } from "react-router-dom";
import { toast } from "sonner"
import { DashboardContext } from "@/contexts/DashboardContext.tsx";
import { useProjectActions, type ProjectFile } from "@/components/useProjectActions";
import { ProjectList } from "@/components/ProjectList";
import { byUploadDesc, projectLabel } from "@/lib/projects";
import { prepareLargeLogFilter } from "@/store/applyGlobalFilter";

/**
 * The panel's distance from the project button: the sidebar's padding to its
 * right (8 px header + 8 px panel) and an 8 px gap, so it opens just outside
 * the sidebar instead of over its edge.
 */
const PANEL_OFFSET = 24;

export function Switcher() {
  const { isMobile, state, openMobile, toggleSidebar } = useSidebar()
  const sidebarOpen = isMobile ? openMobile : state === "expanded"
  const { selectedFile, setSelectedFile } = useContext(SelectedFileContext);
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const navigate = useNavigate();
  const { setViewMode } = useContext(DashboardContext)

  const displayName = selectedFile
    ? projectLabel(selectedFile)
    : "No file selected";

  const loadFiles = useCallback(async () => {
    try {
      const response: ProjectFile[] = await getUserFiles();
      setFiles([...response].sort(byUploadDesc));
      return response;
    } catch {
      setFiles((current) => current ?? []);
      toast.error("Projects could not be loaded");
      return [];
    }
  }, []);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  const actions = useProjectActions({ label: projectLabel, reload: loadFiles });

  /** Each action closes the panel it was started from (its dialog lives outside it), then runs. */
  const listActions = {
    exportProject: (project: ProjectFile) => {
      setMenuOpen(false);
      void actions.exportProject(project);
    },
    startRename: (project: ProjectFile) => {
      setMenuOpen(false);
      actions.startRename(project);
    },
    startDelete: (project: ProjectFile) => {
      setMenuOpen(false);
      actions.startDelete(project);
    },
  };

  const switchTo = async (project: ProjectFile) => {
    // Large logs get their time-range filter before the views
    // of the new project mount (see prepareLargeLogFilter).
    await prepareLargeLogFilter(Number(project.id));
    setSelectedFile(project);
    // Batched with the line above, so the view of the project
    // being left never renders against the new one. Forced
    // because the view the guard would defend belongs to that
    // old project — and DashboardProvider resets it regardless.
    setViewMode({ type: 'overview' }, { force: true });
    setMenuOpen(false);
  };

  return (
    <SidebarMenu>
      {/* -translate-y-1.5: the logo's middle (40 px from the window top: 8 px
          sidebar + 8 px header padding + half of 48) level with the middle of
          the page's top bar (34 px: 4 px inset margin + half of 60). A
          transform, so nothing below moves; the project name moves with it. */}
      <SidebarMenuItem className="flex -translate-y-1.5 items-center">
        {/* The TOTeM logo opens and closes the sidebar (there is no separate
            button for it). The same 48 px box, collapsed or expanded, so the
            logo never moves or resizes, and (-ml-2) centred on the icons
            below it. */}
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"}
          title={sidebarOpen ? "Close sidebar" : "Open sidebar"}
          // The ↔ cursor: it widens and narrows the sidebar.
          className="text-sidebar-foreground hover:bg-sidebar-accent focus-visible:ring-sidebar-ring -ml-2 flex cursor-ew-resize size-12 shrink-0 items-center justify-center rounded-md p-2 outline-hidden transition-colors focus-visible:ring-2"
        >
          {/* The splash animation's logo lands here inside the tool (data-splash-target). */}
          {/* view-transition-name: the start page's logo glides here when a project opens. */}
          <TotemLogo className="size-8 [view-transition-name:totem-logo]" data-splash-target="" />
        </button>
        {/* The project's name (expanded sidebar only) opens the project panel:
            the start page's list, beside the sidebar. */}
        <Popover
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open);
            // Projects added or changed elsewhere since.
            if (open) void loadFiles();
          }}
        >
          <PopoverTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="min-w-0 flex-1 text-sidebar-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:hidden"
            >
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{displayName}</span>
              </div>

              <ChevronsUpDown className="ml-auto" />
            </SidebarMenuButton>
          </PopoverTrigger>

          {/* A card like the start page's box. Only the list scrolls; the
              heading with the search and "Add project" stay. */}
          <PopoverContent
            side={isMobile ? "bottom" : "right"}
            align="start"
            sideOffset={isMobile ? 4 : PANEL_OFFSET}
            collisionPadding={8}
            className="flex max-h-[min(70dvh,var(--radix-popover-content-available-height))] w-[360px] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
          >
            <ProjectList
              variant="panel"
              files={files}
              actions={listActions}
              onOpen={switchTo}
              currentId={selectedFile?.id}
            />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                navigate("/upload");
              }}
              className="text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:bg-muted/60 flex shrink-0 items-center gap-2 border-t px-4 py-3 text-sm font-medium transition-colors focus-visible:outline-none"
            >
              <Plus className="size-4" />
              Add project
            </button>
          </PopoverContent>
        </Popover>

        {actions.dialogs}
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
