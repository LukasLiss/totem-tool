import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { useFilterVersion, getEffectiveFilterConfig } from '@/store/filterStore';
import { isCancelledError } from '@/store/computationStore';
import { WidgetStatus } from '@/components/ui/WidgetStatus';
import { VisualizerEmptyState } from '@/components/ui/VisualizerEmptyState';
import type { OcdfgGraph } from './NewOCDFGVisualizer';
import OcdfgView, { type OcdfgBoxSize } from './ocdfg-layout/OcdfgView';
import { WidgetTitle } from '@/components/ui/WidgetTitle';
import { fromBackendDfg } from './ocdfg-layout/graph';
import { DEFAULT_OPTIONS } from './ocdfg-layout/options';
import type { SaveLayout } from './ocdfg-layout/useLayoutOptions';
import { useActivityFrequency } from './ocdfg-layout/useActivityFrequency';

interface DfgData {
  dfg: OcdfgGraph;
  /** Per-type total variant count — used to seed slider maxima. */
  variant_counts?: Record<string, number>;
}

interface NewOCDFGVariantsVisualizerProps {
  height?: string | number;
  data?: OcdfgGraph;
  fileId?: number;
  variant?: 'full' | 'canvas' | 'detail';
  /** Default flow direction; the layout panel can change it. */
  layoutDirection?: 'TB' | 'LR';
  instanceId?: string;
  typeColorOverrides?: Record<string, string>;
  onSizeChange?: (size: OcdfgBoxSize) => void;
  showControls?: boolean;
  initialInteractionLocked?: boolean;
  filterEnabled?: boolean;
  onToggleFilter?: () => void;
  showTitle?: boolean;
  localFilterParams?: Record<string, string>;
  onLocalFilterChange?: (params: Record<string, string>) => void;
  /** Stored layout preferences (undefined while loading) and how to store them. */
  storedLayout?: unknown;
  onLayoutChange?: SaveLayout;
  layoutScope?: string;
  /** Where the animation card goes instead of the canvas' top right (OcdfgView). */
  animationHost?: HTMLElement | null;
  /** Where the quick Lanes/Metro switch goes instead of the canvas' top right (OcdfgView). */
  styleSwitchHost?: HTMLElement | null;
}

/**
 * Object-centric directly-follows graph with a per-type slider for the
 * number of variants whose arcs are shown (filtered client-side by the
 * `variant_rank` the backend puts on every arc). Laid out with the OC-DFG
 * layout; the layout button of the toolbar opens its settings.
 */
function NewOCDFGVariantsVisualizer({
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
  onToggleFilter = () => {},
  showTitle = true,
  localFilterParams,
  onLocalFilterChange,
  storedLayout,
  onLayoutChange,
  layoutScope,
  animationHost,
  styleSwitchHost,
}: NewOCDFGVariantsVisualizerProps) {
  const filterVersion = useFilterVersion();
  const effectiveFilterVersion = filterEnabled ? filterVersion : 0;
  const [internalLocalParams, setInternalLocalParams] = useState<Record<string, string>>({});
  const effectiveLocalParams = localFilterParams ?? internalLocalParams;
  const [payload, setPayload] = useState<DfgData | null>(null);
  const [loading, setLoading] = useState(false);

  const graph = useMemo(
    () => (payload ? fromBackendDfg(payload.dfg as Parameters<typeof fromBackendDfg>[0], payload.variant_counts) : null),
    [payload],
  );
  // The event-type slider; while its activities are matched to changed filters, the DFG waits.
  // It writes where the filter is read from: the caller's, or (none given) the internal one.
  const writeLocalParams = onLocalFilterChange ?? (localFilterParams === undefined ? setInternalLocalParams : undefined);
  const activityFrequency = useActivityFrequency({
    enabled: data == null && !!fileId && variant !== 'detail' && writeLocalParams != null,
    fileId,
    filterEnabled,
    localFilterParams: effectiveLocalParams,
    onLocalFilterChange: writeLocalParams,
    graph,
  });
  const frequencyPending = activityFrequency?.pending ?? false;

  useEffect(() => {
    if (data) {
      setPayload({ dfg: data });
      return;
    }
    if (!fileId) {
      setPayload({ dfg: { nodes: [], links: [] } });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const filterConfig = getEffectiveFilterConfig(
      Object.keys(effectiveLocalParams).length > 0 ? effectiveLocalParams : undefined,
      filterEnabled,
    );
    if (filterConfig._noResults) {
      setPayload({ dfg: { nodes: [], links: [] } });
      return;
    }
    if (frequencyPending) return;
    setLoading(true);
    axios
      .get<DfgData>(`/api/new-ocdfg/?file_id=${fileId}`, { ...filterConfig, signal: controller.signal })
      .then(({ data: body }) => {
        if (!cancelled) setPayload({ dfg: body?.dfg ?? { nodes: [], links: [] }, variant_counts: body?.variant_counts });
      })
      .catch((err) => {
        if (cancelled) return;
        if (isCancelledError(err)) toast.info('OC-DFG computation cancelled');
        else toast.error('OC-DFG variants could not be loaded');
        setPayload({ dfg: { nodes: [], links: [] } });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [data, fileId, filterEnabled, effectiveFilterVersion, effectiveLocalParams, frequencyPending]);

  const layoutDefaults = useMemo(() => ({ ...DEFAULT_OPTIONS, direction: layoutDirection }), [layoutDirection]);
  const detail = variant === 'detail';
  const noEventLog = data == null && !fileId;

  const title = showTitle ? (
    <WidgetTitle
      label="Object-Centric DFG (Variants)"
      fileId={fileId}
      filterEnabled={filterEnabled}
      onToggleFilter={onToggleFilter}
      localFilterParams={effectiveLocalParams}
      onLocalFilterChange={onLocalFilterChange ?? setInternalLocalParams}
    />
  ) : undefined;

  return (
    <OcdfgView
      graph={graph}
      height={height}
      sliderMode="variants"
      variant={detail ? 'detail' : 'full'}
      title={title}
      showControls={showControls}
      initialInteractionLocked={initialInteractionLocked}
      fileId={data == null ? fileId : undefined}
      filterEnabled={filterEnabled}
      localFilterParams={Object.keys(effectiveLocalParams).length > 0 ? effectiveLocalParams : undefined}
      canSaveAsset={data == null}
      typeColorOverrides={typeColorOverrides}
      layoutDefaults={layoutDefaults}
      storedLayout={storedLayout}
      saveLayout={onLayoutChange}
      layoutScope={layoutScope}
      layoutEditable={!detail}
      onSizeChange={onSizeChange}
      animationHost={animationHost}
      styleSwitchHost={styleSwitchHost}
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

export default NewOCDFGVariantsVisualizer;
