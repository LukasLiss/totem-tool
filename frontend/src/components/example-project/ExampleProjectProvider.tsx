/**
 * Example projects are read only for the user: opening one gives them a
 * private copy that stays out of their project list (backend/api/examples.py).
 * Anything that would change it goes through `requireOwnProject`, which first
 * asks them to add the project to their own, under a name they choose. Adding
 * keeps the copy (with whatever filters or layouts they tried in it) and turns
 * it into an ordinary project.
 */
import { useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";
import { adoptExampleProject } from "@/api/fileApi";
import { projectLabel } from "@/lib/projects";
import { ExampleProjectContext } from "./exampleProjectContext";

/** Project.display_name's column width, as for a rename. */
const PROJECT_NAME_MAX_LENGTH = 120;

/** The message of a failed request: our views send `error`, DRF's exceptions `detail`. */
const errorMessage = (err: unknown) => {
  const data = (err as { response?: { data?: { error?: string; detail?: string } } })?.response?.data;
  return data?.error || data?.detail || null;
};

export function ExampleProjectProvider({ children }: { children: ReactNode }) {
  const { selectedFile, setSelectedFile } = useContext(SelectedFileContext);
  const isExample = typeof selectedFile?.example_id === "string" && selectedFile.example_id !== "";

  // The dialog is open while this is set; `action` runs once the project is added.
  const [pending, setPending] = useState<{ action?: () => void } | null>(null);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const requireOwnProject = useCallback(
    (action?: () => void) => {
      if (!isExample) {
        action?.();
        return;
      }
      setName(projectLabel(selectedFile));
      setPending({ action });
    },
    [isExample, selectedFile],
  );

  const adopt = async () => {
    const trimmed = name.trim();
    if (!selectedFile || !pending || !trimmed || submitting) return;
    setSubmitting(true);
    try {
      const updated = await adoptExampleProject(selectedFile.id, trimmed);
      // The same project, now without `example_id`: the open views stay as they are.
      setSelectedFile({ ...selectedFile, ...updated });
      const { action } = pending;
      setPending(null);
      toast.success(`Added “${trimmed}” to your projects`);
      action?.();
    } catch (err) {
      toast.error(errorMessage(err) || "The project could not be added to your projects");
    } finally {
      setSubmitting(false);
    }
  };

  const value = useMemo(() => ({ isExample, requireOwnProject }), [isExample, requireOwnProject]);

  return (
    <ExampleProjectContext.Provider value={value}>
      {children}
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !submitting) setPending(null);
        }}
      >
        <DialogContent className="sm:max-w-[440px]">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void adopt();
            }}
          >
            <DialogHeader>
              <DialogTitle>Add this example to your projects</DialogTitle>
              <DialogDescription>
                This is an example project, so it can only be viewed. To add
                dashboards or change them, add it to your projects. You get your
                own copy, with everything the example has.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3 py-4">
              <Label htmlFor="example-project-name">Name</Label>
              <Input
                id="example-project-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Project name"
                maxLength={PROJECT_NAME_MAX_LENGTH}
                autoFocus
              />
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={submitting}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={submitting || !name.trim()}>
                {submitting ? "Adding…" : "Add to my projects"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </ExampleProjectContext.Provider>
  );
}
