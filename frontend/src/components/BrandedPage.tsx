/**
 * The frame of the pages outside the tool (login, project selection): the
 * TOTeM logo top left, a quiet canvas (light grey with a faint dot grid that
 * fades out towards the edges), the page's content centred, and a link to
 * the website at the bottom of the page. Shared, so both pages look exactly alike.
 */
import type { ReactNode } from "react";
import { TotemLogo } from "@/components/TotemLogo";
import { cn } from "@/lib/utils";

const WEBSITE_URL = "https://totem-tool.com/";

/** The logo with the name, as in the tool's sidebar. */
export function Brand({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <TotemLogo className="size-8 shrink-0" />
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

export function BrandedPage({ headerRight, children }: {
  /** Shown top right, e.g. the logout button. */
  headerRight?: ReactNode;
  children: ReactNode;
}) {
  return (
    // Full size: the app's wrapper centres its children.
    <div className="relative isolate flex min-h-dvh w-full flex-col overflow-hidden bg-muted/40">
      {/* A faint dot grid, like a canvas. Its fade is sized in % of the page, so on
          wider screens the dotted area grows along and covers the same share. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <div
          className="absolute inset-0"
          style={{
            // Light grey dots (the text color at 12%, so dark mode follows), only
            // around the content in the middle: they fade out towards the edges.
            backgroundImage:
              "radial-gradient(color-mix(in oklab, var(--foreground) 12%, transparent) 1.2px, transparent 1.2px)",
            backgroundSize: "22px 22px",
            maskImage: "radial-gradient(ellipse 80% 75% at 50% 50%, black 45%, transparent 100%)",
            WebkitMaskImage: "radial-gradient(ellipse 80% 75% at 50% 50%, black 45%, transparent 100%)",
          }}
        />
      </div>

      <header className="flex items-center justify-between gap-4 px-8 pt-8">
        <Brand />
        {headerRight}
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 py-10">{children}</main>

      {/* A page footer, apart from the box, so it doesn't read as part of it. */}
      <footer className="flex justify-center px-8 pb-8">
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
