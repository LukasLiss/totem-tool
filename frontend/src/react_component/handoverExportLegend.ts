/**
 * The legend of the handover graph's image and video export, as a shared
 * export legend (components/canvas/exportLegend): what used to be drawn by
 * hand below the graph, now described as sections.
 *
 * "legend": the resources, the handover object types and the arc scale.
 * "full" adds, before them, the export's header (file and date) and, after
 * them, the graph settings and the filters.
 */
import type { LegendItem, LegendSpec } from '@/components/canvas/exportLegend';

export type HandoverExportDetail = 'graph' | 'legend' | 'full';

export interface HandoverLegendInput {
  detail: HandoverExportDetail;
  /** The resource (node) types, as the on-screen legend lists them. */
  resources: string[];
  /** The handover object types (arc colors). */
  objectTypes: string[];
  colors: Record<string, string>;
  /** The weight of the thickest arc: per object type, or one for all. */
  scale: { perType: Record<string, number> } | { overall: number };
  /** "full" only: the event log's file name (if known) and the export date. */
  header?: { fileName?: string; exported: string };
  /** "full" only: the graph settings, label and value. */
  settings?: Array<{ label: string; value: string }>;
  /** "full" only: the filters, label and value; null when the filter is off. */
  filters?: Array<{ label: string; value: string | null }>;
}

const NEUTRAL = '#94a3b8';
const SCALE_ALL = '#374151';

const weight = (w: number) => `= ${w.toFixed(4)}`;

/** The legend strip for `detail`; null for the graph alone. */
export function handoverExportLegend(input: HandoverLegendInput): LegendSpec | null {
  const { detail, resources, objectTypes, colors, scale } = input;
  if (detail === 'graph') return null;

  const resourceItems: LegendItem[] = resources.map((type) => ({
    label: type,
    swatch: { kind: 'dot', color: colors[type] ?? NEUTRAL },
  }));
  const objectTypeItems: LegendItem[] = objectTypes.map((type) => ({
    label: type,
    swatch: { kind: 'line', color: colors[type] ?? NEUTRAL },
  }));
  const scaleItems: LegendItem[] =
    'perType' in scale
      ? objectTypes.map((type) => ({
          label: type,
          value: weight(scale.perType[type] ?? 0),
          swatch: { kind: 'line', color: colors[type] ?? NEUTRAL },
        }))
      : [{ label: weight(scale.overall), swatch: { kind: 'line', color: SCALE_ALL } }];

  const legend = [
    { title: 'Resources', items: resourceItems },
    { title: 'Handover object type', items: objectTypeItems },
    { title: 'Scale (weight of thickest arc)', items: scaleItems },
  ];
  if (detail === 'legend') return { sections: legend };

  const header: LegendItem[] = [];
  if (input.header?.fileName) header.push({ label: 'File', value: input.header.fileName });
  if (input.header) header.push({ label: 'Exported', value: input.header.exported });

  return {
    sections: [
      { title: 'Export', items: header },
      ...legend,
      { title: 'Graph settings', items: (input.settings ?? []).map(({ label, value }) => ({ label: `${label}:`, value })) },
      {
        title: 'Filters',
        items: (input.filters ?? []).map(({ label, value }) => ({ label: `${label}:`, value: value ?? 'None' })),
      },
    ],
  };
}
