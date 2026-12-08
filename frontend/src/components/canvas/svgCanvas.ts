/**
 * Draws a small SVG fragment straight onto a 2D canvas: the video export's
 * live layers (exportVideo), frame after frame. Turning every frame into an
 * SVG image for the browser to decode was slow and uneven (in Safari the video
 * halted every few seconds); drawing the few shapes directly is not.
 *
 * Only what such layers hold: groups, circles, ellipses, rects, lines, paths
 * and text with tspans, styled by attributes or inline styles (as
 * exportImage's copies are). `canDraw` tells whether a fragment stays within
 * that; anything else (filters, markers, gradients, images, …) is left to the
 * browser's SVG rendering.
 */

const DRAWABLE = new Set(['g', 'circle', 'ellipse', 'rect', 'line', 'path', 'text', 'tspan']);
const SKIPPED = new Set(['defs', 'title', 'desc', 'metadata']);
const UNSUPPORTED_ATTRS = ['filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end'];

/** Whether `root`'s children (an <svg>'s content) can all be drawn by `drawSvg`. */
export function canDraw(root: Element): boolean {
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('defs')) continue;
    const tag = el.localName;
    if (SKIPPED.has(tag)) continue;
    if (!DRAWABLE.has(tag)) return false;
    for (const a of UNSUPPORTED_ATTRS) if (prop(el, a) && prop(el, a) !== 'none') return false;
    for (const a of ['fill', 'stroke']) if (prop(el, a)?.includes('url(')) return false;
    if (el.hasAttribute('transform') && !matrixOf(el)) return false;
  }
  return true;
}

interface Paint {
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  fillOpacity: number;
  strokeOpacity: number;
  linecap: CanvasLineCap;
  linejoin: CanvasLineJoin;
  dash: number[];
  color: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  textAnchor: string;
}

const INITIAL: Paint = {
  fill: '#000',
  stroke: null,
  strokeWidth: 1,
  fillOpacity: 1,
  strokeOpacity: 1,
  linecap: 'butt',
  linejoin: 'miter',
  dash: [],
  color: '#000',
  fontFamily: 'sans-serif',
  fontSize: 16,
  fontWeight: 'normal',
  fontStyle: 'normal',
  textAnchor: 'start',
};

/** A property as the element sets it: inline style first, then the attribute. */
function prop(el: Element, name: string): string | null {
  const v = (el as SVGElement).style?.getPropertyValue(name);
  if (v) return v.trim();
  const a = el.getAttribute(name);
  return a == null ? null : a.trim();
}

const num = (v: string | null, fallback = 0) => {
  const n = v == null ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

function matrixOf(el: Element): DOMMatrix | null {
  const list = (el as SVGGraphicsElement).transform?.baseVal;
  if (!list) return null;
  if (list.numberOfItems === 0) return new DOMMatrix();
  const m = list.consolidate()?.matrix;
  return m ? new DOMMatrix([m.a, m.b, m.c, m.d, m.e, m.f]) : null;
}

/** The paint `el` hands to its content: its own settings over the inherited ones. */
function inherit(el: Element, p: Paint): Paint {
  const next = { ...p };
  const color = prop(el, 'color');
  if (color) next.color = color;
  const paint = (v: string | null, current: string | null) =>
    v == null || v === 'inherit' ? current : v === 'none' ? null : v === 'currentColor' ? next.color : v;
  next.fill = paint(prop(el, 'fill'), p.fill);
  next.stroke = paint(prop(el, 'stroke'), p.stroke);
  const sw = prop(el, 'stroke-width');
  if (sw) next.strokeWidth = num(sw, p.strokeWidth);
  const fo = prop(el, 'fill-opacity');
  if (fo) next.fillOpacity = num(fo, 1);
  const so = prop(el, 'stroke-opacity');
  if (so) next.strokeOpacity = num(so, 1);
  const cap = prop(el, 'stroke-linecap');
  if (cap === 'butt' || cap === 'round' || cap === 'square') next.linecap = cap;
  const join = prop(el, 'stroke-linejoin');
  if (join === 'miter' || join === 'round' || join === 'bevel') next.linejoin = join;
  const dash = prop(el, 'stroke-dasharray');
  if (dash) next.dash = dash === 'none' ? [] : dash.split(/[\s,]+/).map((d) => num(d)).filter((d) => d >= 0);
  const family = prop(el, 'font-family');
  if (family) next.fontFamily = family;
  const size = prop(el, 'font-size');
  if (size) next.fontSize = num(size, p.fontSize);
  const weight = prop(el, 'font-weight');
  if (weight) next.fontWeight = weight;
  const style = prop(el, 'font-style');
  if (style) next.fontStyle = style;
  const anchor = prop(el, 'text-anchor');
  if (anchor) next.textAnchor = anchor;
  return next;
}

function fillAndStroke(ctx: CanvasRenderingContext2D, p: Paint, alpha: number, path: Path2D | null) {
  if (p.fill) {
    ctx.globalAlpha = alpha * p.fillOpacity;
    ctx.fillStyle = p.fill;
    if (path) ctx.fill(path);
    else ctx.fill();
  }
  if (p.stroke && p.strokeWidth > 0) {
    ctx.globalAlpha = alpha * p.strokeOpacity;
    ctx.strokeStyle = p.stroke;
    ctx.lineWidth = p.strokeWidth;
    ctx.lineCap = p.linecap;
    ctx.lineJoin = p.linejoin;
    ctx.setLineDash(p.dash);
    if (path) ctx.stroke(path);
    else ctx.stroke();
  }
}

const fontOf = (p: Paint) => `${p.fontStyle} ${p.fontWeight} ${p.fontSize}px ${p.fontFamily}`;

/** The text's runs in order, each with the paint of its tspan, whitespace collapsed as SVG does. */
function textRuns(el: Element, p: Paint, alpha: number, runs: Array<{ text: string; p: Paint; alpha: number; dx: number }>) {
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ');
      if (text) runs.push({ text, p, alpha, dx: 0 });
    } else if (node.nodeType === Node.ELEMENT_NODE && (node as Element).localName === 'tspan') {
      const span = node as Element;
      const sp = inherit(span, p);
      const dx = num(prop(span, 'dx'));
      const start = runs.length;
      textRuns(span, sp, alpha * num(prop(span, 'opacity'), 1), runs);
      if (dx && runs.length > start) runs[start].dx += dx;
      else if (dx) runs.push({ text: '', p: sp, alpha, dx });
    }
  }
}

function drawText(ctx: CanvasRenderingContext2D, el: Element, p: Paint, alpha: number) {
  const runs: Array<{ text: string; p: Paint; alpha: number; dx: number }> = [];
  textRuns(el, p, alpha, runs);
  if (!runs.length) return;
  runs[0].text = runs[0].text.trimStart();
  runs[runs.length - 1].text = runs[runs.length - 1].text.trimEnd();
  const widths = runs.map((r) => {
    ctx.font = fontOf(r.p);
    return r.dx + ctx.measureText(r.text).width;
  });
  const total = widths.reduce((s, w) => s + w, 0);
  let x = num(prop(el, 'x')?.split(/[\s,]+/)[0] ?? null);
  const y = num(prop(el, 'y')?.split(/[\s,]+/)[0] ?? null);
  if (p.textAnchor === 'middle') x -= total / 2;
  else if (p.textAnchor === 'end') x -= total;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  runs.forEach((r, i) => {
    x += r.dx;
    if (r.text && r.p.fill) {
      ctx.font = fontOf(r.p);
      ctx.globalAlpha = r.alpha * r.p.fillOpacity;
      ctx.fillStyle = r.p.fill;
      ctx.fillText(r.text, x, y);
    }
    x += widths[i] - r.dx;
  });
}

/** Scratch canvases for groups faded as a whole, one per nesting depth. */
const scratch: HTMLCanvasElement[] = [];

function drawElement(ctx: CanvasRenderingContext2D, el: Element, inherited: Paint, alpha: number, depth: number) {
  const tag = el.localName;
  if (SKIPPED.has(tag)) return;
  const p = inherit(el, inherited);
  const opacity = num(prop(el, 'opacity'), 1);
  if (opacity <= 0 || prop(el, 'display') === 'none' || prop(el, 'visibility') === 'hidden') return;
  const m = el.hasAttribute('transform') ? matrixOf(el) : null;
  ctx.save();
  if (m) ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);

  if (tag === 'g') {
    if (opacity < 1 && el.childElementCount > 1) {
      // Faded as one, as SVG does: overlapping children don't show through each other.
      const target = ctx.canvas;
      const off = (scratch[depth] ??= document.createElement('canvas'));
      if (off.width !== target.width || off.height !== target.height) {
        off.width = target.width;
        off.height = target.height;
      }
      const octx = off.getContext('2d');
      if (octx) {
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.clearRect(0, 0, off.width, off.height);
        octx.setTransform(ctx.getTransform());
        for (const child of el.children) drawElement(octx, child, p, 1, depth + 1);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = alpha * opacity;
        ctx.drawImage(off, 0, 0);
      }
    } else {
      for (const child of el.children) drawElement(ctx, child, p, alpha * opacity, depth);
    }
  } else if (tag === 'text') {
    drawText(ctx, el, p, alpha * opacity);
  } else {
    const a = alpha * opacity;
    if (tag === 'circle' || tag === 'ellipse') {
      const rx = num(prop(el, tag === 'circle' ? 'r' : 'rx'));
      const ry = tag === 'circle' ? rx : num(prop(el, 'ry'));
      if (rx > 0 && ry > 0) {
        ctx.beginPath();
        ctx.ellipse(num(prop(el, 'cx')), num(prop(el, 'cy')), rx, ry, 0, 0, Math.PI * 2);
        fillAndStroke(ctx, p, a, null);
      }
    } else if (tag === 'rect') {
      const w = num(prop(el, 'width'));
      const h = num(prop(el, 'height'));
      if (w > 0 && h > 0) {
        const r = Math.min(num(prop(el, 'rx') ?? prop(el, 'ry')), w / 2, h / 2);
        ctx.beginPath();
        if (r > 0 && typeof ctx.roundRect === 'function') ctx.roundRect(num(prop(el, 'x')), num(prop(el, 'y')), w, h, r);
        else ctx.rect(num(prop(el, 'x')), num(prop(el, 'y')), w, h);
        fillAndStroke(ctx, p, a, null);
      }
    } else if (tag === 'line') {
      ctx.beginPath();
      ctx.moveTo(num(prop(el, 'x1')), num(prop(el, 'y1')));
      ctx.lineTo(num(prop(el, 'x2')), num(prop(el, 'y2')));
      fillAndStroke(ctx, { ...p, fill: null }, a, null);
    } else if (tag === 'path') {
      const d = el.getAttribute('d');
      if (d) fillAndStroke(ctx, p, a, new Path2D(d));
    }
  }
  ctx.restore();
}

/**
 * Draws the content of `root` (an <svg>, its attributes giving the inherited
 * font and paint) in the coordinates `ctx` is set up with.
 */
export function drawSvg(ctx: CanvasRenderingContext2D, root: Element) {
  const base = inherit(root, INITIAL);
  for (const child of root.children) drawElement(ctx, child, base, 1, 0);
  ctx.globalAlpha = 1;
}
