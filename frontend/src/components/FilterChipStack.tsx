/**
 * The global filter in the top bar: a summary of what the filters leave
 * (events and objects, with a bar for the share of events), one chip per
 * basic filter type — filled with a short summary and ✕ while set, a dashed
 * "+ <type>" while not — one "More" chip for the advanced filters (attribute
 * values, relations, start/end activity, lifespan, variants, SQL), and an
 * Apply button while there are changes. Clicking a basic chip opens the
 * type's dialog (FilterConfigDialog, or ObjectConditionsDialog for object
 * conditions); the More chip opens a menu of the set advanced rules and the
 * ones to add (AdvancedFilterDialog). Whenever the bar does not fit its space
 * (a narrow window, many filters), only the summary shows, with the chips in
 * a popover.
 *
 * Applying stays explicit: every view reloads its data on it.
 */
import React, { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { Boxes, Calendar, CheckCheck, ChevronDown, Filter, Layers, Plus, SlidersHorizontal, X, Zap } from "lucide-react";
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
import { AdvancedFilterMenu } from "./AdvancedFilterMenu";
import {
  ADVANCED_TYPE_META,
  ALL_FILTER_TYPES,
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

/** The chips' shared shape: 32 px tall, round, small text (the height of the other bar controls). */
const CHIP = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap";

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
      className="relative mx-1.5 inline-block h-1 w-8 shrink-0 overflow-hidden rounded-full bg-muted-foreground/20 align-middle"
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
  /** Off inside the framed bar, whose "Filters" label carries the icon. */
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
        <span className="tabular-nums">
          <b>{fmtStat(stats.eventAfter)}</b>
          <span className="text-muted-foreground"> / {fmtStat(stats.eventBefore)} events</span>
          <ShareBar share={stats.eventPct} what="Events" />
          <span className="text-muted-foreground">· </span>
          <b>{fmtStat(stats.objectAfter)}</b>
          <span className="text-muted-foreground"> / {fmtStat(stats.objectBefore)} objects</span>
          <ShareBar share={stats.objectPct} what="Objects" />
        </span>
      ) : (
        <span className="tabular-nums text-muted-foreground">
          All {fmtStat(stats.eventBefore)} events · {fmtStat(stats.objectBefore)} objects
        </span>
      )}
      {filterCount != null && filterCount > 0 && (
        <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 text-primary-foreground">
          {filterCount} {filterCount === 1 ? "filter" : "filters"}
        </span>
      )}
    </span>
  );
}

/** One filter type: filled with its summary and ✕ while set, dashed "+ <type>" while not. */
function FilterChip({
  type,
  rule,
  changed,
  onOpen,
  onRemove,
}: {
  type: BasicFilterType;
  rule: FilterRule | undefined;
  /** Differs from the applied filters: marked with a dot until Apply. */
  changed: boolean;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const { icon, label } = TYPE_CONFIG[type];
  const dot = changed && (
    <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-amber-500 ring-2 ring-background" />
  );

  if (!rule) {
    return (
      <button
        type="button"
        onClick={onOpen}
        title={`Add a ${label.toLowerCase()} filter`}
        className={cn(CHIP, "relative border border-dashed border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground")}
      >
        <Plus className="size-3.5 shrink-0" />
        {label}
        {dot}
      </button>
    );
  }

  const text = getSlotLabel(rule);
  return (
    <span
      className={cn(CHIP, "relative bg-primary pl-0 pr-1 text-primary-foreground", !rule.enabled && "opacity-55")}
    >
      <button
        type="button"
        onClick={onOpen}
        title={getSlotTitle(rule)}
        className="flex h-full min-w-0 items-center gap-1.5 rounded-l-full pl-3"
      >
        {icon}
        <span className="max-w-[140px] truncate">{text}</span>
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${label.toLowerCase()} filter`}
        title={`Remove ${label.toLowerCase()} filter`}
        className="flex size-6 items-center justify-center rounded-full opacity-80 hover:bg-primary-foreground/15 hover:opacity-100"
      >
        <X className="size-3.5" />
      </button>
      {dot}
    </span>
  );
}

/**
 * The advanced filters in one chip: dashed "+ More" while none is set,
 * otherwise filled with the rule (or the number of rules). Opens a menu to
 * edit, remove and add them.
 */
function MoreFiltersChip({
  rules,
  changedIds,
  anyChanged,
  disabled,
  onEdit,
  onRemove,
  onAdd,
}: {
  rules: FilterRule[];
  changedIds: Set<string>;
  /** Some advanced rule differs from the applied filter (incl. removed ones). */
  anyChanged: boolean;
  disabled: boolean;
  onEdit: (rule: FilterRule) => void;
  onRemove: (rule: FilterRule) => void;
  onAdd: (type: AdvancedFilterType) => void;
}) {
  const [open, setOpen] = useState(false);
  const dot = anyChanged && (
    <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-amber-500 ring-2 ring-background" />
  );
  const single = rules.length === 1 ? rules[0] : null;
  const SingleIcon = single ? ADVANCED_TYPE_META[single.type as AdvancedFilterType].icon : null;
  const close = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {rules.length === 0 ? (
          <button
            type="button"
            title="More filters: attributes, relations, start/end activity, lifespan, variants, SQL"
            className={cn(CHIP, "relative border border-dashed border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground")}
            data-testid="more-filters-chip"
          >
            <Plus className="size-3.5 shrink-0" />
            More
            <ChevronDown className="size-3 shrink-0 opacity-70" />
            {dot}
          </button>
        ) : (
          <button
            type="button"
            title={rules.map(advancedRuleSummary).join("\n")}
            className={cn(CHIP, "relative bg-primary text-primary-foreground")}
            data-testid="more-filters-chip"
          >
            {SingleIcon ? <SingleIcon className="size-3.5 shrink-0" /> : <SlidersHorizontal className="size-3.5 shrink-0" />}
            <span className="max-w-[120px] truncate">
              {single ? advancedRuleSummary(single) : `${rules.length} more`}
            </span>
            <ChevronDown className="size-3 shrink-0 opacity-80" />
            {dot}
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1.5">
        <AdvancedFilterMenu
          rules={rules}
          changedIds={changedIds}
          disabled={disabled}
          onEdit={(rule) => close(() => onEdit(rule))()}
          onRemove={onRemove}
          onAdd={(type) => close(() => onAdd(type))()}
        />
      </PopoverContent>
    </Popover>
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

  // The full bar is used while it fits; otherwise the compact one (summary +
  // popover). Whether it fits is measured, not guessed from the window width:
  // it depends on the filters set, the numbers shown and the sidebar.
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [rootWidth, setRootWidth] = useState(0);
  const [overflowing, setOverflowing] = useState(false);
  // Width the full bar needed when it was last shown, to know when it fits again.
  const fullWidthRef = useRef<number | null>(null);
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
  const advancedChanged =
    changedAdvancedIds.size > 0 ||
    appliedAdvanced.some((applied) => !advancedRules.some((rule) => rule.id === applied.id));

  function openSlot(type: FilterType) {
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

  const chips = [
    ...FILTER_TYPE_ORDER.map((type) => (
      <FilterChip
        key={type}
        type={type}
        rule={ruleForType(type)}
        changed={ruleKey(ruleForType(type)) !== ruleKey(appliedRuleForType(type))}
        onOpen={() => openSlot(type)}
        onRemove={() => {
          const r = ruleForType(type);
          if (r) removeFilter(r.id);
        }}
      />
    )),
    <MoreFiltersChip
      key="more"
      rules={advancedRules}
      changedIds={changedAdvancedIds}
      anyChanged={advancedChanged}
      disabled={!fileId}
      onEdit={(rule) => openAdvanced(rule.type as AdvancedFilterType, rule)}
      onRemove={(rule) => removeFilter(rule.id)}
      onAdd={(type) => openAdvanced(type)}
    />,
  ];

  // Shown while there are changes (and while they are being applied).
  const applyButton = (dirty || applying) && (
    <Button
      type="button"
      size="sm"
      onClick={handleApply}
      disabled={applying || !fileId}
      className="h-8 shrink-0 gap-1.5 rounded-full px-3 text-xs"
      title="Apply the filters to every view"
    >
      {applying ? (
        <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
      ) : (
        <CheckCheck className="size-3.5" />
      )}
      {applying ? "Applying…" : "Apply"}
    </Button>
  );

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

  const compact = isMobile || overflowing;

  // Anything that changes the full bar's width: measure it afresh. Compared
  // by reference (`filters` is state, `stats` comes from the store or is a
  // constant), so a large selection is not serialized on every render.
  const hasFile = !!fileId;
  useLayoutEffect(() => {
    fullWidthRef.current = null;
    setOverflowing(false);
  }, [filters, stats, dirty, applying, hasFile]);
  // Runs before the browser paints, so a bar that does not fit is never shown.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || isMobile) return;
    const available = root.clientWidth;
    if (!overflowing) {
      const needed = barRef.current?.offsetWidth ?? 0;
      fullWidthRef.current = needed;
      if (needed > available) setOverflowing(true);
    } else if (fullWidthRef.current != null && fullWidthRef.current <= available) {
      setOverflowing(false);
    }
  }, [rootWidth, overflowing, isMobile, filters, stats, dirty, applying, hasFile]);

  // One root for both layouts, so the size observer keeps watching it.
  return (
    <div ref={rootRef} className="flex w-full min-w-0 items-center py-1">
      {compact ? (
        // The summary (with the number of filters) opens the chips in a popover.
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(CHIP, "relative min-w-0 max-w-full border border-border bg-background hover:bg-muted")}
              title="Filters"
              data-testid="filter-bar-compact"
            >
              <span className="min-w-0 overflow-hidden">
                <FilterSummary stats={stats} hasFile={!!fileId} filterCount={filters.length} />
              </span>
              {dirty && (
                <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-amber-500 ring-2 ring-background" />
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="flex w-auto max-w-[calc(100vw-2rem)] flex-col items-start gap-2 p-3">
            {chips}
            {applyButton}
          </PopoverContent>
        </Popover>
      ) : (
        // One frame around the whole filter (label, summary, chips, Apply), so
        // it reads as one control: the global filter of every view. `w-max`
        // keeps every chip inside the frame; when that is wider than the space,
        // the compact layout takes over.
        <div
          ref={barRef}
          className="inline-flex h-10 w-max shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted/40 py-1 pl-3 pr-1"
          data-testid="filter-bar"
        >
          <span className="flex shrink-0 items-center gap-1.5 text-xs font-semibold">
            <Filter className="size-3.5 shrink-0" />
            Filters
          </span>
          <div className="mx-1.5 h-5 w-px shrink-0 bg-border" />
          <span className="shrink-0 text-xs">
            <FilterSummary stats={stats} hasFile={!!fileId} showIcon={false} />
          </span>
          <div className="mx-1.5 h-5 w-px shrink-0 bg-border" />
          {chips}
          {applyButton}
        </div>
      )}
      {dialog}
    </div>
  );
}
