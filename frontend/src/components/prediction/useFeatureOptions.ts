import { useEffect, useState } from "react";
import { getEventLogObjectTypes } from "@/api/occnConformanceApi";
import { getObjectAttributesOfType } from "@/api/decisionPointApi";

/**
 * Options for the feature dropdown: the log's object types (for the related
 * object counts) and the attributes of the decision point's own object type.
 */
export function useFeatureOptions(fileId: number | undefined, objectType: string | undefined) {
  const [objectTypes, setObjectTypes] = useState<string[]>([]);
  const [objectAttributes, setObjectAttributes] = useState<string[]>([]);
  const [loadingTypes, setLoadingTypes] = useState(false);
  const [loadingAttributes, setLoadingAttributes] = useState(false);

  // Object types: once per event log
  useEffect(() => {
    setObjectTypes([]);
    if (!fileId) return;
    let cancelled = false;
    setLoadingTypes(true);
    getEventLogObjectTypes(fileId)
      .then((types) => {
        if (!cancelled) setObjectTypes(types);
      })
      .catch(() => {
        if (!cancelled) setObjectTypes([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingTypes(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fileId]);

  // Attributes: again whenever the decision point has another object type
  useEffect(() => {
    setObjectAttributes([]);
    if (!fileId || !objectType) return;
    let cancelled = false;
    setLoadingAttributes(true);
    getObjectAttributesOfType(fileId, objectType)
      .then((attributes) => {
        if (!cancelled) setObjectAttributes(attributes);
      })
      .catch(() => {
        if (!cancelled) setObjectAttributes([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingAttributes(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fileId, objectType]);

  return { objectTypes, objectAttributes, loading: loadingTypes || loadingAttributes };
}