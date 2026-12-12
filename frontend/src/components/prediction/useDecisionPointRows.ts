import { useEffect, useState } from "react";
import { getDecisionPointRows, type DecisionPointRowsResponse } from "@/api/decisionPointApi";
import { extractReplayError } from "@/api/ocpnFlattenedReplayApi";
import type { DecisionPointRow, PendingRow } from "./decisionPointRows";

const NO_ROWS: DecisionPointRow[] = [];
const NO_PENDING: PendingRow[] = [];

/** Loads the decision rows of the clicked decision point. */
export function useDecisionPointRows(
  fileId: number | undefined,
  assetId: number | undefined,
  placeId: string | null
) {
  const [data, setData] = useState<DecisionPointRowsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    if (!fileId || !assetId || !placeId) return;

    const controller = new AbortController();
    setLoading(true);
    getDecisionPointRows(fileId, assetId, placeId, controller.signal)
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(extractReplayError(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [fileId, assetId, placeId]);

  return {
    rows: data?.rows ?? NO_ROWS,
    skipped: data?.skipped_missing_tokens ?? 0,
    loading,
    error,
    pending: data?.pending ?? NO_PENDING,
  };
}