import { useEffect, useState } from "react";
import { Library, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { getExampleProjects, openExampleProject, type ExampleProject } from "@/api/fileApi";
import type { ProjectFile } from "@/components/useProjectActions";

/**
 * "Examples" on the start page: projects that ship with the tool, for trying
 * it without a log of one's own. They live in `backend/sample_data/examples/`
 * (`examples.json` lists them, the `.totem` files sit in `projects/`; see
 * backend/api/examples.py).
 *
 * Opening one gives the user a private copy of it, which the tool shows read
 * only until they add it to their projects (ExampleProjectProvider). Opening
 * the same example again returns that copy.
 */
export function ExampleProjects({
  onOpen,
}: {
  /** Opens the project the way the start page opens one of the user's own. */
  onOpen: (file: ProjectFile) => Promise<void> | void;
}) {
  const [examples, setExamples] = useState<ExampleProject[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getExampleProjects()
      .then((list) => {
        if (!cancelled) setExamples(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (cancelled) return;
        setExamples([]);
        toast.error("Example projects could not be loaded");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const open = async (example: ExampleProject) => {
    if (opening !== null) return;
    setOpening(example.id);
    try {
      // The first open copies the example (with its event log), which can take a moment.
      const file: ProjectFile = await openExampleProject(example.id);
      await onOpen(file);
    } catch {
      toast.error(`“${example.name}” could not be opened`);
    } finally {
      setOpening(null);
    }
  };

  if (examples === null) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-8 pr-6 pl-6 text-sm">
        <Loader2 className="size-4 animate-spin" /> Loading examples…
      </div>
    );
  }

  if (examples.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
        <Library className="text-muted-foreground size-8" />
        <p className="text-sm font-medium">No example projects yet</p>
        <p className="text-muted-foreground max-w-xs text-sm">
          Ready-made projects to explore the tool will show up here.
        </p>
      </div>
    );
  }

  return (
    <ul className="divide-y">
      {examples.map((example) => {
        const isOpening = opening === example.id;
        return (
          <li key={example.id}>
            <button
              type="button"
              onClick={() => void open(example)}
              disabled={opening !== null}
              className={cn(
                "flex w-full items-center gap-3 py-3.5 pr-6 pl-6 text-left transition-colors",
                "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none disabled:cursor-wait",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium" title={example.name}>
                  {example.name}
                </span>
                {example.description && (
                  <span className="text-muted-foreground mt-0.5 block text-xs">{example.description}</span>
                )}
              </span>
              {isOpening && <Loader2 className="text-muted-foreground size-4 shrink-0 animate-spin" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
