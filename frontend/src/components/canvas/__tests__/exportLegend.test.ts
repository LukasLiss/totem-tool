// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { composeExport, composeWithStrip, drawStamp, legendSvg, stampPlace, stampReserve, stampSvg, type LegendSpec } from '../exportLegend';
import type { SvgSnapshot } from '../exportImage';

const graph: SvgSnapshot = { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"></svg>', width: 800, height: 500, background: '#ffffff' };
const FONT = 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji"';

const types = (n: number): LegendSpec => ({
  sections: [
    { title: 'Object types', items: Array.from({ length: n }, (_, i) => ({ label: `type ${i}`, swatch: { kind: 'line' as const, color: '#f00' } })) },
  ],
});

describe('legendSvg', () => {
  it('draws nothing without items', () => {
    expect(legendSvg({ sections: [{ title: 'Object types', items: [] }] }, 800, FONT)).toEqual({ markup: '', height: 0 });
  });

  it('wraps items into more rows when the strip is narrower', () => {
    const wide = legendSvg(types(12), 1200, FONT);
    const narrow = legendSvg(types(12), 300, FONT);
    expect(narrow.height).toBeGreaterThan(wide.height);
  });

  it('escapes labels', () => {
    const { markup } = legendSvg({ sections: [{ title: 'T', items: [{ label: 'a<b & "c"' }] }] }, 800, FONT);
    expect(markup).toContain('a&lt;b &amp; &quot;c&quot;');
  });
});

describe('composeExport', () => {
  it('returns the graph as it is without a legend to show', () => {
    expect(composeExport(graph, null, FONT)).toBe(graph);
    expect(composeExport(graph, { sections: [] }, FONT)).toBe(graph);
  });

  it('puts the strip below the graph, as wide as it, in the page font', () => {
    const out = composeExport(graph, types(3), FONT);
    const strip = legendSvg(types(3), 800, FONT);
    expect(out.width).toBe(800);
    expect(out.height).toBe(500 + strip.height);
    expect(out.svg).toContain('translate(0 500)');
    expect(out.svg).toContain(graph.svg);
    expect(out.svg).toContain('&quot;Apple Color Emoji&quot;');
    // A well-formed document.
    const doc = new DOMParser().parseFromString(out.svg, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
  });
});

describe('the timestamp', () => {
  it('goes in the strip, level with its last row, when there is a legend; else in the map corner', () => {
    const inStrip = stampPlace(800, 500, 120);
    expect(inStrip.at).toBe('strip');
    if (inStrip.at === 'strip') {
      expect(inStrip.valueY).toBeGreaterThan(500);
      expect(inStrip.valueY).toBeLessThan(620);
      expect(inStrip.titleY).toBeLessThan(inStrip.valueY);
    }
    const onMap = stampPlace(800, 500, 0);
    expect(onMap).toEqual({ at: 'map', right: 788, bottom: 488 });
  });

  it('the legend keeps room for it at the right', () => {
    const reserve = stampReserve(['4 Mar 2024, 14:30'], FONT);
    expect(reserve).toBeGreaterThan(0);
    const free = legendSvg(types(12), 600, FONT);
    const kept = legendSvg(types(12), 600, FONT, { reserveRight: reserve });
    expect(kept.height).toBeGreaterThanOrEqual(free.height);
  });

  it('is drawn as right-aligned, escaped SVG text over the image', () => {
    const markup = stampSvg('a<b', stampPlace(800, 500, 0), FONT);
    expect(markup).toContain('text-anchor="end"');
    expect(markup).toContain('a&lt;b');
    expect(markup).toContain('<rect');
    expect(markup).not.toContain('stroke');
    const out = composeWithStrip(graph, null, FONT, markup);
    expect(out.height).toBe(500);
    expect(new DOMParser().parseFromString(out.svg, 'image/svg+xml').querySelector('parsererror')).toBeNull();
  });

  it('is drawn on a canvas each frame', () => {
    const texts: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k) => (k === 'fillText' ? (s: string) => texts.push(s) : k === 'measureText' ? () => ({ width: 50 }) : k in t ? t[k as string] : () => {}),
      set: (t, k, v) => ((t[k as string] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    drawStamp(ctx, '4 Mar 2024, 14:30', stampPlace(800, 500, 120), FONT);
    expect(texts).toEqual(['TIME', '4 Mar 2024, 14:30']);
    texts.length = 0;
    drawStamp(ctx, '4 Mar 2024, 14:30', stampPlace(800, 500, 0), FONT);
    expect(texts).toEqual(['4 Mar 2024, 14:30']);
  });
});
