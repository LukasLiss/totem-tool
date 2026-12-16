/**
 * The actions on a project, shared by the sidebar's project switcher and the
 * project list on the start page, so both behave exactly alike: export
 * (download as a .totem archive), rename and delete, with the rename and
 * delete dialogs. Returns the handlers plus the dialogs to render.
 */
import { useContext, useState, type ReactNode } from "react";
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
import { DashboardContext } from "@/contexts/DashboardContext";
import { deleteProject, exportProject, renameProject } from "@/api/fileApi";
import { saveProjectBundle, toFilename } from "@/editors/shared/io";

/** One row of GET /api/files/ — a project as the lists know it. */
export type ProjectFile = {
  id: number;
  project: number;
  display_name: string;
  /** Set while the project is the user's copy of a shipped example (read only until added). */
  example_id?: string;
  file: string;
  uploaded_at: string;
};

/** The rename field is capped to Project.display_name's column width. */
const PROJECT_NAME_MAX_LENGTH = 120;

/** A safe filename stem for an exported project. */
const projectFilename = (label: string) => toFilename(label, "project");

export function useProjectActions({
  label,
  reload,
}: {
  /** How a project is named in messages and the dialogs. */
  label: (project: ProjectFile) => string;
  /** Loads the projects again (after a rename or delete) and returns them. */
  reload: () => Promise<ProjectFile[]>;
}): {
  exportProject: (project: ProjectFile) => Promise<void>;
  startRename: (project: ProjectFile) => void;
  startDelete: (project: ProjectFile) => void;
  dialogs: ReactNode;
} {
  const { selectedFile, setSelectedFile } = useContext(SelectedFileContext);
  const { setViewMode } = useContext(DashboardContext);
  const [projectToRename, setProjectToRename] = useState<ProjectFile | null>(null);
  const [projectToDelete, setProjectToDelete] = useState<ProjectFile | null>(null);
  const [newName, setNewName] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleExport = async (project: ProjectFile) => {
    const name = label(project);
    const id = toast.loading(`Preparing “${name}”…`);
    try {
      // The archive carries the event log, so it can take a moment and can be
      // tens of megabytes — fetched first, then handed to the save picker.
      const blob = await exportProject(project.id);
      const stem = projectFilename(name);
      const outcome = await saveProjectBundle(stem, blob);
      toast.dismiss(id);
      if (outcome === "cancelled") return;
      toast.success(outcome === "saved" ? `Saved ${stem}.totem` : `Downloading ${stem}.totem`);
    } catch {
      toast.dismiss(id);
      toast.error("Project could not be exported");
    }
  };

  const startRename = (project: ProjectFile) => {
    setProjectToRename(project);
    setNewName(label(project));
  };

  const handleRename = async () => {
    if (!projectToRename) return;
    const name = newName.trim();
    if (!name) {
      toast.error("Enter a name for the project");
      return;
    }
    setIsSubmitting(true);
    try {
      const updated = await renameProject(projectToRename.id, name);
      const refreshed = await reload();
      // Keep the header in step when the renamed project is the open one.
      if (selectedFile?.id === projectToRename.id) {
        setSelectedFile(refreshed.find((file) => file.id === projectToRename.id) ?? updated);
      }
      setProjectToRename(null);
    } catch {
      toast.error("Project could not be renamed");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!projectToDelete) return;
    setIsSubmitting(true);
    try {
      await deleteProject(projectToDelete.id);
      await reload();
      // Nothing can be shown for a project that no longer exists. Forced,
      // because a dashboard of that project may be open in edit mode, and its
      // unsaved-changes guard would otherwise ask whether to discard a layout
      // that has just been deleted along with everything around it.
      if (selectedFile?.id === projectToDelete.id) {
        setSelectedFile(null);
        setViewMode({ type: "overview" }, { force: true });
      }
      setProjectToDelete(null);
    } catch {
      toast.error("Project could not be deleted");
    } finally {
      setIsSubmitting(false);
    }
  };

  const dialogs = (
    <>
      {/* Rename dialog */}
      <Dialog
        open={projectToRename !== null}
        onOpenChange={(open) => {
          if (!open) setProjectToRename(null);
        }}
      >
        <DialogContent className="sm:max-w-[425px]">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              handleRename();
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename project</DialogTitle>
              <DialogDescription>
                Only the name shown in this list changes. The event log and
                everything stored in the project stay as they are.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-3">
                <Label htmlFor="project-name">Name</Label>
                <Input
                  id="project-name"
                  name="name"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder="Project name"
                  maxLength={PROJECT_NAME_MAX_LENGTH}
                  autoFocus
                />
              </div>
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={isSubmitting || !newName.trim()}>
                Save changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete dialog */}
      <Dialog
        open={projectToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setProjectToDelete(null);
        }}
      >
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Delete project</DialogTitle>
            <DialogDescription>
              This removes the event log, every dashboard built on it and the
              models and images saved in the project. It cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-3">
              <Label>Project</Label>
              <div className="rounded-md bg-muted p-2 text-sm">
                {projectToDelete ? label(projectToDelete) : ""}
              </div>
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" onClick={handleDelete} disabled={isSubmitting}>
              Delete project
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  return { exportProject: handleExport, startRename, startDelete: setProjectToDelete, dialogs };
}
