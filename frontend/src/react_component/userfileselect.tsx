import { toast } from "sonner";
import { useState, useEffect, useContext, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, FolderOpen, Download, Loader2, Pencil, Search, Trash2 } from "lucide-react";
import { getUserFiles } from "../api/fileApi";
import { SelectedFileContext, type SelectedFile } from "../contexts/SelectedFileContext";
import { Input } from "@/components/ui/input";
import { prepareLargeLogFilter } from "@/store/applyGlobalFilter";
import { startPageTransition } from "@/lib/pageTransition";
import { cn } from "@/lib/utils";
import { useProjectActions, type ProjectFile } from "@/components/useProjectActions";

/**
 * The event log's file name as uploaded, for display: Django's storage adds a
 * random 7-character suffix ("03_hiring_WwPUKY7.duckdb") when a file of that
 * name already exists; it is left out here ("03_hiring.duckdb"). Only exactly
 * that pattern, right before the extension; the stored file is unchanged.
 */
const fileName = (file: { file?: string }) =>
  (file.file?.split("/").pop() ?? "").replace(/_([A-Za-z0-9]{7})(?=\.[^.]+$)/, (part, suffix: string) =>
    isStorageSuffix(suffix) ? "" : part,
  );

/**
 * Django's random suffixes mix cases and digits ("WwPUKY7"); real words
 * rarely do. So a 7-character part that is all lowercase ("example"), all
 * uppercase, all digits or a capitalized word ("Project") is kept.
 */
const isStorageSuffix = (part: string) =>
  !/^[a-z]+$/.test(part) && !/^[A-Z]+$/.test(part) && !/^\d+$/.test(part) && !/^[A-Z][a-z]+$/.test(part);

/** What the user named the project, falling back to the event log's (cleaned) file name. */
const projectLabel = (file: { display_name?: string; file?: string }) =>
  file.display_name || fileName(file) || "Untitled project";

const uploadedOn = (file: SelectedFile) => {
  if (typeof file.uploaded_at !== "string") return "";
  const date = new Date(file.uploaded_at);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
};

/** Newest upload first; ones without a date last. */
const byUploadDesc = (a: SelectedFile, b: SelectedFile) => {
  const time = (f: SelectedFile) => (typeof f.uploaded_at === "string" ? Date.parse(f.uploaded_at) || 0 : 0);
  return time(b) - time(a);
};

/**
 * "Your projects": the user's projects by name, newest upload first,
 * searchable. A click opens the project, as the former "Open File" button
 * did. The arrow at the end of a row unfolds its details below it: the file
 * name, the upload date, and download / rename / delete, the same actions
 * (and dialogs) as the sidebar's project switcher.
 */
function UserFileSelect() {
  const [files, setFiles] = useState<SelectedFile[] | null>(null);
  const [query, setQuery] = useState("");
  const [opening, setOpening] = useState<number | null>(null);
  // The project whose details are unfolded (one at a time).
  const [expanded, setExpanded] = useState<number | null>(null);
  const { setSelectedFile } = useContext(SelectedFileContext);
  const navigate = useNavigate();

  const loadFiles = useCallback(async (): Promise<ProjectFile[]> => {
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
    void loadFiles();
  }, [loadFiles]);

  const actions = useProjectActions({ label: projectLabel, reload: loadFiles });

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!files || !q) return files ?? [];
    return files.filter((file) => `${projectLabel(file)} ${fileName(file)}`.toLowerCase().includes(q));
  }, [files, query]);

  const openProject = async (file: SelectedFile) => {
    if (opening !== null) return;
    setOpening(Number(file.id));
    try {
      setSelectedFile(file);
      // Large logs get their time-range filter before the overview
      // mounts, so no view starts computing over the whole log.
      await prepareLargeLogFilter(Number(file.id));
      // Animated: this page's box opens up into the tool's page card and the
      // logo glides to the sidebar (see startPageTransition). The tool is
      // there once its page card is.
      startPageTransition(
        () => navigate("/overview"),
        () => document.querySelector('[data-slot="sidebar-inset"]') !== null,
      );
    } finally {
      setOpening(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-6 pb-4">
        <h2 className="text-lg font-semibold tracking-tight">Your projects</h2>
        {files && files.length > 0 && (
          <div className="relative w-full sm:w-56">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search projects"
              aria-label="Search projects"
              className="h-8 pl-8"
            />
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t">
        {files === null ? (
          <div className="text-muted-foreground flex items-center gap-2 px-6 py-8 text-sm">
            <Loader2 className="size-4 animate-spin" /> Loading projects…
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
            <FolderOpen className="text-muted-foreground size-8" />
            <p className="text-sm font-medium">No projects yet</p>
            <p className="text-muted-foreground max-w-xs text-sm">
              Start one by uploading an event log or a <span className="whitespace-nowrap">TOTeM project</span>.
            </p>
          </div>
        ) : shown.length === 0 ? (
          <p className="text-muted-foreground px-6 py-8 text-sm">No project matches “{query}”.</p>
        ) : (
          <ul className="divide-y">
            {shown.map((file) => {
              const project = file as unknown as ProjectFile;
              const id = Number(file.id);
              const isOpening = opening === id;
              const isExpanded = expanded === id;
              const label = projectLabel(file);
              const uploaded = uploadedOn(file);
              return (
                <li key={file.id} className={cn(isExpanded && "bg-muted/40")}>
                  <div className="flex items-center">
                    {/* The row opens the project. */}
                    <button
                      type="button"
                      onClick={() => void openProject(file)}
                      disabled={opening !== null}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-3 py-3.5 pl-6 text-left transition-colors",
                        "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none disabled:cursor-wait",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate text-sm font-medium" title={label}>
                        {label}
                      </span>
                      {isOpening && <Loader2 className="text-muted-foreground size-4 shrink-0 animate-spin" />}
                    </button>
                    {/* The arrow unfolds the details. */}
                    <button
                      type="button"
                      onClick={() => setExpanded(isExpanded ? null : id)}
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? "Hide" : "Show"} details of ${label}`}
                      title={isExpanded ? "Hide details" : "Details"}
                      className="text-muted-foreground hover:bg-muted/60 hover:text-foreground mr-3 rounded-md p-2 transition-colors"
                    >
                      <ChevronDown className={cn("size-4 transition-transform", isExpanded && "rotate-180")} />
                    </button>
                  </div>
                  {isExpanded && (
                    // Same right margin as the arrow (mr-3), so the last icon sits right under it.
                    <div className="flex items-center justify-between gap-4 pr-3 pb-3.5 pl-6">
                      <dl className="text-muted-foreground grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
                        <dt>File</dt>
                        <dd className="text-foreground truncate" title={fileName(file)}>{fileName(file)}</dd>
                        {uploaded && (
                          <>
                            <dt>Uploaded</dt>
                            <dd className="text-foreground">{uploaded}</dd>
                          </>
                        )}
                      </dl>
                      {/* The same actions, icons and dialogs as the sidebar's project switcher. */}
                      <div className="flex shrink-0 items-center">
                        <ProjectAction label={`Export ${label}`} onClick={() => void actions.exportProject(project)}>
                          <Download className="size-4" />
                        </ProjectAction>
                        <ProjectAction label={`Rename ${label}`} onClick={() => actions.startRename(project)}>
                          <Pencil className="size-4" />
                        </ProjectAction>
                        <ProjectAction label={`Delete ${label}`} onClick={() => actions.startDelete(project)}>
                          <Trash2 className="size-4" />
                        </ProjectAction>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {actions.dialogs}
    </div>
  );
}

/** An action icon, the switcher's icons in the size of the row's arrow (16 px icon, 8 px padding). */
function ProjectAction({ label, onClick, children }: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="text-muted-foreground hover:bg-muted/60 hover:text-foreground rounded-md p-2 transition-colors"
    >
      {children}
    </button>
  );
}

export default UserFileSelect;
