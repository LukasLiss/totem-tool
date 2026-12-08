/**
 * Image export of a canvas's <svg>: what is on screen, as a standalone SVG
 * or a PNG. Shared by every graph canvas; legends and other chrome are the
 * caller's to add.
 *
 * A serialized <svg> drawn as an image is cut off from the page: no
 * stylesheets, nothing to inherit. Its text falls back to the browser's
 * default serif font and whatever a CSS class styles is lost. `captureSvg`
 * therefore copies the page's styling onto the copy: the text settings the
 * <svg> inherits go on its root, and per element whatever the stylesheets
 * (not its own attributes) give it.
 *
 * Elements marked `data-export="skip"` are left out of the image.
 *
 * Legends: `downloadSvgView(…, { legend })` adds a strip below the graph (exportLegend).
 */

import { composeWithStrip, legendSvg, stampPlace, stampReserve, stampSvg, type LegendSpec } from './exportLegend';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type ViewBox = { x: number; y: number; w: number; h: number };

/** What part of the drawing the image shows, and how large (CSS pixels). */
export type ExportFrame = { viewBox: ViewBox; width: number; height: number };

export interface CaptureOptions {
  /** The part to show; by default what the <svg> shows on screen. */
  frame?: ExportFrame;
  /** Fill behind the drawing; by default the page's colour behind the <svg>. `null`: transparent. */
  background?: string | null;
}

export interface SvgSnapshot {
  /** The standalone SVG document. */
  svg: string;
  width: number;
  height: number;
  background: string | null;
}

/** Text settings the root takes from the page (they inherit from there). */
const ROOT_PROPS = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-stretch',
  'letter-spacing',
  'font-variant-numeric',
  'font-feature-settings',
  'color',
] as const;

/** Inherited properties a stylesheet may set on an element. */
const INHERITED_PROPS = [
  ...ROOT_PROPS,
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'text-anchor',
  'dominant-baseline',
  'paint-order',
  'visibility',
] as const;

/** The font the page gives `el`, e.g. for canvas text next to the captured graph. */
export function pageFontFamily(el: Element): string {
  return getComputedStyle(el).fontFamily || 'system-ui, sans-serif';
}

/** The part of the drawing `svg` shows on screen, at its on-screen size. */
export function screenFrame(svg: SVGSVGElement): ExportFrame {
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const vb = svg.viewBox.baseVal;
  if (!vb || vb.width <= 0 || vb.height <= 0) return { viewBox: { x: 0, y: 0, w: width, h: height }, width, height };
  // "meet" letterboxes the viewBox into the element: widen it to what is visible.
  const par = svg.preserveAspectRatio.baseVal;
  if (par.align === SVGPreserveAspectRatio.SVG_PRESERVEASPECTRATIO_NONE) {
    return { viewBox: { x: vb.x, y: vb.y, w: vb.width, h: vb.height }, width, height };
  }
  const scale =
    par.meetOrSlice === SVGPreserveAspectRatio.SVG_MEETORSLICE_SLICE
      ? Math.max(width / vb.width, height / vb.height)
      : Math.min(width / vb.width, height / vb.height);
  const w = width / scale;
  const h = height / scale;
  return { viewBox: { x: vb.x - (w - vb.width) / 2, y: vb.y - (h - vb.height) / 2, w, h }, width, height };
}

function isOpaque(color: string) {
  if (!color || color === 'transparent') return false;
  return !/(,\s*0\)|\/\s*0\))$/.test(color.trim());
}

/** The first opaque background colour at or behind `el`. */
function backgroundBehind(el: Element): string {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const bg = getComputedStyle(node).backgroundColor;
    if (isOpaque(bg)) return bg;
  }
  return '#ffffff';
}

/** Whether `el` sets `prop` itself (attribute or inline style), so the copy has it already. */
function setsItself(el: Element, prop: string) {
  return el.hasAttribute(prop) || ((el as SVGElement).style?.getPropertyValue(prop) ?? '') !== '';
}

/** Copy onto `copy` what the stylesheets give `orig`, beyond what it inherits or sets itself. */
function inlineSheetStyles(orig: Element, copy: Element) {
  const own = getComputedStyle(orig);
  const parent = orig.parentElement ? getComputedStyle(orig.parentElement) : null;
  const style = (copy as SVGElement).style;
  if (!style) return;
  for (const prop of INHERITED_PROPS) {
    if (setsItself(orig, prop)) continue;
    const value = own.getPropertyValue(prop);
    // References resolve against the page's URL in a computed style.
    if (!value || value.includes('url(')) continue;
    if (parent && parent.getPropertyValue(prop) === value) continue;
    style.setProperty(prop, value);
  }
  // Not inherited: copy only what differs from the default.
  if (!setsItself(orig, 'opacity') && own.opacity !== '1') style.setProperty('opacity', own.opacity);
}

/**
 * A standalone copy of `svg`, showing `frame` (by default what is on screen)
 * with the page's fonts and stylesheet styles written into it.
 */
export function captureSvg(svg: SVGSVGElement, options: CaptureOptions = {}): SvgSnapshot {
  return prepareSvgCapture(svg, options).snapshot();
}

/**
 * `captureSvg` for many moments of an animation: the copy is made once, and
 * each `snapshot()` only takes the elements marked `data-export="live"` (the
 * animation's layers) anew from the page. Their content is copied as it is,
 * so it should be styled by attributes, not by stylesheets.
 */
export function prepareSvgCapture(svg: SVGSVGElement, options: CaptureOptions = {}): { snapshot(): SvgSnapshot } {
  const { clone, live, width, height, background } = styledCopy(svg, options);
  return {
    snapshot() {
      for (const entry of live) {
        // Left out (inside a skipped element): nothing to refresh.
        if (!entry.copy.parentNode) continue;
        const fresh = liveCopy(entry.orig);
        entry.copy.replaceWith(fresh);
        entry.copy = fresh;
      }
      return { svg: new XMLSerializer().serializeToString(clone), width, height, background };
    },
  };
}

/** The standalone copy `captureSvg` serializes, for exports that take it apart (exportVideo's layers). */
export interface StyledCopy {
  /** The copy: page styles inlined, skipped elements removed, framed, the background as its first child. */
  clone: SVGSVGElement;
  /** The part of the drawing shown (the copy's viewBox), at `width` × `height`. */
  viewBox: ViewBox;
  /** The outermost live elements (`data-export="live"`), on the page and in the copy. */
  live: Array<{ orig: Element; copy: Element }>;
  width: number;
  height: number;
  background: string | null;
}

/** A fresh copy of a live element of the page, with its stylesheet styles. */
export function liveCopy(orig: Element): Element {
  const fresh = orig.cloneNode(true) as Element;
  if (orig.namespaceURI === SVG_NS) inlineSheetStyles(orig, fresh);
  return fresh;
}

export function styledCopy(svg: SVGSVGElement, options: CaptureOptions = {}): StyledCopy {
  const frame = options.frame ?? screenFrame(svg);
  const background = options.background === undefined ? backgroundBehind(svg) : options.background;
  const clone = svg.cloneNode(true) as SVGSVGElement;

  // Walk original and copy together, before removing anything, so they stay in step.
  const origs = [...svg.querySelectorAll('*')];
  const copies = [...clone.querySelectorAll('*')];
  const live: Array<{ orig: Element; copy: Element }> = [];
  origs.forEach((orig, i) => {
    const copy = copies[i];
    if (!copy) return;
    if (orig.namespaceURI === SVG_NS) inlineSheetStyles(orig, copy);
    // Outermost live elements only: a refresh copies what is inside them anyway.
    if (orig.getAttribute('data-export') === 'live' && !orig.parentElement?.closest('[data-export="live"]')) {
      live.push({ orig, copy });
    }
  });
  clone.querySelectorAll('[data-export="skip"]').forEach((el) => el.remove());

  // The root: the page's text settings, none of the on-screen behaviour (cursor, fade, transitions).
  const rootStyle = getComputedStyle(svg);
  clone.removeAttribute('style');
  clone.removeAttribute('class');
  for (const prop of ROOT_PROPS) {
    const value = rootStyle.getPropertyValue(prop);
    if (value) clone.style.setProperty(prop, value);
  }
  clone.setAttribute('xmlns', SVG_NS);
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  const { viewBox: vb, width, height } = frame;
  clone.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  clone.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  if (background) {
    const bg = document.createElementNS(SVG_NS, 'rect');
    bg.setAttribute('x', String(vb.x));
    bg.setAttribute('y', String(vb.y));
    bg.setAttribute('width', String(vb.w));
    bg.setAttribute('height', String(vb.h));
    bg.setAttribute('fill', background);
    clone.insertBefore(bg, clone.firstChild);
  }

  return { clone, viewBox: vb, live, width, height, background };
}

/** The snapshot loaded as an image, e.g. to draw it into a larger canvas. */
export async function snapshotImage(snapshot: SvgSnapshot): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([snapshot.svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not render the SVG snapshot'));
      img.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Pixels per CSS pixel of a PNG: at least 2, so it stays sharp when zoomed or printed. */
export function defaultExportScale() {
  return Math.max(2, Math.ceil(typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1));
}

/** The snapshot as a PNG. */
export async function snapshotPng(snapshot: SvgSnapshot, scale = defaultExportScale()): Promise<Blob> {
  const img = await snapshotImage(snapshot);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(snapshot.width * scale);
  canvas.height = Math.round(snapshot.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas');
  ctx.scale(scale, scale);
  if (snapshot.background) {
    ctx.fillStyle = snapshot.background;
    ctx.fillRect(0, 0, snapshot.width, snapshot.height);
  }
  ctx.drawImage(img, 0, 0, snapshot.width, snapshot.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png'),
  );
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** `<base>-<yyyy-mm-dd>.<ext>`, as the handover export names its files. */
export function exportFileName(base: string, ext: string) {
  return `${base}-${new Date().toISOString().slice(0, 10)}.${ext}`;
}

export interface ExportOptions extends CaptureOptions {
  /** Drawn in a strip below the graph (exportLegend). */
  legend?: LegendSpec | null;
  /** E.g. the animation's moment: bottom right, in the legend strip if there is one, else on the map. */
  timestamp?: string | null;
}

/** Download what `svg` shows on screen, as PNG or SVG, with the legend below it if one is given. */
export async function downloadSvgView(
  svg: SVGSVGElement,
  base: string,
  format: 'png' | 'svg' = 'png',
  { legend, timestamp, ...options }: ExportOptions = {},
) {
  const font = pageFontFamily(svg);
  const graph = captureSvg(svg, options);
  const strip = legend ? legendSvg(legend, graph.width, font, { reserveRight: timestamp ? stampReserve([timestamp], font) : 0 }) : null;
  const overlay = timestamp ? stampSvg(timestamp, stampPlace(graph.width, graph.height, strip?.height ?? 0), font) : '';
  const snapshot = composeWithStrip(graph, strip, font, overlay);
  const blob =
    format === 'svg' ? new Blob([snapshot.svg], { type: 'image/svg+xml;charset=utf-8' }) : await snapshotPng(snapshot);
  downloadBlob(blob, exportFileName(base, format));
}
