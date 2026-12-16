"use client";

import { useState, useEffect, useContext } from "react";
import { Settings2, ChevronRight, FolderOpen, LogOut } from "lucide-react";

import { NavDashboard } from "@/components/nav-dashboard";
import { Switcher } from "@/components/team-switcher";
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarFooter,
  SidebarMenuButton,
} from "@/components/ui/sidebar";
import {
  SelectedFileContext,
  type SelectedFile,
} from "../contexts/SelectedFileContext";
import { getUserFiles } from "../api/fileApi";
import { NavOverview } from "./nav-overview";
import { NavAnalysis } from "./nav-analysis";
import { NavProject } from "./nav-project";
import { NavConformance } from "./nav-conformance";
import { NavEditor } from "./nav-editor";
import { NavPlayout } from "./nav-playout";
import { SidebarSectionContext } from "@/components/useSidebarSection";
import { getDashboards } from "@/api/dashboardApi";
import { invalidateProjectDashboards } from "@/components/text-box/useProjectDashboards";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { LOCAL_MODE } from "@/lib/env";
import { useLogout } from "@/hooks/use-logout";

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const navigate = useNavigate();
  const logout = useLogout();
  // Hooks must run unconditionally; the context has a non-null default.
  const { selectedFile } = useContext(SelectedFileContext);
  const [, setFiles] = useState<SelectedFile[]>([]);
  // The one unfolded section (an accordion): opening one folds the others.
  // The Editor starts unfolded, as it did on its own.
  const [openSection, setOpenSection] = useState<string | null>("editor");
  const [dashboards, setDashboards] = useState<
    {
      id: number;
      project: number;
      name: string;
      order_in_project: number;
      created_at: string;
    }[]
  >([]);

  useEffect(() => {
    const fetchFiles = async () => {
      try {
        const response = await getUserFiles();
        const data = response.results || response;
        setFiles(Array.isArray(data) ? data : []);
      } catch {
        toast.error("Projects could not be loaded");
        setFiles([]);
      }
    };
    fetchFiles();
  }, []);

  useEffect(() => {
    const fetchDashboards = async () => {
      if (!selectedFile?.project) {
        setDashboards([]);
        return;
      }
      try {
        const response = await getDashboards(selectedFile.project);
        const data = response.results || response;
        setDashboards(Array.isArray(data) ? data : []);
      } catch {
        toast.error("Dashboards could not be loaded");
        setDashboards([]);
      }
    };
    fetchDashboards();
  }, [selectedFile]);

  return (
    <Sidebar variant="inset" collapsible="icon" {...props}>
      <SidebarHeader>
        <Switcher />
      </SidebarHeader>
      <SidebarContent>
        <SidebarSectionContext.Provider value={{ openSection, setOpenSection }}>
        <NavOverview />
        <NavProject />
        <NavAnalysis />
        <NavConformance />
        <NavDashboard
          dashboards={dashboards}
          refreshDashboards={async () => {
            if (!selectedFile?.project) return;
            // Text Box links resolve ids against their own cached copy.
            invalidateProjectDashboards(selectedFile.project);
            try {
              const response = await getDashboards(selectedFile.project);
              const data = response.results || response;
              setDashboards(Array.isArray(data) ? data : []);
            } catch {
              toast.error("Dashboards could not be loaded");
              setDashboards([]);
            }
          }}
        />
        <NavEditor />
        <NavPlayout />
        </SidebarSectionContext.Provider>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenuButton
          tooltip="Settings"
          onClick={() => navigate("/settings")}
        >
          <Settings2 />
          <span>Settings</span>
          <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
        </SidebarMenuButton>
        {/* The start page: the user's projects, the examples and the upload. */}
        <SidebarMenuButton
          tooltip="Projects & Examples"
          onClick={() => navigate("/upload")}
        >
          <FolderOpen />
          <span>Projects & Examples</span>
          <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
        </SidebarMenuButton>
        {!LOCAL_MODE && (
          <SidebarMenuButton
            tooltip="Log out"
            onClick={logout}
          >
            <LogOut />
            <span>Log out</span>
            <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
          </SidebarMenuButton>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
