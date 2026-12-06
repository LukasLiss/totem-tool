// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { composeExport, legendSvg, type LegendSpec } from '../exportLegend';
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
