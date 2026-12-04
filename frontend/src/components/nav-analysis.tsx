import { ChevronRight, BarChart3, Network, TextAlignStart, ChartScatter, Workflow, CircleDot, Database, Users } from "lucide-react"
import { BoxesArrowRight, CausalNet } from "@/components/icons/totem-icons"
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
import { DashboardContext, AnalysisComponent } from "@/contexts/DashboardContext"
import { useSidebarSection } from "@/components/useSidebarSection"

const analysisItems: { id: AnalysisComponent; label: string; icon: typeof BarChart3 }[] = [
  { id: 'processArea', label: 'Process Area', icon: Network },
  { id: 'totemMiner', label: 'TOTeM Miner', icon: Workflow },
  { id: 'occn', label: 'OCCN', icon: CausalNet },
  { id: 'ocPetriNet', label: 'OC Petri Net', icon: CircleDot },
  { id: 'ocdfg', label: 'OC-DFG', icon: BoxesArrowRight },
  { id: 'variants', label: 'Variants', icon: TextAlignStart },
  { id: 'dottedChart', label: 'OC Dotted Chart', icon: ChartScatter },
  { id: 'sqlQuery', label: 'SQL Queries', icon: Database },
  { id: 'orgaMining', label: 'Organizational Mining', icon: Users },
];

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
