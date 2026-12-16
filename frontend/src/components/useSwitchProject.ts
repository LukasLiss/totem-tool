/**
 * Switching to another project: the one way the sidebar's project panel
 * (team-switcher) and the top bar's command menu (CommandField) both do it.
 */
import { useContext } from "react";
import { DashboardContext } from "@/contexts/DashboardContext";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";
import type { ProjectFile } from "@/components/useProjectActions";
import { prepareLargeLogFilter } from "@/store/applyGlobalFilter";
import { useFilterStore } from "@/store/filterStore";

export function useSwitchProject() {
  const { setSelectedFile } = useContext(SelectedFileContext);
  const { setViewMode } = useContext(DashboardContext);

  return async (project: ProjectFile) => {
    // The previous project's applied filter must not reach the new one's
    // views; first, as the large-log filter below is the new project's.
    useFilterStore.getState().resetForProjectSwitch();
    // Large logs get their time-range filter before the views
    // of the new project mount (see prepareLargeLogFilter).
    await prepareLargeLogFilter(Number(project.id));
    setSelectedFile(project);
    // Batched with the line above, so the view of the project
    // being left never renders against the new one. Forced
    // because the view the guard would defend belongs to that
    // old project — and DashboardProvider resets it regardless.
    setViewMode({ type: "overview" }, { force: true });
  };
}
