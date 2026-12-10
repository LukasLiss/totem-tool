import { describe, expect, it } from 'vitest';
import { metroExportLegend, type MetroLegendInput } from '../metro/metroExportLegend';
import { DEFAULT_OPTIONS } from '../options';

const base: MetroLegendInput = {
  types: ['order', 'item', 'package'],
  colors: { order: '#f00', item: '#0f0', package: '#00f' },
  drawn: new Set(['order', 'item']),
  sliderMode: 'weight',
  slider: (t) => ({ order: { value: 12, max: 80 }, item: { value: 0, max: 40 } })[t] ?? null,
  options: { ...DEFAULT_OPTIONS, mapStyle: 'metro', blockDetection: 'light', blockNoise: 0.2, metroWidthScope: 'map' },
};

describe('metroExportLegend', () => {
  it('lists the drawn types with their filter, only where the slider filters', () => {
    const [types] = metroExportLegend(base).sections;
    expect(types.items).toEqual([
      { label: 'order', value: 'min. weight 12', swatch: { kind: 'line', color: '#f00' } },
      { label: 'item', value: undefined, swatch: { kind: 'line', color: '#0f0' } },
    ]);
  });

  it('spells out the variant filter', () => {
    const [types] = metroExportLegend({
      ...base,
      sliderMode: 'variants',
      slider: (t) => ({ order: { value: 3, max: 9 }, item: { value: 5, max: 5 } })[t] ?? null,
    }).sections;
    expect(types.items.map((i) => i.value)).toEqual(['3 of 9 variants', undefined]);
  });

  it('names the metro settings as the layout panel does', () => {
    const [, settings] = metroExportLegend(base).sections;
    expect(settings.items).toEqual([
      { label: 'Block structure:', value: 'Light cuts on the DFG' },
      { label: 'Noise threshold (IMf):', value: '20 %' },
      expect.objectContaining({ label: 'Main flow per type:' }),
      expect.objectContaining({ label: 'Arcs inside parallel blocks:' }),
      { label: 'Line width scale:', value: 'Across the whole map' },
    ]);
  });

  it('leaves the noise threshold out without the light cuts', () => {
    const [, settings] = metroExportLegend({ ...base, options: { ...base.options, blockDetection: 'none' } }).sections;
    expect(settings.items.map((i) => i.label)).not.toContain('Noise threshold (IMf):');
  });

  it('adds the flash length last while the animation runs', () => {
    const [, still] = metroExportLegend(base).sections;
    expect(still.items.map((i) => i.label)).not.toContain('Flash length:');
    const [, running] = metroExportLegend({ ...base, flashSeconds: 0.2 }).sections;
    expect(running.items.at(-1)).toEqual({ label: 'Flash length:', value: '0.2 s' });
  });
});

describe('metroExportLegend for the lanes', () => {
  it('lists the settings changed from the defaults (a preset), else says so', () => {
    const lanes = { ...base, style: 'lanes' as const, options: { ...DEFAULT_OPTIONS, crossPlacement: 'columns' as const, arrowStyle: 'plug' as const } };
    const [, settings] = metroExportLegend(lanes).sections;
    expect(settings.items.map((i) => i.value)).toEqual(['Columns (straight main flows)', 'Small, one size']);
    const [, plain] = metroExportLegend({ ...lanes, options: DEFAULT_OPTIONS, flashSeconds: 0.2 }).sections;
    expect(plain.items.map((i) => i.label)).toEqual(['Layout:', 'Flash length:']);
  });
});
