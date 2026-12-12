import axios from "axios";
import type { DecisionPointRow } from "@/components/prediction/decisionPointRows";

/** Attribute names that objects of this type actually have. */
export async function getObjectAttributesOfType(
  eventLogId: number,
  objectType: string
): Promise<string[]> {
  const { data } = await axios.get<string[]>(`/api/files/${eventLogId}/object_attributes/`, {
    params: { object_type: objectType },
    _skipGlobalFilter: true,
  });
  return data;
}

export interface DecisionPointRowsResponse {
  file_id: number;
  asset_id: number;
  place_id: string;
  object_type: string;
  branches: string[];
  rows: DecisionPointRow[];
  num_objects: number;
  skipped_missing_tokens: number;
  unmapped_activities: Record<string, number>;
  pending: { object_id: string; arrived: string }[];
}

/** Every decision made at one decision point (follows the global filter). */
export async function getDecisionPointRows(
  eventLogId: number,
  assetId: number,
  placeId: string,
  signal?: AbortSignal
): Promise<DecisionPointRowsResponse> {
  const { data } = await axios.post<DecisionPointRowsResponse>(
    `/api/files/${eventLogId}/decision_point_rows/`,
    { asset_id: assetId, place_id: placeId },
    { signal }
  );
  return data;
}

export interface BranchScore {
  branch: string;
  precision: number;
  recall: number;
  f1: number;
  support: number; // test rows with this branch
}

export interface DecisionRule {
  branch: string;
  conditions: string[]; // all must hold; empty = always
  rows: number;         // training rows that match
  confidence: number;   // share of them that took this branch
}

export interface DecisionPointTrainResponse {
  file_id: number;
  asset_id: number;
  place_id: string;
  object_type: string;
  cutoff: string; // "YYYY-MM-DD"
  features: string[];
  branches: string[]; // order of the confusion matrix rows/columns
  train_rows: number;
  test_rows: number;
  running_rows: number;
  accuracy: number;
  macro_f1: number;
  baseline_branch: string;
  baseline_accuracy: number;
  per_branch: BranchScore[];
  confusion_matrix: number[][];
  model: "catboost" | "decision_tree";
  rules: DecisionRule[] | null;
  branch_transitions: Record<string, string>; // branch name -> transition id
}

/** Trains the chosen model at one decision point and evaluates it (follows the global filter). */
export async function trainDecisionPointModel(
  eventLogId: number,
  assetId: number,
  placeId: string,
  model: "catboost" | "decision_tree",
  features: string[],
  cutoff: string,
  signal?: AbortSignal
): Promise<DecisionPointTrainResponse> {
  const { data } = await axios.post<DecisionPointTrainResponse>(
    `/api/files/${eventLogId}/decision_point_train/`,
    { asset_id: assetId, place_id: placeId, model, features, cutoff },
    { signal }
  );
  return data;
}

