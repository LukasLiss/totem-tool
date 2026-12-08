// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../exportImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../exportImage')>()),
  // No image decoding in the test DOM.
  snapshotImage: vi.fn(async () => ({}) as HTMLImageElement),
}));

import { prepareSvgCapture, styledCopy } from '../exportImage';
import { recordSvgAnimation, videoLayers, type VideoLayer } from '../exportVideo';

const NS = 'http://www.w3.org/2000/svg';
const FRAME = { viewBox: { x: 0, y: 0, w: 100, h: 50 }, width: 100, height: 50 };

function mapSvg() {
  const svg = document.createElementNS(NS, 'svg') as SVGSVGElement;
  svg.innerHTML =
    '<path d="M0 0L10 10" stroke="red"/>' +
    '<g data-export="live" id="tokens"></g>' +
    '<text>loops <tspan data-export="live" id="count">0</tspan></text>' +
    '<g data-export="skip"><g data-export="live" id="hidden"></g></g>';
  document.body.appendChild(svg);
  return svg;
}

describe('prepareSvgCapture', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('takes the live elements anew for every snapshot, the rest as prepared', () => {
    const svg = mapSvg();
    const capture = prepareSvgCapture(svg, { frame: FRAME, background: null });
    const tokens = svg.querySelector('#tokens')!;
    const count = svg.querySelector('#count')!;

    tokens.innerHTML = '<circle cx="1" cy="1" r="4"/>';
    count.textContent = '3';
    svg.querySelector('path')!.setAttribute('stroke', 'blue');
    const first = capture.snapshot().svg;
    expect(first).toContain('<circle cx="1" cy="1" r="4"');
    expect(first).toContain('>3</tspan>');
    // Not live: as when prepared.
    expect(first).toContain('stroke="red"');
    expect(first).not.toContain('data-export="skip"');

    tokens.innerHTML = '<circle cx="9" cy="9" r="4"/>';
    count.textContent = '5';
    const second = capture.snapshot().svg;
    expect(second).toContain('cx="9"');
    expect(second).not.toContain('cx="1"');
    expect(second).toContain('>5</tspan>');
  });
});

describe('videoLayers', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  /** Lines, tokens, a station with its card (a live count in its text), flashes: as the metro map. */
  function metroLike() {
    const svg = document.createElementNS(NS, 'svg') as SVGSVGElement;
    svg.innerHTML =
      '<defs><filter id="shadow"/></defs>' +
      '<g opacity="0.3"><path id="line" d="M0 0L10 0"/></g>' +
      '<g data-export="live" id="tokens"><circle r="4"/></g>' +
      '<g opacity="0.8" id="station"><rect id="card"/><text id="label">pick</text>' +
      '<text id="loops" font-size="9.5">↻ <tspan data-export="live" id="count">2</tspan></text></g>' +
      '<g data-export="live" id="flashes"></g>';
    document.body.appendChild(svg);
    return svg;
  }
  const kinds = (layers: VideoLayer[]) => layers.map((l) => l.kind);
  const ids = (layer: VideoLayer) =>
    layer.kind === 'static'
      ? [...layer.svg.matchAll(/id="([^"]+)"/g)].map((m) => m[1])
      : [...layer.root.querySelectorAll('[id]')].map((el) => el.id);

  it('splits the map around its live elements, in paint order', () => {
    const layers = videoLayers(styledCopy(metroLike(), { frame: FRAME, background: '#fff' }));
    // Lines | tokens | station and card | the card's count text and the flashes.
    expect(kinds(layers)).toEqual(['static', 'live', 'static', 'live']);
    expect(ids(layers[0])).toEqual(expect.arrayContaining(['shadow', 'line']));
    expect(ids(layers[0])).not.toContain('card');
    expect(ids(layers[2])).toEqual(expect.arrayContaining(['card', 'label']));
    expect(ids(layers[2])).not.toContain('line');
    expect(ids(layers[2])).not.toContain('loops');
    expect(ids(layers[1])).toContain('tokens');
    // The live count redraws its whole text, inside its station (its opacity) and with the defs.
    expect(ids(layers[3])).toEqual(expect.arrayContaining(['shadow', 'station', 'loops', 'count', 'flashes']));
    expect(ids(layers[3])).not.toContain('card');
  });

  it('keeps the background in the bottom layer only', () => {
    const layers = videoLayers(styledCopy(metroLike(), { frame: FRAME, background: '#fff' }));
    const withBackground = layers.map((l) => (l.kind === 'static' ? l.svg.includes('fill="#fff"') : false));
    expect(withBackground).toEqual([true, false, false, false]);
  });
});

describe('recordSvgAnimation', () => {
  const calls: string[] = [];

  /** A recorder that never finishes writing its file once stopped (Safari, slowly). */
  let stopHangs = false;
  class FakeRecorder {
    static isTypeSupported = (type: string) => type === 'video/webm';
    state: 'inactive' | 'recording' | 'paused' = 'inactive';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
      calls.push('start');
    }
    pause() {
      calls.push('pause');
    }
    resume() {
      calls.push('resume');
    }
    stop() {
      this.state = 'inactive';
      calls.push('stop');
      if (stopHangs) return;
      this.ondataavailable?.({ data: new Blob(['video']) });
      this.onstop?.();
    }
  }

  /** A clock that moves `step` ms each time it is read. */
  const clock = (step: number) => {
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += step));
  };

  beforeEach(() => {
    calls.length = 0;
    stopHangs = false;
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    const track = { stop: () => calls.push('track stop') };
    // The test DOM's canvas draws nothing and streams nothing.
    Object.assign(HTMLCanvasElement.prototype, {
      // Every drawing call does nothing; properties can be set.
      getContext: () =>
        new Proxy({ canvas: { width: 1, height: 1 } } as Record<string | symbol, unknown>, {
          get: (target, key) => (key in target ? target[key] : () => ({})),
        }),
      captureStream: () => ({ getTracks: () => [track] }),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    delete proto.getContext;
    delete proto.captureStream;
    delete (document as unknown as Record<string, unknown>).hidden;
    document.body.innerHTML = '';
  });

  const record = (frames: number, drawFrame: (i: number) => void, extra: { signal?: AbortSignal } = {}) =>
    recordSvgAnimation(mapSvg(), { frame: FRAME, frames, fps: 1000, drawFrame, ...extra });

  it('records continuously, from the first frame to the last, never pausing', async () => {
    clock(0.4); // 1000 fps: a frame per ms, the clock read every 0.4 ms
    const drawn: number[] = [];
    const { blob, ext } = await record(5, (i) => {
      drawn.push(i);
      calls.push(`draw ${i}`);
    });
    expect(drawn[0]).toBe(0);
    expect(drawn.at(-1)).toBe(4);
    expect(drawn).toEqual([...drawn].sort((a, b) => a - b));
    expect(new Set(drawn).size).toBe(drawn.length);
    // The first frame stands before the recording starts; nothing pauses it.
    expect(calls.slice(0, 2)).toEqual(['draw 0', 'start']);
    expect(calls).not.toContain('pause');
    expect(calls.slice(-2)).toEqual(['stop', 'track stop']);
    expect(ext).toBe('webm');
    expect(blob.size).toBeGreaterThan(0);
  });

  it('skips the frames that come late and still ends on the last', async () => {
    clock(2.5); // the clock jumps 2.5 frames between two looks
    const drawn: number[] = [];
    await record(10, (i) => drawn.push(i));
    expect(drawn[0]).toBe(0);
    expect(drawn.at(-1)).toBe(9);
    expect(drawn.length).toBeLessThan(10);
  });

  it('stops the recorder and rejects with an AbortError when cancelled', async () => {
    clock(0.4);
    const abort = new AbortController();
    const run = record(
      50,
      (i) => {
        if (i >= 2) abort.abort();
      },
      { signal: abort.signal },
    );
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.slice(-2)).toEqual(['stop', 'track stop']);
  });

  it('does not wait for the recorder to write the file when cancelled', async () => {
    clock(0.4);
    stopHangs = true;
    const abort = new AbortController();
    const run = record(50, (i) => (i >= 2 ? abort.abort() : undefined), { signal: abort.signal });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.slice(-2)).toEqual(['stop', 'track stop']);
  });

  it('stops when the tab is hidden, as its timers would come too late', async () => {
    clock(0.4);
    const run = record(50, (i) => {
      if (i < 2) return;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(run).rejects.toThrow(/keep the tab visible/);
    expect(calls.slice(-2)).toEqual(['stop', 'track stop']);
  });
});
