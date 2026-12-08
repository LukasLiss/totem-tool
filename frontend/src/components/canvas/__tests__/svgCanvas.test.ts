// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canDraw, drawSvg } from '../svgCanvas';

const NS = 'http://www.w3.org/2000/svg';

function svgOf(inner: string, rootStyle = 'font-family: Inter; font-size: 16px') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('style', rootStyle);
  svg.innerHTML = inner;
  return svg;
}

type Op = Record<string, unknown>;

/** A 2D context that writes down what is drawn (the test DOM has no canvas). */
function recordingContext(ops: Op[]) {
  const ctx = {
    canvas: { width: 100, height: 50 },
    fillStyle: '' as string,
    strokeStyle: '' as string,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textBaseline: '',
    textAlign: '',
    save: () => undefined,
    restore: () => undefined,
    transform: () => undefined,
    setTransform: () => undefined,
    getTransform: () => ({}),
    clearRect: () => undefined,
    setLineDash: () => undefined,
    beginPath: () => undefined,
    moveTo: (x: number, y: number) => ops.push({ op: 'moveTo', x, y }),
    lineTo: (x: number, y: number) => ops.push({ op: 'lineTo', x, y }),
    rect: (x: number, y: number, w: number, h: number) => ops.push({ op: 'rect', x, y, w, h }),
    roundRect: (x: number, y: number, w: number, h: number, r: number) => ops.push({ op: 'roundRect', x, y, w, h, r }),
    ellipse: (x: number, y: number, rx: number, ry: number) => ops.push({ op: 'ellipse', x, y, rx, ry }),
    fill: () => ops.push({ op: 'fill', style: ctx.fillStyle, alpha: ctx.globalAlpha }),
    stroke: () => ops.push({ op: 'stroke', style: ctx.strokeStyle, width: ctx.lineWidth, alpha: ctx.globalAlpha, cap: ctx.lineCap }),
    measureText: (text: string) => ({ width: text.length * 5 }),
    fillText: (text: string, x: number, y: number) =>
      ops.push({ op: 'text', text, x, y, font: ctx.font, style: ctx.fillStyle, alpha: ctx.globalAlpha }),
    drawImage: () => ops.push({ op: 'image', alpha: ctx.globalAlpha }),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

describe('canDraw', () => {
  it('takes groups, shapes and text, styled by attributes', () => {
    expect(
      canDraw(svgOf('<defs><filter id="f"/></defs><g opacity="0.5"><circle r="4" fill="red"/><path d="M0 0L1 1"/></g><text>a<tspan>b</tspan></text>')),
    ).toBe(true);
  });

  it('leaves filters, gradients and other elements to the browser', () => {
    expect(canDraw(svgOf('<rect width="1" height="1" filter="url(#f)"/>'))).toBe(false);
    expect(canDraw(svgOf('<circle r="1" fill="url(#g)"/>'))).toBe(false);
    expect(canDraw(svgOf('<image href="a.png"/>'))).toBe(false);
  });
});

describe('drawSvg', () => {
  const ops: Op[] = [];
  beforeEach(() => {
    ops.length = 0;
    vi.stubGlobal(
      'Path2D',
      class {
        constructor(public d: string) {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).getContext;
  });

  it('draws shapes with the paint they set or inherit, faded by their opacity', () => {
    drawSvg(
      recordingContext(ops),
      svgOf('<g fill="#00f" stroke="#fff" stroke-width="1.2"><circle cx="5" cy="6" r="4" opacity="0.5"/></g>'),
    );
    expect(ops).toEqual([
      { op: 'ellipse', x: 5, y: 6, rx: 4, ry: 4 },
      { op: 'fill', style: '#00f', alpha: 0.5 },
      { op: 'stroke', style: '#fff', width: 1.2, alpha: 0.5, cap: 'butt' },
    ]);
  });

  it('strokes paths with their caps, and leaves out what is not filled or stroked', () => {
    drawSvg(recordingContext(ops), svgOf('<path d="M0 0L9 0" fill="none" stroke="#f00" stroke-width="3" stroke-linecap="round" opacity="0.4"/>'));
    expect(ops).toEqual([{ op: 'stroke', style: '#f00', width: 3, alpha: 0.4, cap: 'round' }]);
  });

  it('writes a text run by run: tspans with their colour, offset and opacity, in the root font', () => {
    drawSvg(
      recordingContext(ops),
      svgOf(
        '<text x="10" y="20" font-size="9.5" fill="#64748b">1,234' +
          '<tspan fill="#f00" dx="8">↻ <tspan opacity="0.45">3</tspan></tspan></text>',
      ),
    );
    // "1,234" is 25 wide (5 per character), then 8 apart "↻ " (10 wide), then "3".
    expect(ops).toEqual([
      { op: 'text', text: '1,234', x: 10, y: 20, font: 'normal normal 9.5px Inter', style: '#64748b', alpha: 1 },
      { op: 'text', text: '↻ ', x: 43, y: 20, font: 'normal normal 9.5px Inter', style: '#f00', alpha: 1 },
      { op: 'text', text: '3', x: 53, y: 20, font: 'normal normal 9.5px Inter', style: '#f00', alpha: 0.45 },
    ]);
  });

  it('centres a text on its anchor', () => {
    drawSvg(recordingContext(ops), svgOf('<text x="50" y="5" text-anchor="middle">abcd</text>'));
    expect(ops[0]).toMatchObject({ text: 'abcd', x: 40 });
  });

  it('fades a group of several shapes as one', () => {
    const inner: Op[] = [];
    Object.assign(HTMLCanvasElement.prototype, { getContext: () => recordingContext(inner) });
    drawSvg(recordingContext(ops), svgOf('<g opacity="0.3"><circle r="2" fill="#0f0"/><circle r="1" fill="#f00"/></g>'));
    // The shapes at full strength on their own canvas, laid on at the group's opacity.
    expect(inner.filter((o) => o.op === 'fill').map((o) => o.alpha)).toEqual([1, 1]);
    expect(ops).toEqual([{ op: 'image', alpha: 0.3 }]);
  });
});
