/**
 * Colours of the conformance view (`deviationEmphasis: 'greyscale'`): the
 * model pushed back to grey, the deviations brightened, and the type labels
 * darkened until they read on the white canvas.
 */

/** `#rrggbb` -> [r, g, b]; anything unparseable falls back to slate. */
function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [100, 116, 139];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (r: number, g: number, b: number) =>
  '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** WCAG 2 contrast ratio of a colour against white (1 to 21). */
export function contrastOnWhite(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (lum + 0.05);
}

/** Hue (degrees), saturation and lightness (0..1) of a colour. */
function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = parseHex(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, Math.min(1, s), l];
}

function fromHsl(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60 ? [c, x, 0]
    : h < 120 ? [x, c, 0]
    : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c]
    : h < 300 ? [x, 0, c]
    : [c, 0, x];
  return toHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** The colour with its lightness lowered just enough to reach `ratio` against white. */
function darkenTo(h: number, s: number, l: number, ratio: number): string {
  let out = fromHsl(h, s, l);
  for (let l2 = l; contrastOnWhite(out) < ratio && l2 > 0; ) {
    l2 = Math.max(0, l2 - 0.01);
    out = fromHsl(h, s, l2);
  }
  return out;
}

/** Perceptual grey of a colour, so the model reads as "pushed back". */
export function toGrey(hex: string): string {
  const [r, g, b] = parseHex(hex);
  // Rec. 601 luma, then lifted towards white so greys stay light enough to
  // sit under the deviations rather than compete with them.
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const lifted = y + (255 - y) * 0.45;
  return toHex(lifted, lifted, lifted);
}

/** Least contrast of a deviation against white: the WCAG minimum for graphics. */
export const DEVIATION_MIN_CONTRAST = 3;

/**
 * A punchier version of a palette colour, for the deviations. The plain
 * palette is tuned to sit calmly among many arcs; against a grey model it
 * reads as dim, so the saturation is pushed up. The lightness is then
 * lowered until the colour has at least 3:1 against white, so light types
 * (lime, green, amber, cyan) stand out from the pale grey model by more than
 * their hue.
 */
export function vivid(hex: string): string {
  const [h, s, l] = toHsl(hex);
  const s2 = Math.min(1, s * 1.25 + 0.08);
  // At most a mid lightness, so a pale type does not stay washed out.
  return darkenTo(h, s2, Math.min(0.55, l), DEVIATION_MIN_CONTRAST);
}

/** Least contrast of the type labels (lane titles, start and end names): WCAG AA for text. */
export const LABEL_MIN_CONTRAST = 4.5;

/** The type's colour, darkened as far as needed to read as text on white. */
export function readableOnWhite(hex: string): string {
  if (contrastOnWhite(hex) >= LABEL_MIN_CONTRAST) return hex;
  const [h, s, l] = toHsl(hex);
  return darkenTo(h, s, l, LABEL_MIN_CONTRAST);
}

/**
 * A model move's casing: a dark outline (slate-800) under its coloured line,
 * this wide on each side. It tells a model move from the solid model arcs by
 * shape, not by colour alone, and from a log move, which is dotted and bare.
 */
export const MODEL_MOVE_CASING = '#1e293b';
export const MODEL_MOVE_CASING_EDGE = 1.3;
