import { useEffect, useLayoutEffect, useRef } from "react";
import { CanvasDots } from "@/components/BrandedPage";

/**
 * TOTeM launch splash animation.
 *
 * Plays the "Temporal Object Type Model / Tool" → TOTeM wordmark → interleaved
 * two-T logo sequence (~5.5s at speed=1), then calls `onComplete`. Where the
 * sentence doesn't fit (narrow screens, phones), it starts at "TOTeM / Tool",
 * the wordmark the sentence morphs into, and goes on from there. Esc or any
 * click skips. Respects `prefers-reduced-motion`. Theme follows the existing
 * `--background` / `--foreground` tokens — no hard-coded colors.
 *
 * The animation matches the design handoff in
 * `design_handoff_splash_animation/README.md`. Per-letter positions are
 * measured at runtime; do not hard-code letter offsets.
 *
 * It plays on the same canvas as the login and project pages: light grey,
 * with their faint dot grid fading in only while the logo flies into place. The final logo is the real logo drawing (TotemLogo /
 * favicon.svg), not two font T's, so its two T's keep their gap at any size;
 * the T's of the text fade into it during the lock-up. Then the logo flies to
 * where the page shows it (an element marked `data-splash-target`: the
 * logo top left on the login / project pages, the sidebar's inside the tool)
 * and the splash fades out over it.
 */

interface SplashAnimationProps {
  onComplete: () => void;
}

const LINE1_TEXT = "Temporal Object Type Model";
const LINE2_TEXT = "Tool";
/** Indices of T, O, T, e, M inside "Temporal Object Type Model". */
const KEEP_IDX = [0, 9, 16, 19, 21] as const;

/** ms timings before any speed multiplier. Mirrors the README table. */
const STAGGER_PER_CHAR = 28;
const FADE_IN_DUR = 600;
const HOLD_FULL = 480;
const MORPH_DUR = 1100;
const HOLD_TOTEM = 600;
const FADE_OTHER_DUR = 450;
const LOGO_DUR = 1300;
// Shorter than the handoff's 1400 ms: the flight to the page's logo follows.
const HOLD_LOGO = 600;
const FLIGHT_DUR = 750;

const BASE_FONT_SIZE = 56;
const BASE_LETTER_SPACING = "-0.015em";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const id = window.setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(id);
        reject(new DOMException("aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** One T of the logo, in its own 800 × 1000 box (TotemLogo / favicon.svg). */
const LOGO_T_PATH = "M 0 0 H 800 V 160 H 500 V 1000 H 300 V 160 H 0 Z";
/** Where the two T's sit in the logo's 1024 × 1024 box, as shares of its size. */
const LOGO_T_W = (800 * 0.5557) / 1024;
const LOGO_T_H = (1000 * 0.5557) / 1024;
const LOGO_T1 = { x: 123 / 1024, y: 123 / 1024 };
const LOGO_T2 = { x: 456 / 1024, y: 345 / 1024 };

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A T of the logo drawing, absolutely placed in `stage`, invisible at first. */
function makeLogoT(stage: HTMLElement): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 800 1000");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.style.cssText = "position: absolute; overflow: visible; fill: currentColor; opacity: 0;";
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", LOGO_T_PATH);
  svg.appendChild(path);
  stage.appendChild(svg);
  return svg;
}

function setBox(el: SVGSVGElement, box: Box) {
  el.style.left = box.left + "px";
  el.style.top = box.top + "px";
  el.style.width = box.width + "px";
  el.style.height = box.height + "px";
}

/** Both T's at the logo's geometry, for a logo box of `size` px at (left, top). */
function placeLogo(t1: SVGSVGElement, t2: SVGSVGElement, left: number, top: number, size: number) {
  const w = LOGO_T_W * size;
  const h = LOGO_T_H * size;
  setBox(t1, { left: left + LOGO_T1.x * size, top: top + LOGO_T1.y * size, width: w, height: h });
  setBox(t2, { left: left + LOGO_T2.x * size, top: top + LOGO_T2.y * size, width: w, height: h });
}

/**
 * The ink box of a text T (one of the splash's letters), in stage px: where a
 * logo T starts, so the letter fades into it in place. From the canvas'
 * glyph metrics; the letters have line-height 1.
 */
function glyphInkBox(el: HTMLElement): Box {
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize);
  const left = parseFloat(el.style.left) || 0;
  const top = parseFloat(el.style.top) || 0;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return { left, top, width: fontSize * 0.6, height: fontSize * 0.73 };
  ctx.font = `${style.fontWeight} ${fontSize}px Inter, system-ui, sans-serif`;
  const m = ctx.measureText("T");
  const contentH = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
  const baseline = top + (fontSize - contentH) / 2 + m.fontBoundingBoxAscent;
  return {
    left: left - m.actualBoundingBoxLeft,
    top: baseline - m.actualBoundingBoxAscent,
    width: m.actualBoundingBoxLeft + m.actualBoundingBoxRight,
    height: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent,
  };
}

/** Where the page shows the logo (`data-splash-target`, the first one visible), or null. */
function findLandingTarget(): DOMRect | null {
  for (const el of document.querySelectorAll("[data-splash-target]")) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0) return rect;
  }
  return null;
}

interface MeasuredChar {
  x: number;
  w: number;
  text: string;
}

interface LineMeasurement {
  totalW: number;
  positions: MeasuredChar[];
}

function measureLine(
  text: string,
  fontSize: number,
  fontWeight: number,
  letterSpacing: string,
): LineMeasurement {
  const wrap = document.createElement("div");
  wrap.style.cssText = `
    position: absolute; left: -9999px; top: 0; visibility: hidden;
    white-space: nowrap; font-family: Inter, system-ui, sans-serif;
    font-size: ${fontSize}px; font-weight: ${fontWeight};
    letter-spacing: ${letterSpacing};
    font-feature-settings: "ss01", "cv11";
  `;
  document.body.appendChild(wrap);
  const chars: HTMLSpanElement[] = [];
  for (const ch of text) {
    const s = document.createElement("span");
    s.style.display = "inline-block";
    s.textContent = ch === " " ? " " : ch;
    wrap.appendChild(s);
    chars.push(s);
  }
  // Force layout.
  wrap.getBoundingClientRect();
  const totalW = wrap.offsetWidth;
  const positions: MeasuredChar[] = chars.map((c) => ({
    x: c.offsetLeft,
    w: c.offsetWidth,
    text: c.textContent === " " ? " " : (c.textContent ?? ""),
  }));
  document.body.removeChild(wrap);
  return { totalW, positions };
}

export function SplashAnimation({ onComplete }: SplashAnimationProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const hintRef = useRef<HTMLDivElement | null>(null);
  // The canvas' dot grid: hidden while the text plays, faded in during the flight.
  const dotsRef = useRef<HTMLDivElement | null>(null);
  const completeRef = useRef(onComplete);
  completeRef.current = onComplete;

  useLayoutEffect(() => {
    const ctrl = new AbortController();
    const signal = ctrl.signal;
    let completed = false;
    const done = () => {
      if (completed) return;
      completed = true;
      try {
        completeRef.current();
      } catch {
        /* swallow — splash must always tear down */
      }
    };

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Hard safety: even if something in the timeline silently fails, ensure
    // the splash always tears down within a bounded time.
    const safety = window.setTimeout(done, reducedMotion ? 1500 : 8000);

    const cleanup = () => {
      ctrl.abort();
      window.clearTimeout(safety);
    };

    const handleSkip = () => {
      cleanup();
      done();
    };

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleSkip();
    };
    window.addEventListener("keydown", handleKey);
    const overlay = overlayRef.current;
    overlay?.addEventListener("pointerdown", handleSkip);

    const run = async () => {
      try {
        // Wait for Inter to actually load — measuring before that yields wrong widths.
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }
        if (signal.aborted) return;

        const stage = stageRef.current;
        if (!stage) return;
        stage.innerHTML = "";

        const stageW = stage.offsetWidth;
        const stageH = stage.offsetHeight;
        const centerX = stageW / 2;
        const centerY = stageH / 2;

        const m1 = measureLine(
          LINE1_TEXT,
          BASE_FONT_SIZE,
          500,
          BASE_LETTER_SPACING,
        );
        const m2 = measureLine(
          LINE2_TEXT,
          BASE_FONT_SIZE,
          500,
          BASE_LETTER_SPACING,
        );

        const line1Y = centerY - 50;
        const line2Y = centerY + 22;
        const line1X = centerX - m1.totalW / 2;
        const line2X = centerX - m2.totalW / 2;

        // Where TOTeM's letters end up: kept letters side by side, centred.
        const isKept = (i: number) => KEEP_IDX.includes(i as (typeof KEEP_IDX)[number]);
        const keptWidths = KEEP_IDX.map((i) => m1.positions[i].w);
        const totemWidth = keptWidths.reduce((a, b) => a + b, 0);
        const totemStart = centerX - totemWidth / 2;
        const compactX: Record<number, number> = {};
        {
          let cur = totemStart;
          KEEP_IDX.forEach((idx, k) => {
            compactX[idx] = cur;
            cur += keptWidths[k];
          });
        }
        // The sentence doesn't fit (narrow screens): start at the wordmark,
        // "TOTeM" over "Tool", and skip the morph.
        const startAtWordmark = m1.totalW > stageW - 16;

        const makeChar = (text: string, x: number, y: number) => {
          const el = document.createElement("span");
          el.className = "totem-splash-char";
          el.textContent = text === " " ? " " : text;
          el.style.left = x + "px";
          el.style.top = y + "px";
          stage.appendChild(el);
          return el;
        };

        const line1Chars = m1.positions.map((p, i) =>
          makeChar(p.text, startAtWordmark && isKept(i) ? compactX[i] : line1X + p.x, line1Y),
        );
        if (startAtWordmark) {
          line1Chars.forEach((c, i) => {
            if (!isKept(i)) c.style.display = "none";
          });
        }
        const line2Chars = m2.positions.map((p) =>
          makeChar(p.text, line2X + p.x, line2Y),
        );
        const allChars = [...line1Chars, ...line2Chars];

        const setTransitionVars = (
          ch: HTMLSpanElement,
          posMs: number,
          fadeMs: number,
        ) => {
          ch.style.setProperty("--t-pos", posMs + "ms");
          ch.style.setProperty("--t-fade", fadeMs + "ms");
        };
        allChars.forEach((c) => setTransitionVars(c, MORPH_DUR, FADE_IN_DUR));

        // Reduced motion: skip the per-letter choreography, just fade the
        // final TOTeM mark in and dismiss.
        if (reducedMotion) {
          // Drop all sentence chars; keep the kept indices + Tool's first T,
          // jump them straight to the final logo position.
          line1Chars.forEach((c, i) => {
            if (!KEEP_IDX.includes(i as (typeof KEEP_IDX)[number])) {
              c.style.display = "none";
            }
          });
          line2Chars.forEach((c, i) => {
            if (i !== 0) c.style.display = "none";
          });

          const LOGO_SIZE = Math.min(stageW * 0.28, stageH * 0.55, 280);

          // The letters stay hidden; the logo drawing fades in where the
          // lock-up would be.
          line1Chars[0].style.display = "none";
          line2Chars[0].style.display = "none";
          KEEP_IDX.slice(1).forEach(
            (i) => (line1Chars[i].style.display = "none"),
          );
          const size = Math.round(LOGO_SIZE * 1.3);
          const logoT1 = makeLogoT(stage);
          const logoT2 = makeLogoT(stage);
          placeLogo(logoT1, logoT2, centerX - size / 2, centerY - size / 2, size);
          [logoT1, logoT2].forEach((t) => (t.style.transition = "opacity 300ms ease"));

          // Trigger fade-in.
          requestAnimationFrame(() => {
            logoT1.style.opacity = "1";
            logoT2.style.opacity = "1";
          });

          await sleep(300 + 800, signal);
          cleanup();
          done();
          return;
        }

        // ---- PHASE 1 — stagger reveal ---------------------------------
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
        // From the wordmark: its five letters, a little slower each.
        const line1Reveal = startAtWordmark
          ? KEEP_IDX.map((i, k) => ({ c: line1Chars[i], t: k * STAGGER_PER_CHAR * 2 }))
          : line1Chars.map((c, i) => ({ c, t: i * STAGGER_PER_CHAR }));
        const line1Steps = startAtWordmark ? KEEP_IDX.length * 2 : line1Chars.length;
        const revealList = [
          ...line1Reveal,
          ...line2Chars.map((c, i) => ({
            c,
            t:
              line1Steps * STAGGER_PER_CHAR +
              100 +
              i * STAGGER_PER_CHAR * 1.4,
          })),
        ];
        const revealTimeouts: number[] = [];
        revealList.forEach(({ c, t }) => {
          const id = window.setTimeout(() => {
            if (signal.aborted) return;
            c.style.opacity = "1";
            c.style.transform = "translateY(0)";
          }, t);
          revealTimeouts.push(id);
        });
        signal.addEventListener(
          "abort",
          () => revealTimeouts.forEach((id) => window.clearTimeout(id)),
          { once: true },
        );

        const lastReveal = revealList[revealList.length - 1].t;
        const fadeInEnd = lastReveal + FADE_IN_DUR;

        if (startAtWordmark) {
          // Already the wordmark: held as long as the sentence and the wordmark would be.
          await sleep(fadeInEnd + HOLD_FULL + HOLD_TOTEM, signal);
          allChars.forEach((c) => setTransitionVars(c, MORPH_DUR, FADE_OTHER_DUR));
        } else {
          await sleep(fadeInEnd + HOLD_FULL, signal);

          // ---- PHASE 2 — morph to TOTeM -------------------------------
          allChars.forEach((c) =>
            setTransitionVars(c, MORPH_DUR, FADE_OTHER_DUR),
          );

          line1Chars.forEach((c, i) => {
            if (isKept(i)) {
              c.style.left = compactX[i] + "px";
            } else {
              const curX = parseFloat(c.style.left);
              const distFactor = i / line1Chars.length;
              const delay = distFactor * 120;
              c.style.transitionDelay =
                `${delay}ms, ${delay}ms, ${delay}ms, ${delay}ms`;
              c.style.left = curX - 180 + "px";
              c.style.opacity = "0";
            }
          });

          await sleep(MORPH_DUR + HOLD_TOTEM, signal);
          allChars.forEach((c) => {
            c.style.transitionDelay = "";
          });
        }

        // ---- PHASE 3 — fade siblings ----------------------------------
        const T1 = line1Chars[0];
        const T2 = line2Chars[0];
        KEEP_IDX.slice(1).forEach((i) => {
          line1Chars[i].style.opacity = "0";
        });
        for (let i = 1; i < line2Chars.length; i++) {
          line2Chars[i].style.opacity = "0";
        }
        await sleep(FADE_OTHER_DUR + 80, signal);

        // ---- PHASE 4 — logo lock-up -----------------------------------
        // The text's two T's fade into the logo drawing (exact geometry, so
        // the T's keep their gap at this size), which moves into place.
        const LOGO_SIZE = Math.min(stageW * 0.28, stageH * 0.55, 280);
        // The logo's box: its T's about as tall as the former lock-up's letters.
        const logoSize = Math.round(LOGO_SIZE * 1.3);
        const logoT1 = makeLogoT(stage);
        const logoT2 = makeLogoT(stage);
        setBox(logoT1, glyphInkBox(T1));
        setBox(logoT2, glyphInkBox(T2));
        logoT1.getBoundingClientRect(); // start from the letters' places

        const settle = "cubic-bezier(0.5, 0, 0.15, 1)";
        [logoT1, logoT2].forEach((t) => {
          t.style.transition =
            `left ${LOGO_DUR}ms ${settle}, top ${LOGO_DUR}ms ${settle}, ` +
            `width ${LOGO_DUR}ms ${settle}, height ${LOGO_DUR}ms ${settle}, opacity 260ms ease`;
          t.style.opacity = "1";
        });
        [T1, T2].forEach((c) => {
          c.style.transition = "opacity 260ms ease";
          c.style.opacity = "0";
        });
        placeLogo(logoT1, logoT2, centerX - logoSize / 2, centerY - logoSize / 2, logoSize);

        await sleep(LOGO_DUR + HOLD_LOGO, signal);

        // ---- PHASE 5 — fly to the page's logo, fade out ----------------
        const target = findLandingTarget();
        if (target) {
          const stageRect = stage.getBoundingClientRect();
          const fly = "cubic-bezier(0.65, 0, 0.35, 1)";
          [logoT1, logoT2].forEach((t) => {
            t.style.transition =
              `left ${FLIGHT_DUR}ms ${fly}, top ${FLIGHT_DUR}ms ${fly}, ` +
              `width ${FLIGHT_DUR}ms ${fly}, height ${FLIGHT_DUR}ms ${fly}`;
          });
          const hint = hintRef.current;
          if (hint) hint.style.opacity = "0";
          // The dots come in as the logo lands: the splash turns into the page.
          const dots = dotsRef.current;
          if (dots) {
            dots.style.transition = `opacity ${FLIGHT_DUR}ms ease`;
            dots.style.opacity = "1";
          }
          placeLogo(
            logoT1,
            logoT2,
            target.left - stageRect.left,
            target.top - stageRect.top,
            target.width,
          );
          await sleep(FLIGHT_DUR + 40, signal);
        }

        // The splash fades out; the page's own logo is right where it landed.
        const overlayEl = overlayRef.current;
        if (overlayEl) {
          overlayEl.style.transition = "opacity 320ms ease";
          overlayEl.style.opacity = "0";
        }
        await sleep(340, signal);

        cleanup();
        done();
      } catch (err) {
        if (
          err instanceof DOMException &&
          (err.name === "AbortError" || err.message === "aborted")
        ) {
          return;
        }
        // Don't strand the user on the splash if something unexpected blew up.
        cleanup();
        done();
      }
    };

    run();

    return () => {
      window.removeEventListener("keydown", handleKey);
      overlay?.removeEventListener("pointerdown", handleSkip);
      cleanup();
    };
  }, []);

  // Fade the skip hint in after the reveal settles — early enough to be read
  // before the wait starts to feel long, late enough not to compete with the
  // letters appearing.
  useEffect(() => {
    const id = window.setTimeout(() => {
      const el = hintRef.current;
      if (el) el.style.opacity = "0.7";
    }, 1800);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <div
      ref={overlayRef}
      aria-hidden="true"
      className="totem-splash-root"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        // The login / project pages' canvas: light grey with the dot grid.
        background: "var(--muted)",
        color: "var(--foreground)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        userSelect: "none",
        cursor: "pointer",
        WebkitFontSmoothing: "antialiased",
        fontFeatureSettings: '"ss01", "cv11"',
        transition: "background 400ms ease, color 400ms ease",
      }}
    >
      <style>{`
        .totem-splash-root .totem-splash-char {
          position: absolute;
          display: inline-block;
          font-family: Inter, system-ui, -apple-system, sans-serif;
          font-size: ${BASE_FONT_SIZE}px;
          font-weight: 500;
          letter-spacing: ${BASE_LETTER_SPACING};
          line-height: 1;
          color: var(--foreground);
          opacity: 0;
          transform: translateY(14px);
          white-space: pre;
          will-change: left, top, opacity, transform, font-size, font-weight;
          transition:
            left   var(--t-pos, ${MORPH_DUR}ms) cubic-bezier(0.7, 0, 0.18, 1)   var(--d, 0ms),
            top    var(--t-pos, ${MORPH_DUR}ms) cubic-bezier(0.7, 0, 0.18, 1)   var(--d, 0ms),
            opacity var(--t-fade, ${FADE_IN_DUR}ms) cubic-bezier(0.4, 0, 0.2, 1) var(--d, 0ms),
            transform var(--t-pos, ${MORPH_DUR}ms) cubic-bezier(0.7, 0, 0.18, 1) var(--d, 0ms),
            font-size var(--t-pos, ${MORPH_DUR}ms) cubic-bezier(0.55, 0, 0.15, 1) var(--d, 0ms),
            font-weight 700ms ease var(--d, 0ms),
            letter-spacing var(--t-pos, ${MORPH_DUR}ms) ease var(--d, 0ms),
            color 400ms ease;
        }
      `}</style>
      {/* Hidden at first: the text plays on the plain grey; the dots fade in during the flight. */}
      <div ref={dotsRef} style={{ position: "absolute", inset: 0, opacity: 0 }}>
        <CanvasDots />
      </div>
      <div
        ref={stageRef}
        style={{
          position: "relative",
          width: "min(1100px, 96vw)",
          height: "min(560px, 80vh)",
        }}
      />
      <div
        ref={hintRef}
        style={{
          position: "absolute",
          // Like the pages' footer link: small, muted, the app's font, 32 px from the bottom.
          bottom: 32,
          left: "50%",
          transform: "translateX(-50%)",
          fontFamily: "Inter, system-ui, sans-serif",
          fontSize: 12,
          color: "var(--muted-foreground)",
          whiteSpace: "nowrap",
          opacity: 0,
          transition: "opacity 600ms ease",
          pointerEvents: "none",
        }}
      >
        Click anywhere or press Esc to skip
      </div>
    </div>
  );
}

export default SplashAnimation;
