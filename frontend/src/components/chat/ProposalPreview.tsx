import {
  BarChart3,
  Boxes,
  Filter,
  Gauge,
  GitBranch,
  Hash,
  Image,
  Layers,
  LayoutDashboard,
  Network,
  PieChart,
  ScatterChart,
  Share2,
  Table2,
  Type,
  UserCog,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/** How each dashboard component looks in a proposal preview. */
const WIDGETS: Record<string, { label: string; icon: LucideIcon; tone: string }> = {
  KpiComponent: { label: "KPI", icon: Hash, tone: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200" },
  NumberofEventsComponent: { label: "Event count", icon: Hash, tone: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200" },
  LogStatisticsComponent: { label: "Log statistics", icon: Gauge, tone: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200" },
  BarChartComponent: { label: "Bar chart", icon: BarChart3, tone: "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200" },
  PieChartComponent: { label: "Pie chart", icon: PieChart, tone: "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200" },
  ScatterPlotComponent: { label: "Scatter plot", icon: ScatterChart, tone: "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200" },
  SqlQueryComponent: { label: "Table", icon: Table2, tone: "border-slate-300 bg-slate-50 text-slate-800 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-200" },
  TextBoxComponent: { label: "Text", icon: Type, tone: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200" },
  ImageComponent: { label: "Image", icon: Image, tone: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200" },
  NewOCDFGComponent: { label: "Process map", icon: Workflow, tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200" },
  VariantsComponent: { label: "Variants", icon: GitBranch, tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200" },
  OCDottedChartComponent: { label: "Dotted chart", icon: ScatterChart, tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200" },
  OCCNComponent: { label: "Causal net", icon: Share2, tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200" },
  OCPNComponent: { label: "Petri net", icon: Network, tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200" },
  ProcessAreaComponent: { label: "Process areas", icon: Layers, tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200" },
  TotemMinerComponent: { label: "TOTeM model", icon: Boxes, tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200" },
  OCHandoverComponent: { label: "Handover", icon: Users, tone: "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200" },
  ResourceProfilingComponent: { label: "Resource profiles", icon: UserCog, tone: "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200" },
};
const FALLBACK = { label: "Component", icon: LayoutDashboard, tone: "border-border bg-muted text-foreground" };

interface ProposedWidget {
  component_name?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  props?: Record<string, unknown>;
  filter?: { object_types?: string[]; activities?: string[]; after?: string; before?: string };
}

function widgetMeta(name: string | undefined) {
  return (name && WIDGETS[name]) || FALLBACK;
}

/** A widget's own title, or the first line of a text box, without markdown. */
function widgetTitle(widget: ProposedWidget): string {
  const props = widget.props || {};
  const title = props.title ?? props.name;
  if (typeof title === "string" && title.trim()) return title.trim();
  if (typeof props.text === "string") {
    const line = props.text.split("\n").find((l) => l.trim()) || "";
    return line.replace(/^\s*(#+|[-*+]|\d+[.)])\s+/, "").replace(/[*_`]/g, "").trim();
  }
  return "";
}

function filterLabel(filter: ProposedWidget["filter"]): string {
  if (!filter) return "";
  const parts = [
    filter.object_types?.length ? filter.object_types.join(", ") : "",
    filter.activities?.length ? `${filter.activities.length} activit${filter.activities.length === 1 ? "y" : "ies"}` : "",
    filter.after || filter.before ? [filter.after, filter.before].filter(Boolean).join(" – ") : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

const ROW_PX = 7;

/**
 * What a proposed dashboard change will look like: the widgets laid out on the
 * same 12-column grid the dashboard uses, then a list with titles and filters.
 */
export function ProposalPreview({ name, args }: { name: string; args: Record<string, unknown> }) {
  const widgets: ProposedWidget[] =
    name === "create_dashboard"
      ? ((args.components as ProposedWidget[] | undefined) ?? [])
      : name === "add_component"
        ? [args as ProposedWidget]
        : [];
  if (widgets.length === 0) return null;

  // The server places a widget without coordinates at x0 y0, w6 h6.
  const boxes = widgets.map((w) => ({ x: w.x ?? 0, y: w.y ?? 0, w: w.w ?? 6, h: w.h ?? 6, widget: w }));
  const rows = Math.max(...boxes.map((b) => b.y + b.h));

  return (
    <div className="mt-2 space-y-2" data-testid="proposal-preview">
      {name === "create_dashboard" && (
        <div
          className="grid gap-0.5 rounded-md border bg-background/70 p-1"
          style={{ gridTemplateColumns: "repeat(12, minmax(0, 1fr))", gridTemplateRows: `repeat(${rows}, ${ROW_PX}px)` }}
          aria-label="Layout preview"
        >
          {boxes.map((b, i) => {
            const meta = widgetMeta(b.widget.component_name);
            const Icon = meta.icon;
            return (
              <div
                key={i}
                title={`${meta.label}${widgetTitle(b.widget) ? `: ${widgetTitle(b.widget)}` : ""}`}
                className={`flex min-w-0 items-start gap-1 overflow-hidden rounded-sm border px-1 py-0.5 text-[9px] leading-tight ${meta.tone}`}
                style={{ gridColumn: `${b.x + 1} / span ${b.w}`, gridRow: `${b.y + 1} / span ${b.h}` }}
              >
                <Icon className="mt-px size-2.5 shrink-0" />
                {b.h * ROW_PX >= 14 && <span className="truncate">{widgetTitle(b.widget) || meta.label}</span>}
              </div>
            );
          })}
        </div>
      )}
      <ul className="space-y-0.5">
        {widgets.map((w, i) => {
          const meta = widgetMeta(w.component_name);
          const Icon = meta.icon;
          const title = widgetTitle(w);
          const flt = filterLabel(w.filter);
          return (
            <li key={i} className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <Icon className="size-3 shrink-0" />
              <span className="shrink-0 font-medium text-foreground">{meta.label}</span>
              {title && <span className="truncate">{title}</span>}
              {flt && (
                <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-px text-[10px]">
                  <Filter className="size-2.5" />
                  {flt}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
