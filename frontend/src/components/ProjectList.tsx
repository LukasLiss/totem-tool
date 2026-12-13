import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, Download, FolderOpen, Loader2, Pencil, Search, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ProjectFile } from "@/components/useProjectActions";
import { fileName, projectLabel } from "@/lib/projects";
import { ExampleProjects } from "@/components/ExampleProjects";

const uploadedOn = (file: ProjectFile) => {
  if (typeof file.uploaded_at !== "string") return "";
  const date = new Date(file.uploaded_at);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
};

/** Export, rename and delete, as useProjectActions gives them (its dialogs live with the caller). */
export type ProjectListActions = {
  exportProject: (project: ProjectFile) => void;
  startRename: (project: ProjectFile) => void;
  startDelete: (project: ProjectFile) => void;
};

/**
 * "Your projects": the user's projects by name, searchable. A click on a row
 * opens the project; the arrow at its end unfolds its details below it (the
 * file name, the upload date, and download / rename / delete). The same list
 * on the start page ("page") and in the sidebar's project switcher ("panel",
 * a little denser, the open project marked).
 */
export function ProjectList({
  files,
  actions,
  onOpen,
  currentId,
  variant = "page",
}: {
  /** null while loading. */
  files: ProjectFile[] | null;
  actions: ProjectListActions;
  /** Opens the project; the row shows a spinner until it resolves. */
  onOpen: (project: ProjectFile) => Promise<void> | void;
  /** The project open in the tool, marked with a check. */
  currentId?: number | null;
  variant?: "page" | "panel";
}) {
  const [query, setQuery] = useState("");
  const [opening, setOpening] = useState<number | null>(null);
  // The project whose details are unfolded (one at a time).
  const [expanded, setExpanded] = useState<number | null>(null);
  const panel = variant === "panel";
  const [tab, setTab] = useState<"mine" | "examples">("mine");
  // Left padding of the heading, the rows and the details; the arrow's right margin.
  const padX = panel ? "pl-4" : "pl-6";
  const arrowMr = panel ? "mr-2" : "mr-3";

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!files || !q) return files ?? [];
    return files.filter((file) => `${projectLabel(file)} ${fileName(file)}`.toLowerCase().includes(q));
  }, [files, query]);

  const open = async (file: ProjectFile) => {
    if (opening !== null) return;
    setOpening(Number(file.id));
    try {
      await onOpen(file);
    } finally {
      setOpening(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3",
          panel ? "px-4 pt-4 pb-3" : "px-6 pt-6 pb-4",
        )}
      >
        {panel ? (
          <h2 className="text-base font-semibold tracking-tight">Your projects</h2>
        ) : (
          // The start page also lists the example projects, behind a second tab.
          <div role="tablist" aria-label="Projects" className="flex items-center gap-5">
            <ListTab selected={tab === "mine"} onSelect={() => setTab("mine")}>
              Your projects
            </ListTab>
            <ListTab selected={tab === "examples"} onSelect={() => setTab("examples")}>
              Examples
            </ListTab>
          </div>
        )}
        {tab === "mine" && files && files.length > 0 && (
          <div className={cn("relative w-full", !panel && "sm:w-56")}>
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
        {tab === "examples" ? (
          <ExampleProjects onOpen={onOpen} />
        ) : files === null ? (
          <div className={cn("text-muted-foreground flex items-center gap-2 py-8 pr-6 text-sm", padX)}>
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
          <p className={cn("text-muted-foreground py-8 pr-6 text-sm", padX)}>No project matches “{query}”.</p>
        ) : (
          <ul className="divide-y">
            {shown.map((file) => {
              const id = Number(file.id);
              const isOpening = opening === id;
              const isExpanded = expanded === id;
              const isCurrent = currentId != null && Number(currentId) === id;
              const label = projectLabel(file);
              const uploaded = uploadedOn(file);
              return (
                <li key={file.id} className={cn(isExpanded && "bg-muted/40")}>
                  <div className="flex items-center">
                    {/* The row opens the project. */}
                    <button
                      type="button"
                      onClick={() => void open(file)}
                      disabled={opening !== null}
                      aria-current={isCurrent || undefined}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-3 text-left transition-colors",
                        panel ? "py-2.5" : "py-3.5",
                        padX,
                        "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none disabled:cursor-wait",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate text-sm font-medium" title={label}>
                        {label}
                      </span>
                      {isOpening ? (
                        <Loader2 className="text-muted-foreground size-4 shrink-0 animate-spin" />
                      ) : (
                        isCurrent && <Check className="size-4 shrink-0" aria-label="Open now" />
                      )}
                    </button>
                    {/* The arrow unfolds the details. */}
                    <button
                      type="button"
                      onClick={() => setExpanded(isExpanded ? null : id)}
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? "Hide" : "Show"} details of ${label}`}
                      title={isExpanded ? "Hide details" : "Details"}
                      className={cn(
                        "text-muted-foreground hover:bg-muted/60 hover:text-foreground rounded-md p-2 transition-colors",
                        arrowMr,
                      )}
                    >
                      <ChevronDown className={cn("size-4 transition-transform", isExpanded && "rotate-180")} />
                    </button>
                  </div>
                  {isExpanded && (
                    // Same right margin as the arrow, so the last icon sits right under it.
                    <div
                      className={cn(
                        "flex items-center justify-between gap-4",
                        panel ? "pr-2 pb-2.5" : "pr-3 pb-3.5",
                        padX,
                      )}
                    >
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
                      <div className="flex shrink-0 items-center">
                        <ProjectAction label={`Export ${label}`} onClick={() => actions.exportProject(file)}>
                          <Download className="size-4" />
                        </ProjectAction>
                        <ProjectAction label={`Rename ${label}`} onClick={() => actions.startRename(file)}>
                          <Pencil className="size-4" />
                        </ProjectAction>
                        <ProjectAction label={`Delete ${label}`} onClick={() => actions.startDelete(file)}>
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
    </div>
  );
}

/** A tab of the start page's list, set as a heading; the other one muted. */
function ListTab({ selected, onSelect, children }: {
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        "text-lg font-semibold tracking-tight transition-colors",
        selected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** An action icon in the size of the row's arrow (16 px icon, 8 px padding). */
function ProjectAction({ label, onClick, children }: {
  label: string;
  onClick: () => void;
  children: ReactNode;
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
