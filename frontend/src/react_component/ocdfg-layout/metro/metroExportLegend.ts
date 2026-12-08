/**
 * The legend of the metro OC-DFG's image export (exportLegend): the object
 * types the map draws, with their slider filter, and the layout settings the
 * metro style reads, as the layout panel names them; while the animation
 * runs, also its flash length.
 */
import type { LegendItem, LegendSpec } from '@/components/canvas/exportLegend';
import { fmtFlash } from '@/components/canvas/playback';
import { ASPECTS, METRO_ASPECTS } from '../options';
import type { LayoutOptions } from '../types';

export interface MetroLegendInput {
  /** All types, in the on-screen legend's order. */
  types: string[];
  colors: Record<string, string>;
  /** The types the map draws a line for; the others are left out. */
  drawn: ReadonlySet<string>;
  sliderMode: 'weight' | 'variants';
  /** Per type: the slider's value and its maximum (none: the type has no slider). */
  slider: (type: string) => { value: number; max: number } | null;
  options: LayoutOptions;
  /** The animation's flash length in seconds (the speed popover), while it runs; else none. */
  flashSeconds?: number | null;
}

/** The slider's filter, spelled out, or nothing when it lets everything through. */
function filterText(mode: 'weight' | 'variants', s: { value: number; max: number } | null) {
  if (!s || s.max <= 0) return undefined;
  if (mode === 'weight') return s.value > 0 ? `min. weight ${s.value.toLocaleString()}` : undefined;
  return s.value < s.max ? `${s.value} of ${s.max} variants` : undefined;
}

export function metroExportLegend({ types, colors, drawn, sliderMode, slider, options, flashSeconds = null }: MetroLegendInput): LegendSpec {
  const typeItems: LegendItem[] = types
    .filter((t) => drawn.has(t))
    .map((t) => ({
      label: t,
      value: filterText(sliderMode, slider(t)),
      swatch: { kind: 'line', color: colors[t] ?? '#64748b' },
    }));

  const settings: LegendItem[] = [];
  for (const aspect of ASPECTS) {
    if (!METRO_ASPECTS.has(aspect.key)) continue;
    const value = String(options[aspect.key]);
    settings.push({ label: `${aspect.label}:`, value: aspect.choices.find((c) => c.value === value)?.label ?? value });
    // As in the layout panel: the noise threshold only with the light cuts.
    if (aspect.key === 'blockDetection' && options.blockDetection === 'light') {
      settings.push({ label: 'Noise threshold (IMf):', value: `${Math.round(options.blockNoise * 100)} %` });
    }
  }
  if (flashSeconds != null) settings.push({ label: 'Flash length:', value: fmtFlash(flashSeconds) });

  return {
    sections: [
      { title: 'Object types', items: typeItems },
      { title: 'Settings', items: settings },
    ],
  };
}
