/**
 * Video export of an animated canvas: each frame is drawn into the canvas's
 * <svg> by the caller, captured as on screen (with the page's fonts, as
 * exportImage), with an optional legend strip below it (exportLegend), and
 * filmed by the browser's MediaRecorder, without an encoder dependency.
 *
 * Recorded in real time, as the handover's video: like a screen recording of
 * a canvas that is not on screen, every picture stamped with the real time it
 * was shown at, so the video lasts as long as the recording. The loop shows
 * at every moment the frame of the time passed since the start; a frame that
 * comes late is skipped. Never paused: how browsers time a paused recording
 * differs (Safari's MP4 came out far too long).
 *
 * To keep up, the map is copied once and split into layers around its live
 * elements (`data-export="live"`, the animation's layers). What is drawn
 * below, between and above them is rasterized once; per frame only the live
 * elements are copied, as small SVGs, and the frame is stacked from the layers.
 */
import { liveCopy, pageFontFamily, snapshotImage, styledCopy, type CaptureOptions, type StyledCopy } from './exportImage';
import { drawStamp, legendSvg, stampPlace, stampReserve, stripSnapshot, type LegendSpec } from './exportLegend';
import { canDraw, drawSvg } from './svgCanvas';

/**
 * The best container this browser will record, with its file extension.
 *
 * Safari records MP4/H.264 where Chrome and Firefox record WebM, so the
 * format is negotiated rather than fixed. That keeps the export free of any
 * encoder dependency and still hands every browser a file it can play.
 */
export function pickRecordingFormat(): { mimeType: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1', ext: 'mp4' },
    { mimeType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
  ];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c.mimeType)) ?? null;
}

// --- layers ----------------------------------------------------------------------

/** The elements that draw something; containers only group them. */
const DRAWN = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'image', 'use', 'foreignObject']);

export type VideoLayer =
  /** Drawn the same in every frame: the copy without the other layers' elements. */
  | { kind: 'static'; svg: string }
  /** Taken anew every frame: the live elements, each in (attribute-only copies of) its ancestors. */
  | { kind: 'live'; root: SVGSVGElement; slots: Array<{ orig: Element; slot: Element }> };

/** A live part of a text redraws its whole text: where it sits depends on the text before it. */
function unitOf(el: Element): Element {
  let unit = el;
  for (let p = el.parentElement; p; p = p.parentElement) if (p.localName === 'text') unit = p;
  return unit;
}

/** The copy split into layers in paint order: runs of unchanging elements and runs of live ones. */
export function videoLayers({ clone, live }: StyledCopy): VideoLayer[] {
  const all = [...clone.querySelectorAll('*')];
  // Copy unit → page unit.
  const units = new Map<Element, Element>();
  for (const { orig, copy } of live) {
    if (!clone.contains(copy)) continue; // inside a skipped element
    const unit = unitOf(copy);
    if (!units.has(unit)) units.set(unit, unitOf(orig));
  }
  const inDefs = (el: Element) => el.closest('defs') !== null;
  const inText = (el: Element) => el.parentElement?.closest('text') != null;
  const isDrawn = (el: Element) => DRAWN.has(el.localName) && !inDefs(el) && !inText(el);

  type Run = { kind: 'static'; drawn: Set<Element> } | { kind: 'live'; units: Element[] };
  const runs: Run[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const last = runs[runs.length - 1];
    if (units.has(el)) {
      if (last?.kind === 'live') last.units.push(el);
      else runs.push({ kind: 'live', units: [el] });
      i += el.querySelectorAll('*').length; // its content goes with it
    } else if (isDrawn(el)) {
      if (last?.kind === 'static') last.drawn.add(el);
      else runs.push({ kind: 'static', drawn: new Set([el]) });
    }
  }

  const serializer = new XMLSerializer();
  const defs = [...clone.querySelectorAll('defs')].filter((d) => !d.parentElement?.closest('defs'));
  return runs.map((run): VideoLayer => {
    if (run.kind === 'static') {
      const copy = clone.cloneNode(true) as SVGSVGElement;
      const copyAll = [...copy.querySelectorAll('*')];
      const drop = all.flatMap((el, i) => (units.has(el) || (isDrawn(el) && !run.drawn.has(el)) ? [copyAll[i]] : []));
      for (const el of drop) el.remove();
      return { kind: 'static', svg: serializer.serializeToString(copy) };
    }
    const root = clone.cloneNode(false) as SVGSVGElement;
    for (const d of defs) root.appendChild(d.cloneNode(true));
    const slots = run.units.map((unit) => {
      // Its ancestors carry what it inherits and how it is placed (opacity, transform, fill, font).
      const chain: Element[] = [];
      for (let p: Element | null = unit.parentElement; p && p !== clone; p = p.parentElement) chain.unshift(p);
      let holder: Element = root;
      for (const a of chain) holder = holder.appendChild(a.cloneNode(false) as Element);
      const slot = holder.appendChild(unit.cloneNode(true) as Element);
      return { orig: units.get(unit)!, slot };
    });
    return { kind: 'live', root, slots };
  });
}

/** The live layer at the moment now: its elements copied anew from the page. */
function refreshLive(layer: Extract<VideoLayer, { kind: 'live' }>) {
  for (const s of layer.slots) {
    const fresh = liveCopy(s.orig);
    s.slot.replaceWith(fresh);
    s.slot = fresh;
  }
}

// --- recording -------------------------------------------------------------------

export interface RecordOptions extends CaptureOptions {
  frames: number;
  fps: number;
  /** Draws frame `index` (0 … frames − 1) into the <svg>'s live elements (`data-export="live"`). */
  drawFrame: (index: number) => void;
  /** Drawn in a strip below every frame. */
  legend?: LegendSpec | null;
  /** The timestamp of frame `index` (e.g. the animation's moment): bottom right, in the legend strip if there is one. */
  timestamp?: ((index: number) => string) | null;
  onProgress?: (fraction: number) => void;
  /** Aborting stops the recording; the promise then rejects with an AbortError. */
  signal?: AbortSignal;
}

/** Longest side of the video in pixels: twice the screen size where that fits. */
const MAX_SIDE = 2560;
const BITS_PER_SECOND = 12_000_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The next screen refresh: when to look at the clock again. */
const nextTick = () =>
  new Promise<void>((resolve) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => resolve()) : setTimeout(resolve, 8)));

/** Even pixel size (H.264 needs it). */
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Record `frames` frames of the animated `svg`; the video file and its extension. */
export async function recordSvgAnimation(
  svg: SVGSVGElement,
  { frames, fps, drawFrame, legend, timestamp, onProgress, signal, ...capture }: RecordOptions,
): Promise<{ blob: Blob; ext: string }> {
  const format = pickRecordingFormat();
  if (!format) throw new Error('This browser cannot record video');
  const aborted = () => new DOMException('Recording cancelled', 'AbortError');
  const font = pageFontFamily(svg);
  const copy = styledCopy(svg, capture);
  const { width: W, height: H } = copy;
  const layers = videoLayers(copy);
  // The legend keeps room at its right for the timestamp, as wide as its widest label.
  const reserveRight = timestamp ? stampReserve([timestamp(0), timestamp(frames - 1)], font) : 0;
  const strip = legend ? legendSvg(legend, W, font, { reserveRight }) : null;
  const stripH = strip?.height ?? 0;
  const stamp = timestamp ? stampPlace(W, H, stripH) : null;

  const scale = Math.min(2, MAX_SIDE / Math.max(W, H + stripH));
  const canvas = document.createElement('canvas');
  canvas.width = even(W * scale);
  canvas.height = even((H + stripH) * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas');
  const sx = canvas.width / W;
  const sy = canvas.height / (H + stripH);
  ctx.setTransform(sx, 0, 0, sy, 0, 0);

  // What stays the same, rasterized once at the video's size.
  const raster = async (svgText: string, w: number, h: number) => {
    const img = await snapshotImage({ svg: svgText, width: w, height: h, background: null });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * sx));
    c.height = Math.max(1, Math.round(h * sy));
    c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
    return c;
  };
  const rasters = new Map<number, HTMLCanvasElement>();
  for (const [k, layer] of layers.entries()) {
    if (layer.kind === 'static') rasters.set(k, await raster(layer.svg, W, H));
  }
  const stripRaster = strip && stripH > 0 ? await raster(stripSnapshot(strip, W, font).svg, W, stripH) : null;
  if (signal?.aborted) throw aborted();

  // The map's coordinates on the video canvas: its viewBox fitted into the graph
  // area as SVG does (xMidYMid meet).
  const vb = copy.viewBox;
  const k = Math.min(W / vb.w, H / vb.h);
  const tx = (W - vb.w * k) / 2 - vb.x * k;
  const ty = (H - vb.h * k) / 2 - vb.y * k;
  const mapTransform = [sx * k, 0, 0, sy * k, sx * tx, sy * ty] as const;

  const serializer = new XMLSerializer();
  const stats = { painted: 0, slowest: 0, decoded: 0 };
  /** Draws frame `i` into the page's live elements and stacks it onto the recording canvas. */
  const paint = async (i: number) => {
    const began = performance.now();
    // Drawn and copied in one go, so nothing redraws the live elements in between.
    drawFrame(i);
    // Live layers are drawn straight onto the canvas; only one with something the
    // canvas drawer doesn't cover is decoded as an SVG image (slow).
    const direct = layers.map((layer) => {
      if (layer.kind !== 'live') return false;
      refreshLive(layer);
      return canDraw(layer.root);
    });
    const images = await Promise.all(
      layers.map((layer, n) =>
        layer.kind === 'live' && !direct[n]
          ? snapshotImage({ svg: serializer.serializeToString(layer.root), width: W, height: H, background: null })
          : null,
      ),
    );
    stats.decoded += images.filter(Boolean).length;
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = copy.background ?? '#ffffff';
    ctx.fillRect(0, 0, W, H + stripH);
    layers.forEach((layer, n) => {
      const source = rasters.get(n) ?? images[n];
      if (source) ctx.drawImage(source, 0, 0, W, H);
      else if (layer.kind === 'live' && direct[n]) {
        ctx.save();
        // Nothing of the map spills into the legend strip.
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.clip();
        ctx.setTransform(...mapTransform);
        drawSvg(ctx, layer.root);
        ctx.restore();
      }
    });
    if (stripRaster) ctx.drawImage(stripRaster, 0, H, W, stripH);
    if (stamp && timestamp) drawStamp(ctx, timestamp(i), stamp, font);
    stats.painted += 1;
    stats.slowest = Math.max(stats.slowest, performance.now() - began);
  };

  // The recorder films the canvas continuously, as a screen recording: every
  // picture is stamped with the real time it was shown at.
  const stream = canvas.captureStream(fps);
  const recorder = new MediaRecorder(stream, { mimeType: format.mimeType, videoBitsPerSecond: BITS_PER_SECOND });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  // Ends the recording early: cancelled, or the tab hidden (browsers slow a hidden
  // tab's timers and stop its screen refreshes, so the frames would come too late).
  let interrupt: (err: Error) => void = () => undefined;
  const interrupted = new Promise<never>((_, reject) => {
    interrupt = reject;
  });
  interrupted.catch(() => undefined);
  const onAbort = () => interrupt(aborted());
  const onHidden = () => {
    if (document.hidden) interrupt(new Error('Recording stopped: keep the tab visible while recording.'));
  };
  signal?.addEventListener('abort', onAbort);
  document.addEventListener('visibilitychange', onHidden);

  const frameMs = 1000 / fps;
  let finished = false;
  try {
    await paint(0);
    if (signal?.aborted) throw aborted();
    recorder.start();
    const t0 = performance.now();
    onProgress?.(1 / frames);
    // At every screen refresh: the frame of the time passed since the start. A
    // frame that comes late is skipped (the picture before it stays a moment
    // longer), so the video keeps the animation's length and pace.
    for (let last = 0; last < frames - 1; ) {
      await Promise.race([nextTick(), interrupted]);
      const i = Math.min(frames - 1, Math.floor((performance.now() - t0) / frameMs));
      if (i <= last) continue;
      await Promise.race([paint(i), interrupted]);
      last = i;
      onProgress?.((i + 1) / frames);
    }
    // The last frame stays for one frame's length.
    await Promise.race([sleep(frameMs), interrupted]);
    // How smooth it was: frames skipped mean drawing fell behind the clock.
    console.info(
      `[video export] ${stats.painted} of ${frames} frames drawn (${frames - stats.painted} skipped), ` +
        `slowest ${Math.round(stats.slowest)} ms (a frame lasts ${Math.round(frameMs)} ms), ` +
        `${stats.decoded} layer images decoded`,
    );
    finished = true;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    document.removeEventListener('visibilitychange', onHidden);
    if (recorder.state !== 'inactive') {
      recorder.stop();
      // Only a finished video waits for the recorder to write its file (Safari
      // takes a while for an MP4); a cancelled or interrupted one is dropped at once.
      if (finished) await stopped;
    }
    stream.getTracks().forEach((t) => t.stop());
  }

  return { blob: new Blob(chunks, { type: format.mimeType }), ext: format.ext };
}
