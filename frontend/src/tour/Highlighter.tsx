import React, { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import type { TourId } from "./tourIds";

export interface HighlighterProps {
  tourId: TourId | null;
  label: string;
  onNext: () => void;
  onPrev?: () => void;
  onSkip: () => void;
  currentIndex?: number;
  totalSteps?: number;
  isLastStep: boolean;
  showNav: boolean;
}

interface TargetRect {
  top: number;
  left: number;
  width: number;
  height: number;
  bottom: number;
  right: number;
}

function escapeSelectorAttr(val: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(val);
  }
  return val.replace(/["\\]/g, "\\$&");
}

function findTourElement(tourId: TourId | string | null): HTMLElement | null {
  if (!tourId || typeof document === "undefined") return null;
  const escaped = escapeSelectorAttr(tourId);
  // 1. Direct data-tour-id lookup
  let el = document.querySelector<HTMLElement>(`[data-tour-id="${escaped}"]`);
  if (el) return el;

  // 2. Alias: 'file-selector' -> top-left project switcher
  if (tourId === "file-selector" || tourId === "file_selector") {
    el = document.querySelector<HTMLElement>(`[data-tour-id="project-switcher"]`);
    if (el) return el;
    el = document.querySelector<HTMLElement>(`[data-tour-id="nav-project"]`);
    if (el) return el;
  }

  // 3. Alias: 'project-switcher' -> 'file-selector'
  if (tourId === "project-switcher" || tourId === "project_switcher") {
    el = document.querySelector<HTMLElement>(`[data-tour-id="file-selector"]`);
    if (el) return el;
  }

  // 4. Alias: 'upload-button' fallback -> project-switcher when not on /upload page
  if (tourId === "upload-button" || tourId === "upload_button") {
    el = document.querySelector<HTMLElement>(`[data-tour-id="project-switcher"]`);
    if (el) return el;
  }

  return null;
}

function getCalloutPosition(targetRect: TargetRect | null): React.CSSProperties {
  if (!targetRect || typeof window === "undefined") {
    return {
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
    };
  }

  const CARD_WIDTH = 360;
  const CARD_HEIGHT = 220;
  const OFFSET = 24;

  // 1. Sidebar / Left elements (e.g. project-switcher, nav items):
  // Position to the RIGHT of the element so the button and any menu opening below it are completely unobstructed
  if (targetRect.left < 340 && window.innerWidth - targetRect.right > CARD_WIDTH + OFFSET) {
    return {
      top: `${Math.max(OFFSET, Math.min(window.innerHeight - CARD_HEIGHT - OFFSET, targetRect.top))}px`,
      left: `${targetRect.right + OFFSET}px`,
    };
  }

  // 2. Right-side elements (e.g. chat toggle button):
  // Position to the LEFT of the element
  if (window.innerWidth - targetRect.right < 340 && targetRect.left > CARD_WIDTH + OFFSET) {
    return {
      top: `${Math.max(OFFSET, Math.min(window.innerHeight - CARD_HEIGHT - OFFSET, targetRect.top))}px`,
      left: `${targetRect.left - CARD_WIDTH - OFFSET}px`,
    };
  }

  // 3. If there is sufficient room to the right
  if (window.innerWidth - targetRect.right >= CARD_WIDTH + OFFSET) {
    return {
      top: `${Math.max(OFFSET, Math.min(window.innerHeight - CARD_HEIGHT - OFFSET, targetRect.top))}px`,
      left: `${targetRect.right + OFFSET}px`,
    };
  }

  // 4. If there is sufficient room above the element
  if (targetRect.top > CARD_HEIGHT + OFFSET) {
    return {
      top: `${targetRect.top - CARD_HEIGHT - OFFSET}px`,
      left: `${Math.max(OFFSET, Math.min(window.innerWidth - CARD_WIDTH - OFFSET, targetRect.left))}px`,
    };
  }

  // 5. Default fallback: position below with generous offset
  return {
    top: `${Math.min(window.innerHeight - CARD_HEIGHT - OFFSET, targetRect.bottom + OFFSET)}px`,
    left: `${Math.max(OFFSET, Math.min(window.innerWidth - CARD_WIDTH - OFFSET, targetRect.left))}px`,
  };
}

export function Highlighter({
  tourId,
  label,
  onNext,
  onPrev,
  onSkip,
  currentIndex = 0,
  totalSteps = 1,
  isLastStep,
  showNav,
}: HighlighterProps) {
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const hasScrolledRef = useRef(false);
  // The target may take a moment to render; only then call it missing.
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    setGraceOver(false);
    const timer = setTimeout(() => setGraceOver(true), 900);
    return () => clearTimeout(timer);
  }, [tourId, currentIndex]);

  // Reset scroll flag when step or tour target changes
  useEffect(() => {
    hasScrolledRef.current = false;
  }, [tourId, currentIndex]);

  // 1. Position tracking
  useEffect(() => {
    if (!showNav || !tourId) {
      setTargetRect(null);
      return;
    }

    const updatePosition = () => {
      const el = findTourElement(tourId);
      if (el) {
        const rect = el.getBoundingClientRect();
        setTargetRect({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          bottom: rect.bottom,
          right: rect.right,
        });

        // Scroll the target into view once when step starts, without looping on subsequent scroll events
        if (!hasScrolledRef.current) {
          hasScrolledRef.current = true;
          el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
        }
      } else {
        setTargetRect(null);
      }
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    // Poll for dynamic appearance (e.g. dropdown expanding, dialog popping up) for as
    // long as the step is shown: the user may open the dialog only later.
    const interval = setInterval(updatePosition, 150);

    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      clearInterval(interval);
    };
  }, [showNav, tourId]);

  // 2. Interactive Click Recording: Detect real user clicks on the target element
  useEffect(() => {
    if (!showNav || !tourId) return;

    const handlePointerDown = (e: MouseEvent | PointerEvent) => {
      const el = findTourElement(tourId);
      if (!el) return;

      // Check if user clicked the highlighted element or inside it
      if (el === e.target || el.contains(e.target as Node)) {
        // If the element is an input or textarea, let the user focus and type without advancing immediately!
        const isInput = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
        if (!isLastStep && !isInput) {
          setTimeout(() => {
            onNext();
          }, 600);
        }
      }
    };

    window.addEventListener("pointerdown", handlePointerDown, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, { capture: true });
    };
  }, [showNav, tourId, onNext, isLastStep]);

  if (!showNav || !tourId || typeof document === "undefined") return null;

  return createPortal(
    <div
      data-testid="tour-highlighter"
      className="fixed inset-0 z-[100] pointer-events-none transition-all duration-200"
    >
      {/* Target element spotlight frame - non-blocking glowing highlight ring */}
      {targetRect && (
        <div
          data-testid="tour-spotlight"
          className="absolute z-[100] rounded-md ring-4 ring-primary ring-offset-2 ring-offset-background shadow-[0_0_25px_rgba(59,130,246,0.5)] transition-all duration-300 animate-pulse pointer-events-none"
          style={{
            top: `${Math.max(0, targetRect.top - 4)}px`,
            left: `${Math.max(0, targetRect.left - 4)}px`,
            width: `${targetRect.width + 8}px`,
            height: `${targetRect.height + 8}px`,
          }}
        />
      )}

      {/* Tour Callout Card */}
      <div
        className="fixed z-[100] pointer-events-auto flex items-center justify-center p-2 transition-all duration-300"
        style={getCalloutPosition(targetRect)}
      >
        <div className="bg-popover text-popover-foreground p-4 rounded-lg shadow-2xl border max-w-sm w-88 bg-background/95 backdrop-blur-md">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5">
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-primary/20 text-primary text-xs font-bold">
                ★
              </span>
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Teach Mode Guide
              </span>
            </div>
            {totalSteps > 1 && (
              <span className="text-[11px] font-semibold bg-primary/10 text-primary px-2 py-0.5 rounded-full">
                Step {currentIndex + 1} of {totalSteps}
              </span>
            )}
          </div>
          <p className="text-sm font-medium mb-3 leading-relaxed">{label}</p>
          {!targetRect && graceOver ? (
            // E.g. "Next Step" was pressed instead of opening the dialog this step points into.
            <div
              data-testid="tour-target-missing"
              className="text-[11px] text-amber-700 dark:text-amber-400 font-medium flex items-center gap-1 mb-3 bg-amber-500/10 px-2 py-1 rounded border border-amber-500/30"
            >
              <span>⚠️</span>
              <span>This isn&apos;t on screen yet. Go back and click the highlighted element of the previous step first.</span>
            </div>
          ) : (
            <div className="text-[11px] text-primary/80 font-medium flex items-center gap-1 mb-3 bg-primary/5 px-2 py-1 rounded border border-primary/20">
              <span>👉</span>
              <span>Click the highlighted element on screen to continue</span>
            </div>
          )}
          <div className="flex items-center justify-between pt-2 border-t border-border/50">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSkip}
                className="px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                Skip
              </button>
              {currentIndex > 0 && onPrev && (
                <button
                  type="button"
                  onClick={onPrev}
                  className="px-2.5 py-1 text-xs font-medium border rounded-md hover:bg-muted transition-colors"
                >
                  ← Back
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onNext}
              className="px-3.5 py-1.5 text-xs font-semibold bg-primary text-primary-foreground rounded-md shadow hover:opacity-90 active:scale-95 transition-all"
            >
              {isLastStep ? "Finish Tour" : "Next Step →"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

