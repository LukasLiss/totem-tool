/**
 * The layout panel of an OC-DFG view: opened from the view's toolbar, it
 * changes the layout interactively. Changes are stored where the view keeps
 * its layout (dashboard widget or project); "Reset to defaults" removes them.
 *
 * On top the map style (lanes or metro). The lanes show their main settings,
 * everything else (presets, the layout lab's options, its metrics) sits in
 * the collapsed "Advanced" section; the metro map shows its few options, with
 * the structure options and the arcs inside parallel blocks in its own
 * "Advanced" section, as the lanes have them.
 */
import { RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import ControlPanel from './ControlPanel';
import { LAYOUT_PANEL_WIDTH, MAP_STYLES, PRESETS, type Aspect } from './options';
import type { LayoutMetrics, LayoutOptions } from './types';

interface LayoutPanelProps {
  options: LayoutOptions;
  /** The view's defaults; presets apply on top of them. */
  defaults: LayoutOptions;
  onChange: (patch: Partial<LayoutOptions>) => void;
  onReset: () => void;
  onClose: () => void;
  onGallery?: (aspect: Aspect) => void;
  laneOrder: string[];
  colors: Record<string, string>;
  metrics?: LayoutMetrics;
  notes: string[];
  /** The Lanes/Metro switch at the top (off where only lanes are drawn). */
  showMapStyle?: boolean;
}

export default function LayoutPanel({
  options,
  defaults,
  onChange,
  onReset,
  onClose,
  onGallery,
  laneOrder,
  colors,
  metrics,
  notes,
  showMapStyle = true,
}: LayoutPanelProps) {
  const metro = options.mapStyle === 'metro';
  return (
    <div
      className="absolute bottom-3 right-3 top-3 z-20 flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50/95 shadow-xl backdrop-blur-sm"
      style={{ width: LAYOUT_PANEL_WIDTH, fontFamily: 'var(--font-primary, Inter, sans-serif)' }}
      data-testid="ocdfg-layout-panel"
      // Keep wheel/drag inside the panel from reaching the canvas.
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <span className="text-sm font-semibold text-slate-800">Layout</span>
        <Button type="button" variant="outline" size="sm" className="ml-auto h-7 px-2 text-xs" onClick={onReset} title="Back to the default layout">
          <RotateCcw className="h-3 w-3" /> Reset to defaults
        </Button>
        <Button type="button" variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} aria-label="Close layout panel">
          <X className="h-4 w-4" />
        </Button>
      </div>
      {showMapStyle && (
      <div className="flex flex-col gap-1 border-b border-slate-200 bg-white px-3 py-2" data-testid="layout-map-style">
        <div className="flex rounded-md border border-slate-300 p-0.5" role="radiogroup" aria-label="Map style">
          {MAP_STYLES.map((st) => (
            <button
              key={st.value}
              type="button"
              role="radio"
              aria-checked={options.mapStyle === st.value}
              className={`flex-1 rounded px-2 py-1 text-xs font-medium ${options.mapStyle === st.value ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
              onClick={() => onChange({ mapStyle: st.value })}
            >
              {st.label}
            </button>
          ))}
        </div>
        <p className="text-[10.5px] leading-snug text-slate-500">{MAP_STYLES.find((st) => st.value === options.mapStyle)?.hint}</p>
      </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {notes.map((n) => (
          <div key={n} className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
            {n}
          </div>
        ))}
        {metro ? (
          <>
            <ControlPanel options={options} onChange={onChange} section="metro" />
            <details className="rounded-md border border-slate-200 bg-white" data-testid="layout-advanced">
              <summary className="cursor-pointer select-none px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Advanced
              </summary>
              <div className="px-2 pb-2">
                <ControlPanel options={options} onChange={onChange} section="metroAdvanced" />
              </div>
            </details>
          </>
        ) : (
          <>
            <ControlPanel options={options} onChange={onChange} laneOrder={laneOrder} colors={colors} section="lanes" />
            <details className="rounded-md border border-slate-200 bg-white" data-testid="layout-advanced">
              <summary className="cursor-pointer select-none px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Advanced
              </summary>
              <div className="flex flex-col gap-2 px-2 pb-2">
                <select
                  className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs"
                  value=""
                  onChange={(e) => {
                    const preset = PRESETS.find((p) => p.id === e.target.value);
                    if (preset) onChange({ ...defaults, ...preset.options });
                  }}
                  aria-label="Apply preset"
                >
                  <option value="">Apply preset…</option>
                  {PRESETS.map((p) => (
                    <option key={p.id} value={p.id} title={p.description}>
                      {p.label}
                    </option>
                  ))}
                </select>
                {metrics && (
                  <div className="flex flex-wrap gap-x-3 px-1 text-[11px] text-slate-500">
                    <Metric label="Crossings" value={metrics.crossings} />
                    <Metric label="Overlapping arcs" value={metrics.overlaps} />
                    <Metric label="Arcs through nodes" value={metrics.nodeHits} />
                  </div>
                )}
                <ControlPanel options={options} onChange={onChange} onGallery={onGallery} section="advanced" />
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <span>
      {label} <span className={`font-semibold tabular-nums ${value === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>{value}</span>
    </span>
  );
}
