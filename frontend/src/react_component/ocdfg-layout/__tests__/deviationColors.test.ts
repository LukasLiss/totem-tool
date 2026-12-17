import { describe, expect, it } from 'vitest';

import {
  contrastOnWhite,
  DEVIATION_MIN_CONTRAST,
  LABEL_MIN_CONTRAST,
  readableOnWhite,
  toGrey,
  vivid,
} from '../deviationColors';

/** The object-type palette (utils/objectColors). */
const PALETTE = ['#2563EB', '#10B981', '#F59E0B', '#8B5CF6', '#F43F5E', '#06B6D4', '#84CC16', '#F97316', '#EC4899', '#6366F1'];

function hsl(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

describe('contrastOnWhite', () => {
  it('matches the WCAG ratios at the ends', () => {
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1, 5);
    expect(contrastOnWhite('#000000')).toBeCloseTo(21, 5);
  });
});

describe('toGrey', () => {
  it('turns every colour into a light grey', () => {
    for (const c of PALETTE) {
      const g = toGrey(c);
      expect(g).toMatch(/^#([0-9a-f]{2})\1\1$/);
      // Pushed back: lighter than any deviation may be.
      expect(contrastOnWhite(g)).toBeLessThan(DEVIATION_MIN_CONTRAST);
    }
  });

  it('falls back to slate for an unparseable colour', () => {
    expect(toGrey('not a colour')).toBe(toGrey('#64748b'));
  });
});

describe('vivid', () => {
  it.each(PALETTE)('gives %s at least 3:1 against white', (c) => {
    expect(contrastOnWhite(vivid(c))).toBeGreaterThanOrEqual(DEVIATION_MIN_CONTRAST);
  });

  it('darkens the light types (lime, green, amber, cyan) only as far as needed', () => {
    for (const c of ['#84CC16', '#10B981', '#F59E0B', '#06B6D4']) {
      const v = vivid(c);
      expect(contrastOnWhite(v)).toBeGreaterThanOrEqual(DEVIATION_MIN_CONTRAST);
      expect(contrastOnWhite(v)).toBeLessThan(DEVIATION_MIN_CONTRAST + 0.3);
    }
  });

  it('is at least as saturated as the palette colour', () => {
    for (const c of PALETTE) expect(hsl(vivid(c)).s).toBeGreaterThanOrEqual(hsl(c).s - 0.02);
  });

  it('keeps a dark type dark rather than lifting it', () => {
    expect(hsl(vivid('#1e3a8a')).l).toBeLessThanOrEqual(hsl('#1e3a8a').l + 0.01);
  });

  it('stands clear of the grey model in contrast', () => {
    for (const c of PALETTE) expect(contrastOnWhite(vivid(c))).toBeGreaterThan(contrastOnWhite(toGrey(c)));
  });
});

describe('readableOnWhite', () => {
  it.each(PALETTE)('gives %s at least 4.5:1 for text', (c) => {
    expect(contrastOnWhite(readableOnWhite(c))).toBeGreaterThanOrEqual(LABEL_MIN_CONTRAST);
  });

  it('leaves a colour that already reads unchanged', () => {
    expect(readableOnWhite('#1e293b')).toBe('#1e293b');
  });
});
