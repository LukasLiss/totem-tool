/**
 * The frame of the pages outside the tool (login, project selection): the
 * TOTeM logo top left, a quiet canvas (light grey with a faint dot grid that
 * fades out towards the edges), the page's content centred, and a link to
 * the website at the bottom of the page. Shared, so both pages look exactly alike.
 * On phones the space above and below the box is smaller, so the login
 * box fits between Safari's bars.
 */
import type { ReactNode } from "react";
import { TotemLogo } from "@/components/TotemLogo";
import { cn } from "@/lib/utils";

const WEBSITE_URL = "https://totem-tool.com/";

/** The logo with the name, as in the tool's sidebar. */
export function Brand({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      {/* The splash animation's logo lands here (data-splash-target). Opening a
          project, it glides to the sidebar's logo of the same
          view-transition-name (see startPageTransition). */}
      <TotemLogo className="size-8 shrink-0 [view-transition-name:totem-logo]" data-splash-target="" />
      <span className="text-lg font-semibold tracking-tight">TOTeM</span>
    </div>
  );
}

/**
 * The page box both pages show their content in: rounded, bordered, with a
 * stronger shadow than the dashboard cards so it stands out from the canvas.
 * Each page sets its own size.
 */
export const PAGE_BOX_CLASS = "w-full overflow-hidden rounded-2xl border bg-card shadow-xl";

/**
 * The page box's size on wide screens, the same for the login and the start
 * page: the Mac's 1024 × 640 px where it fits, otherwise smaller in the same
 * shape. Defined in styles/custom.css (.page-box-size).
 */
export const PAGE_BOX_SIZE_CLASS = "page-box-size";

/**
 * The canvas' faint dot grid: light grey dots (the text color at 12%, so dark
 * mode follows), only around the middle, fading out towards the edges. Fills
 * its positioned parent; also behind the splash animation, so it plays on
 * the same canvas.
 */
export function CanvasDots({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0", className)}>
      <div
        className="absolute inset-0"
        style={{
          backgroundImage:
            "radial-gradient(color-mix(in oklab, var(--foreground) 12%, transparent) 1.2px, transparent 1.2px)",
          backgroundSize: "22px 22px",
          maskImage: "radial-gradient(ellipse 80% 75% at 50% 50%, black 45%, transparent 100%)",
          WebkitMaskImage: "radial-gradient(ellipse 80% 75% at 50% 50%, black 45%, transparent 100%)",
        }}
      />
    </div>
  );
}

export function BrandedPage({ headerRight, children }: {
  /** Shown top right, e.g. the logout button. */
  headerRight?: ReactNode;
  children: ReactNode;
}) {
  return (
    // Full size: the app's wrapper centres its children. Exactly as tall as the
    // window and scrolling inside itself (on phones the stacked box is taller
    // than the screen): the page itself never scrolls (see custom.css).
    <div className="relative isolate flex h-dvh w-full flex-col overflow-x-hidden overflow-y-auto overscroll-contain bg-muted/40">
      {/* A faint dot grid, like a canvas. Its fade is sized in % of the page, so on
          wider screens the dotted area grows along and covers the same share. */}
      <CanvasDots className="-z-10" />

      <header className="flex items-center justify-between gap-4 px-8 pt-5 md:pt-8">
        <Brand />
        {headerRight}
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 py-5 md:py-10">{children}</main>

      {/* A page footer, apart from the box, so it doesn't read as part of it. */}
      <footer className="flex justify-center px-8 pb-5 md:pb-8">
        <a
          href={WEBSITE_URL}
          target="_blank"
          rel="noreferrer"
          className="text-muted-foreground hover:text-foreground text-xs underline-offset-4 hover:underline"
        >
          About TOTeM · totem-tool.com
        </a>
      </footer>
    </div>
  );
}

export default BrandedPage;
