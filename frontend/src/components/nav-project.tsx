import { ChevronRight, Database, FolderKanban, Image as ImageIcon, FileCode2, Layers } from "lucide-react"
import { useContext } from "react"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar"
import { DashboardContext } from "@/contexts/DashboardContext"
import { useSidebarSection } from "@/components/useSidebarSection"

const projectItems = [
  { id: "modelAssets", label: "Model Assets", icon: Database },
  { id: "imageAssets", label: "Images", icon: ImageIcon },
  { id: "queryAssets", label: "SQL Queries", icon: FileCode2 },
  { id: "processAreaAssets", label: "Process Areas", icon: Layers },
] as const;

export function NavProject() {
  const { viewMode, setViewMode } = useContext(DashboardContext);
  // In the icon strip, the icon opens the sidebar with this section unfolded.
  const section = useSidebarSection("project");
  const isProjectActive =
    viewMode.type === "modelAssets" ||
    viewMode.type === "imageAssets" ||
    viewMode.type === "queryAssets" ||
    viewMode.type === "processAreaAssets";

  return (
    <SidebarGroup>
      <SidebarMenu>
        <Collapsible asChild open={section.open} onOpenChange={section.onOpenChange} className="group/collapsible">
          <SidebarMenuItem>
            <CollapsibleTrigger asChild onClick={section.onTriggerClick}>
              <SidebarMenuButton tooltip="Project Assets" data-active={isProjectActive}>
                <FolderKanban />
                <span>Project Assets</span>
                <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
              </SidebarMenuButton>
            </CollapsibleTrigger>
            {/* Folds open and shut over 200 ms, like the sidebar slides, so the rows below glide instead of jumping. */}
            <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
              <SidebarMenuSub>
                {projectItems.map((item) => (
                  <SidebarMenuSubItem key={item.id}>
                    <SidebarMenuSubButton
                      onClick={() => setViewMode({ type: item.id })}
                      data-active={viewMode.type === item.id}
                    >
                      <item.icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ))}
              </SidebarMenuSub>
            </CollapsibleContent>
          </SidebarMenuItem>
        </Collapsible>
      </SidebarMenu>
    </SidebarGroup>
  )
}
