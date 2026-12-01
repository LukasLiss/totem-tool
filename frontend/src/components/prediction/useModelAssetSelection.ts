import { useEffect, useState } from "react";
import { listAssets, type ProjectAsset } from "@/api/assetsApi";


export function useModelAssetSelection(projectId: number | undefined) {
  const [models, setModels] = useState<ProjectAsset[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setModels([]);
    setSelectedModelId(undefined);
    if (!projectId) return;

    let cancelled = false;
    setLoading(true);
    listAssets({ projectId, assetType: "OCPN" })
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data) ? data : [];
        setModels(list);
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const selectedModel = models.find((m) => String(m.id) === selectedModelId);

  return { models, selectedModelId, setSelectedModelId, selectedModel, loading };
}