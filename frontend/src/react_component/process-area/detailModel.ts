/**
 * The model an opened process area shows of its object types.
 *
 * All three are discovered on the same part of the log (the area's object
 * types and, in the level-based view, its own activities; see
 * `detailRequestConfig`), so switching only changes the notation.
 */
export type ProcessAreaDetailModel = 'ocdfg' | 'ocpn' | 'occn';

export const DEFAULT_PROCESS_AREA_DETAIL_MODEL: ProcessAreaDetailModel = 'ocdfg';

export const PROCESS_AREA_DETAIL_MODEL_LABELS: Record<ProcessAreaDetailModel, string> = {
  ocdfg: 'Directly-follows graph',
  ocpn: 'Object-centric Petri net',
  occn: 'Object-centric causal net',
};

/** A stored value as a model; anything unknown is the default. */
export function toProcessAreaDetailModel(value: unknown): ProcessAreaDetailModel {
  return typeof value === 'string' && Object.hasOwn(PROCESS_AREA_DETAIL_MODEL_LABELS, value)
    ? (value as ProcessAreaDetailModel)
    : DEFAULT_PROCESS_AREA_DETAIL_MODEL;
}
