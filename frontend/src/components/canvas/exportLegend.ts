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
 * `reserveRight`: room kept free at the right (the timestamp, stampReserve).
 */
export function legendSvg(
  spec: LegendSpec,
  width: number,
  font: string,
  { reserveRight = 0 }: { reserveRight?: number } = {},
): { markup: string; height: number } {
  const measure = measurer(font);
  const sections = spec.sections.filter((s) => s.items.length > 0);
  if (!sections.length) return { markup: '', height: 0 };
  const inner = Math.max(1, width - 2 * L.pad - reserveRight);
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
  return composeWithStrip(graph, legend ? legendSvg(legend, graph.width, font) : null, font);
}

/** The strip alone as an SVG document `width` wide, e.g. drawn once below every frame of a video. */
export function stripSnapshot(strip: { markup: string; height: number }, width: number, font: string): SvgSnapshot {
  const svg =
    `<svg xmlns="${SVG_NS}" width="${width}" height="${strip.height}" viewBox="0 0 ${width} ${strip.height}" style="font-family: ${esc(font)}">` +
    stripBody(strip, width) +
    `</svg>`;
  return { svg, width, height: strip.height, background: COLORS.strip };
}

function stripBody(strip: { markup: string; height: number }, width: number) {
  return (
    `<rect width="${width}" height="${strip.height}" fill="${COLORS.strip}"/>` +
    `<line x1="0" y1="0.5" x2="${width}" y2="0.5" stroke="${COLORS.rule}"/>` +
    strip.markup
  );
}

/**
 * `composeExport` with the strip laid out beforehand (legendSvg), e.g. once
 * for every frame of a video. `overlay`: markup on top of everything, in the
 * whole image's coordinates (the timestamp, stampSvg).
 */
export function composeWithStrip(
  graph: SvgSnapshot,
  strip: { markup: string; height: number } | null,
  font: string,
  overlay = '',
): SvgSnapshot {
  const stripH = strip?.height ?? 0;
  if (stripH === 0 && !overlay) return graph;
  const W = graph.width;
  const H = graph.height + stripH;
  const svg =
    `<svg xmlns="${SVG_NS}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="font-family: ${esc(font)}">` +
    (graph.background ? `<rect width="${W}" height="${H}" fill="${esc(graph.background)}"/>` : '') +
    graph.svg +
    (strip && stripH > 0 ? `<g transform="translate(0 ${graph.height})">${stripBody(strip, W)}</g>` : '') +
    overlay +
    `</svg>`;
  return { svg, width: W, height: H, background: graph.background };
}

// --- the timestamp ----------------------------------------------------------------

/** The timestamp's measures: in the strip as a legend entry, on the map as a small label. */
const STAMP = { valueSize: 13, title: 'Time', mapSize: 12, mapMargin: 12, padX: 8, boxH: 22, titleGap: 19 } as const;

/**
 * Where the timestamp goes, in the whole image's coordinates: with a legend
 * strip at its bottom right, level with the legend's last row; without, in
 * the map's bottom right corner.
 */
export type StampPlace = { at: 'strip'; right: number; titleY: number; valueY: number } | { at: 'map'; right: number; bottom: number };

export function stampPlace(width: number, graphHeight: number, stripHeight: number): StampPlace {
  if (stripHeight > 0) {
    const valueY = graphHeight + stripHeight - L.pad - L.rowH / 2 + STAMP.valueSize * 0.35;
    return { at: 'strip', right: width - L.pad, titleY: valueY - STAMP.titleGap, valueY };
  }
  return { at: 'map', right: width - STAMP.mapMargin, bottom: graphHeight - STAMP.mapMargin };
}

/** Room the legend keeps free at its right for timestamps like `labels` (legendSvg's `reserveRight`). */
export function stampReserve(labels: string[], font: string): number {
  const measure = measurer(font);
  return Math.max(...labels.map((l) => measure(l, STAMP.valueSize, 600)), measure(STAMP.title.toUpperCase(), L.titleSize, 600)) + L.colGap;
}

/** The label on the map: right-aligned grey text on a faint white backing (no border), readable over lines. */
function mapBox(place: Extract<StampPlace, { at: 'map' }>, textWidth: number) {
  const w = textWidth + 2 * STAMP.padX;
  return { x: place.right - w, y: place.bottom - STAMP.boxH, w, h: STAMP.boxH, textY: place.bottom - STAMP.boxH / 2 + STAMP.mapSize * 0.35 };
}

/** The timestamp as SVG markup (the image export). */
export function stampSvg(label: string, place: StampPlace, font: string): string {
  if (place.at === 'strip') {
    return (
      `<text x="${place.right}" y="${place.titleY}" text-anchor="end" font-size="${L.titleSize}" font-weight="600" letter-spacing="0.06em" fill="${COLORS.title}">${esc(STAMP.title.toUpperCase())}</text>` +
      `<text x="${place.right}" y="${place.valueY}" text-anchor="end" font-size="${STAMP.valueSize}" font-weight="600" fill="${COLORS.value}" style="font-variant-numeric: tabular-nums">${esc(label)}</text>`
    );
  }
  const box = mapBox(place, measurer(font)(label, STAMP.mapSize, 600));
  return (
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="6" fill="#ffffff" fill-opacity="0.92"/>` +
    `<text x="${place.right - STAMP.padX}" y="${box.textY}" text-anchor="end" font-size="${STAMP.mapSize}" font-weight="600" fill="${COLORS.value}" style="font-variant-numeric: tabular-nums">${esc(label)}</text>`
  );
}

/** The timestamp drawn onto a canvas set up in the image's coordinates (the video export, every frame). */
export function drawStamp(ctx: CanvasRenderingContext2D, label: string, place: StampPlace, font: string) {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  if (place.at === 'strip') {
    // The strip under it is redrawn every frame, so the last value is gone.
    ctx.font = `600 ${L.titleSize}px ${font}`;
    ctx.fillStyle = COLORS.title;
    ctx.fillText(STAMP.title.toUpperCase(), place.right, place.titleY);
    ctx.font = `600 ${STAMP.valueSize}px ${font}`;
    ctx.fillStyle = COLORS.value;
    ctx.fillText(label, place.right, place.valueY);
  } else {
    ctx.font = `600 ${STAMP.mapSize}px ${font}`;
    const box = mapBox(place, ctx.measureText(label).width);
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(box.x, box.y, box.w, box.h, 6);
    else ctx.rect(box.x, box.y, box.w, box.h);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.fillStyle = COLORS.value;
    ctx.fillText(label, place.right - STAMP.padX, box.textY);
  }
  ctx.restore();
}
