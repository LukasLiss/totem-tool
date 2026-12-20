import { useCallback, useContext, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";
import { DashboardContext } from "@/contexts/DashboardContext";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import ProcessArea from "@/react_component/ProcessArea";
import NewOCDFGVariantsVisualizer from "@/react_component/NewOCDFGVariantsVisualizer";
import { OCDFG_PROJECT_LAYOUT_KEY } from "@/react_component/ocdfg-layout/options";
import { useProjectLayoutStorage } from "@/react_component/ocdfg-layout/useLayoutOptions";
import OCCNVisualizer from "@/react_component/OCCNVisualizer";
import VariantsExplorer from "@/react_component/VariantsExplorer";
import DottedChart from "@/react_component/DottedChart";
import { GlobalFilterToggle } from "@/components/ui/GlobalFilterToggle";
import { LocalFilterDropdown } from "@/components/ui/LocalFilterDropdown";
import OCPNVisualizer from "@/react_component/OCPNVisualizer";
import TotemMiner from "@/react_component/TotemMiner";
import { SqlQueryAnalysis } from "@/components/SqlQueryAnalysis";
import OrgaMiningExplorer from "@/react_component/OrgaMiningExplorer";
import OCHandoverExplorer from "@/react_component/OCHandoverExplorer";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePersistedLocalFilter } from "@/hooks/usePersistedLocalFilter";
import { PillStartCollapsedContext } from "@/components/canvas/pillContext";
import { FILLS_PAGE } from "@/components/analysisFillsPage";

/**
 * Height of the graph canvases. On a phone a 700px canvas is taller than the
 * screen and leaves no page to grab for scrolling past it, so it is capped to
 * a share of the viewport there.
 */
const CANVAS_HEIGHT_CLASS = "h-[min(700px,70svh)]";
// Cards with a graph canvas get `overflow-hidden pb-0`: the canvas runs to the
// card's bottom edge (clipped at its rounded corners), so the control pill
// sits at the bottom of the card, not above an empty strip that cut its shadow.


export function AnalysisView() {
  const { viewMode } = useContext(DashboardContext);
  const { selectedFile } = useContext(SelectedFileContext);
  const [filterEnabled, setFilterEnabled] = useState(true);
  const toggleFilter = useCallback(() => setFilterEnabled(p => !p), []);

  const projectId = selectedFile?.project ?? null;
  const [ocdfgFilter, setOcdfgFilter] = usePersistedLocalFilter(projectId, "ocdfg");
  const [occnFilter, setOccnFilter] = usePersistedLocalFilter(projectId, "occn");
  const [variantsFilter, setVariantsFilter] = usePersistedLocalFilter(projectId, "variants");
  const [dottedChartFilter, setDottedChartFilter] = usePersistedLocalFilter(projectId, "dottedChart");
  const [ocPetriNetFilter, setOcPetriNetFilter] = usePersistedLocalFilter(projectId, "ocPetriNet");
  const [totemMinerFilter, setTotemMinerFilter] = usePersistedLocalFilter(projectId, "totemMiner");
  const [processAreaFilter, setProcessAreaFilter] = usePersistedLocalFilter(projectId, "processArea");
  const [orgaMiningFilter, setOrgaMiningFilter] = usePersistedLocalFilter(projectId, "orgaMining");
  const [ocHandoverFilter, setOcHandoverFilter] = usePersistedLocalFilter(projectId, "ocHandover");
  // The OC-DFG layout is stored with the project (the overview keeps its own).
  const viewComponent = viewMode.type === "analysis" ? viewMode.component : null;
  // The OC-DFG's animation card goes into its card's header (an overlay over the card).
  const [ocdfgAnimationHost, setOcdfgAnimationHost] = useState<HTMLDivElement | null>(null);
  // Its Lanes/Metro switch goes into the header's top right, as the process areas' source chip.
  const [ocdfgStyleHost, setOcdfgStyleHost] = useState<HTMLDivElement | null>(null);
  const ocdfgLayout = useProjectLayoutStorage(
    viewComponent === "ocdfg" ? selectedFile?.project : undefined,
    OCDFG_PROJECT_LAYOUT_KEY,
  );

  if (viewMode.type !== "analysis") return null;

  const renderComponent = () => {
    switch (viewMode.component) {
      case "processArea":
        return (
          // Fills the page like the OC-DFG (see FILLS_PAGE); on a phone the
          // wrapper keeps the capped canvas height and the card fills that.
          <div className={`${CANVAS_HEIGHT_CLASS} w-full min-w-0 md:flex md:h-auto md:flex-col md:[&>*]:min-h-0 md:[&>*]:flex-1`}>
            <ProcessArea
              // A deep link from the asset store opens that composition.
              key={viewMode.openAssetId ?? "process-area"}
              fileId={selectedFile?.id}
              height="100%"
              initialCompositionAssetId={viewMode.openAssetId ?? null}
              initialLocalFilterParams={processAreaFilter}
              onLocalFilterChange={setProcessAreaFilter}
            />
          </div>
        );

      case "ocdfg":
        // From md up it fills the page, inset like a dashboard widget (see
        // FILLS_PAGE); on a phone it keeps the capped canvas height.
        return (
          <div className="w-full min-w-0 md:flex md:flex-col">
            <Card className="relative gap-0 overflow-hidden pt-4 pb-0 md:min-h-0 md:flex-1">
              {/* The animation card sits top right in the header, reaching down over the canvas when expanded. */}
              <div ref={setOcdfgAnimationHost} className="pointer-events-none absolute inset-0 z-20" />
              {/* px-4: the title lines up with the canvas's legend (its 16 px inset). */}
              <CardHeader className="px-4">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>Object-Centric DFG</CardTitle>
                  <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={toggleFilter} />
                  <LocalFilterDropdown fileId={selectedFile?.id} onFilterChange={setOcdfgFilter} value={ocdfgFilter} />
                </div>
                <CardDescription>Directly-Follows Graph visualization</CardDescription>
                {/* Top right: lanes or metro map. */}
                <CardAction>
                  <div ref={setOcdfgStyleHost} />
                </CardAction>
              </CardHeader>
              <CardContent className={`${CANVAS_HEIGHT_CLASS} p-0 md:h-auto md:min-h-0 md:flex-1`}>
                <NewOCDFGVariantsVisualizer
                  height="100%"
                  fileId={selectedFile?.id}
                  filterEnabled={filterEnabled}
                  onToggleFilter={toggleFilter}
                  showTitle={false}
                  localFilterParams={ocdfgFilter}
                  onLocalFilterChange={setOcdfgFilter}
                  storedLayout={ocdfgLayout.stored}
                  onLayoutChange={ocdfgLayout.save}
                  layoutScope={ocdfgLayout.scope}
                  animationHost={ocdfgAnimationHost}
                  styleSwitchHost={ocdfgStyleHost}
                />
              </CardContent>
            </Card>
          </div>
        );

      case "occn":
        // Fills the page like the OC-DFG (see FILLS_PAGE).
        return (
          <div className="w-full min-w-0 md:flex md:flex-col">
            <Card className="gap-0 overflow-hidden pt-4 pb-0 md:min-h-0 md:flex-1">
              {/* px-4: the title lines up with the canvas's legend (its 16 px inset). */}
              <CardHeader className="px-4">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>Object-Centric Causal Net</CardTitle>
                  <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={toggleFilter} />
                  <LocalFilterDropdown fileId={selectedFile?.id} onFilterChange={setOccnFilter} value={occnFilter} />
                </div>
                <CardDescription>Causal net with activity bindings and automatic layout</CardDescription>
              </CardHeader>
              <CardContent className={`${CANVAS_HEIGHT_CLASS} p-0 md:h-auto md:min-h-0 md:flex-1`}>
                <ReactFlowProvider>
                  <OCCNVisualizer
                    height="100%"
                    fileId={selectedFile?.id}
                    showTitle={false}
                    filterEnabled={filterEnabled}
                    onToggleFilter={toggleFilter}
                    localFilterParams={occnFilter}
                  />
                </ReactFlowProvider>
              </CardContent>
            </Card>
          </div>
        );

      case "variants":
        return (
          <div className="w-full min-w-0 max-w-7xl">
            <Card className="@container/card pt-4">
              <CardHeader className="items-center relative z-10 justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>Variants Explorer</CardTitle>
                  <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={toggleFilter} />
                  <LocalFilterDropdown fileId={selectedFile?.id} onFilterChange={setVariantsFilter} value={variantsFilter} />
                </div>
                <CardDescription>Object-centric variant analysis</CardDescription>
              </CardHeader>
              <CardContent className="p-0 pb-4">
                <VariantsExplorer
                  fileId={selectedFile?.id}
                  colWidth={120}
                  embedded={true}
                  filterEnabled={filterEnabled}
                  localFilterParams={variantsFilter}
                />
              </CardContent>
            </Card>
          </div>
        );

      case "dottedChart":
        // Fills the page like the OC-DFG (see FILLS_PAGE); overflow-hidden
        // pb-0 as on the other canvas cards, so the pill sits at the bottom.
        return (
          <div className="w-full min-w-0 md:flex md:flex-col">
            <Card className="@container/card gap-0 overflow-hidden pt-4 pb-0 md:min-h-0 md:flex-1">
              {/* px-4: the title lines up with the canvas's legend (its 16 px inset). */}
              <CardHeader className="px-4">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>OC Dotted Chart</CardTitle>
                  <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={toggleFilter} />
                  <LocalFilterDropdown fileId={selectedFile?.id} onFilterChange={setDottedChartFilter} value={dottedChartFilter} />
                </div>
                <CardDescription>Object-centric event distribution</CardDescription>
              </CardHeader>
              <CardContent className={`${CANVAS_HEIGHT_CLASS} p-0 md:h-auto md:min-h-0 md:flex-1`}>
                <DottedChart
                  fileId={selectedFile?.id}
                  xAxis={{ type: "time" }}
                  yAxis={{ type: "activity" }}
                  colorBy={{ type: "activity" }}
                  shapeBy={{ type: "none" }}
                  rowOrder="first_occurrence"
                  rowOrderDirection="asc"
                  maxPoints={10000}
                  showControls={true}
                  filterEnabled={filterEnabled}
                  localFilterParams={dottedChartFilter}
                  className="h-full"
                />
              </CardContent>
            </Card>
          </div>
        );

      case 'ocPetriNet':
        // Fills the page like the OC-DFG (see FILLS_PAGE).
        return (
          <div className="w-full min-w-0 md:flex md:flex-col">
            <Card className="gap-0 overflow-hidden pt-4 pb-0 md:min-h-0 md:flex-1">
              {/* px-4: the title lines up with the canvas's legend (its 16 px inset). */}
              <CardHeader className="px-4">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>OC Petri Net</CardTitle>
                  <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={toggleFilter} />
                  <LocalFilterDropdown fileId={selectedFile?.id} onFilterChange={setOcPetriNetFilter} value={ocPetriNetFilter} />
                </div>
                <CardDescription>
                  Object-Centric Petri Net discovered from the event log
                </CardDescription>
              </CardHeader>
              <CardContent className={`${CANVAS_HEIGHT_CLASS} p-0 md:h-auto md:min-h-0 md:flex-1`}>
                <OCPNVisualizer
                  height="100%"
                  fileId={selectedFile?.id}
                  autoStart={true}
                  showControls={true}
                  filterEnabled={filterEnabled}
                  localFilterParams={ocPetriNetFilter}
                />
              </CardContent>
            </Card>
          </div>
        );

      case 'totemMiner':
        return (
          // Fills the page like the OC-DFG (see FILLS_PAGE and the process areas above).
          <div className={`${CANVAS_HEIGHT_CLASS} w-full min-w-0 md:flex md:h-auto md:flex-col md:[&>*]:min-h-0 md:[&>*]:flex-1`}>
            <TotemMiner
              variant="analysis"
              fileId={selectedFile?.id}
              height="100%"
              filterEnabled={filterEnabled}
              onToggleFilter={toggleFilter}
              initialLocalFilterParams={totemMinerFilter}
              onLocalFilterChange={setTotemMinerFilter}
            />
          </div>
        );

      case 'sqlQuery':
        return (
          <div className="w-full min-w-0 max-w-7xl">
            <SqlQueryAnalysis
              fileId={selectedFile?.id}
              projectId={selectedFile?.project}
              height={760}
            />
          </div>
        );
      case 'orgaMining':
        return (
          <OrgaMiningView
            fileId={selectedFile?.id}
            fileName={selectedFile?.file?.split("/").pop()}
            filterEnabled={filterEnabled}
            onToggleFilter={toggleFilter}
            orgaMiningFilter={orgaMiningFilter}
            onOrgaMiningFilterChange={setOrgaMiningFilter}
            ocHandoverFilter={ocHandoverFilter}
            onOcHandoverFilterChange={setOcHandoverFilter}
          />
        );

      default:
        return null;
    }
  };

  const fillsPage = FILLS_PAGE.has(viewMode.component);
  return (
    <div className={fillsPage ? "flex flex-col md:min-h-0 md:flex-1" : "flex flex-col md:min-h-full"}>
      {/* Keyed by component: the cases share a tree shape, so without this
          React reuses the ReactFlowProvider across a switch and the incoming
          view briefly renders the outgoing view's nodes — which is where the
          "Edge type occnArc not found" warnings came from. */}
      <div
        key={viewMode.component}
        className={fillsPage ? "flex-1 flex justify-center p-4 md:min-h-0 md:p-2.5" : "flex-1 flex justify-center p-4 pt-4"}
      >
        {/* Analysis is for working with the graphs: their control pills start open. */}
        <PillStartCollapsedContext.Provider value={false}>
          {renderComponent()}
        </PillStartCollapsedContext.Provider>
      </div>
    </div>
  );
}

export default AnalysisView;

const SLIDES = [
  { key: "orga",     label: "Resource Profiling" },
  { key: "handover", label: "Object-Centric Handover of Work" },
] as const;

/**
 * Organizational mining: resource profiling and handover of work, one at a
 * time. Both stay mounted so the clusters found by the profiling carry over
 * to the handover explorer without recomputing.
 */
function OrgaMiningView({
  fileId,
  fileName,
  filterEnabled,
  onToggleFilter,
  orgaMiningFilter,
  onOrgaMiningFilterChange,
  ocHandoverFilter,
  onOcHandoverFilterChange,
}: {
  fileId?: number;
  fileName?: string;
  filterEnabled: boolean;
  onToggleFilter: () => void;
  orgaMiningFilter?: Record<string, string>;
  onOrgaMiningFilterChange?: (params: Record<string, string>) => void;
  ocHandoverFilter?: Record<string, string>;
  onOcHandoverFilterChange?: (params: Record<string, string>) => void;
}) {
  const [activeIdx, setActiveIdx] = useState(0);
  const activeFilterChange = activeIdx === 0 ? onOrgaMiningFilterChange : onOcHandoverFilterChange;

  return (
    <div className="w-full max-w-7xl flex flex-col gap-3">
      <div className="flex items-center justify-between px-1">
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous organizational mining view"
          onClick={() => setActiveIdx(i => (i + SLIDES.length - 1) % SLIDES.length)}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-muted-foreground">
            {SLIDES[activeIdx].label}
          </span>
          <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={onToggleFilter} />
          {activeFilterChange && (
            // Keyed per slide so the dropdown's rule state never carries over.
            <LocalFilterDropdown key={activeIdx} fileId={fileId} onFilterChange={activeFilterChange} value={activeIdx === 0 ? orgaMiningFilter : ocHandoverFilter} />
          )}
        </div>
        <Button
          variant="outline"
          size="icon"
          aria-label="Next organizational mining view"
          onClick={() => setActiveIdx(i => (i + 1) % SLIDES.length)}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      <div className={activeIdx !== 0 ? "hidden" : undefined}>
        <OrgaMiningExplorer
          fileId={fileId}
          filterEnabled={filterEnabled}
          localFilterParams={Object.keys(orgaMiningFilter ?? {}).length > 0 ? orgaMiningFilter : undefined}
        />
      </div>
      <div className={activeIdx !== 1 ? "hidden" : undefined}>
        <OCHandoverExplorer
          fileId={fileId}
          fileName={fileName}
          filterEnabled={filterEnabled}
          localFilterParams={Object.keys(ocHandoverFilter ?? {}).length > 0 ? ocHandoverFilter : undefined}
        />
      </div>
    </div>
  );
}
