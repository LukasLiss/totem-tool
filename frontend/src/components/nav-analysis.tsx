import { ChevronRight, BarChart3 } from "lucide-react"
import { analysisItems } from "@/components/navItems"
import { useContext } from 'react'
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


export function NavAnalysis() {
  const { viewMode, setViewMode } = useContext(DashboardContext);
  // In the icon strip, the icon opens the sidebar with this section unfolded.
  const section = useSidebarSection("analysis");

  const isAnalysisActive = viewMode.type === 'analysis';
  const activeComponent = viewMode.type === 'analysis' ? viewMode.component : null;

  return (
    <SidebarGroup>
      <SidebarMenu>
        <Collapsible asChild open={section.open} onOpenChange={section.onOpenChange} className="group/collapsible">
          <SidebarMenuItem>
            <CollapsibleTrigger asChild onClick={section.onTriggerClick}>
              <SidebarMenuButton tooltip="Analysis Tools" data-active={isAnalysisActive}>
                <BarChart3 />
                <span>Analysis</span>
                <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
              </SidebarMenuButton>
            </CollapsibleTrigger>

            {/* Folds open and shut over 200 ms, like the sidebar slides, so the rows below glide instead of jumping. */}

            <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
              <SidebarMenuSub>
                {analysisItems.map((item) => (
                  <SidebarMenuSubItem key={item.id}>
                    <SidebarMenuSubButton
                      onClick={() => setViewMode({ type: 'analysis', component: item.id })}
                      data-active={activeComponent === item.id}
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
