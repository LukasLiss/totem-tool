/**
 * The OCPN flattened replay widget's settings popup body: the stored OC Petri
 * net to replay on and whether the replay starts by itself (the settings the
 * edit form always had), beside a draft of the result. It works on a draft of
 * the settings, mounted on every open, and only hands it over on Apply.
 */

import React, { useEffect, useState } from "react";
import { listAssets, extractAssetApiError, type ProjectAsset } from "@/api/assetsApi";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ChartSettingsLayout } from "./sql-widgets/chartSettings";
import OcpnSketch from "./OcpnSketch";

export type OcpnReplaySettings = { assetId: number | null; automaticLoading: boolean };

const OcpnReplaySettingsBody: React.FC<{
  id: string;
  /** The project whose stored OC Petri nets are offered. */
  projectId?: number | null;
  initial: OcpnReplaySettings;
  /** Explanation of the draft, the same as in the edit tile. */
  sketchHint: string;
  onApply: (settings: OcpnReplaySettings) => void;
  onCancel: () => void;
}> = ({ id, projectId, initial, sketchHint, onApply, onCancel }) => {
  const [assetId, setAssetId] = useState(initial.assetId);
  const [automaticLoading, setAutomaticLoading] = useState(initial.automaticLoading);
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The project's stored OC Petri nets, newest first (as the replay lists them).
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    listAssets({ projectId, assetType: "OCPN" })
      .then((response) => {
        if (cancelled) return;
        const list = (Array.isArray(response) ? response : [])
          .filter((asset) => asset.asset_type === "OCPN" && asset.project === projectId)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.name.localeCompare(b.name));
        setAssets(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(extractAssetApiError(err).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // A model chosen before that is no longer stored in the project.
  const missing = assetId !== null && !loading && !error && !assets.some((a) => a.id === assetId);

  return (
    <ChartSettingsLayout
      heading="OCPN flattened replay settings"
      idPrefix={id}
      onApply={() => onApply({ assetId, automaticLoading })}
      onCancel={onCancel}
      dataTab={
        <div className="space-y-4 text-left">
          <p className="text-sm text-muted-foreground">
            Replays every object type of a stored OC Petri net on the selected event log.
          </p>

          {/* The model */}
          <div className="space-y-2">
            <Label htmlFor={`${id}-model`}>OCPN model</Label>
            <Select
              value={assetId === null || missing ? "" : String(assetId)}
              onValueChange={(value) => setAssetId(value ? Number(value) : null)}
              disabled={loading || assets.length === 0}
            >
              <SelectTrigger id={`${id}-model`} className="w-full">
                <SelectValue
                  placeholder={
                    loading
                      ? "Loading models…"
                      : assets.length === 0
                        ? "No OCPN models in this project"
                        : "Select a stored OCPN model"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {assets.map((asset) => (
                  <SelectItem key={asset.id} value={String(asset.id)}>
                    {asset.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {error ? (
              <p className="text-xs text-red-600">{error}</p>
            ) : !loading && assets.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Store a net first: discover it in the OC Petri net view and save it with the save
                button in its control pill.
              </p>
            ) : missing ? (
              <p className="text-xs text-amber-700">
                The model chosen before is no longer stored in this project. Select another one.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                The stored OC Petri net the log is replayed on.
              </p>
            )}
          </div>

          {/* Automatic loading */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor={`${id}-auto-loading`}>Run replay automatically</Label>
              <p className="text-xs text-muted-foreground">
                Start the replay as soon as the dashboard loads.
              </p>
            </div>
            <Switch
              id={`${id}-auto-loading`}
              checked={automaticLoading}
              onCheckedChange={setAutomaticLoading}
            />
          </div>
        </div>
      }
      sketch={<OcpnSketch deviation className="w-full max-w-xs md:max-w-md" />}
      sketchHint={sketchHint}
    />
  );
};

export default OcpnReplaySettingsBody;
