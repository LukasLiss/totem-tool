import { useContext, useState } from "react";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { GlobalFilterToggle } from "@/components/ui/GlobalFilterToggle";
import { LocalFilterDropdown } from "@/components/ui/LocalFilterDropdown";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";
import ProcessArea from "@/react_component/ProcessArea";
import NewOCDFGVariantsVisualizer from "@/react_component/NewOCDFGVariantsVisualizer";
import { OCDFG_OVERVIEW_LAYOUT_KEY } from "@/react_component/ocdfg-layout/options";
import { useProjectLayoutStorage } from "@/react_component/ocdfg-layout/useLayoutOptions";
import LogStatistics from "@/components/LogStatistics";
import { usePersistedLocalFilter } from "@/hooks/usePersistedLocalFilter";
import { usePageTransitionDone } from "@/lib/pageTransition";
import { PillStartCollapsedContext } from "@/components/canvas/pillContext";

/**
 * The Overview page: a first look at the selected event log.
 *
 * Log statistics, the Process Area and the object-centric directly-follows
 * graph. The DFG replaces the causal net that used to be here: it is computed
 * in SQL and renders within seconds even for large logs, while OCCN discovery
 * can take minutes and belongs in the Analysis section, where it can be
 * started deliberately. Everything else this page used to repeat — OC-DFG
 * variants, the variants explorer and the dotted chart — lives there too.
 */
export function DevDashboard() {
  const { selectedFile } = useContext(SelectedFileContext);
  const projectId = selectedFile?.project ?? null;
  const [dfgFilterEnabled, setDfgFilterEnabled] = useState(true);
  // The DFG's Lanes/Metro switch goes into its card header's top right, as the process areas' source chip.
  const [dfgStyleHost, setDfgStyleHost] = useState<HTMLDivElement | null>(null);
  const [processAreaFilter, setProcessAreaFilter] = usePersistedLocalFilter(projectId, "overview_processArea");
  const [dfgLocalFilter, setDfgLocalFilter] = usePersistedLocalFilter(projectId, "overview_dfg");
  // Same project-stored layout as Analysis → OC-DFG.
  const ocdfgLayout = useProjectLayoutStorage(selectedFile?.project, OCDFG_OVERVIEW_LAYOUT_KEY);
  // Opening a project from the start page, the DFG mounts once the page
  // transition has finished (its card keeps its height meanwhile). Only the
  // moment it mounts changes.
  const transitionDone = usePageTransitionDone();

  return (
    // A first look: the graphs' control pills start collapsed, out of the way.
    <PillStartCollapsedContext.Provider value={true}>
    <div>
      <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 pt-4">
        <LogStatistics
          fileId={selectedFile?.id}
          showNumEvents={true}
          showNumActivities={true}
          showNumObjects={true}
          showNumObjectTypes={true}
        />
        <ProcessArea
          fileId={selectedFile?.id}
          initialLocalFilterParams={processAreaFilter}
          onLocalFilterChange={setProcessAreaFilter}
        />
        {/* No padding below the canvas: it runs to the card's edge (the card
            clips it at the rounded corners), so the pill sits at the bottom
            of the card and its shadow isn't cut off above an empty strip. */}
        <Card className="@container/card gap-0 overflow-hidden pt-4 pb-0" data-testid="overview-dfg-card">
          {/* px-4: the title lines up with the canvas's legend (its 16 px inset). */}
          <CardHeader className="items-center relative z-10 justify-between px-4">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>Object-Centric Directly-Follows Graph</CardTitle>
              <GlobalFilterToggle filterEnabled={dfgFilterEnabled} onToggle={() => setDfgFilterEnabled(p => !p)} />
              <LocalFilterDropdown fileId={selectedFile?.id} onFilterChange={setDfgLocalFilter} value={dfgLocalFilter} />
            </div>
            <CardDescription>Directly-follows relations per object type with arc weights and automatic layout</CardDescription>
            {/* Top right: lanes or metro map. */}
            <CardAction>
              <div ref={setDfgStyleHost} />
            </CardAction>
          </CardHeader>
          <CardContent className="h-[min(640px,70svh)] p-0">
            {transitionDone && <NewOCDFGVariantsVisualizer
              height="100%"
              fileId={selectedFile?.id}
              showControls={true}
              initialInteractionLocked={true}
              layoutDirection="TB"
              filterEnabled={dfgFilterEnabled}
              onToggleFilter={() => setDfgFilterEnabled(p => !p)}
              showTitle={false}
              localFilterParams={dfgLocalFilter}
              onLocalFilterChange={setDfgLocalFilter}
              storedLayout={ocdfgLayout.stored}
              onLayoutChange={ocdfgLayout.save}
              layoutScope={ocdfgLayout.scope}
              styleSwitchHost={dfgStyleHost}
            />}
          </CardContent>
        </Card>
      </div>
    </div>
    </PillStartCollapsedContext.Provider>
  )
}

export default DevDashboard;
