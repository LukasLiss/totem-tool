/**
 * The legend of the OC-DFG's image and video export (exportLegend): the
 * object types the map draws, with their slider filter, and the layout
 * settings, as the layout panel names them: on the metro map the ones it
 * reads, on the lanes the ones changed from the defaults (a preset's). While
 * the animation runs, also its flash length.
 */
import type { LegendItem, LegendSpec } from '@/components/canvas/exportLegend';
import { fmtFlash } from '@/components/canvas/playback';
import { ASPECTS, DEFAULT_OPTIONS, METRO_ASPECTS, METRO_ONLY_OPTIONS } from './options';
import type { LayoutOptions } from './types';

export interface OcdfgLegendInput {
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
  /** Which drawing the export shows (default: the metro map). */
  style?: 'metro' | 'lanes';
}

/** The slider's filter, spelled out, or nothing when it lets everything through. */
function filterText(mode: 'weight' | 'variants', s: { value: number; max: number } | null) {
  if (!s || s.max <= 0) return undefined;
  if (mode === 'weight') return s.value > 0 ? `min. weight ${s.value.toLocaleString()}` : undefined;
  return s.value < s.max ? `${s.value} of ${s.max} variants` : undefined;
}

export function ocdfgExportLegend({ types, colors, drawn, sliderMode, slider, options, flashSeconds = null, style = 'metro' }: OcdfgLegendInput): LegendSpec {
  const typeItems: LegendItem[] = types
    .filter((t) => drawn.has(t))
    .map((t) => ({
      label: t,
      value: filterText(sliderMode, slider(t)),
      swatch: { kind: 'line', color: colors[t] ?? '#64748b' },
    }));

  const settings: LegendItem[] = [];
  const lanes = style === 'lanes';
  for (const aspect of ASPECTS) {
    if (lanes ? METRO_ONLY_OPTIONS.has(aspect.key) || options[aspect.key] === DEFAULT_OPTIONS[aspect.key] : !METRO_ASPECTS.has(aspect.key)) continue;
    const value = String(options[aspect.key]);
    settings.push({ label: `${aspect.label}:`, value: aspect.choices.find((c) => c.value === value)?.label ?? value });
    // As in the layout panel: the noise threshold only with the light cuts.
    if (aspect.key === 'blockDetection' && options.blockDetection === 'light') {
      settings.push({ label: 'Noise threshold (IMf):', value: `${Math.round(options.blockNoise * 100)} %` });
    }
  }
  if (lanes && settings.length === 0) settings.push({ label: 'Layout:', value: 'default settings' });
  if (flashSeconds != null) settings.push({ label: 'Flash length:', value: fmtFlash(flashSeconds) });

  return {
    sections: [
      { title: 'Object types', items: typeItems },
      { title: 'Settings', items: settings },
    ],
  };
}
