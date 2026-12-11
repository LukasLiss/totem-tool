import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { extractAssetApiError } from "@/api/assetsApi";
import {
  runOcdfgConformance,
  type OcdfgConformanceResponse,
} from "@/api/ocdfgConformanceApi";

import { canRunOcdfgConformance } from "./selection";
import {
  useOcdfgAssetSelection,
  type OcdfgAssetSelectionState,
} from "./useOcdfgAssetSelection";

export interface OcdfgConformanceWorkflowState {
  assetSelection: OcdfgAssetSelectionState;
  canRun: boolean;
  running: boolean;
  result: OcdfgConformanceResponse | null;
  error: string | null;
  run: () => Promise<OcdfgConformanceResponse | null>;
}

export function useOcdfgConformanceWorkflow(
  eventLogId: number | null | undefined,
  projectId: number | null | undefined,
  initialAssetId?: number | null
): OcdfgConformanceWorkflowState {
  const assetSelection = useOcdfgAssetSelection(projectId, initialAssetId);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<OcdfgConformanceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Guards against a slow response arriving after its inputs changed.
  const requestGeneration = useRef(0);

  const canRun = useMemo(
    () =>
      canRunOcdfgConformance({
        eventLogId,
        projectId,
        selectedAssetId: assetSelection.selectedAssetId,
        assets: assetSelection.assets,
        assetsLoading: assetSelection.loading,
        running,
      }),
    [
      eventLogId,
      projectId,
      assetSelection.selectedAssetId,
      assetSelection.assets,
      assetSelection.loading,
      running,
    ]
  );

  // A result must never outlive the log, project or model it came from.
  useEffect(() => {
    requestGeneration.current += 1;
    setRunning(false);
    setResult(null);
    setError(null);
  }, [eventLogId, projectId, assetSelection.selectedAssetId]);

  const run = useCallback(async () => {
    const assetId = assetSelection.selectedAssetId;
    if (!canRun || !eventLogId || !assetId) return null;

    const generation = requestGeneration.current + 1;
    requestGeneration.current = generation;
    setRunning(true);
    setResult(null);
    setError(null);

    try {
      const nextResult = await runOcdfgConformance(eventLogId, assetId);
      if (requestGeneration.current !== generation) return null;
      setResult(nextResult);
      return nextResult;
    } catch (requestError) {
      if (requestGeneration.current !== generation) return null;
      setError(extractAssetApiError(requestError).message);
      return null;
    } finally {
      if (requestGeneration.current === generation) setRunning(false);
    }
  }, [assetSelection.selectedAssetId, canRun, eventLogId]);

  return { assetSelection, canRun, running, result, error, run };
}
