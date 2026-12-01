import { useEffect, useState } from "react";
import { getEventLogObjectTypes } from "@/api/occnConformanceApi";
import { getQueryColumns } from "@/api/queryApi";

/** Columns of the objects table that are not attributes. */
const FIXED_OBJECT_COLUMNS = ["obj_id", "obj_type"];

/** Loads the object types and object attribute names of an event log. */
export function useFeatureOptions(fileId: number | undefined) {
  const [objectTypes, setObjectTypes] = useState<string[]>([]);
  const [objectAttributes, setObjectAttributes] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setObjectTypes([]);
    setObjectAttributes([]);
    if (!fileId) return;

    let cancelled = false;
    setLoading(true);
    // Ask for both at the same time
    Promise.all([getEventLogObjectTypes(fileId), getQueryColumns(fileId)])
      .then(([types, tables]) => {
        if (cancelled) return;
        setObjectTypes(types);
        const objectsTable = tables.find((table) => table.name === "objects");
        setObjectAttributes(
          (objectsTable?.columns ?? [])
            .map((column) => column.name)
            .filter((name) => !FIXED_OBJECT_COLUMNS.includes(name))
        );
      })
      .catch(() => {
        if (cancelled) return;
        setObjectTypes([]);
        setObjectAttributes([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fileId]);

  return { objectTypes, objectAttributes, loading };
}