/**
 * The image widget's settings popup body: the image (one from the project's
 * asset store, or a new upload, which lands there right away), its
 * positioning and alignment — the settings the edit form always had —
 * beside a preview in the tile's own proportions, so the image is fitted
 * there exactly as on the dashboard. It works on a draft of the settings
 * (mounted on every open) and only hands them over on Apply.
 */

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  IMAGE_ASSET_ACCEPT,
  extractImageAssetApiError,
  imageAssetSrc,
  listImageAssets,
  uploadImageAsset,
  type ImageAsset as ImageAssetInfo,
} from "@/api/imageAssetsApi";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { ChartSettingsLayout } from "./sql-widgets/chartSettings";
import { ImageTile } from "./tiles/tile-previews";

const IMAGE_FIT_OPTIONS: Array<{ value: string; label: string; hint: string }> = [
  { value: "contain", label: "Scale to fit", hint: "Whole image visible, aspect ratio kept" },
  { value: "cover", label: "Fill (crop)", hint: "Fills the box, aspect ratio kept, edges cropped" },
  { value: "fill", label: "Stretch", hint: "Fills the box, aspect ratio NOT kept" },
  { value: "none", label: "Original size", hint: "No scaling, may be cropped" },
  { value: "scale-down", label: "Scale down only", hint: 'Like "Scale to fit", but never enlarges' },
];

const IMAGE_ALIGNMENT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "center", label: "Center" },
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "top left", label: "Top left" },
  { value: "top right", label: "Top right" },
  { value: "bottom left", label: "Bottom left" },
  { value: "bottom right", label: "Bottom right" },
];

export type ImageSettings = {
  assetId: number | null;
  assetUrl: string | null;
  fit: string;
  alignment: string;
};

// The largest the preview may be in the popup's sketch column.
const PREVIEW_MAX = { width: 380, height: 300 };

/**
 * The image as the tile shows it: the tile's proportions (scaled to fit the
 * preview area), the image with its fit and alignment, or the placeholder.
 */
export function ImageTilePreview({
  src,
  fit,
  alignment,
  frame,
}: {
  src: string | null;
  fit: string;
  alignment: string;
  /** The tile's size on the dashboard, in px. */
  frame: { width: number; height: number };
}) {
  const scale = Math.min(PREVIEW_MAX.width / frame.width, PREVIEW_MAX.height / frame.height);
  return (
    <div
      className="mx-auto overflow-hidden rounded-md border bg-white"
      style={{ width: Math.round(frame.width * scale), height: Math.round(frame.height * scale) }}
    >
      {src ? (
        <img
          src={src}
          alt="Preview"
          className="h-full w-full"
          style={{ objectFit: fit as React.CSSProperties["objectFit"], objectPosition: alignment }}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
          <ImageTile />
          No image selected yet
        </div>
      )}
    </div>
  );
}

const ImageSettingsBody: React.FC<{
  id: string;
  projectId: number | undefined;
  initial: ImageSettings;
  /** The tile's size on the dashboard, so the preview has its proportions. */
  frame: { width: number; height: number };
  /** The image the widget shows without a stored asset (an old upload), if any. */
  legacySrc: string | null;
  onApply: (settings: ImageSettings) => void;
  onCancel: () => void;
}> = ({ id, projectId, initial, frame, legacySrc, onApply, onCancel }) => {
  const [assets, setAssets] = useState<ImageAssetInfo[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [assetId, setAssetId] = useState(initial.assetId);
  const [assetUrl, setAssetUrl] = useState(initial.assetUrl);
  const [fit, setFit] = useState(initial.fit);
  const [alignment, setAlignment] = useState(initial.alignment);
  const fileInput = useRef<HTMLInputElement>(null);

  // The project's image assets, to pick one.
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setLoadingAssets(true);
    listImageAssets(projectId)
      .then((data) => {
        if (!cancelled) setAssets(data);
      })
      .catch(() => toast.error("Image assets could not be loaded"))
      .finally(() => {
        if (!cancelled) setLoadingAssets(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const selectAsset = (asset: ImageAssetInfo | null) => {
    setAssetId(asset?.id ?? null);
    setAssetUrl(asset?.url ?? null);
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !projectId) return;

    setUploading(true);
    setUploadError(null);
    const baseName = file.name.replace(/\.[^.]+$/, "") || "Image";
    try {
      let created: ImageAssetInfo;
      try {
        created = await uploadImageAsset({ projectId, name: baseName, file });
      } catch {
        // Most likely a duplicate name — retry once with a unique suffix.
        created = await uploadImageAsset({
          projectId,
          name: `${baseName} (${new Date().toISOString().slice(0, 19).replace("T", " ")})`,
          file,
        });
      }
      setAssets((current) => [...current, created]);
      selectAsset(created);
    } catch (error) {
      setUploadError(extractImageAssetApiError(error).message);
    } finally {
      setUploading(false);
    }
  };

  const selectedAsset = assets.find((asset) => asset.id === assetId) ?? null;
  const fitOption = IMAGE_FIT_OPTIONS.find((o) => o.value === fit);
  // As the widget resolves it: the stored asset first, an old upload second.
  const src = imageAssetSrc(assetUrl) ?? legacySrc;

  return (
    <ChartSettingsLayout
      heading="Image settings"
      idPrefix={id}
      onApply={() => onApply({ assetId, assetUrl, fit, alignment })}
      onCancel={onCancel}
      sketch={<ImageTilePreview src={src} fit={fit} alignment={alignment} frame={frame} />}
      sketchHint="Preview: the image as the tile shows it, in the tile's own proportions, with the chosen positioning and alignment."
      dataTab={
        <div className="space-y-4 pb-4 text-left">
          <p className="text-sm text-muted-foreground">
            Pick an image from the project's asset store or upload a new one.
          </p>

          <div className="space-y-2">
            <Label htmlFor={`${id}-image`}>Image</Label>
            {/* The project's images and, beside them, an upload into the asset store. */}
            <div className="flex items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    id={`${id}-image`}
                    variant="outline"
                    className="min-w-0 flex-1 justify-between font-normal"
                    disabled={!projectId}
                  >
                    <span className="truncate">
                      {selectedAsset?.name ?? (assetId != null ? `Image #${assetId}` : "Select an image")}
                    </span>
                    <ChevronDown className="h-4 w-4 opacity-50" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="max-h-72 w-[280px] overflow-y-auto">
                  <DropdownMenuLabel>Project images</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuRadioGroup
                    value={assetId != null ? String(assetId) : ""}
                    onValueChange={(value) => selectAsset(assets.find((asset) => String(asset.id) === value) ?? null)}
                  >
                    <DropdownMenuRadioItem value="">None</DropdownMenuRadioItem>
                    {assets.map((asset) => (
                      <DropdownMenuRadioItem key={asset.id} value={String(asset.id)}>
                        <span className="truncate">{asset.name}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <input
                ref={fileInput}
                type="file"
                accept={IMAGE_ASSET_ACCEPT}
                onChange={handleFileUpload}
                className="hidden"
                aria-hidden
                tabIndex={-1}
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0 gap-1.5"
                onClick={() => fileInput.current?.click()}
                disabled={uploading || !projectId}
                title="Upload a new image to the project's asset store"
              >
                <Upload className="h-4 w-4" />
                {uploading ? "Uploading…" : "Upload"}
              </Button>
            </div>
            {loadingAssets && <p className="text-xs text-muted-foreground">Loading images…</p>}
            {uploadError && <p className="text-xs text-destructive">{uploadError}</p>}
            {!projectId ? (
              <p className="text-xs text-muted-foreground">Select an event log to see the project's images.</p>
            ) : !loadingAssets && assets.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No images in this project yet — upload one, or add it in Project Assets &gt; Images.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                An upload is stored in the project's images right away; the widget shows it once you apply.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label>Positioning</Label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="w-full justify-between font-normal">
                  <span className="truncate">{fitOption?.label ?? fit}</span>
                  <ChevronDown className="h-4 w-4 opacity-50" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-[280px]">
                <DropdownMenuLabel>Positioning</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={fit} onValueChange={setFit}>
                  {IMAGE_FIT_OPTIONS.map((option) => (
                    <DropdownMenuRadioItem key={option.value} value={option.value} className="items-start py-2">
                      <div className="flex flex-col">
                        <span className="text-sm">{option.label}</span>
                        <span className="text-xs text-muted-foreground">{option.hint}</span>
                      </div>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            {fitOption && <p className="text-xs text-muted-foreground">{fitOption.hint}</p>}
          </div>

          <div className="space-y-2">
            <Label>Alignment</Label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="w-full justify-between font-normal">
                  <span className="truncate">
                    {IMAGE_ALIGNMENT_OPTIONS.find((o) => o.value === alignment)?.label ?? alignment}
                  </span>
                  <ChevronDown className="h-4 w-4 opacity-50" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-[200px]">
                <DropdownMenuRadioGroup value={alignment} onValueChange={setAlignment}>
                  {IMAGE_ALIGNMENT_OPTIONS.map((option) => (
                    <DropdownMenuRadioItem key={option.value} value={option.value}>
                      {option.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      }
    />
  );
};

export default ImageSettingsBody;
