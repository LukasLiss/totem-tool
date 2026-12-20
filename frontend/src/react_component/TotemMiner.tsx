import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Card,
  CardContent,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { RefreshCcw } from 'lucide-react';
import TotemMinerVisualizer from './TotemMinerVisualizer';
import { WidgetTitle } from '@/components/ui/WidgetTitle';
import { PillSlider } from '@/components/canvas/PillSlider';
import SaveModelAssetButton from '@/components/SaveModelAssetDialog';

export type TotemMinerProps = {
  fileId?: number | string | null;
  embedded?: boolean;
  backendBaseUrl?: string;
  height?: string | number;
  filterEnabled?: boolean;
  onToggleFilter?: () => void;
  initialLocalFilterParams?: Record<string, string>;
  onLocalFilterChange?: (params: Record<string, string>) => void;
  /** τ the slider starts at (the dashboard's preselection); the slider takes over afterwards. */
  initialTau?: number;
  /** On the Analysis page the card keeps its rounded corners when it fills its container. */
  variant?: 'analysis' | 'dashboard';
};

import { API_BASE_URL } from '../config/api';

/** The slider's start without a preselection, as it always was. */
const DEFAULT_TAU = 0.8;

export default function TotemMiner({
  fileId,
  embedded = false,
  backendBaseUrl = API_BASE_URL,
  height = 600,
  filterEnabled = true,
  onToggleFilter,
  initialLocalFilterParams,
  onLocalFilterChange,
  initialTau = DEFAULT_TAU,
  variant = 'dashboard',
}: TotemMinerProps) {
  const [relayoutSignal, setRelayoutSignal] = useState(0);
  // The model as the visualizer draws it, for the save button (set by TotemMinerVisualizer).
  const shownModelRef = useRef<(() => Record<string, unknown>) | null>(null);
  const [tau, setTau] = useState(initialTau);
  // A new preselection (the settings applied, a layout loaded) restarts the slider there.
  useEffect(() => setTau(initialTau), [initialTau]);
  const [localFilterParams, setLocalFilterParams] = useState<Record<string, string>>(initialLocalFilterParams ?? {});

  // Follow the host's filter when it changes from outside (loaded
  // asynchronously, or reset on a project switch).
  const initialLocalFilterJson = JSON.stringify(initialLocalFilterParams ?? {});
  useEffect(() => {
    setLocalFilterParams((prev) =>
      JSON.stringify(prev) === initialLocalFilterJson ? prev : JSON.parse(initialLocalFilterJson),
    );
  }, [initialLocalFilterJson]);

  const handleRelayout = useCallback(() => {
    setRelayoutSignal((prev) => prev + 1);
  }, []);

  const heightStyle = typeof height === 'number' ? `${height}px` : height;
  const fillContainer = height === '100%';

  // The title (with the filters) on the canvas, top left, and the card's own
  // controls in the canvas' control pill: τ (applied on release), relayout, save.
  const title = (
    <WidgetTitle
      label="TOTeM Model"
      fileId={fileId}
      filterEnabled={filterEnabled}
      onToggleFilter={onToggleFilter}
      localFilterParams={localFilterParams}
      onLocalFilterChange={(params) => {
        setLocalFilterParams(params);
        onLocalFilterChange?.(params);
      }}
    />
  );
  const pillExtras = (
    <>
      <PillSlider
        label="τ"
        ariaLabel="τ"
        title="τ: the share a relation needs to be shown — applied on release"
        value={tau}
        min={0}
        max={1}
        step={0.01}
        onCommit={setTau}
      />
      <Button
        type="button"
        variant="outline"
        size="icon"
        onClick={handleRelayout}
        disabled={!fileId}
        className="rounded-full h-9 w-9"
        title="Relayout"
        aria-label="Relayout"
      >
        <RefreshCcw className="h-4 w-4" />
      </Button>
      {/* Saves the model as drawn at this τ; before the first model is loaded, discovers it. */}
      <SaveModelAssetButton
        fileId={fileId ?? undefined}
        filterEnabled={filterEnabled}
        localFilterParams={localFilterParams}
        modelType="TOTEM"
        params={{ tau }}
        getShownContent={() => shownModelRef.current?.() ?? undefined}
        disabled={!fileId}
        iconOnly
        className="rounded-full h-9 w-9"
      />
    </>
  );

  const visualizerContent = (
    <TotemMinerVisualizer
      eventLogId={fileId}
      height="100%"
      backendBaseUrl={backendBaseUrl}
      relayoutSignal={relayoutSignal}
      embedded={true}
      tau={tau}
      filterEnabled={filterEnabled}
      localFilterParams={localFilterParams}
      title={title}
      pillExtras={pillExtras}
      shownModelRef={shownModelRef}
    />
  );

  if (embedded) {
    return (
      <div style={{ height: heightStyle }}>
        {visualizerContent}
      </div>
    );
  }

  return (
    <Card
      className={`@container/card w-full flex flex-col gap-0 py-0 overflow-hidden ${fillContainer ? `h-full${variant === 'dashboard' ? ' rounded-none' : ''}` : ''}`}
    >
      <CardContent
        className={`p-0 ${fillContainer ? 'flex-1 min-h-0' : ''}`}
        style={fillContainer ? undefined : { height: heightStyle }}
      >
        {visualizerContent}
      </CardContent>
    </Card>
  );
}
