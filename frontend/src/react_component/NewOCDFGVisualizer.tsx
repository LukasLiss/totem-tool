import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { useFilterVersion, getEffectiveFilterConfig } from '@/store/filterStore';
import { isCancelledError } from '@/store/computationStore';
import { WidgetStatus } from '@/components/ui/WidgetStatus';
import { VisualizerEmptyState } from '@/components/ui/VisualizerEmptyState';
import OcdfgView, { type OcdfgBoxSize } from './ocdfg-layout/OcdfgView';
import { WidgetTitle } from '@/components/ui/WidgetTitle';
import { fromBackendDfg } from './ocdfg-layout/graph';
import { DEFAULT_OPTIONS } from './ocdfg-layout/options';
import type { SaveLayout } from './ocdfg-layout/useLayoutOptions';
import { useActivityFrequency } from './ocdfg-layout/useActivityFrequency';

export type DfgNode = {
  id: string;
  label: string;
  types?: string[];
  metrics?: { frequency?: number; avg_lead_time?: number | null } | null;
};

export type DfgLink = {
  source: string;
  target: string;
  key?: string;
  objtype?: string;
  weight?: number;
  variant_rank?: number;
  metrics?: { frequency?: number; avg_lead_time?: number | null } | null;
};

export type OcdfgGraph = {
  nodes: DfgNode[];
  links: DfgLink[];
};

interface TraceVariantEntry {
  trace: string[];
  count: number;
  objects?: string[];
}
interface TraceVariantsForType {
  variants: TraceVariantEntry[];
  total_objects: number;
}
export type TraceVariantsMap = Record<string, TraceVariantsForType>;

interface DfgData {
  dfg: OcdfgGraph;
  trace_variants?: TraceVariantsMap;
}

interface NewOCDFGVisualizerProps {
  height?: string | number;
  data?: OcdfgGraph;
  fileId?: number;
  /** `detail`: graph only, sized by its content (process-area drill-downs). */
  variant?: 'full' | 'canvas' | 'detail';
  /** Default flow direction; the layout panel can change it. */
  layoutDirection?: 'TB' | 'LR';
  instanceId?: string;
  typeColorOverrides?: Record<string, string>;
  onSizeChange?: (size: OcdfgBoxSize) => void;
  showControls?: boolean;
  initialInteractionLocked?: boolean;
  filterEnabled?: boolean;
  /** Given: the title shows the global filter switch. */
  onToggleFilter?: () => void;
  localFilterParams?: Record<string, string>;
  /** Given: the title shows the local filter. */
  onLocalFilterChange?: (params: Record<string, string>) => void;
  /** Stored layout preferences (undefined while loading) and how to store them. */
  storedLayout?: unknown;
  onLayoutChange?: SaveLayout;
  layoutScope?: string;
}

/**
 * Object-centric directly-follows graph with a per-type minimum arc weight.
 * Laid out with the OC-DFG layout (see ocdfg-layout/layout.ts); the layout
 * button of the toolbar opens its settings.
 */
function NewOCDFGVisualizer({
  height = 'calc(100vh - 50px)',
  data,
  fileId,
  variant = 'full',
  layoutDirection = 'TB',
  typeColorOverrides,
  onSizeChange,
  showControls = true,
  initialInteractionLocked = true,
  filterEnabled = true,
  onToggleFilter,
  localFilterParams,
  onLocalFilterChange,
  storedLayout,
  onLayoutChange,
  layoutScope,
}: NewOCDFGVisualizerProps) {
  const filterVersion = useFilterVersion();
  const effectiveFilterVersion = filterEnabled ? filterVersion : 0;
  const [dfgData, setDfgData] = useState<OcdfgGraph | null>(null);
  const [loading, setLoading] = useState(false);

  const graph = useMemo(() => (dfgData ? fromBackendDfg(dfgData as Parameters<typeof fromBackendDfg>[0]) : null), [dfgData]);
  // The event-type slider; while its activities are matched to changed filters, the DFG waits.
  const activityFrequency = useActivityFrequency({
    enabled: data == null && !!fileId && !!onLocalFilterChange && variant !== 'detail',
    fileId,
    filterEnabled,
    localFilterParams,
    onLocalFilterChange,
    graph,
  });
  const frequencyPending = activityFrequency?.pending ?? false;

  useEffect(() => {
    if (data) {
      setDfgData(data);
      return;
    }
    if (!fileId) {
      setDfgData({ nodes: [], links: [] });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const filterConfig = getEffectiveFilterConfig(localFilterParams, filterEnabled);
    if (filterConfig._noResults) {
      setDfgData({ nodes: [], links: [] });
      return;
    }
    if (frequencyPending) return;
    setLoading(true);
    axios
      .get<DfgData>(`/api/new-ocdfg/?file_id=${fileId}`, { ...filterConfig, signal: controller.signal })
      .then(({ data: payload }) => {
        if (!cancelled) setDfgData(payload?.dfg ?? { nodes: [], links: [] });
      })
      .catch((err) => {
        if (cancelled) return;
        if (isCancelledError(err)) toast.info('OC-DFG computation cancelled');
        else toast.error('OC-DFG could not be loaded');
        setDfgData({ nodes: [], links: [] });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    // Leaving the page or changing the filter stops the running computation
    // on the backend as well, so it does not block the next request.
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [data, fileId, filterEnabled, effectiveFilterVersion, localFilterParams, frequencyPending]);

  const layoutDefaults = useMemo(() => ({ ...DEFAULT_OPTIONS, direction: layoutDirection }), [layoutDirection]);
  const detail = variant === 'detail';
  const noEventLog = data == null && !fileId;

  return (
    <OcdfgView
      graph={graph}
      height={height}
      sliderMode="weight"
      variant={detail ? 'detail' : 'full'}
      title={
        <WidgetTitle
          label="Object-Centric DFG (Arc Weight)"
          fileId={fileId}
          filterEnabled={filterEnabled}
          onToggleFilter={onToggleFilter}
          localFilterParams={localFilterParams}
          onLocalFilterChange={onLocalFilterChange}
        />
      }
      showControls={showControls}
      initialInteractionLocked={initialInteractionLocked}
      fileId={data == null ? fileId : undefined}
      filterEnabled={filterEnabled}
      localFilterParams={localFilterParams}
      canSaveAsset={data == null}
      typeColorOverrides={typeColorOverrides}
      layoutDefaults={layoutDefaults}
      storedLayout={storedLayout}
      saveLayout={onLayoutChange}
      layoutScope={layoutScope}
      layoutEditable={!detail}
      onSizeChange={onSizeChange}
      activityFrequency={activityFrequency}
    >
      {(loading || frequencyPending) && (
        <WidgetStatus
          kind="running"
          overlay
          label={loading ? 'Computing directly-follows graph…' : 'Matching the activity filter…'}
          fileId={fileId}
          urlIncludes="/new-ocdfg/"
          cancellable
        />
      )}
      {noEventLog && (
        <VisualizerEmptyState label="Object-Centric DFG" message="Select an event log to discover its directly-follows graph." />
      )}
    </OcdfgView>
  );
}

export default NewOCDFGVisualizer;
