"use client"

import { useState, useEffect, useContext, useCallback } from "react";
import { BookOpen, ChevronsUpDown, Download, Pencil, Plus, Trash2 } from "lucide-react"
import { TotemLogo } from "@/components/TotemLogo"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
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
import { prepareLargeLogFilter } from "@/store/applyGlobalFilter";

/** Project.display_name is the name the user gave it; otherwise the file name. */
const projectLabel = (project: Partial<ProjectFile> | null): string =>
  project?.display_name || project?.file?.split("/").pop() || "Untitled project";

export function Switcher() {
  const { isMobile, state, openMobile, toggleSidebar } = useSidebar()
  const sidebarOpen = isMobile ? openMobile : state === "expanded"
  const { selectedFile, setSelectedFile } = useContext(SelectedFileContext);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const navigate = useNavigate();
  const { setViewMode } = useContext(DashboardContext)

  const displayName = selectedFile
    ? projectLabel(selectedFile)
    : "No file selected";

  const loadFiles = useCallback(async () => {
    try {
      const response: ProjectFile[] = await getUserFiles();
      setFiles(response);
      return response;
    } catch {
      toast.error("Projects could not be loaded");
      return [];
    }
  }, []);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  const actions = useProjectActions({ label: projectLabel, reload: loadFiles });

  /** Each action closes the menu it was opened from, then runs. */
  const handleExport = (project: ProjectFile) => {
    setMenuOpen(false);
    void actions.exportProject(project);
  };
  const startRename = (project: ProjectFile) => {
    setMenuOpen(false);
    actions.startRename(project);
  };
  const startDelete = (project: ProjectFile) => {
    setMenuOpen(false);
    actions.startDelete(project);
  };

  return (
    <SidebarMenu>
      <SidebarMenuItem className="flex items-center">
        {/* The TOTeM logo opens and closes the sidebar (there is no separate
            button for it). The same 48 px box, collapsed or expanded, so the
            logo never moves or resizes: level with the page's top bar, and
            (-ml-2) centred on the icons below it. */}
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
        {/* The project's name (expanded sidebar only) opens the project menu. */}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="min-w-0 flex-1 text-sidebar-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:hidden"
            >
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{displayName}</span>
              </div>

              <ChevronsUpDown className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>

          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-80 rounded-lg"
            align="start"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            <DropdownMenuLabel className="text-muted-foreground text-xs">
              Projects
            </DropdownMenuLabel>

            {files.map((project) => (
              <DropdownMenuItem
                key={project.id}
                onClick={async () => {
                  // Large logs get their time-range filter before the views
                  // of the new project mount (see prepareLargeLogFilter).
                  await prepareLargeLogFilter(Number(project.id));
                  setSelectedFile(project);
                  // Batched with the line above, so the view of the project
                  // being left never renders against the new one. Forced
                  // because the view the guard would defend belongs to that
                  // old project — and DashboardProvider resets it regardless.
                  setViewMode({ type: 'overview' }, { force: true });
                }}
                className="gap-2 p-2"
              >
                <div className="flex size-6 items-center justify-center rounded-md border">
                  <BookOpen className="size-3.5 shrink-0" />
                </div>
                <span className="flex-1 truncate" title={projectLabel(project)}>
                  {projectLabel(project)}
                </span>
                {/* Row actions. Every pointer event is kept off the item so
                    using them does not also switch to the project. */}
                <ProjectAction
                  label={`Export ${projectLabel(project)}`}
                  onTrigger={() => handleExport(project)}
                >
                  <Download className="size-3.5" />
                </ProjectAction>
                <ProjectAction
                  label={`Rename ${projectLabel(project)}`}
                  onTrigger={() => startRename(project)}
                >
                  <Pencil className="size-3.5" />
                </ProjectAction>
                <ProjectAction
                  label={`Delete ${projectLabel(project)}`}
                  onTrigger={() => startDelete(project)}
                >
                  <Trash2 className="size-3.5" />
                </ProjectAction>
              </DropdownMenuItem>
            ))}

            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2 p-2" onClick={() => navigate("/upload")}>
              <div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
                <Plus className="size-4" />
              </div>
              <div className="text-muted-foreground font-medium">
                Add project
              </div>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {actions.dialogs}
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

/**
 * An icon button living inside a dropdown item. Radix selects the item on
 * click, so the event is stopped at every stage the item listens on.
 */
function ProjectAction({
  label,
  onTrigger,
  children,
}: {
  label: string;
  onTrigger: () => void;
  children: React.ReactNode;
}) {
  const swallow = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="text-muted-foreground hover:bg-accent hover:text-foreground rounded p-1"
      onPointerDown={swallow}
      onPointerUp={swallow}
      onClick={(event) => {
        swallow(event);
        onTrigger();
      }}
    >
      {children}
    </button>
  );
}
