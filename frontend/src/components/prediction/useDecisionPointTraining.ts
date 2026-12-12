import { useCallback, useEffect, useRef, useState } from "react";
import { trainDecisionPointModel, type DecisionPointTrainResponse } from "@/api/decisionPointApi";
import { extractReplayError } from "@/api/ocpnFlattenedReplayApi";

/** Trains the model at the focused decision point when train() is called. */
export function useDecisionPointTraining(
  fileId: number | undefined,
  assetId: number | undefined,
  placeId: string | null
) {
  const [result, setResult] = useState<DecisionPointTrainResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  // Another file, model or decision point: the old result doesn't belong to it.
  // The cleanup also stops a training that's still running (or when the page closes).
  useEffect(() => {
    setResult(null);
    setError(null);
    setLoading(false);
    return () => controllerRef.current?.abort();
  }, [fileId, assetId, placeId]);

  const train = useCallback(
    (model: "catboost" | "decision_tree", features: string[], cutoff: string) => {
      if (!fileId || !assetId || !placeId) return;
      controllerRef.current?.abort(); // a second click replaces the first training
      const controller = new AbortController();
      controllerRef.current = controller;

      setLoading(true);
      setError(null);
      trainDecisionPointModel(fileId, assetId, placeId, model, features, cutoff, controller.signal)
        .then(setResult)
        .catch((e) => {
          if (!controller.signal.aborted) setError(extractReplayError(e));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    },
    [fileId, assetId, placeId]
  );

  return { result, loading, error, train };
}