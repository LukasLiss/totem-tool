/**
 * The download panel of the graph canvases (handover, OC-DFG): what goes
 * into the export (the detail: graph only, with legend, …; the animation's
 * timestamp), then the image and the video of the animation with its frame
 * rate. The panel's body only; the canvas places it (an absolutely placed
 * card, a popover at the download button).
 */
import { ChevronDown, Download, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { PANEL_HEADER_CLASS, PANEL_ICON_BUTTON_CLASS, PANEL_TITLE_CLASS } from './panelHeader';

/** Frame rates offered for a video. Higher is smoother but slower to record. */
const EXPORT_FPS_OPTIONS = [15, 24, 30, 60];

export interface ExportPanelProps<D extends string> {
  /** For the switch's id. */
  idPrefix: string;
  /** The detail levels the canvas offers, e.g. graph only and with legend. */
  details: ReadonlyArray<{ value: D; label: string }>;
  detail: D;
  onDetailChange: (detail: D) => void;
  /** Stamp the animation's moment on the export (bottom right). */
  timestamp: boolean;
  onTimestampChange: (on: boolean) => void;
  onImage: () => void;
  fps: number;
  onFpsChange: (fps: number) => void;
  onVideo: () => void;
  /** The animation is there to record (and to stamp its time). */
  canRecord: boolean;
  /** A video is being recorded: the downloads wait. */
  recording: boolean;
  /** Below the video: how long it will be, or what to do first. */
  hint: string;
  onClose?: () => void;
}

const SECTION_LABEL = 'text-[11px] font-semibold uppercase tracking-wide text-slate-500';

export function ExportPanel<D extends string>({
  idPrefix,
  details,
  detail,
  onDetailChange,
  timestamp,
  onTimestampChange,
  onImage,
  fps,
  onFpsChange,
  onVideo,
  canRecord,
  recording,
  hint,
  onClose,
}: ExportPanelProps<D>) {
  return (
    <div className="text-left" data-testid={`${idPrefix}-export-panel`}>
      <div className={PANEL_HEADER_CLASS}>
        <span className={PANEL_TITLE_CLASS}>Download</span>
        {onClose && (
          <button type="button" onClick={onClose} className={PANEL_ICON_BUTTON_CLASS} title="Close" aria-label="Close">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="space-y-2.5 border-b border-slate-100 px-3.5 py-2.5">
        <span className={SECTION_LABEL}>Detail</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="h-8 w-full justify-between text-xs font-normal">
              {details.find((d) => d.value === detail)?.label}
              <ChevronDown className="h-3 w-3 opacity-50" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[244px]">
            <DropdownMenuRadioGroup value={detail} onValueChange={(v) => onDetailChange(v as D)}>
              {details.map((d) => (
                <DropdownMenuRadioItem key={d.value} value={d.value}>
                  {d.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`${idPrefix}-export-timestamp`}
            className={`text-xs ${canRecord ? 'text-slate-900' : 'text-slate-400'}`}
            title={canRecord ? "The animation's moment, bottom right" : 'Start the animation to stamp its time'}
          >
            Include timestamp
          </label>
          <Switch
            id={`${idPrefix}-export-timestamp`}
            checked={timestamp && canRecord}
            disabled={!canRecord || recording}
            onCheckedChange={onTimestampChange}
          />
        </div>
      </div>

      <div className="px-3.5 pb-2.5 pt-1">
        <div className="flex items-center justify-between py-2">
          <span className="text-xs text-slate-900">Image</span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            title="Download PNG"
            aria-label="Download PNG"
            disabled={recording}
            onClick={onImage}
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="flex items-center gap-2 border-t border-slate-100 py-2">
          <span className={`flex-1 text-xs ${canRecord ? 'text-slate-900' : 'text-slate-400'}`}>Animation</span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={!canRecord || recording}>
              <Button
                variant="outline"
                className="h-8 px-2 text-xs font-normal tabular-nums"
                disabled={!canRecord || recording}
                title="Frames per second"
              >
                {fps} fps
                <ChevronDown className="h-3 w-3 opacity-50" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={String(fps)} onValueChange={(v) => onFpsChange(Number(v))}>
                {EXPORT_FPS_OPTIONS.map((f) => (
                  <DropdownMenuRadioItem key={f} value={String(f)}>
                    {f} fps
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            title={canRecord ? 'Record the animation' : 'Start the animation first'}
            aria-label="Record the animation"
            disabled={!canRecord || recording}
            onClick={onVideo}
          >
            {recording ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          </Button>
        </div>
        <p className="mt-0.5 text-[10px] leading-snug text-slate-400">
          {recording ? 'Recording — keep this tab in the foreground.' : hint}
        </p>
      </div>
    </div>
  );
}
