import { AppSidebar } from "@/components/app-sidebar"
import { useContext, useEffect } from "react";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import { DashboardContext } from "./contexts/DashboardContext"
import { DevDashboard } from "./components/dev_dashboard";
import { AnalysisView } from "./components/AnalysisView";
import { FILLS_PAGE } from "./components/analysisFillsPage";
import { OccnConformanceView } from "./components/occn-conformance/OccnConformanceView";
import { TotemConformanceView } from "./components/totem-conformance/TotemConformanceView";
import { OcpnFlattenedReplayView } from "./components/ocpn-flattened-replay/OcpnFlattenedReplayView";
import { OCAlignmentView } from "./components/oc-alignment/OCAlignmentView";
import { OcdfgConformanceView } from "./components/ocdfg-conformance/OcdfgConformanceView";
import { ModelAssetsView } from "./components/ModelAssetsView";
import { ImageAssetsView } from "./components/ImageAssetsView";
import { QueryAssetsView } from "./components/QueryAssetsView";
import { ProcessAreaAssetsView } from "./components/ProcessAreaAssetsView";
import { EditorView } from "./editors/EditorView";
import { PlayoutView } from "./playout/PlayoutView";
import Grid from './components/grid';
import FilterChipStack from "@/components/FilterChipStack";
import CommandField from "@/components/CommandField";
import ComputationPanel from "@/components/ComputationPanel";
import { FilterStackProvider } from "@/contexts/FilterStackContext";
import { ExampleProjectBanner } from "@/components/example-project/ExampleProjectBanner";

/**
 * The sidebar lies over the page: a drawer on a phone, and expanded over the
 * page on larger screens (overlay mode). Picking a view from it should reveal
 * that view, so it closes on every view change.
 */
function CloseMobileSidebarOnNavigate() {
  const { viewMode } = useContext(DashboardContext);
  const { setOpenMobile, setOpen, overlay } = useSidebar();
  useEffect(() => {
    setOpenMobile(false);
    if (overlay) setOpen(false);
    // Only on a view change: setOpen changes with the open state itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, setOpenMobile, overlay]);
  return null;
}

export function ProcessOverview() {
  const { viewMode } = useContext(DashboardContext);

  const renderContent = () => {
    switch (viewMode.type) {
      case 'overview':
        return <DevDashboard />;
      case 'analysis':
        return <AnalysisView />;
      case 'modelAssets':
        return <ModelAssetsView />;
      case 'imageAssets':
        return <ImageAssetsView />;
      case 'queryAssets':
        return <QueryAssetsView initialAssetId={viewMode.openAssetId} />;
      case 'processAreaAssets':
        return <ProcessAreaAssetsView />;
      case 'conformance':
        if (viewMode.component === 'totem') {
          return <TotemConformanceView initialAssetId={viewMode.assetId} />;
        }
        if (viewMode.component === 'ocpnReplay') {
          return <OcpnFlattenedReplayView initialAssetId={viewMode.assetId} />;
        }
        if (viewMode.component === 'ocAlignment') {
          return <OCAlignmentView initialAssetId={viewMode.assetId} />;
        }
        if (viewMode.component === 'ocdfg') {
          return <OcdfgConformanceView initialAssetId={viewMode.assetId} />;
        }
        return <OccnConformanceView initialAssetId={viewMode.assetId} />;
      case 'editor':
        return <EditorView />;
      case 'playout':
        return <PlayoutView />;
      case 'dashboard':
        return <Grid />;
      default:
        return <DevDashboard />;
    }
  };

  return (
    // Overlay: opening the sidebar never narrows the page (no re-layout of the
    // dashboard or the visualizers); it starts collapsed to its icon strip.
    <SidebarProvider overlay defaultOpen={false}>
      <AppSidebar />
      <CloseMobileSidebarOnNavigate />
      {/* Exactly as tall as the window (less the inset sidebar's 4 px margin
          above and below from md up): the page itself never scrolls; the top
          bar stays and only the content below it scrolls. */}
      {/* view-transition-name: the start page's box opens up into this card
          when a project opens (see startPageTransition). */}
      <SidebarInset className="h-dvh md:h-[calc(100dvh-0.5rem)] overflow-hidden [view-transition-name:totem-page]">
        <FilterStackProvider>
          <ExampleProjectBanner />
          {viewMode.type !== 'dashboard' && (
            <header className="flex shrink-0 items-center gap-3 px-4 border-b bg-background" style={{ minHeight: 60 }}>
              {/* Phones only: there the sidebar is a drawer with no icon strip.
                  From md up, the logo in the sidebar opens it. */}
              <SidebarTrigger className="shrink-0 md:hidden" style={{ width: 36, height: 36 }} />
              <div className="w-px h-7 bg-border shrink-0 md:hidden" />
              <div className="flex-1 overflow-x-auto">
                <FilterChipStack />
              </div>
              <CommandField />
            </header>
          )}
          {/* The content below the bar scrolls. The dashboard brings its own
              bar and scroll area: it gets the whole height as a flex child
              (a percentage height would not resolve in every browser). */}
          <div
            className={
              viewMode.type === 'dashboard'
                ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                : viewMode.type === 'analysis' && FILLS_PAGE.has(viewMode.component)
                  ? // These analysis views fill the page like a dashboard widget (AnalysisView).
                    'flex min-h-0 flex-1 flex-col overflow-auto'
                  : 'min-h-0 flex-1 overflow-auto'
            }
          >
            {renderContent()}
          </div>
          <ComputationPanel />
        </FilterStackProvider>
      </SidebarInset>
    </SidebarProvider>
  )
}

export default ProcessOverview;
