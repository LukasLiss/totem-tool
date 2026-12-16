/**
 * The search button at the right end of the top bar (just the icon, plain
 * like the Filter button; the shortcut is in its tooltip), and the command
 * menu it opens: every page of the sidebar — Overview, the project's
 * dashboards, the Analysis, Conformance and Editor pages, the project's
 * assets, Playout — and the user's other projects, filtered as you type.
 * ↑↓ move, ↵ opens, Esc closes.
 *
 * Opens on a click or ⌘K (Ctrl+K) in the middle of the screen, like macOS
 * Spotlight: the page dims as behind the open sidebar, and only a frosted
 * search pill shows, with round buttons beside it that narrow the search to
 * pages, dashboards or projects. The results appear below once something is
 * typed or a button is picked.
 *
 * The page lists are the sidebar's own (navItems.ts), and a project is opened
 * the way the project panel opens it (useSwitchProject).
 */
import { useContext, useEffect, useRef, useState, type ComponentType } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  Check,
  FileStack,
  FolderOpen,
  LayoutDashboard,
  Play,
  Search,
  X,
} from "lucide-react";
import { Command as CommandPrimitive } from "cmdk";
import { getUserFiles } from "@/api/fileApi";
import { DashboardContext, type ViewMode } from "@/contexts/DashboardContext";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";
import { useProjectDashboards } from "@/components/text-box/useProjectDashboards";
import { analysisItems, conformanceItems, editorItems, projectItems } from "@/components/navItems";
import type { ProjectFile } from "@/components/useProjectActions";
import { useSwitchProject } from "@/components/useSwitchProject";
import { byUploadDesc, projectLabel } from "@/lib/projects";
import { cn } from "@/lib/utils";

type Icon = ComponentType<{ className?: string; strokeWidth?: number }>;

interface Entry {
  key: string;
  label: string;
  icon: Icon;
  current: boolean;
  run: () => void;
}

type Scope = "pages" | "dashboards" | "projects";

interface Section {
  title: string;
  scope: Scope;
  entries: Entry[];
}

/** The round buttons beside the search pill: each narrows the search to one kind. */
const SCOPES: { id: Scope; label: string; icon: Icon }[] = [
  { id: "pages", label: "Pages", icon: LayoutDashboard },
  { id: "dashboards", label: "Dashboards", icon: FileStack },
  { id: "projects", label: "Projects", icon: FolderOpen },
];

/**
 * Frosted glass for the pill, the buttons and the results: a nearly solid
 * fill with the dimmed page blurred behind it, a fine dark edge with a light
 * inner top edge, and a deep shadow so it stands clearly above the page.
 */
const GLASS =
  "border border-black/[0.07] bg-background/95 shadow-[0_1px_0_rgba(255,255,255,0.9)_inset,0_2px_6px_rgba(15,23,42,0.08),0_18px_48px_rgba(15,23,42,0.22)] backdrop-blur-xl backdrop-saturate-150";

/** Whether `mode` is the page shown now (for the ✓ on the current page). */
function isCurrent(current: ViewMode, mode: ViewMode): boolean {
  if (current.type !== mode.type) return false;
  if ("component" in mode && "component" in current) return mode.component === current.component;
  if (mode.type === "dashboard" && current.type === "dashboard") return mode.id === current.id;
  return true;
}

/** ⌘ on a Mac, Ctrl elsewhere: the key the shortcut listens for. */
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

// Rows in the results card: medium text; the selected one gets the grey
// fill and the 6 px corners of the tool's other menus, 6 px in from the
// card's 12 px corners so the two curves run parallel.
const ITEM =
  "mx-1.5 flex cursor-default items-center gap-3.5 rounded-md px-3.5 py-2.5 text-[15px] font-medium text-foreground outline-none select-none data-[selected=true]:bg-accent";
const HEADING =
  "[&_[cmdk-group-heading]]:px-5 [&_[cmdk-group-heading]]:pt-3.5 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-foreground/55 [&_[cmdk-group-heading]]:uppercase";

/** The user's projects, loaded each time the menu opens (it mounts on open). */
function useProjects(): ProjectFile[] {
  const [projects, setProjects] = useState<ProjectFile[]>([]);
  useEffect(() => {
    let cancelled = false;
    getUserFiles()
      .then((files: unknown) => {
        if (!cancelled && Array.isArray(files)) setProjects([...(files as ProjectFile[])].sort(byUploadDesc));
      })
      .catch(() => {
        /* the pages still work; the projects just are not listed */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return projects;
}

function CommandMenu({ onDone }: { onDone: () => void }) {
  const { viewMode, setViewMode } = useContext(DashboardContext);
  const { selectedFile } = useContext(SelectedFileContext);
  // Mounted only while the menu is open, so a dashboard or project added
  // since is listed.
  const dashboards = useProjectDashboards(selectedFile?.project as number | undefined);
  const projects = useProjects();
  const switchProject = useSwitchProject();

  // A page: opens it the way the sidebar does, ✓ while it is shown.
  const page = (key: string, label: string, icon: Icon, mode: ViewMode): Entry => ({
    key,
    label,
    icon,
    current: isCurrent(viewMode, mode),
    run: () => setViewMode(mode),
  });

  const sections: Section[] = [
    {
      title: "Overview",
      scope: "pages",
      entries: [page("overview", "Overview", LayoutDashboard, { type: "overview" })],
    },
    {
      title: "Dashboards",
      scope: "dashboards",
      entries: dashboards.map((d) => page(`dashboard-${d.id}`, d.name, FileStack, { type: "dashboard", id: d.id })),
    },
    {
      title: "Analysis",
      scope: "pages",
      entries: analysisItems.map((i) => page(`analysis-${i.id}`, i.label, i.icon, { type: "analysis", component: i.id })),
    },
    {
      title: "Conformance",
      scope: "pages",
      entries: conformanceItems.map((i) => page(`conformance-${i.id}`, i.label, i.icon, { type: "conformance", component: i.id })),
    },
    {
      title: "Editor",
      scope: "pages",
      entries: editorItems.map((i) => page(`editor-${i.id}`, i.label, i.icon, { type: "editor", component: i.id })),
    },
    {
      // Named as in the sidebar, and apart from the "Projects" list below.
      title: "Project assets",
      scope: "pages",
      entries: projectItems.map((i) => page(`project-${i.id}`, i.label, i.icon, { type: i.id })),
    },
    {
      title: "Playout",
      scope: "pages",
      entries: [page("playout", "Playout", Play, { type: "playout" })],
    },
    {
      title: "Projects",
      scope: "projects",
      entries: projects.map((project) => ({
        key: `project-file-${project.id}`,
        label: projectLabel(project),
        icon: FolderOpen,
        current: selectedFile != null && Number(selectedFile.id) === Number(project.id),
        run: () => void switchProject(project),
      })),
    },
  ];

  // Nothing but the pill and its buttons until there is something to show:
  // a search, or a kind picked with a button.
  const [search, setSearch] = useState("");
  const [scope, setScopeState] = useState<Scope | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Picking or dropping a kind keeps the typing in the search.
  const setScope = (next: Scope | null) => {
    setScopeState(next);
    inputRef.current?.focus();
  };
  const showResults = search.trim() !== "" || scope !== null;
  const scoped = sections.filter((section) => section.entries.length > 0 && (!scope || section.scope === scope));
  const scopeLabel = SCOPES.find((sc) => sc.id === scope)?.label;

  return (
    <CommandPrimitive
      // Matches on the name and on its section ("conformance dfg").
      filter={(value, query, keywords) => {
        const haystack = `${value} ${(keywords ?? []).join(" ")}`.toLowerCase();
        return query
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean)
          .every((word) => haystack.includes(word))
          ? 1
          : 0;
      }}
      className="flex flex-col gap-2.5"
      loop
    >
      <div className="flex items-center gap-3">
        {/* The search pill, as in Spotlight. */}
        <div className={cn(GLASS, "flex h-14 min-w-0 flex-1 items-center gap-3 rounded-full pr-5 pl-5")}>
          <Search className="size-5 shrink-0 text-foreground/60" strokeWidth={2.25} />
          {scopeLabel && (
            <button
              type="button"
              onClick={() => setScope(null)}
              title="Search everything"
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-accent px-3 text-[13px] font-semibold text-foreground hover:bg-muted-foreground/20"
            >
              {scopeLabel}
              <X className="size-3.5 opacity-70" />
            </button>
          )}
          <CommandPrimitive.Input
            ref={inputRef}
            autoFocus
            value={search}
            onValueChange={setSearch}
            // Backspace in an empty search drops the kind picked.
            onKeyDown={(e) => {
              if (e.key === "Backspace" && search === "" && scope) setScope(null);
            }}
            placeholder={scopeLabel ? `Search ${scopeLabel.toLowerCase()}` : "Search TOTeM"}
            className="h-full min-w-0 flex-1 bg-transparent text-[18px] font-medium outline-none placeholder:font-normal placeholder:text-foreground/45"
          />
        </div>
        {SCOPES.map((sc) => {
          const ScopeIcon = sc.icon;
          const active = scope === sc.id;
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => setScope(active ? null : sc.id)}
              aria-pressed={active}
              title={sc.label}
              aria-label={sc.label}
              className={cn(
                GLASS,
                "flex size-14 shrink-0 items-center justify-center rounded-full text-foreground/75 transition-colors hover:bg-background hover:text-foreground",
                // Picked: the grey of an open menu button, not a black disc.
                active && "bg-accent text-foreground hover:bg-accent",
              )}
            >
              <ScopeIcon className="size-[22px]" strokeWidth={2} />
            </button>
          );
        })}
      </div>
      {showResults && (
        <CommandPrimitive.List
          className={cn(GLASS, "max-h-[min(54dvh,480px)] overflow-y-auto overscroll-contain rounded-xl py-1.5", HEADING)}
        >
          <CommandPrimitive.Empty className="px-5 py-6 text-[15px] text-muted-foreground">Nothing matches.</CommandPrimitive.Empty>
          {scoped.map((section) => (
            <CommandPrimitive.Group key={section.title} heading={section.title}>
              {section.entries.map((entry) => {
                const EntryIcon = entry.icon;
                return (
                  <CommandPrimitive.Item
                    key={entry.key}
                    value={entry.key}
                    keywords={[entry.label, section.title]}
                    onSelect={() => {
                      onDone();
                      entry.run();
                    }}
                    className={ITEM}
                  >
                    <EntryIcon className="size-[18px] shrink-0 text-foreground/60" />
                    <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                    {entry.current && <Check className="size-[18px] shrink-0" strokeWidth={2.5} aria-label="Open now" />}
                  </CommandPrimitive.Item>
                );
              })}
            </CommandPrimitive.Group>
          ))}
        </CommandPrimitive.List>
      )}
    </CommandPrimitive>
  );
}

export default function CommandField() {
  const [open, setOpen] = useState(false);

  // ⌘K / Ctrl+K opens and closes the menu from anywhere in the tool.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Left alone when something else already took the key (a code editor's
      // own ⌘K chord, say).
      if (e.defaultPrevented) return;
      if (e.key.toLowerCase() !== "k" || !(isMac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      {/* ml-6: keeps clear of the filter's counts even when the bar is full
          (the filter's chip row slides, so it gives up the room). */}
      <DialogPrimitive.Trigger asChild>
        <button
          type="button"
          title={`Search or jump to a page (${isMac ? "⌘K" : "Ctrl+K"})`}
          aria-label="Search"
          // Just the icon, the Filter button's (14 px, grey) in a square as
          // tall as that button and the chips (28 px): plain until hovered. The shortcut is in the
          // tooltip only.
          className="ml-6 hidden size-7 shrink-0 items-center justify-center rounded-md hover:bg-muted data-[state=open]:bg-muted md:inline-flex"
          data-testid="command-field"
        >
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        {/* The page dims with the open sidebar's grey (20 % black); a click
            there closes the menu. */}
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        {/* In the middle, in the upper part of the screen, as Spotlight: the
            pill and its buttons, the results below once there are any. */}
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed top-[16vh] left-1/2 z-50 w-[min(720px,calc(100vw-2rem))] -translate-x-1/2 outline-none duration-150 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DialogPrimitive.Title className="sr-only">Search or jump to</DialogPrimitive.Title>
          <CommandMenu onDone={() => setOpen(false)} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
