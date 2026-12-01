import { ChevronRight, BrainCircuit } from "lucide-react"
import { useContext } from "react"

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem
} from "@/components/ui/sidebar"
import { DashboardContext } from "@/contexts/DashboardContext"

export function NavPrediction() {
  const { viewMode, setViewMode } = useContext(DashboardContext);

  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
            <SidebarMenuButton
                tooltip="Prediction"
                onClick={() => setViewMode({ type: "prediction" })}
                data-active={viewMode.type === "prediction"}
              >
                <BrainCircuit />
                <span>Prediction</span>
                <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
            </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  )
}
