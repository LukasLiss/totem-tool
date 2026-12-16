/**
 * The search field at the right end of the top bar: "Search or jump to…"
 * with the ⌘K hint. The bar's only input-like control (a soft grey fill, no
 * border); everything else in the bar is a plain button until hovered.
 *
 * ml-6: keeps clear of the filter's counts even when the bar is full (the
 * filter's chip row slides, so it gives up the room).
 *
 * Visual only for now: no menu opens and ⌘K is not bound yet.
 */
import { Search } from "lucide-react";

export default function CommandField() {
  return (
    <div
      className="ml-6 hidden h-8 w-[clamp(200px,22vw,300px)] min-w-0 shrink items-center gap-2 rounded-md bg-muted pl-2.5 pr-1.5 text-[13px] text-muted-foreground md:flex"
      data-testid="command-field"
    >
      <Search className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">Search or jump to…</span>
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        {["⌘", "K"].map((key) => (
          <kbd
            key={key}
            className="flex h-5 min-w-5 items-center justify-center rounded bg-background px-1 font-sans text-[11px] font-medium text-muted-foreground shadow-[0_0_0_1px_var(--border)]"
          >
            {key}
          </kbd>
        ))}
      </span>
    </div>
  );
}
