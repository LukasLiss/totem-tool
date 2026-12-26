import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { GlobalFilterToggle } from '@/components/ui/GlobalFilterToggle';
import { LocalFilterDropdown } from '@/components/ui/LocalFilterDropdown';
import { Button } from '@/components/ui/button';
import { WidgetTitle } from '@/components/ui/WidgetTitle';
import { Slider } from '@/components/ui/slider';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ChevronDown, Layers, Loader2, Pencil, RefreshCcw, Save } from 'lucide-react';
import { toast } from 'sonner';
import TotemVisualizer, {
  type ProcessAreaDiscoveryInfo,
  type TotemVisualizerControls,
} from './TotemVisualizer';
import { SelectedFileContext } from '@/contexts/SelectedFileContext';
import { extractAssetApiError } from '@/api/assetsApi';
import { createProcessAreaAsset, updateProcessAreaAsset } from '@/api/processAreaAssetsApi';
import { useProcessAreaAssets, useProcessAreaAssetsStore } from '@/store/processAreaAssetsStore';
import { useProcessAreaStore } from '@/store/processAreaStore';
import { useObjectTypeColors } from '@/hooks/useObjectTypeColors';

const NO_TYPES: string[] = [];
import { ProcessAreaEditor } from './process-area/ProcessAreaEditor';
import type { ProcessAreaDetailModel } from './process-area/detailModel';
import {
  compositionFromLayers,
  compositionToLayers,
  fromAssetContent,
  hasBlockingProblems,
  type ProcessAreaComposition,
} from './process-area/composition';
import { discoveredSnapshotAreas } from './variants/variantsApi';
import {
  PROCESS_AREA_ALGORITHM_LABELS,
  PROCESS_AREA_PARAM_RANGES,
  type ProcessAreaAlgorithm,
  type ProcessAreaParams,
} from './processAreaParams';

export type { TotemVisualizerControls } from './TotemVisualizer';

/**
 * The five tunables of the advanced algorithm.
 *
 * `alpha` and `beta` are labelled by what they do rather than by their symbol:
 * alpha decides how hard resources are pushed above the types they serve,
 * beta how hard related types are pulled onto the same layer. Both are shown
 * with their symbol so the panel maps onto the thesis.
 */
const PARAM_CONTROLS: Array<{
  key: keyof ProcessAreaParams;
  label: string;
  hint: string;
}> = [
  { key: 'wTemporal', label: 'Temporal', hint: 'Resources outlive what they serve' },
  { key: 'wCardinality', label: 'Cardinality', hint: 'Resources serve varying numbers of objects' },
  { key: 'wDivergence', label: 'Divergence', hint: 'Resources are swapped out between executions' },
  { key: 'alpha', label: 'Separation (α)', hint: 'How strongly resources are pushed upwards' },
  { key: 'beta', label: 'Cohesion (β)', hint: 'How strongly related types are pulled together' },
];

export type ProcessAreaProps = {
  fileId?: number | string | null;
  embedded?: boolean;
  backendBaseUrl?: string;
  height?: string | number;
  /** Persisted dashboard settings, if this instance lives in a dashboard. */
  initialAlgorithm?: ProcessAreaAlgorithm;
  initialParams?: Partial<ProcessAreaParams>;
  onSettingsChange?: (settings: {
    algorithm: ProcessAreaAlgorithm;
    params: ProcessAreaParams;
  }) => void;
  /** The model opened areas show (directly-follows graph, Petri net or causal net). */
  initialDetailModel?: ProcessAreaDetailModel;
  onDetailModelChange?: (model: ProcessAreaDetailModel) => void;
  initialLocalFilterParams?: Record<string, string>;
  onLocalFilterChange?: (params: Record<string, string>) => void;
  /** Stored composition (PROCESS_AREAS asset) to show instead of the discovery. */
  initialCompositionAssetId?: number | null;
  /** Fired when the user switches between the discovery and a stored composition. */
  onCompositionAssetChange?: (assetId: number | null) => void;
  /**
   * `analysis` (default): the Analysis view, with the choice of areas,
   * algorithm and parameters (chip under the title) and Adjust, Save and
   * Reload in the pill. `dashboard`: title, filters and the diagram only;
   * the widget's settings set the rest.
   */
  variant?: 'analysis' | 'dashboard';
};

const DISCOVERED = '__discovered__';
const UNSAVED = '__unsaved__';

/** "Process areas", "Process areas 2", … — the first name no stored asset has. */
function freshCompositionName(taken: string[]): string {
  const names = new Set(taken.map((n) => n.toLocaleLowerCase()));
  if (!names.has('process areas')) return 'Process areas';
  let n = 2;
  while (names.has(`process areas ${n}`)) n += 1;
  return `Process areas ${n}`;
}

import { API_BASE_URL } from '../config/api';
import { usePageTransitionDone } from '@/lib/pageTransition';

export default function ProcessArea({
  fileId,
  embedded = false,
  backendBaseUrl = API_BASE_URL,
  height = 600,
  initialAlgorithm,
  initialParams,
  onSettingsChange,
  initialDetailModel,
  onDetailModelChange,
  initialLocalFilterParams,
  onLocalFilterChange,
  initialCompositionAssetId,
  onCompositionAssetChange,
  variant = 'analysis',
}: ProcessAreaProps) {
  const [totemControls, setTotemControls] = useState<TotemVisualizerControls | null>(null);
  const [reloadSignal, setReloadSignal] = useState(0);
  const [filterEnabled, setFilterEnabled] = useState(true);
  const [localFilterParams, setLocalFilterParams] = useState<Record<string, string>>(initialLocalFilterParams ?? {});

  // Follow the host's filter when it changes from outside (loaded
  // asynchronously, or reset on a project switch).
  const initialLocalFilterJson = JSON.stringify(initialLocalFilterParams ?? {});
  useEffect(() => {
    setLocalFilterParams((prev) =>
      JSON.stringify(prev) === initialLocalFilterJson ? prev : JSON.parse(initialLocalFilterJson),
    );
  }, [initialLocalFilterJson]);

  // ---- compositions ------------------------------------------------------
  const { selectedFile } = useContext(SelectedFileContext);
  const projectId = selectedFile?.project ?? null;
  const storedAssets = useProcessAreaAssets(projectId);
  const upsertAsset = useProcessAreaAssetsStore((state) => state.upsert);
  const [discovery, setDiscovery] = useState<ProcessAreaDiscoveryInfo | null>(null);
  /** Shown instead of the discovered areas; null shows the discovery. */
  const [composition, setComposition] = useState<ProcessAreaComposition | null>(null);
  /** Applied edits that are not stored in the project assets yet. */
  const [dirty, setDirty] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const numericFileId = Number(fileId);
  const validFileId = Number.isFinite(numericFileId) && numericFileId > 0 ? numericFileId : null;
  const activeAssetId = composition?.source?.kind === 'asset' ? composition.source.assetId ?? null : null;

  const handleDiscoveryLoaded = useCallback((info: ProcessAreaDiscoveryInfo) => {
    setDiscovery(info);
  }, []);

  // A different log: start from its discovery again unless a stored
  // composition is pinned (dashboards).
  const lastFileRef = useRef(validFileId);
  useEffect(() => {
    if (lastFileRef.current === validFileId) return;
    lastFileRef.current = validFileId;
    setDiscovery(null);
    if (!activeAssetId) {
      setComposition(null);
      setDirty(false);
    }
  }, [validFileId, activeAssetId]);

  const loadAsset = useCallback(
    (assetId: number) => {
      const asset = storedAssets.assets.find((a) => a.id === assetId);
      if (!asset) return false;
      setComposition(
        fromAssetContent(asset.content_json, {
          name: asset.name,
          assetId: asset.id,
          allObjectTypes: discovery?.allObjectTypes,
        }),
      );
      setDirty(false);
      return true;
    },
    [storedAssets.assets, discovery?.allObjectTypes],
  );

  // Open the persisted / deep-linked composition once the assets are known.
  const seededAssetRef = useRef<number | null>(null);
  useEffect(() => {
    if (!initialCompositionAssetId || seededAssetRef.current === initialCompositionAssetId) return;
    if (!storedAssets.loaded) return;
    seededAssetRef.current = initialCompositionAssetId;
    if (!loadAsset(initialCompositionAssetId)) onCompositionAssetChange?.(null);
  }, [initialCompositionAssetId, storedAssets.loaded, loadAsset, onCompositionAssetChange]);

  // A stored composition changed elsewhere (another view saved it): follow
  // it, unless there are unsaved edits here.
  const activeAsset = activeAssetId ? storedAssets.assets.find((a) => a.id === activeAssetId) : undefined;
  const activeAssetVersion = activeAsset?.updated_at;
  useEffect(() => {
    if (!activeAssetId || dirty || !activeAssetVersion) return;
    loadAsset(activeAssetId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAssetVersion]);

  const discoveredComposition = useMemo(
    () =>
      discovery
        ? compositionFromLayers(discovery.layers, {
            name: freshCompositionName(storedAssets.assets.map((a) => a.name)),
            allObjectTypes: discovery.allObjectTypes,
            source: { kind: 'discovered', algorithm: discovery.algorithm, fileId: validFileId ?? undefined },
          })
        : null,
    [discovery, storedAssets.assets, validFileId],
  );
  const compositionLayers = useMemo(
    () => (composition ? compositionToLayers(composition) : null),
    [composition],
  );
  // From the log's full type list, so a filter doesn't shift the colors.
  const typeColors = useObjectTypeColors(validFileId, discovery?.allObjectTypes ?? NO_TYPES);

  // Share what is shown, so the Variants Explorer and the alignments use
  // the same areas (the visualizer publishes plain discoveries itself).
  useEffect(() => {
    if (!validFileId) return;
    if (composition && compositionLayers) {
      useProcessAreaStore.getState().publish({
        fileId: validFileId,
        algorithm: 'manual',
        filtered: false,
        composition: { name: composition.name, assetId: activeAssetId },
        areas: compositionLayers.flatMap((layer) => layer.areas),
        objectTypeToActivities: discovery?.objectTypeToActivities ?? {},
      });
    } else if (discovery) {
      useProcessAreaStore.getState().publish({
        fileId: validFileId,
        algorithm: discovery.algorithm,
        filtered: discovery.filtered,
        areas: discoveredSnapshotAreas(discovery.layers),
        objectTypeToActivities: discovery.objectTypeToActivities,
      });
    }
    // Only when what is shown changes, not on every discovery of the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validFileId, composition, compositionLayers, activeAssetId]);

  const handleSourceChange = (value: string) => {
    if (value === UNSAVED) return;
    if (value === DISCOVERED) {
      setComposition(null);
      setDirty(false);
      onCompositionAssetChange?.(null);
      return;
    }
    const assetId = Number(value.replace('asset:', ''));
    if (loadAsset(assetId)) onCompositionAssetChange?.(assetId);
  };

  const saveDirectly = async () => {
    if (!composition || !projectId) return;
    if (hasBlockingProblems(composition)) {
      setEditorOpen(true);
      return;
    }
    setSaving(true);
    try {
      const asset = activeAssetId
        ? await updateProcessAreaAsset({ assetId: activeAssetId, composition })
        : await createProcessAreaAsset({ projectId, composition });
      upsertAsset(asset);
      setComposition({ ...composition, name: asset.name, source: { kind: 'asset', assetId: asset.id } });
      setDirty(false);
      onCompositionAssetChange?.(asset.id);
      toast.success(`Saved process areas "${asset.name}" to the project assets.`);
    } catch (error) {
      toast.error(`Saving failed: ${extractAssetApiError(error).message}`);
      setEditorOpen(true);
    } finally {
      setSaving(false);
    }
  };

  const sourceValue = composition ? (activeAssetId ? `asset:${activeAssetId}` : UNSAVED) : DISCOVERED;
  const editorSeed = composition ?? discoveredComposition;

  const handleControlsReady = useCallback((controls: TotemVisualizerControls) => {
    setTotemControls(controls);
  }, []);

  const handleReload = useCallback(() => {
    setReloadSignal((prev) => prev + 1);
  }, []);

  const heightStyle = typeof height === 'number' ? `${height}px` : height;
  const fillContainer = height === "100%";

  // Opening a project from the start page, the visualizer mounts once the
  // page transition has finished; the card (header, height) is there from
  // the start, so nothing shifts. Only the moment it mounts changes.
  const transitionDone = usePageTransitionDone();

  const isAnalysis = variant === 'analysis';

  // What the areas on screen are, for the chip: the discovery (with its
  // algorithm) or a composition (stored, edited or not saved yet).
  const sourceLabel = composition
    ? `${composition.name || 'Adjusted'}${
        !activeAssetId ? ' (not saved)' : dirty ? ' (edited)' : ''
      }`
    : `Discovered${totemControls ? ` · ${PROCESS_AREA_ALGORITHM_LABELS[totemControls.algorithm]}` : ''}`;

  const handleLocalFilter = (params: Record<string, string>) => {
    setLocalFilterParams(params);
    onLocalFilterChange?.(params);
  };

  // What the areas on screen are, in the card header's top right: the chip
  // opens the choice of shown areas, algorithm and parameters (pages only;
  // on a dashboard the widget settings do this).
  const sourceChip = (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-7 max-w-full items-center gap-1.5 rounded-full border bg-background/90 px-2.5 text-xs text-muted-foreground shadow-xs hover:bg-muted hover:text-foreground"
          aria-label="Shown process areas, algorithm and parameters"
          title="Which process areas are shown: the discovery (with its algorithm and parameters) or a composition stored in the project assets"
        >
          <Layers className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{sourceLabel}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[320px] max-w-[calc(100vw-2rem)] space-y-4">
        <div className="space-y-2">
          <Label className="text-xs">Shown areas</Label>
          <Select value={sourceValue} onValueChange={handleSourceChange}>
            <SelectTrigger className="h-8 w-full" aria-label="Shown process areas">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DISCOVERED}>Discovered areas</SelectItem>
              {composition && !activeAssetId ? (
                <SelectItem value={UNSAVED}>{composition.name || 'Adjusted'} (not saved)</SelectItem>
              ) : null}
              {storedAssets.assets.length > 0 ? (
                <>
                  <div className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                    Stored in project assets
                  </div>
                  {storedAssets.assets.map((asset) => (
                    <SelectItem key={asset.id} value={`asset:${asset.id}`}>
                      {asset.name}
                      {asset.id === activeAssetId && dirty ? ' (edited)' : ''}
                    </SelectItem>
                  ))}
                </>
              ) : null}
            </SelectContent>
          </Select>
        </div>
        {/* Algorithm and parameters belong to the discovery; a composition
            is shown as it was put together. */}
        {totemControls && !composition && (
          <>
            <div className="space-y-2">
              <Label className="text-xs">Discovery algorithm</Label>
              <Select
                value={totemControls.algorithm}
                onValueChange={(value) =>
                  totemControls.onAlgorithmChange(value as ProcessAreaAlgorithm)
                }
              >
                <SelectTrigger className="h-8 w-full" aria-label="Discovery algorithm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(PROCESS_AREA_ALGORITHM_LABELS) as ProcessAreaAlgorithm[]).map(
                    (value) => (
                      <SelectItem key={value} value={value}>
                        {PROCESS_AREA_ALGORITHM_LABELS[value]}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </div>
            {/* The parameters only exist for the advanced algorithm; showing
                them next to MLPA would suggest they do something. */}
            {totemControls.algorithm === 'advanced' && (
              <div className="space-y-3 border-t pt-3">
                <div className="space-y-1">
                  <p className="text-sm font-medium">Resource indicators</p>
                  <p className="text-xs text-muted-foreground">
                    Which signals decide what counts as a resource, and how strongly
                    the hierarchy is pulled apart.
                  </p>
                </div>
                {PARAM_CONTROLS.map(({ key, label, hint }) => (
                  <div key={key} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs">{label}</Label>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {totemControls.params[key].toFixed(2)}
                      </span>
                    </div>
                    <Slider
                      {...PROCESS_AREA_PARAM_RANGES[key]}
                      value={[totemControls.params[key]]}
                      onValueChange={(values) =>
                        totemControls.onParamChange(key, values?.[0] ?? 0)
                      }
                    />
                    <p className="text-[11px] text-muted-foreground">{hint}</p>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={totemControls.onParamsReset}
                >
                  Reset to defaults
                </Button>
              </div>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );

  // Top left on the canvas, dashboards only: the title with the filters, as
  // on the other dashboard widgets. On the pages the title is in the card
  // header, like the other components' there.
  const overlay = isAnalysis ? undefined : (
    <WidgetTitle
      label="Process Area Visualizer"
      fileId={fileId}
      filterEnabled={filterEnabled}
      onToggleFilter={() => setFilterEnabled((prev) => !prev)}
      localFilterParams={localFilterParams}
      onLocalFilterChange={handleLocalFilter}
    />
  );

  // The Analysis view's own actions, in the control pill: adjust the areas,
  // store an adjusted composition, run the discovery again.
  const pillExtras = isAnalysis ? (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="rounded-full h-9 w-9"
        onClick={() => setEditorOpen(true)}
        disabled={!editorSeed}
        title={
          editorSeed
            ? 'Adjust: move object types between process areas and levels, name the areas and choose their activities'
            : 'Waiting for the discovery to finish'
        }
        aria-label="Adjust the process areas"
      >
        <Pencil className="h-4 w-4" />
      </Button>
      {composition && (dirty || !activeAssetId) ? (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="rounded-full h-9 w-9"
          onClick={() => void saveDirectly()}
          disabled={saving || !projectId}
          title={activeAssetId ? 'Store the changes in the project assets' : 'Store this composition in the project assets'}
          aria-label={saving ? 'Saving…' : 'Save'}
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="rounded-full h-9 w-9"
        onClick={handleReload}
        disabled={!fileId}
        title="Reload: run the discovery again"
        aria-label="Reload"
      >
        <RefreshCcw className="h-4 w-4" />
      </Button>
    </>
  ) : null;

  const visualizerContent = !transitionDone ? null : (
    <ReactFlowProvider>
      <TotemVisualizer
        eventLogId={fileId}
        height="100%"
        backendBaseUrl={backendBaseUrl}
        reloadSignal={reloadSignal}
        title="Totem Visualizer"
        embedded={true}
        onControlsReady={handleControlsReady}
        filterEnabled={filterEnabled}
        localFilterParams={localFilterParams}
        initialAlgorithm={initialAlgorithm}
        initialParams={initialParams}
        onSettingsChange={onSettingsChange}
        initialDetailModel={initialDetailModel}
        onDetailModelChange={onDetailModelChange}
        compositionLayers={compositionLayers}
        onDiscoveryLoaded={handleDiscoveryLoaded}
        overlay={embedded ? undefined : overlay}
        pillExtras={embedded ? undefined : pillExtras}
        compactLegend={!isAnalysis}
      />
    </ReactFlowProvider>
  );

  if (embedded) {
    return (
      <div style={{ height: heightStyle }}>
        {visualizerContent}
      </div>
    );
  }

  // On the pages (Overview, Analysis): the card header the other components
  // there have (title, filters, a line on what it shows).
  // No padding below the canvas (see AnalysisView): it runs to the card's edge.
  // Filling its container (the Analysis page from md up), the card stretches
  // as a column so the canvas takes the height left under the header.
  const card = isAnalysis ? `w-full @container/card gap-0 overflow-hidden pt-4 pb-0${fillContainer ? ' flex flex-col h-full' : ''}` : `@container/card w-full flex flex-col gap-0 py-0 overflow-hidden ${fillContainer ? 'h-full rounded-none' : ''}`;

  return (
    <Card className={card}>
      {isAnalysis && (
        // px-4: the title lines up with the canvas's legend (its 16 px inset).
        <CardHeader className="relative z-10 px-4">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Process Area Visualizer</CardTitle>
            <GlobalFilterToggle filterEnabled={filterEnabled} onToggle={() => setFilterEnabled((prev) => !prev)} />
            <LocalFilterDropdown fileId={fileId} onFilterChange={handleLocalFilter} value={localFilterParams} />
          </div>
          <CardDescription>Object types grouped into process areas and levels, with the temporal relations between them</CardDescription>
          {/* Top right: what is shown, and the choice of it. */}
          <CardAction>{sourceChip}</CardAction>
        </CardHeader>
      )}
      <CardContent
        className={`p-0 ${fillContainer ? 'flex-1 min-h-0' : ''}`}
        style={fillContainer ? undefined : { height: heightStyle }}
      >
        {visualizerContent}
      </CardContent>
      {editorSeed ? (
        <ProcessAreaEditor
          open={editorOpen}
          onOpenChange={setEditorOpen}
          initial={editorSeed}
          discovered={discoveredComposition}
          objectTypeToActivities={discovery?.objectTypeToActivities ?? {}}
          allActivities={discovery?.allActivities ?? []}
          typeColors={typeColors}
          projectId={projectId}
          assetId={activeAssetId}
          onApply={(next) => {
            setComposition(next);
            setDirty(true);
          }}
          onSaved={(next, asset) => {
            setComposition({ ...next, name: asset.name });
            setDirty(false);
            onCompositionAssetChange?.(asset.id);
          }}
        />
      ) : null}
    </Card>
  );
}
