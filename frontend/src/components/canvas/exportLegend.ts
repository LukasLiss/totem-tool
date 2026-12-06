/**
 * The legend strip of an image export: drawn as SVG below the captured graph
 * (exportImage.captureSvg), so PNG and SVG come out of one pipeline and the
 * legend's text has the page's font like the graph's.
 *
 * A canvas only describes its legend (LegendSpec); laying it out and drawing
 * it is shared.
 */
import type { SvgSnapshot } from './exportImage';

export type LegendSwatch = { kind: 'line' | 'dot'; color: string };
export type LegendItem = { label: string; value?: string; swatch?: LegendSwatch };
export type LegendSection = { title: string; items: LegendItem[] };
export type LegendSpec = { sections: LegendSection[] };

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The strip's measures, in CSS pixels. */
const L = {
  pad: 24,
  titleSize: 10.5,
  titleGap: 10,
  rowH: 22,
  labelSize: 13,
  valueGap: 6,
  swatchW: 26,
  swatchGap: 8,
  colGap: 28,
  sectionGap: 18,
} as const;

const COLORS = {
  strip: '#F8FAFC',
  rule: '#E2E8F0',
  title: '#94a3b8',
  label: '#0F172A',
  value: '#64748b',
} as const;

function esc(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Text width in `font`, measured as the browser will draw it. */
function measurer(font: string) {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = document.createElement('canvas').getContext('2d');
  } catch {
    // No canvas (tests): estimate.
  }
  return (text: string, size: number, weight = 400) => {
    if (!ctx) return text.length * size * 0.55;
    ctx.font = `${weight} ${size}px ${font}`;
    return ctx.measureText(text).width;
  };
}

function swatchMarkup(s: LegendSwatch, x: number, cy: number) {
  const color = esc(s.color);
  if (s.kind === 'dot') return `<circle cx="${x + L.swatchW / 2}" cy="${cy}" r="5" fill="${color}"/>`;
  return `<line x1="${x + 2}" y1="${cy}" x2="${x + L.swatchW - 2}" y2="${cy}" stroke="${color}" stroke-width="5" stroke-linecap="round"/>`;
}

/**
 * The legend drawn `width` wide: per section a title, then its items in as
 * many equal columns as fit. Height 0 when there is nothing to show.
 */
export function legendSvg(spec: LegendSpec, width: number, font: string): { markup: string; height: number } {
  const measure = measurer(font);
  const sections = spec.sections.filter((s) => s.items.length > 0);
  if (!sections.length) return { markup: '', height: 0 };
  const inner = Math.max(1, width - 2 * L.pad);
  const parts: string[] = [];
  let y = L.pad;

  for (const section of sections) {
    parts.push(
      `<text x="${L.pad}" y="${y + L.titleSize}" font-size="${L.titleSize}" font-weight="600" letter-spacing="0.06em" fill="${COLORS.title}">${esc(section.title.toUpperCase())}</text>`,
    );
    y += L.titleSize + L.titleGap;

    const itemWidth = (item: LegendItem) =>
      (item.swatch ? L.swatchW + L.swatchGap : 0) +
      measure(item.label, L.labelSize) +
      (item.value ? L.valueGap + measure(item.value, L.labelSize) : 0);
    const colW = Math.max(...section.items.map(itemWidth));
    const cols = Math.max(1, Math.floor((inner + L.colGap) / (colW + L.colGap)));

    section.items.forEach((item, i) => {
      const x = L.pad + (i % cols) * (colW + L.colGap);
      const cy = y + Math.floor(i / cols) * L.rowH + L.rowH / 2;
      if (item.swatch) parts.push(swatchMarkup(item.swatch, x, cy));
      const tx = x + (item.swatch ? L.swatchW + L.swatchGap : 0);
      const value = item.value ? `<tspan dx="${L.valueGap}" fill="${COLORS.value}">${esc(item.value)}</tspan>` : '';
      parts.push(
        `<text x="${tx}" y="${cy + L.labelSize * 0.35}" font-size="${L.labelSize}" fill="${COLORS.label}">${esc(item.label)}${value}</text>`,
      );
    });
    y += Math.ceil(section.items.length / cols) * L.rowH + L.sectionGap;
  }

  return { markup: parts.join(''), height: Math.ceil(y - L.sectionGap + L.pad) };
}

/** The graph with the legend strip below it, as one SVG. Without a legend to show, the graph as it is. */
export function composeExport(graph: SvgSnapshot, legend: LegendSpec | null | undefined, font: string): SvgSnapshot {
  const strip = legend ? legendSvg(legend, graph.width, font) : null;
  if (!strip || strip.height === 0) return graph;
  const W = graph.width;
  const H = graph.height + strip.height;
  const svg =
    `<svg xmlns="${SVG_NS}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="font-family: ${esc(font)}">` +
    (graph.background ? `<rect width="${W}" height="${H}" fill="${esc(graph.background)}"/>` : '') +
    graph.svg +
    `<g transform="translate(0 ${graph.height})">` +
    `<rect width="${W}" height="${strip.height}" fill="${COLORS.strip}"/>` +
    `<line x1="0" y1="0.5" x2="${W}" y2="0.5" stroke="${COLORS.rule}"/>` +
    strip.markup +
    `</g></svg>`;
  return { svg, width: W, height: H, background: graph.background };
}
