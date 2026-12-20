/**
 * OCPNVisualizer — discovers an Object-Centric Petri Net for the selected
 * event log via the backend (`/api/files/<id>/discover_ocpn/`) and renders
 * it read-only with the same place/transition/arc components the OCPN
 * editor uses. Supports a configurable discovery timeout, re-runs, and
 * downloading the discovered net as a model JSON file.
 *
 * The canvas is the shared OCPN canvas (OcpnNetCanvas), laid out like the
 * other graph canvases: the title and the legend in the top left, the
 * movable control pill (zoom, fit, lock and this view's actions: discover,
 * download, save), and the fit mode that keeps the net clear of them.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { useFilterVersion, getEffectiveFilterConfig } from '@/store/filterStore';
import { ReactFlowProvider } from '@xyflow/react';
import { Download, Play, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { WidgetStatus } from '@/components/ui/WidgetStatus';
import SaveModelAssetButton from '@/components/SaveModelAssetDialog';
import {
  OCPN_FORMAT,
  parseOcpnModelFile,
  type OcpnModelFile,
} from '@/editors/shared/model-types';
import { downloadJson, toFilename } from '@/editors/shared/io';
import { modelToFlow } from '@/editors/ocpn/model';
import { toDisplay } from '@/editors/ocpn/display';
import { toast } from 'sonner';
import { layoutOcpn } from '@/editors/ocpn/layout';
import { OcpnNetCanvas, type OcpnNet } from './OcpnNetCanvas';
import { useLogColoredNet } from './useLogColoredNet';
import { projectOcpnModel } from './shownModelAssets';

export const DEFAULT_OCPN_TIMEOUT_S = 30;

/** The net of a log that no event passes (the filters leave nothing). */
function emptyOcpnModel(name = 'discovered-ocpn'): OcpnModelFile {
  return { format: OCPN_FORMAT, version: 1, name, objectTypes: [], places: [], transitions: [], arcs: [] };
}

export interface OCPNVisualizerProps {
  height?: number | string;
  fileId?: number | string;
  /** Start discovery automatically once a file is available. */
  autoStart?: boolean;
  /** Initial timeout budget in seconds. */
  defaultTimeoutS?: number;
  /** Show the canvas controls (legend and control pill with discover and download). */
  showControls?: boolean;
  filterEnabled?: boolean;
  localFilterParams?: Record<string, string>;
  /** The in-canvas title; off where the surrounding page renders one. */
  showTitle?: boolean;
  onToggleFilter?: () => void;
  /** Given: the title shows the local filter. */
  onLocalFilterChange?: (params: Record<string, string>) => void;
  /** Panning and zooming start locked, as on the other graph canvases. */
  initialInteractionLocked?: boolean;
}

const OCPNCanvas: React.FC<OCPNVisualizerProps> = ({
  height = '100%',
  fileId,
  autoStart = false,
  defaultTimeoutS = DEFAULT_OCPN_TIMEOUT_S,
  showControls = true,
  filterEnabled = true,
  localFilterParams,
  showTitle = false,
  onToggleFilter,
  onLocalFilterChange,
  initialInteractionLocked = true,
}) => {
  const filterVersion = useFilterVersion();
  const effectiveFilterVersion = filterEnabled ? filterVersion : 0;
  const [model, setModel] = useState<OcpnModelFile | null>(null);
  // The discovered net, laid out; the canvas (OcpnNetCanvas) draws it.
  const [net, setNet] = useState<OcpnNet | null>(null);
  // Drawn in the log's type colors, like every other view.
  const coloredNet = useLogColoredNet(fileId, net);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeoutS, setTimeoutS] = useState<number>(defaultTimeoutS);
  // The types the legend hides: the save stores the net without them, as shown.
  const [hiddenTypes, setHiddenTypes] = useState<string[]>([]);

  const requestSeq = useRef(0);
  const autoStartedFor = useRef<number | string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Keep the timeout in sync when the persisted setting changes.
  useEffect(() => {
    setTimeoutS(defaultTimeoutS);
  }, [defaultTimeoutS]);

  const cancelDiscovery = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setLoading(false);
  }, []);

  // Reset and abort when the selected log changes.
  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    requestSeq.current += 1;
    setModel(null);
    setNet(null);
    setError(null);
    setLoading(false);
  }, [fileId]);

  // Abort in-flight requests on unmount.
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const timeoutRef = useRef(timeoutS);
  timeoutRef.current = timeoutS;

  const filterEnabledRef = useRef(filterEnabled);
  filterEnabledRef.current = filterEnabled;

  const localFilterParamsRef = useRef(localFilterParams);
  localFilterParamsRef.current = localFilterParams;

  const discover = useCallback(async () => {
    if (!fileId) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const filterConfig = getEffectiveFilterConfig(localFilterParamsRef.current, filterEnabledRef.current);
      if (filterConfig._noResults) {
        // Nothing passes both the global and the local filter: an empty net,
        // without types in the legend; the save says there is nothing to save.
        setLoading(false);
        setModel((prev) => emptyOcpnModel(prev?.name));
        setNet({ nodes: [], edges: [], objectTypes: [] });
        return;
      }
      const { data } = await axios.get(`/api/files/${fileId}/discover_ocpn/`, {
        params: { timeout_s: timeoutRef.current, ...(filterConfig.params ?? {}) },
        _skipGlobalFilter: filterConfig._skipGlobalFilter,
        signal: controller.signal,
      });
      const parsed = parseOcpnModelFile(data?.ocpn);
      if (parsed.ok === false) throw new Error(parsed.error);
      const flow = modelToFlow(parsed.model);
      const laidOutNodes = await layoutOcpn(flow.nodes, flow.edges);
      if (seq !== requestSeq.current) return;
      const display = toDisplay({ ...flow, nodes: laidOutNodes });
      setModel(parsed.model);
      // A new net (it opens fitted).
      setNet({ nodes: display.nodes, edges: display.edges, objectTypes: flow.objectTypes });
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (axios.isCancel(err) || (err instanceof Error && err.name === 'CanceledError')) {
        return;
      }
      if (axios.isAxiosError(err) && err.response?.status === 408) {
        const info = err.response.data as { timeout_s?: number } | undefined;
        setError(
          `Discovery timed out after ${info?.timeout_s ?? timeoutRef.current} s. ` +
            "On a dashboard, the widget's settings can give it more time.",
        );
      } else if (axios.isAxiosError(err) && err.response?.data?.error) {
        setError(String(err.response.data.error));
      } else {
        setError(err instanceof Error ? err.message : 'OCPN discovery failed.');
      }
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [fileId]);

  // Re-discover when filter is toggled, version changes, or local filter changes.
  useEffect(() => {
    if (!fileId || !autoStart) return;
    discover();
  }, [filterEnabled, effectiveFilterVersion, localFilterParams]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-start discovery (once per file).
  useEffect(() => {
    if (!autoStart || !fileId) return;
    if (autoStartedFor.current === fileId) return;
    autoStartedFor.current = fileId;
    discover();
  }, [autoStart, fileId, discover]);

  const handleDownload = () => {
    if (!model) return;
    downloadJson(toFilename(model.name, 'discovered-ocpn'), model).catch(() => {
      toast.error('Could not save the model.');
    });
  };

  // The net as shown: without the types the legend hides.
  const shownModel = useMemo(() => (model ? projectOcpnModel(model, hiddenTypes) : null), [model, hiddenTypes]);

  const placeholder = !fileId ? (
    <WidgetStatus
      kind="empty"
      message="Select an event log to see its Petri net."
    />
  ) : loading ? (
    <WidgetStatus
      kind="running"
      label="Discovering OC Petri net…"
      fileId={fileId}
      urlIncludes="discover_ocpn"
      onCancel={cancelDiscovery}
    />
  ) : error ? (
    <WidgetStatus
      kind="error"
      message={error}
      action={{ label: 'Try again', icon: RefreshCw, onClick: discover }}
    />
  ) : !model ? (
    <WidgetStatus
      kind="idle"
      message="Not discovered yet."
      action={{
        label: 'Discover',
        icon: Play,
        onClick: discover,
        title: 'Discover the object-centric Petri net of the selected log',
      }}
    />
  ) : null;

  return (
    <OcpnNetCanvas
      height={height}
      net={model ? coloredNet : null}
      placeholder={placeholder}
      showControls={showControls}
      title={
        showTitle
          ? {
              label: 'Object-Centric Petri Net',
              fileId: fileId == null ? undefined : Number(fileId),
              filterEnabled,
              onToggleFilter,
              localFilterParams,
              onLocalFilterChange,
            }
          : null
      }
      pillStorageKey="ocpn"
      onHiddenTypesChange={setHiddenTypes}
      fadeKey={fileId}
      initialInteractionLocked={initialInteractionLocked}
      pillExtras={
        <>
          {/* This view's own: a new run. Its time budget is a setting
              (the dashboard widget's settings), not a pill control. */}
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={discover}
            className="rounded-full h-9 w-9"
            title={model ? 'Re-discover the Petri net' : 'Discover the Petri net'}
            aria-label={model ? 'Re-discover' : 'Discover'}
            disabled={!fileId || loading}
          >
            {model ? <RefreshCw className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={handleDownload}
            className="rounded-full h-9 w-9"
            title="Download the discovered OCPN as JSON"
            aria-label="Download as JSON"
            disabled={!model}
          >
            <Download className="h-4 w-4" />
          </Button>
          {/* Saves the net as shown (hidden types left out), not a new discovery. */}
          <SaveModelAssetButton
            fileId={fileId}
            filterEnabled={filterEnabled}
            localFilterParams={localFilterParams}
            modelType="OCPN"
            params={{ timeout_s: timeoutS, ...(hiddenTypes.length > 0 ? { hidden_object_types: hiddenTypes } : {}) }}
            getShownContent={shownModel ? () => shownModel : undefined}
            // Nothing left by the filters, or every type hidden: a click says nothing was saved.
            empty={shownModel != null && shownModel.places.length === 0 && shownModel.transitions.length === 0}
            disabled={!model}
            iconOnly
            className="rounded-full h-9 w-9"
          />
        </>
      }
    />
  );
};

/** The canvas needs React Flow's context (zoom, viewport, measured nodes). */
const OCPNVisualizer: React.FC<OCPNVisualizerProps> = (props) => (
  <ReactFlowProvider>
    <OCPNCanvas {...props} />
  </ReactFlowProvider>
);

export default OCPNVisualizer;
