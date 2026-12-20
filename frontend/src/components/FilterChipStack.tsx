/**
 * The global filter in the top bar, left: a "Filter" button with the number
 * of rules, one white chip per set rule that reads as a sentence ("Activity
 * is place order"; click to edit, ✕ to remove), Apply while there are
 * changes, then what the filters leave (events and objects, each with a bar
 * for its share).
 *
 * The Filter button opens a menu of every filter type — the basic ones
 * (time range, object types, activities, object conditions; a set one is
 * edited) and the advanced ones (attribute values, relations, start/end
 * activity, lifespan, variants, SQL) — with "Clear all filters" at the
 * bottom. Basic types open FilterConfigDialog (ObjectConditionsDialog for
 * object conditions), advanced ones AdvancedFilterDialog.
 *
 * A chevron after the chips hides and shows their row (kept per browser).
 * When the chips do not fit the space, their row slides sideways (trackpad
 * or mouse wheel, with a fade at the edges); only when not even the button, a
 * short chip row and the counts fit does the bar shrink to the summary with
 * everything in a popover.
 *
 * Applying stays explicit: every view reloads its data on it.
 */
import React, { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { Boxes, Calendar, ChevronLeft, ChevronRight, Filter, Layers, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type AdvancedFilterParams,
  type AdvancedFilterType,
  type BasicFilterType,
  type FilterRule,
  type FilterType,
  type TimeRangeParams,
  type ObjectTypesParams,
  type ActivityParams,
  type ObjectCondition,
  type ObjectRulesParams,
} from "@/contexts/FilterStackContext";
import { useFilterStack } from "@/contexts/filterStackHooks";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { FilterConfigDialog } from "./FilterConfigDialog";
import { ObjectConditionsDialog } from "./ObjectConditionsDialog";
import { describeCondition } from "@/lib/objectConditions";
import { AdvancedFilterDialog } from "./AdvancedFilterDialog";
import {
  ADVANCED_FILTER_TYPES,
  ADVANCED_TYPE_META,
  ALL_FILTER_TYPES,
  type AdvancedTypeMeta,
  advancedRuleSummary,
  isAdvancedRule,
  isAdvancedType,
  largestRuleMessage,
} from "@/lib/filterRules";
import { useFilterStore, type FilterStats } from "@/store/filterStore";
import {
  applyGlobalFilterRules,
  LARGE_LOG_EVENT_LIMIT,
  proposeLargeLogFilter,
} from "@/store/applyGlobalFilter";
import { toast } from "sonner";
import {
  GLOBAL_FILTER_KEY,
  getProjectViewSetting,
  putProjectViewSetting,
} from "@/api/projectApi";

const FILTER_TYPE_ORDER: BasicFilterType[] = ["time_range", "object_types", "activity", "object_rules"];

const TYPE_CONFIG: Record<BasicFilterType, { icon: React.ReactElement; label: string }> = {
  time_range:   { icon: <Calendar className="size-3.5 shrink-0" />, label: "Time range"   },
  object_types: { icon: <Layers   className="size-3.5 shrink-0" />, label: "Object types" },
  activity:     { icon: <Zap      className="size-3.5 shrink-0" />, label: "Activities"   },
  object_rules: { icon: <Boxes    className="size-3.5 shrink-0" />, label: "Object conditions" },
};

/**
 * The bar follows the usual app-header pattern: controls have no frame until
 * hovered, set filters are light white chips that read as a sentence
 * (SET_CHIP), and the only solid black is Apply. Everything is 28 px tall,
 * with the same corner radius.
 */
const CHIP = "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md text-[12.5px] whitespace-nowrap";
const SET_CHIP = "border border-border bg-background text-foreground shadow-xs";

function fmtDate(unix: number): string {
  return new Date(unix * 1000).toLocaleDateString(undefined, {
    month: "short", day: "numeric",
  });
}

function getSlotLabel(rule: FilterRule): string {
  if (isAdvancedRule(rule)) return advancedRuleSummary(rule);
  switch (rule.type) {
    case "time_range": {
      const p = rule.params as TimeRangeParams;
      if (p.after != null && p.before != null) return `${fmtDate(p.after)} – ${fmtDate(p.before)}`;
      if (p.after  != null) return `After ${fmtDate(p.after)}`;
      if (p.before != null) return `Before ${fmtDate(p.before)}`;
      return "Any time";
    }
    case "object_types": {
      const { include } = rule.params as ObjectTypesParams;
      return include.length === 0 ? "No object types" : `Object types (${include.length})`;
    }
    case "activity": {
      const { include } = rule.params as ActivityParams;
      return include.length === 0 ? "No activities" : `Activities (${include.length})`;
    }
    case "object_rules": {
      const { rules } = rule.params as ObjectRulesParams;
      return rules.length === 1 ? describeCondition(rules[0]) : `Object conditions (${rules.length})`;
    }
    default:
      return rule.type;
  }
}

/** A list of names, or their number once there are more than two. */
function namesOrCount(names: string[], noun: string): string {
  if (names.length === 0) return `no ${noun}`;
  return names.length <= 2 ? names.join(", ") : `${names.length} ${noun}`;
}

/** A set chip's text as a sentence: muted subject and verb, then the value. */
function chipSentence(rule: FilterRule): { subject: string; verb?: string; value: string } {
  switch (rule.type) {
    case "time_range":
      return { subject: "Time", value: getSlotLabel(rule) };
    case "object_types": {
      const { include } = rule.params as ObjectTypesParams;
      return include.length <= 2
        ? { subject: "Object type", verb: "is", value: namesOrCount(include, "object types") }
        : { subject: "Object types", value: `${include.length} selected` };
    }
    case "activity": {
      const { include } = rule.params as ActivityParams;
      return include.length <= 2
        ? { subject: "Activity", verb: "is", value: namesOrCount(include, "activities") }
        : { subject: "Activities", value: `${include.length} selected` };
    }
    case "object_rules": {
      const { rules } = rule.params as ObjectRulesParams;
      return rules.length === 1
        ? { subject: "Objects", value: describeCondition(rules[0]) }
        : { subject: "Objects", value: `${rules.length} conditions` };
    }
    default:
      return { subject: "", value: getSlotLabel(rule) };
  }
}

/** What a rule does, without its id: two rules that filter alike compare equal. */
const ruleKey = (rule: FilterRule | undefined) =>
  rule ? JSON.stringify({ type: rule.type, enabled: rule.enabled, params: rule.params }) : "";

/** Chip tooltip; object conditions list every condition, one per line. */
function getSlotTitle(rule: FilterRule): string {
  if (rule.type !== "object_rules") return `Edit: ${getSlotLabel(rule)}`;
  const { rules } = rule.params as ObjectRulesParams;
  return ["Edit object conditions:", ...rules.map((r) => `• ${describeCondition(r)}`)].join("\n");
}

const fmtStat = (n: number) => n.toLocaleString();

/** A thin bar with the share left (0–1), right after the count it belongs to. */
function ShareBar({ share, what }: { share: number; what: string }) {
  const pct = Math.round(share * 100);
  return (
    <span
      className="relative inline-block h-1 w-7 shrink-0 overflow-hidden rounded-full bg-muted-foreground/20"
      title={`${what}: ${pct}% left`}
      aria-label={`${what}: ${pct}% left`}
    >
      <span
        className="absolute inset-y-0 left-0 rounded-full bg-foreground transition-[width] duration-500"
        style={{ width: `${Math.max(2, pct)}%` }}
      />
    </span>
  );
}

/** What the filters leave: events and objects, each with a bar for its share. */
function FilterSummary({
  stats,
  hasFile,
  filterCount,
  showIcon = true,
}: {
  stats: FilterStats;
  hasFile: boolean;
  filterCount?: number;
  /** Off in the full bar, whose Filter button carries the icon. */
  showIcon?: boolean;
}) {
  const known = hasFile && stats.eventBefore > 0;
  const filtered = known && (stats.eventAfter < stats.eventBefore || stats.objectAfter < stats.objectBefore);
  return (
    <span className="flex min-w-0 items-center gap-2">
      {showIcon && <Filter className="size-3.5 shrink-0" />}
      {!known ? (
        <span>{hasFile ? "Filter" : "No event log"}</span>
      ) : filtered ? (
        // Two units, each a count with its bar right after it.
        <span className="flex items-center gap-4 tabular-nums">
          <span className="flex items-center gap-2">
            <span>
              <b className="font-semibold">{fmtStat(stats.eventAfter)}</b>
              <span className="text-muted-foreground"> / {fmtStat(stats.eventBefore)} events</span>
            </span>
            <ShareBar share={stats.eventPct} what="Events" />
          </span>
          <span className="flex items-center gap-2">
            <span>
              <b className="font-semibold">{fmtStat(stats.objectAfter)}</b>
              <span className="text-muted-foreground"> / {fmtStat(stats.objectBefore)} objects</span>
            </span>
            <ShareBar share={stats.objectPct} what="Objects" />
          </span>
        </span>
      ) : (
        <span className="tabular-nums text-muted-foreground">
          All <b className="font-semibold text-foreground">{fmtStat(stats.eventBefore)}</b> events ·{" "}
          <b className="font-semibold text-foreground">{fmtStat(stats.objectBefore)}</b> objects
        </span>
      )}
      {filterCount != null && filterCount > 0 && (
        <span className="rounded bg-muted px-1.5 text-[11px] font-semibold leading-[18px] text-foreground/80">
          {filterCount} {filterCount === 1 ? "filter" : "filters"}
        </span>
      )}
    </span>
  );
}

/** The amber dot of a chip that differs from the applied filters. */
const ChangedDot = () => (
  <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-amber-500 ring-2 ring-background" />
);

/** A set chip: icon, sentence (click to edit) and ✕. */
function SetChip({
  icon,
  subject,
  verb,
  value,
  title,
  removeLabel,
  disabled = false,
  changed,
  onOpen,
  onRemove,
}: {
  icon: React.ReactNode;
  subject?: string;
  verb?: string;
  value: string;
  title: string;
  removeLabel: string;
  disabled?: boolean;
  /** Differs from the applied filters: marked with a dot until Apply. */
  changed: boolean;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <span className={cn(CHIP, SET_CHIP, "relative pr-0.5", disabled && "opacity-55")}>
      <button type="button" onClick={onOpen} title={title} className="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pl-2">
        <span className="text-muted-foreground">{icon}</span>
        {subject && <span className="text-muted-foreground">{subject}</span>}
        {verb && <span className="text-muted-foreground">{verb}</span>}
        <span className="max-w-[200px] truncate">{value}</span>
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={removeLabel}
        title={removeLabel}
        className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="size-3" />
      </button>
      {changed && <ChangedDot />}
    </span>
  );
}

const ADVANCED_GROUPS: AdvancedTypeMeta["group"][] = ["Objects", "Events", "Custom"];

/**
 * The Filter button's menu: every filter type, the basic ones first (a set
 * one is edited, not added twice), then the advanced ones by what they
 * filter, and "Clear all filters" at the bottom while any is set.
 */
function AddFilterMenu({
  isSet,
  hasFile,
  canClear,
  onBasic,
  onAdvanced,
  onClear,
}: {
  isSet: (type: BasicFilterType) => boolean;
  hasFile: boolean;
  canClear: boolean;
  onBasic: (type: BasicFilterType) => void;
  onAdvanced: (type: AdvancedFilterType) => void;
  onClear: () => void;
}) {
  const item = "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent";
  const heading = "px-2 pt-2 pb-1 text-[10.5px] font-semibold tracking-wide text-muted-foreground uppercase";
  return (
    <div className="flex flex-col" data-testid="add-filter-menu">
      <div className={cn(heading, "pt-1")}>Filter by</div>
      {FILTER_TYPE_ORDER.map((type) => (
        <button key={type} type="button" className={item} onClick={() => onBasic(type)}>
          <span className="text-muted-foreground">{TYPE_CONFIG[type].icon}</span>
          <span className="min-w-0 flex-1 truncate">{TYPE_CONFIG[type].label}</span>
          {isSet(type) && <span className="text-[11px] text-muted-foreground">Edit</span>}
        </button>
      ))}
      {ADVANCED_GROUPS.map((group) => (
        <div key={group} className="flex flex-col">
          <div className={heading}>{group}</div>
          {ADVANCED_FILTER_TYPES.filter((t) => ADVANCED_TYPE_META[t].group === group).map((type) => {
            const meta = ADVANCED_TYPE_META[type];
            const Icon = meta.icon;
            return (
              <button key={type} type="button" className={item} disabled={!hasFile} title={meta.description} onClick={() => onAdvanced(type)}>
                <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{meta.label}</span>
              </button>
            );
          })}
        </div>
      ))}
      {canClear && (
        <>
          <div className="mx-1 my-1.5 h-px bg-border" />
          <button type="button" className={cn(item, "text-muted-foreground hover:text-foreground")} onClick={onClear} data-testid="filter-clear">
            <X className="size-3.5 shrink-0" />
            <span className="flex-1">Clear all filters</span>
          </button>
        </>
      )}
    </div>
  );
}

/** Width the chip row keeps at least before the bar falls back to the compact layout. */
const MIN_CHIP_ROW = 140;
/** Where the hidden/shown choice of the chip row is kept (per browser). */
const CHIPS_HIDDEN_KEY = "totem_filter_chips_hidden";
const FADE = 24;

/**
 * The chips in one row that slides sideways when it is wider than its space:
 * trackpad, scrollbar-free, and the mouse wheel moves it too. A soft fade at
 * an edge says there is more that way; a chip just added slides into view.
 */
function ChipRow({ entries }: { entries: { key: string; node: React.ReactElement }[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const row = rowRef.current;
    if (!el || !row) return;
    const update = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(el);
    observer?.observe(row);
    // A mouse wheel only scrolls vertically: turn that into sliding.
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer?.disconnect();
      el.removeEventListener("scroll", update);
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  // Slide a chip that was just added into view (basic chips keep their fixed
  // order, so a new one can land anywhere in the row).
  const keys = entries.map((e) => e.key).join("\u0001");
  const prevKeys = useRef<string[] | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    const current = keys ? keys.split("\u0001") : [];
    const before = prevKeys.current;
    prevKeys.current = current;
    if (!el || !before) return;
    const added = current.find((k) => !before.includes(k));
    if (!added) return;
    const chip = [...el.querySelectorAll<HTMLElement>("[data-chip-key]")].find((c) => c.dataset.chipKey === added);
    if (!chip) return;
    const start = chip.offsetLeft;
    const end = start + chip.offsetWidth;
    if (start < el.scrollLeft) el.scrollTo({ left: start - FADE, behavior: "smooth" });
    else if (end > el.scrollLeft + el.clientWidth) el.scrollTo({ left: end - el.clientWidth + FADE, behavior: "smooth" });
  }, [keys]);

  if (entries.length === 0) return null;
  const mask =
    edges.left || edges.right
      ? `linear-gradient(to right, ${edges.left ? "transparent" : "#000"} 0, #000 ${FADE}px, #000 calc(100% - ${FADE}px), ${edges.right ? "transparent" : "#000"} 100%)`
      : undefined;
  return (
    // -my-1/py-1: room inside the clip for the chips' change dots.
    <div
      ref={scrollRef}
      className="-my-1 min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={{ maskImage: mask, WebkitMaskImage: mask }}
      data-testid="filter-chip-row"
    >
      <div ref={rowRef} className="relative flex w-max items-center gap-1 py-1 pr-1">
        {entries.map((e) => (
          <span key={e.key} data-chip-key={e.key} className="flex shrink-0">
            {e.node}
          </span>
        ))}
      </div>
    </div>
  );
}

const DEFAULT_STATS: FilterStats = {
  objectPct: 1, eventPct: 1,
  objectBefore: 0, objectAfter: 0,
  eventBefore: 0, eventAfter: 0,
};

export default function FilterChipStack() {
  const { filters, addFilter, removeFilter, updateFilter, replaceFilters } = useFilterStack();
  const { selectedFile } = useContext(SelectedFileContext);
  const fileId: number | undefined = selectedFile?.id;
  const projectId: number | undefined = selectedFile?.project as number | undefined;
  const isMobile = useIsMobile();

  // Whether the bar fits is measured, not guessed from the window width: it
  // depends on the numbers shown and the sidebar. An invisible copy of the
  // fixed parts (measureRef) gives their widths; the chip row takes what is
  // left and slides when that is too little. Only when not even the Filter
  // button, a short chip row and the counts fit does the compact layout
  // (summary + popover) take over.
  const rootRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [rootWidth, setRootWidth] = useState(0);
  const [tooNarrow, setTooNarrow] = useState(false);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    setRootWidth(root.clientWidth);
    const observer = new ResizeObserver(() => setRootWidth(root.clientWidth));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const [dialogOpen,    setDialogOpen]    = useState(false);
  const [activeType,    setActiveType]    = useState<FilterType>("object_types");
  const [editingRule,   setEditingRule]   = useState<FilterRule | undefined>();
  const [objectTypes,   setObjectTypes]   = useState<{ name: string; count: number }[]>([]);
  const [activities,    setActivities]    = useState<{ name: string; count: number }[]>([]);
  const [applying,      setApplying]      = useState(false);
  const [menuOpen,      setMenuOpen]      = useState(false);
  // The chip row can be hidden (the Filter button keeps the count); the choice
  // is the user's, so it is kept in the browser, not with the project.
  const [chipsHidden,   setChipsHidden]   = useState(() => {
    try {
      return localStorage.getItem(CHIPS_HIDDEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleChips = () => {
    setChipsHidden((hidden) => {
      try {
        localStorage.setItem(CHIPS_HIDDEN_KEY, hidden ? "0" : "1");
      } catch {
        /* storage unavailable: the choice lasts until the reload */
      }
      return !hidden;
    });
  };
  // The applied rules and the survival stats live in the filter store so
  // other components (e.g. the process-area filter action) can apply a
  // filter too and this header stays in sync.
  const storeStats   = useFilterStore((s) => s.stats);
  const appliedRules = useFilterStore((s) => s.appliedRules);
  const stats: FilterStats = storeStats ?? DEFAULT_STATS;
  // Memoized: a large variant selection makes these strings long, and the
  // bar re-renders on every resize and keystroke.
  const appliedKey = useMemo(() => JSON.stringify(appliedRules), [appliedRules]);


  useEffect(() => {
    if (!fileId) {
      useFilterStore.getState().clear();
      useFilterStore.getState().setStats(null);
      setObjectTypes([]);
      setActivities([]);
      return;
    }

    const sessionKey = `totem_filters_${fileId}`;
    let stale = false;
    // Started right away, but only published once the restore has found no
    // filter: publishing earlier would be wiped by the reset below.
    const unfilteredStats = axios.get<{ num_objects: number; num_events: number }>(
      `/api/files/${fileId}/statistics/`, { _skipGlobalFilter: true }
    ).then(({ data }) => data).catch(() => null);

    /** The filter saved with the project, or null. */
    const savedProjectFilter = async (): Promise<FilterRule[] | null> => {
      if (projectId == null) return null;
      try {
        const value = await getProjectViewSetting(projectId, GLOBAL_FILTER_KEY);
        const rules = (value as { rules?: unknown } | null)?.rules;
        return Array.isArray(rules) && rules.length > 0 ? (rules as FilterRule[]) : null;
      } catch {
        // Never block opening a project on this: fall back to the tab cache.
        return null;
      }
    };

    /** The per-tab cache, which predates the project-level filter. */
    const cachedFilter = (): FilterRule[] | null => {
      try {
        const stored = sessionStorage.getItem(sessionKey);
        const rules = stored ? JSON.parse(stored) : null;
        return Array.isArray(rules) && rules.length > 0 ? rules : null;
      } catch {
        return null;
      }
    };

    void (async () => {
      // The project's own filter wins over the tab cache: it is what an
      // exported project carries, and what a colleague opening the same
      // project should see.
      const rules = (await savedProjectFilter()) ?? cachedFilter();
      if (stale) return;

      if (rules) {
        // Every type: the advanced rules of the previous log must not linger.
        replaceFilters(ALL_FILTER_TYPES, rules);
        applyGlobalFilterRules(fileId, rules).catch(() => {});
        return;
      }

      // No filter for this log: empty the bar too. Switching projects inside
      // the tool (project panel, command menu) keeps the bar mounted, so the
      // previous project's chips would otherwise linger as unapplied changes.
      replaceFilters(ALL_FILTER_TYPES, []);
      // `clear()` bumps the filter version, which makes every component abort
      // and resend its request — for nothing when no filter is applied.
      if (useFilterStore.getState().isApplied) useFilterStore.getState().clear();
      useFilterStore.getState().setStats(null);
      unfilteredStats.then((data) => {
        // A filter applied meanwhile (the large-log one below) has its own stats.
        if (!data || stale || useFilterStore.getState().isApplied) return;
        useFilterStore.getState().setStats({
          objectPct:    1,
          eventPct:     1,
          objectBefore: data.num_objects,
          objectAfter:  data.num_objects,
          eventBefore:  data.num_events,
          eventAfter:   data.num_events,
        });
      });
      // A large log gets a time-range filter straight away: the analyses on
      // the overview page would otherwise run over the whole log, which can
      // take minutes. The user sees the rule as a chip in the bar and can
      // change or remove it like any other filter. Only reached when the
      // project saved no filter of its own — otherwise this would silently
      // discard the one an exported project was published with.
      const rule = await proposeLargeLogFilter(fileId).catch(() => null);
      if (!rule || stale) return;
      const proposed = replaceFilters(["time_range"], [rule]);
      try {
        await applyGlobalFilterRules(fileId, proposed);
        sessionStorage.setItem(sessionKey, JSON.stringify(proposed));
      } catch {
        return;
      }
      if (stale) return;
      toast.info("Large event log: showing the first events only", {
        description:
          `This log has more than ${LARGE_LOG_EVENT_LIMIT.toLocaleString()} events, so a global time-range ` +
          "filter was applied to keep the analyses responsive. Adjust or remove it in the filter bar.",
        duration: 10000,
      });
    })();

    axios.get<{ name: string; count: number }[]>(`/api/files/${fileId}/object_types/`, { _skipGlobalFilter: true })
      .then(({ data }) => setObjectTypes(Array.isArray(data) ? data : []))
      .catch(() => { toast.error("Object types could not be loaded"); setObjectTypes([]); });
    axios.get<{ name: string; count: number }[]>(`/api/files/${fileId}/activities/`, { _skipGlobalFilter: true })
      .then(({ data }) => setActivities(Array.isArray(data) ? data : []))
      .catch(() => { toast.error("Activities could not be loaded"); setActivities([]); });
    return () => { stale = true; };
  }, [fileId, projectId]);

  const currentKey = useMemo(() => JSON.stringify(filters), [filters]);
  const dirty = currentKey !== appliedKey;

  const ruleForType = (type: FilterType) => filters.find(f => f.type === type);
  const appliedRuleForType = (type: FilterType) => appliedRules.find(f => f.type === type);

  const advancedRules = filters.filter(isAdvancedRule);
  const appliedAdvanced = appliedRules.filter(isAdvancedRule);
  const changedAdvancedIds = new Set(
    advancedRules
      .filter((rule) => ruleKey(rule) !== ruleKey(appliedAdvanced.find((a) => a.id === rule.id)))
      .map((rule) => rule.id),
  );

  function openSlot(type: FilterType) {
    setMenuOpen(false);
    const existing = ruleForType(type);
    setActiveType(type);
    setEditingRule(existing);
    setDialogOpen(true);
  }

  function handleObjectRulesSubmit(rules: ObjectCondition[]) {
    if (editingRule) removeFilter(editingRule.id);
    if (rules.length > 0) {
      addFilter({ type: "object_rules", enabled: true, params: { rules } });
    }
  }

  function openAdvanced(type: AdvancedFilterType, rule?: FilterRule) {
    setMenuOpen(false);
    setActiveType(type);
    setEditingRule(rule);
    setDialogOpen(true);
  }

  function handleAdvancedSubmit(params: AdvancedFilterParams) {
    if (editingRule) {
      updateFilter(editingRule.id, params);
    } else {
      addFilter({ type: activeType, enabled: true, params });
    }
  }

  function handleSubmit(params: FilterRule["params"]) {
    if (editingRule) removeFilter(editingRule.id);
    const emptyInclude =
      (activeType === "object_types" || activeType === "activity") &&
      (params as { include: string[] }).include.length === 0;
    if (!emptyInclude) {
      addFilter({ type: activeType, enabled: true, params });
    }
  }

  async function applyFilters() {
    if (!fileId) return;
    setApplying(true);
    try {
      await applyGlobalFilterRules(fileId, filters);
      try {
        if (filters.length > 0) {
          sessionStorage.setItem(`totem_filters_${fileId}`, JSON.stringify(filters));
        } else {
          sessionStorage.removeItem(`totem_filters_${fileId}`);
        }
      } catch {
        /* ignore storage quota or serialization errors */
      }
      // Saved on the project as well as in the tab: this is what survives a
      // new tab, another machine, and an export. `null` removes the entry, so
      // clearing the stack really clears it rather than storing an empty one.
      if (projectId != null) {
        putProjectViewSetting(
          projectId,
          GLOBAL_FILTER_KEY,
          filters.length > 0 ? { rules: filters } : null,
        ).catch((err) => {
          // The filter is applied either way; only its persistence failed.
          const code = axios.isAxiosError(err)
            ? (err.response?.data as { code?: string } | undefined)?.code
            : undefined;
          if (code === "too_large") {
            toast.error("The filter was applied but is too large to save with the project", {
              description: largestRuleMessage(filters),
              duration: 10000,
            });
          } else {
            toast.error("The filter was applied but could not be saved to the project");
          }
        });
      }
    } catch (err) {
      // The backend says why (e.g. a SQL rule naming a column the log lacks).
      const detail = axios.isAxiosError(err)
        ? (err.response?.data as { error?: string } | undefined)?.error
        : undefined;
      toast.error("Filter could not be applied", detail ? { description: detail } : undefined);
    } finally {
      setApplying(false);
    }
  }

  async function handleApply() {
    if (applying || !dirty) return;
    await applyFilters();
  }

  // One chip per set rule: the basic ones in their fixed order, then every
  // advanced rule on its own.
  const chipEntries: { key: string; changed: boolean; node: React.ReactElement }[] = [
    ...FILTER_TYPE_ORDER.flatMap((type) => {
      const rule = ruleForType(type);
      if (!rule) return [];
      const changed = ruleKey(rule) !== ruleKey(appliedRuleForType(type));
      const { subject, verb, value } = chipSentence(rule);
      const label = TYPE_CONFIG[type].label.toLowerCase();
      return [{
        key: type,
        changed,
        node: (
          <SetChip
            key={type}
            icon={TYPE_CONFIG[type].icon}
            subject={subject}
            verb={verb}
            value={value}
            title={getSlotTitle(rule)}
            removeLabel={`Remove ${label} filter`}
            disabled={!rule.enabled}
            changed={changed}
            onOpen={() => openSlot(type)}
            onRemove={() => removeFilter(rule.id)}
          />
        ),
      }];
    }),
    ...advancedRules.map((rule) => {
      const meta = ADVANCED_TYPE_META[rule.type as AdvancedFilterType];
      const Icon = meta.icon;
      const summary = advancedRuleSummary(rule);
      const changed = changedAdvancedIds.has(rule.id);
      return {
        key: rule.id,
        changed,
        node: (
          <SetChip
            key={rule.id}
            icon={<Icon className="size-3.5 shrink-0" />}
            value={summary}
            title={`Edit: ${summary}`}
            removeLabel={`Remove ${meta.label.toLowerCase()} filter`}
            disabled={!rule.enabled}
            changed={changed}
            onOpen={() => openAdvanced(rule.type as AdvancedFilterType, rule)}
            onRemove={() => removeFilter(rule.id)}
          />
        ),
      };
    }),
  ];

  const filterButtonClass =
    "relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-foreground hover:bg-muted data-[state=open]:bg-muted";
  const filterButtonContent = (
    <>
      <Filter className="size-3.5 text-muted-foreground" />
      Filter
      {filters.length > 0 && (
        <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded bg-muted px-1 text-[11px] font-semibold tabular-nums text-foreground/80">
          {filters.length}
        </span>
      )}
    </>
  );
  // The bar's entry point: a menu of every filter type, and Clear all.
  const filterButton = (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <button type="button" title="Add or change filters for every view" className={filterButtonClass} data-testid="filter-button">
          {filterButtonContent}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-1.5">
        <AddFilterMenu
          isSet={(type) => !!ruleForType(type)}
          hasFile={!!fileId}
          canClear={filters.length > 0}
          onBasic={openSlot}
          onAdvanced={(type) => openAdvanced(type)}
          onClear={() => {
            setMenuOpen(false);
            replaceFilters(ALL_FILTER_TYPES, []);
          }}
        />
      </PopoverContent>
    </Popover>
  );

  // Shown while there are changes (and while they are being applied).
  const applyClass = "h-7 shrink-0 gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium";
  const applyButton = (dirty || applying) && (
    <Button
      type="button"
      size="sm"
      onClick={handleApply}
      disabled={applying || !fileId}
      className={applyClass}
      title="Apply the filters to every view"
    >
      {applying && (
        <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
      )}
      {applying ? "Applying…" : "Apply"}
    </Button>
  );

  const summary = (
    <span className="shrink-0 text-[13px]">
      <FilterSummary stats={stats} hasFile={!!fileId} showIcon={false} />
    </span>
  );
  const divider = <div className="mx-3 h-4 w-px shrink-0 bg-border" />;

  const dialog = isAdvancedType(activeType) ? (
    <AdvancedFilterDialog
      open={dialogOpen}
      onClose={() => setDialogOpen(false)}
      filterType={activeType}
      existingRule={editingRule}
      fileId={fileId}
      availableObjectTypes={objectTypes}
      onSubmit={handleAdvancedSubmit}
    />
  ) : activeType === "object_rules" ? (
    <ObjectConditionsDialog
      open={dialogOpen}
      onClose={() => setDialogOpen(false)}
      existing={editingRule ? (editingRule.params as ObjectRulesParams).rules : undefined}
      objectTypes={objectTypes}
      activities={activities}
      hasFile={!!fileId}
      onSubmit={handleObjectRulesSubmit}
    />
  ) : (
    <FilterConfigDialog
      open={dialogOpen}
      onClose={() => setDialogOpen(false)}
      filterType={activeType}
      existingRule={editingRule}
      availableObjectTypes={objectTypes}
      availableActivities={activities}
      onSubmit={handleSubmit}
      icon={TYPE_CONFIG[activeType].icon}
      titleLabel={TYPE_CONFIG[activeType].label}
      hasFile={!!fileId}
      fileId={fileId}
    />
  );

  const compact = isMobile || tooNarrow;

  // Fit the bar before the browser paints, from the invisible copy below.
  // Compared by reference (`filters` is state, `stats` comes from the store or
  // is a constant), so a large selection is not serialized on every render.
  useLayoutEffect(() => {
    const measure = measureRef.current;
    if (!measure) return;
    const width = (part: string) => measure.querySelector<HTMLElement>(`[data-part="${part}"]`)?.offsetWidth ?? 0;
    const GAP = 4;
    // The toggle (28 px) plus, while shown, a short chip row.
    const chips = filters.length > 0 ? GAP + 28 + (chipsHidden ? 0 : GAP + MIN_CHIP_ROW) : 0;
    setTooNarrow(width("head") + chips + GAP + width("tail") > rootWidth);
  }, [rootWidth, filters, stats, dirty, applying, fileId, chipsHidden]);

  // One root for both layouts, so the size observer keeps watching it.
  return (
    <div ref={rootRef} className="relative flex w-full min-w-0 items-center py-1">
      {/* The invisible copy of the fixed parts, measured for the fit; clipped,
          so it never makes the top bar scroll. */}
      <div aria-hidden inert className="pointer-events-none invisible absolute inset-0 overflow-hidden">
        <div ref={measureRef} className="absolute left-0 top-0 flex w-max items-center gap-1 whitespace-nowrap">
          <span data-part="head" className={filterButtonClass}>{filterButtonContent}</span>
          <span data-part="tail" className="flex items-center gap-1">
            {(dirty || applying) && <span className={cn(applyClass, "inline-flex items-center")}>{applying ? "Applying…" : "Apply"}</span>}
            {divider}
            {summary}
          </span>
        </div>
      </div>
      {compact ? (
        // The summary (with the number of filters) opens everything in a popover.
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="relative inline-flex h-8 min-w-0 max-w-full shrink-0 items-center rounded-md px-2.5 text-[13px] whitespace-nowrap hover:bg-muted"
              title="Filters"
              data-testid="filter-bar-compact"
            >
              <span className="min-w-0 overflow-hidden">
                <FilterSummary stats={stats} hasFile={!!fileId} filterCount={filters.length} />
              </span>
              {dirty && <ChangedDot />}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="flex w-auto max-w-[calc(100vw-2rem)] flex-col items-start gap-1.5 p-2">
            {chipEntries.map((e) => e.node)}
            <span className="flex items-center gap-1">
              {filterButton}
              {applyButton}
            </span>
          </PopoverContent>
        </Popover>
      ) : (
        // Filter button, the chip row (sliding when it does not fit) and Apply
        // as one tight group (all 28 px tall, 4 px apart) | what the filters
        // leave. No frame: the controls show a fill on hover only.
        <div className="flex min-w-0 items-center gap-1" data-testid="filter-bar">
          {filterButton}
          {!chipsHidden && <ChipRow entries={chipEntries} />}
          {chipEntries.length > 0 && (
            <button
              type="button"
              onClick={toggleChips}
              aria-pressed={chipsHidden}
              aria-label={chipsHidden ? "Show the filters" : "Hide the filters"}
              title={chipsHidden ? "Show the filters" : "Hide the filters"}
              className="relative inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              data-testid="filter-chips-toggle"
            >
              {chipsHidden ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
              {/* Hidden chips with a change not applied yet: the dot moves here. */}
              {chipsHidden && chipEntries.some((e) => e.changed) && <ChangedDot />}
            </button>
          )}
          {applyButton}
          {divider}
          {summary}
        </div>
      )}
      {dialog}
    </div>
  );
}
