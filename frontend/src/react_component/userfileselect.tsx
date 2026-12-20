import { toast } from "sonner";
import { useState, useEffect, useContext, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { getUserFiles } from "../api/fileApi";
import { SelectedFileContext } from "../contexts/SelectedFileContext";
import { prepareLargeLogFilter } from "@/store/applyGlobalFilter";
import { useFilterStore } from "@/store/filterStore";
import { startPageTransition } from "@/lib/pageTransition";
import { useProjectActions, type ProjectFile } from "@/components/useProjectActions";
import { ProjectList } from "@/components/ProjectList";
import { byUploadDesc, projectLabel } from "@/lib/projects";

/**
 * "Your projects" on the start page: the user's projects, newest upload
 * first. A click opens the project, as the former "Open File" button did.
 * The list itself (search, details, actions) is the one the sidebar's
 * project switcher shows too.
 */
function UserFileSelect() {
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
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

  const openProject = async (file: ProjectFile) => {
    // A project opened earlier in this tab may have left its applied filter
    // in the store; the new project's views must not start with it.
    useFilterStore.getState().resetForProjectSwitch();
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
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ProjectList
        files={files}
        actions={{
          exportProject: (project) => void actions.exportProject(project),
          startRename: actions.startRename,
          startDelete: actions.startDelete,
        }}
        onOpen={openProject}
      />
      {actions.dialogs}
    </div>
  );
}

export default UserFileSelect;
