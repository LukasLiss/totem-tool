/**
 * Dashboard widget for object-centric alignments.
 *
 * Edit mode: a draft of the widget (AlignmentSketch); a double-click opens
 * the settings popup — dashboard-level switches (settings panel in view
 * mode, compute automatically) followed by the preselection: OCPN model,
 * process execution source and the execution itself. Like the other
 * widgets' popups it works on a draft of the settings and stores them on
 * Apply. View mode hosts the explorer with that preselection; changes made
 * there are not persisted.
 */
import { useCallback, useEffect, useState } from "react";
import type { GridStackNode } from "gridstack";

import { WidgetHeader } from "@/components/ui/WidgetTitle";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

import type { ComponentProps } from "../componentMap";
import WidgetDraftTile from "../WidgetDraftTile";
import { ChartSettingsDialog, ChartSettingsLayout } from "../sql-widgets/chartSettings";
import { GRAPH_SKETCH_MAX_WIDTH } from "../sketchScale";
import AlignmentSketch from "./AlignmentSketch";
import { useExecutions, useLogOptions, useOcpnAssets } from "./hooks";
import { OCAlignmentExplorer } from "./OCAlignmentExplorer";
import { OCAlignmentSettingsPanel } from "./OCAlignmentSettingsPanel";
import { settingsFromNode, settingsToNode, sourceBlocker, type OCAlignmentSettings } from "./settings";

function SettingSwitch({ id, label, hint, checked, onChange }: {
  id: string; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

const ALIGNMENT_SKETCH_HINT =
  "Layout preview: the tiles with the alignment cost and the number of synchronous, log and model moves, and the " +
  "alignment of one process execution: moves as boxes (log above, model below) in their move style, object chips " +
  "in the object types' colors. Placeholders stand in for the real moves.";

/**
 * The settings popup's body: the switches and the preselection the edit form
 * always had, beside the draft. It works on a draft of the settings (mounted
 * on every open) and hands the widget fields over on Apply.
 */
function AlignmentSettingsBody({
  node,
  fileId,
  projectId,
  onApply,
  onCancel,
}: {
  node: ComponentProps["node"];
  fileId: number | null;
  projectId: number | null;
  onApply: (fields: Partial<GridStackNode>) => void;
  onCancel: () => void;
}) {
  const [settings, setSettings] = useState<OCAlignmentSettings>(() => settingsFromNode(node));
  const [showControls, setShowControls] = useState(node.show_controls ?? true);
  const [automaticLoading, setAutomaticLoading] = useState(node.automatic_loading ?? false);

  const assets = useOcpnAssets(projectId);
  const options = useLogOptions(fileId);
  const executions = useExecutions(fileId, settings, true);
  const id = `oc-alignment-${node.component_id}`;

  return (
    <ChartSettingsLayout
      heading="Object-centric alignment settings"
      idPrefix={id}
      onApply={() =>
        onApply({
          ...settingsToNode(settings),
          show_controls: showControls,
          automatic_loading: automaticLoading,
        } as Partial<GridStackNode>)
      }
      onCancel={onCancel}
      sketch={
        <AlignmentSketch
          showControls={showControls}
          showSilentMoves={settings.showSilentMoves}
          className="w-full max-w-xs md:max-w-md"
        />
      }
      sketchHint={ALIGNMENT_SKETCH_HINT}
      dataTab={
        // Own bottom space: the popup's scrolling column does not count its
        // bottom padding into the scroll, so the last field would end flush
        // against the footer.
        <div className="space-y-4 pb-4 text-left">
          <p className="text-sm text-muted-foreground">
            Aligns one process execution with an object-centric Petri net and shows the synchronous, log and
            model moves. Object types of the execution that the model does not contain are ignored.
          </p>
          <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dashboard</p>
          <SettingSwitch
            id={`${id}-controls`}
            label="Show settings in view mode"
            hint="Lets viewers pick another model or execution (not saved)."
            checked={showControls}
            onChange={setShowControls}
          />
          <SettingSwitch
            id={`${id}-auto`}
            label="Compute automatically"
            hint="Compute the preselected alignment when the dashboard opens."
            checked={automaticLoading}
            onChange={setAutomaticLoading}
          />
          <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Preselected alignment
          </p>
          <OCAlignmentSettingsPanel
            settings={settings}
            onChange={setSettings}
            assets={assets.assets}
            assetsLoading={assets.loading}
            assetsError={assets.error}
            objectTypes={options.objectTypes}
            activities={options.activities}
            columns={options.columns}
            optionsLoading={options.loading}
            processAreas={options.processAreas}
            areasLoading={options.areasLoading}
            areasError={options.areasError}
            onComputeAreas={() => void options.computeAreas()}
            executions={executions.data}
            executionsLoading={executions.loading}
            executionsError={executions.error}
            executionsBlocker={fileId ? sourceBlocker(settings) : "Select an event log first."}
            onRetryExecutions={executions.retry}
            compact
          />
        </div>
      }
    />
  );
}

export const OCAlignmentComponent: React.FC<ComponentProps> = ({
  node,
  onUpdate,
  isEditMode = false,
  selectedFile,
}) => {
  const fileId = selectedFile?.id && selectedFile.id > 0 ? selectedFile.id : null;
  const projectId =
    typeof selectedFile?.project === "number" && selectedFile.project > 0 ? selectedFile.project : null;
  const persisted = JSON.stringify(settingsToNode(settingsFromNode(node)));
  const [settings, setSettings] = useState<OCAlignmentSettings>(() => settingsFromNode(node));
  const [filterEnabled, setFilterEnabled] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => setSettings(settingsFromNode(JSON.parse(persisted))), [persisted]);
  const onSettingsChange = useCallback((next: OCAlignmentSettings) => setSettings(next), []);

  if (isEditMode) {
    // EDIT MODE: the tile shows a draft of the widget; the settings open in a popup.
    return (
      <WidgetDraftTile
        typeLabel="Object-centric alignment"
        sketchMaxWidth={GRAPH_SKETCH_MAX_WIDTH}
        hint={ALIGNMENT_SKETCH_HINT}
        onConfigure={() => setSettingsOpen(true)}
        sketch={
          <AlignmentSketch
            showControls={node.show_controls ?? true}
            showSilentMoves={settings.showSilentMoves}
            className="h-full w-full"
          />
        }
      >
        <ChartSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen}>
          <AlignmentSettingsBody
            node={node}
            fileId={fileId}
            projectId={projectId}
            onApply={(fields) => {
              onUpdate?.(fields);
              setSettingsOpen(false);
            }}
            onCancel={() => setSettingsOpen(false)}
          />
        </ChartSettingsDialog>
      </WidgetDraftTile>
    );
  }

  const showControls = node.show_controls ?? true;
  return (
    <div className="flex h-full w-full flex-col overflow-auto bg-background text-left">
      <WidgetHeader
        label="Object-Centric Alignment"
        filterEnabled={filterEnabled}
        onToggleFilter={() => setFilterEnabled((v) => !v)}
      />
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
      <OCAlignmentExplorer
        key={`${persisted}|${fileId}|${filterEnabled}`}
        fileId={fileId}
        projectId={projectId}
        settings={settings}
        onSettingsChange={onSettingsChange}
        showControls={showControls}
        autoStart={node.automatic_loading ?? false}
        filterEnabled={filterEnabled}
        compact
        graphHeight={showControls ? 380 : "fill"}
      />
      </div>
    </div>
  );
};

export default OCAlignmentComponent;
