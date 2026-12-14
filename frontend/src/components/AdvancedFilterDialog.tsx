/**
 * The dialog of an advanced filter rule (attribute values, O2O relations,
 * start/end activity, lifespan, variants, SQL). Shared by the global filter
 * bar and the local filter of every component, like FilterConfigDialog is
 * for the basic rules.
 *
 * The choices come from `GET /api/files/<id>/filter_options/` on the
 * unfiltered log (rules are evaluated on it). While the form is complete, a
 * debounced `POST /api/files/<id>/filter_rule_preview/` says how much the
 * rule keeps — and doubles as its validation: "Done" stays disabled while
 * the backend refuses the rule (bad SQL, a value that is not a number, …).
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  AdvancedFilterParams,
  AdvancedFilterType,
  AttributeCondition,
  EventAttributeParams,
  FilterRule,
  ObjectAttributeParams,
  ObjectLifespanParams,
  ObjectRelationParams,
  SqlParams,
  StartEndActivityParams,
  VariantParams,
} from "@/contexts/FilterStackContext";
import { ADVANCED_TYPE_META, formatDuration, ruleSizeProblem } from "@/lib/filterRules";

type OptionItem = { name: string; count: number };

type AttributeInfo = { name: string; non_null_count: number; distinct_count: number; numeric: boolean };
type AttributesResponse = { attributes: AttributeInfo[]; total: number };
type ValuesResponse = {
  values: OptionItem[];
  truncated: boolean;
  total: number;
  non_null_count: number;
  null_count: number;
  distinct_count: number;
  numeric: boolean;
  min: number | null;
  max: number | null;
};
type RelationsResponse = {
  relations: { source_type: string; qualifier: string | null; target_type: string; count: number }[];
};
type LifespanBin = { lo: number; hi: number; count: number };
type LifespansResponse = { count: number; min: number | null; max: number | null; bins: LifespanBin[] };
type EndpointResponse = { activities: OptionItem[] };
type PreviewPart = { matched: number; total: number; object_type?: string | null };
type PreviewResponse = { objects: PreviewPart | null; events: PreviewPart | null };

/** Radix selects cannot hold an empty value; this one stands for "any". */
const ANY = "__any__";

const PREVIEW_DEBOUNCE_MS = 400;

// ---------------------------------------------------------------------------
// Data hooks
// ---------------------------------------------------------------------------

function errorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { error?: string } | undefined;
    if (data?.error) return data.error;
  }
  return fallback;
}

/** `filter_options` of one kind; `params === null` skips the request. */
function useFilterOptions<T>(
  fileId: number | undefined,
  params: Record<string, string | undefined> | null,
): { data: T | null; loading: boolean; error: string | null } {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null }>({
    data: null,
    loading: false,
    error: null,
  });
  const key = params ? JSON.stringify(params) : null;
  useEffect(() => {
    if (!fileId || key == null) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    let stale = false;
    // Drop the previous answer: it belongs to other parameters.
    setState({ data: null, loading: true, error: null });
    const query = Object.fromEntries(
      Object.entries(JSON.parse(key) as Record<string, string | undefined>).filter(([, v]) => v != null),
    );
    axios
      .get<T>(`/api/files/${fileId}/filter_options/`, { params: query, _skipGlobalFilter: true })
      .then(({ data }) => {
        if (!stale) setState({ data, loading: false, error: null });
      })
      .catch((err) => {
        if (!stale) setState({ data: null, loading: false, error: errorMessage(err, "Options could not be loaded") });
      });
    return () => {
      stale = true;
    };
  }, [fileId, key]);
  return state;
}

/** Debounced preview of a complete rule; `params === null` while incomplete. */
function useRulePreview(
  fileId: number | undefined,
  type: AdvancedFilterType,
  params: AdvancedFilterParams | null,
): { preview: PreviewResponse | null; loading: boolean; error: string | null } {
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = params ? JSON.stringify(params) : null;
  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!fileId || key == null) {
      setLoading(false);
      return;
    }
    let stale = false;
    setLoading(true);
    const timer = setTimeout(() => {
      axios
        .post<PreviewResponse>(
          `/api/files/${fileId}/filter_rule_preview/`,
          { rule: { type, params: JSON.parse(key) } },
          { _skipGlobalFilter: true },
        )
        .then(({ data }) => {
          if (!stale) setPreview(data);
        })
        .catch((err) => {
          if (!stale) setError(errorMessage(err, "The filter could not be checked"));
        })
        .finally(() => {
          if (!stale) setLoading(false);
        });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [fileId, type, key]);
  return { preview, loading, error };
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function SimpleSelect({
  value,
  onChange,
  options,
  placeholder,
  ariaLabel,
}: {
  value: string | null;
  onChange: (value: string) => void;
  options: { value: string; label: React.ReactNode }[];
  placeholder?: string;
  ariaLabel: string;
}) {
  return (
    // "" (not undefined) keeps the select controlled while showing the placeholder.
    <Select value={value ?? ""} onValueChange={onChange}>
      <SelectTrigger className="w-full" aria-label={ariaLabel}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A row of mutually exclusive buttons. */
function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  ariaLabel: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="inline-flex w-full rounded-md border border-border p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex-1 rounded-[5px] px-2 py-1 text-xs font-medium transition-colors",
            value === o.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function CheckBox({ checked, partial = false }: { checked: boolean; partial?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
        checked || partial ? "border-primary bg-primary text-primary-foreground" : "border-border",
      )}
    >
      {checked && (
        <svg width="10" height="8" viewBox="0 0 10 8" fill="none">
          <path d="M1 4L3.5 6.5L9 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {!checked && partial && (
        <svg width="10" height="2" viewBox="0 0 10 2" fill="none">
          <path d="M1 1H9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )}
    </span>
  );
}

/** A searchable checkbox list with counts and a bar per option. */
function CheckList({
  options,
  selected,
  onChange,
  noun,
  loading,
  truncated,
}: {
  options: OptionItem[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  noun: string;
  loading?: boolean;
  truncated?: boolean;
}) {
  const [search, setSearch] = useState("");
  const shown = search ? options.filter((o) => o.name.toLowerCase().includes(search.toLowerCase())) : options;
  const all = shown.length > 0 && shown.every((o) => selected.has(o.name));
  const some = !all && shown.some((o) => selected.has(o.name));
  const max = Math.max(1, ...options.map((o) => o.count));

  function toggle(name: string) {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next);
  }
  function toggleAll() {
    const next = new Set(selected);
    for (const o of shown) {
      if (all) next.delete(o.name);
      else next.add(o.name);
    }
    onChange(next);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`Search ${noun}…`}
          className="h-8 pl-8 text-xs"
        />
      </div>
      {loading ? (
        <p className="py-2 text-xs text-muted-foreground">Loading {noun}…</p>
      ) : options.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">No {noun} in this log.</p>
      ) : (
        <>
          <button
            type="button"
            onClick={toggleAll}
            className="flex items-center gap-2 border-b border-border pb-2 text-left text-xs font-medium"
          >
            <CheckBox checked={all} partial={some} />
            Select all{search ? " shown" : ""}
            <span className="ml-auto font-normal text-muted-foreground">{selected.size} selected</span>
          </button>
          <div className="max-h-48 overflow-y-auto pr-1">
            {shown.map((o) => {
              const active = selected.has(o.name);
              return (
                <button
                  key={o.name}
                  type="button"
                  onClick={() => toggle(o.name)}
                  className="flex w-full min-w-0 flex-col gap-1 border-b border-border/60 py-1.5 text-left last:border-0"
                >
                  <span className="flex w-full min-w-0 items-center gap-2 text-xs">
                    <CheckBox checked={active} />
                    <span className="min-w-0 flex-1 truncate" title={o.name}>{o.name}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">{o.count.toLocaleString()}</span>
                  </span>
                  <span className="ml-6 block h-0.5 rounded bg-border">
                    <span
                      className={cn("block h-full rounded", active ? "bg-primary" : "bg-muted-foreground/60")}
                      style={{ width: `${(o.count / max) * 100}%` }}
                    />
                  </span>
                </button>
              );
            })}
            {shown.length === 0 && <p className="py-2 text-xs text-muted-foreground">No matches for “{search}”.</p>}
          </div>
          {truncated && (
            <p className="text-[11px] text-muted-foreground">
              Only the most frequent {noun} are listed — use the SQL filter for the rest.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function ObjectTypeSelect({
  value,
  onChange,
  objectTypes,
  allowAll = true,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  objectTypes: OptionItem[];
  allowAll?: boolean;
}) {
  const options = [
    ...(allowAll ? [{ value: ANY, label: "All object types" }] : []),
    ...objectTypes.map((t) => ({ value: t.name, label: `${t.name} (${t.count.toLocaleString()})` })),
  ];
  return (
    <SimpleSelect
      value={value ?? (allowAll ? ANY : null)}
      onChange={(v) => onChange(v === ANY ? null : v)}
      options={options}
      placeholder="Choose an object type"
      ariaLabel="Object type"
    />
  );
}

function numberOrNull(raw: string): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Attribute values (objects and events)
// ---------------------------------------------------------------------------

type ConditionState = {
  mode: "values" | "range";
  values: Set<string>;
  min: string;
  max: string;
  keepMissing: boolean;
};

function conditionFromParams(p: AttributeCondition | undefined): ConditionState {
  if (p && !p.values && (p.min != null || p.max != null)) {
    return {
      mode: "range",
      values: new Set(),
      min: p.min != null ? String(p.min) : "",
      max: p.max != null ? String(p.max) : "",
      keepMissing: !!p.keep_missing,
    };
  }
  return { mode: "values", values: new Set(p?.values ?? []), min: "", max: "", keepMissing: !!p?.keep_missing };
}

/** The condition part of an attribute rule, or null while incomplete. */
function conditionParams(state: ConditionState): AttributeCondition | null {
  if (state.mode === "values") {
    if (state.values.size === 0) return null;
    return { values: [...state.values].sort(), keep_missing: state.keepMissing };
  }
  const min = numberOrNull(state.min);
  const max = numberOrNull(state.max);
  if (min == null && max == null) return null;
  if (min != null && max != null && min > max) return null;
  return { min, max, keep_missing: state.keepMissing };
}

function ConditionEditor({
  values,
  state,
  onChange,
  elementNoun,
}: {
  values: { data: ValuesResponse | null; loading: boolean; error: string | null };
  state: ConditionState;
  onChange: (next: ConditionState) => void;
  elementNoun: string;
}) {
  const data = values.data;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {data?.numeric && (
        <Segmented
          ariaLabel="Condition"
          value={state.mode}
          onChange={(mode) => onChange({ ...state, mode })}
          options={[
            { value: "range", label: "Numeric range" },
            { value: "values", label: "Pick values" },
          ]}
        />
      )}
      {values.error && <p className="text-xs text-destructive">{values.error}</p>}
      {state.mode === "range" ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="At least">
            <Input
              type="number"
              inputMode="decimal"
              value={state.min}
              placeholder={data?.min != null ? String(data.min) : "min"}
              onChange={(e) => onChange({ ...state, min: e.target.value })}
            />
          </Field>
          <Field label="At most">
            <Input
              type="number"
              inputMode="decimal"
              value={state.max}
              placeholder={data?.max != null ? String(data.max) : "max"}
              onChange={(e) => onChange({ ...state, max: e.target.value })}
            />
          </Field>
          {numberOrNull(state.min) != null &&
            numberOrNull(state.max) != null &&
            Number(state.min) > Number(state.max) && (
              <p className="col-span-2 text-xs text-destructive">“At least” must not exceed “At most”.</p>
            )}
        </div>
      ) : (
        <CheckList
          options={data?.values ?? []}
          selected={state.values}
          onChange={(next) => onChange({ ...state, values: next })}
          noun="values"
          loading={values.loading}
          truncated={data?.truncated}
        />
      )}
      {data != null && data.null_count > 0 && (
        <button
          type="button"
          onClick={() => onChange({ ...state, keepMissing: !state.keepMissing })}
          className="flex items-center gap-2 text-left text-xs"
        >
          <CheckBox checked={state.keepMissing} />
          Also keep {elementNoun} without a value ({data.null_count.toLocaleString()})
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lifespan histogram
// ---------------------------------------------------------------------------

const UNITS: { value: string; label: string; seconds: number }[] = [
  { value: "s", label: "seconds", seconds: 1 },
  { value: "min", label: "minutes", seconds: 60 },
  { value: "h", label: "hours", seconds: 3600 },
  { value: "d", label: "days", seconds: 86400 },
];

function defaultUnit(maxSeconds: number | null | undefined): string {
  const m = maxSeconds ?? 0;
  if (m >= 2 * 86400) return "d";
  if (m >= 2 * 3600) return "h";
  if (m >= 2 * 60) return "min";
  return "s";
}

function toUnit(seconds: number | null, unit: string): string {
  if (seconds == null) return "";
  const size = UNITS.find((u) => u.value === unit)?.seconds ?? 1;
  return String(Math.round((seconds / size) * 100) / 100);
}

function fromUnit(raw: string, unit: string): number | null {
  const n = numberOrNull(raw);
  if (n == null) return null;
  const size = UNITS.find((u) => u.value === unit)?.seconds ?? 1;
  return Math.round(n * size);
}

const H_SVG_W = 400;
const H_CHART_H = 110;
const H_SVG_H = 124;

function LifespanHistogram({
  bins,
  minSeconds,
  maxSeconds,
  onRange,
}: {
  bins: LifespanBin[];
  minSeconds: number | null;
  maxSeconds: number | null;
  onRange: (lo: number, hi: number) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ start: number; current: number } | null>(null);
  const n = bins.length;
  if (n === 0) return null;
  const barW = H_SVG_W / n;
  const maxCount = Math.max(1, ...bins.map((b) => b.count));

  function index(e: React.PointerEvent<SVGSVGElement>): number {
    const rect = svgRef.current!.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * H_SVG_W;
    return Math.max(0, Math.min(n - 1, Math.floor(x / barW)));
  }

  const lo = drag ? Math.min(drag.start, drag.current) : null;
  const hi = drag ? Math.max(drag.start, drag.current) : null;
  const inRange = (b: LifespanBin, i: number) =>
    drag
      ? i >= lo! && i <= hi!
      : (minSeconds == null || b.hi >= minSeconds) && (maxSeconds == null || b.lo <= maxSeconds);

  return (
    <div>
      <p className="mb-1.5 text-[11px] text-muted-foreground">Objects per lifespan — drag to select a range</p>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${H_SVG_W} ${H_SVG_H}`}
        preserveAspectRatio="none"
        className="block w-full select-none"
        style={{ cursor: drag ? "col-resize" : "pointer", touchAction: "none" }}
        onPointerDown={(e) => {
          svgRef.current?.setPointerCapture(e.pointerId);
          const i = index(e);
          setDrag({ start: i, current: i });
        }}
        onPointerMove={(e) => drag && setDrag({ ...drag, current: index(e) })}
        onPointerUp={() => {
          if (drag) onRange(bins[Math.min(drag.start, drag.current)].lo, bins[Math.max(drag.start, drag.current)].hi);
          setDrag(null);
        }}
        onPointerCancel={() => setDrag(null)}
      >
        {bins.map((b, i) => {
          const h = Math.max((b.count / maxCount) * H_CHART_H, b.count > 0 ? 2 : 0.5);
          const gap = barW > 3 ? 1 : 0;
          return (
            <rect
              key={i}
              x={i * barW + gap}
              y={H_CHART_H - h}
              width={Math.max(barW - gap * 2, 1)}
              height={h}
              rx={barW > 6 ? 1 : 0}
              style={{ fill: inRange(b, i) ? "var(--primary)" : "var(--border)" }}
            >
              <title>{`${formatDuration(b.lo)} – ${formatDuration(b.hi)}: ${b.count.toLocaleString()} objects`}</title>
            </rect>
          );
        })}
        <text x={0} y={H_SVG_H} fontSize={9} style={{ fill: "var(--muted-foreground)" }}>
          {formatDuration(bins[0].lo)}
        </text>
        <text x={H_SVG_W} y={H_SVG_H} fontSize={9} textAnchor="end" style={{ fill: "var(--muted-foreground)" }}>
          {formatDuration(bins[n - 1].hi)}
        </text>
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The dialog
// ---------------------------------------------------------------------------

export type AdvancedFilterDialogProps = {
  open: boolean;
  onClose: () => void;
  filterType: AdvancedFilterType;
  existingRule?: FilterRule;
  fileId: number | undefined;
  availableObjectTypes: OptionItem[];
  onSubmit: (params: AdvancedFilterParams) => void;
};

export function AdvancedFilterDialog(props: AdvancedFilterDialogProps) {
  const { open, onClose, filterType } = props;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="grid-cols-[minmax(0,1fr)] gap-0 overflow-x-hidden p-0 sm:max-w-[480px]"
        data-testid="advanced-filter-dialog"
      >
        {/* Remounted per opening so every form starts from the rule it edits. */}
        {open && <AdvancedFilterForm key={`${filterType}-${props.existingRule?.id ?? "new"}`} {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function AdvancedFilterForm({
  onClose,
  filterType,
  existingRule,
  fileId,
  availableObjectTypes,
  onSubmit,
}: AdvancedFilterDialogProps) {
  const meta = ADVANCED_TYPE_META[filterType];
  const Icon = meta.icon;
  const existing = existingRule?.params as Record<string, unknown> | undefined;
  const firstType = availableObjectTypes[0]?.name ?? null;

  // -- state shared by the object rules ------------------------------------
  const [objectType, setObjectType] = useState<string | null>(() => {
    if (existing && "object_type" in existing) return (existing.object_type as string | null) ?? null;
    // Attribute values and start/end activities are type specific; default
    // to a type rather than to "all".
    return filterType === "object_attribute" || filterType === "start_end_activity" ? firstType : null;
  });

  // -- attribute rules ---------------------------------------------------------
  const [attribute, setAttribute] = useState<string | null>(
    () => ((existing?.attribute as string | undefined) ?? null),
  );
  const [condition, setCondition] = useState<ConditionState>(() =>
    conditionFromParams(existing as AttributeCondition | undefined),
  );
  const isAttributeRule = filterType === "object_attribute" || filterType === "event_attribute";
  const attrScope = filterType === "event_attribute" || filterType === "variant" ? "events" : "objects";

  const attributes = useFilterOptions<AttributesResponse>(
    fileId,
    isAttributeRule || filterType === "variant"
      ? { kind: "attributes", scope: attrScope, object_type: attrScope === "objects" ? objectType ?? undefined : undefined }
      : null,
  );

  // Pick the first attribute once the list is known (or when the type changed it away).
  useEffect(() => {
    if (!isAttributeRule || !attributes.data) return;
    const names = attributes.data.attributes.map((a) => a.name);
    if (attribute == null || !names.includes(attribute)) {
      setAttribute(names[0] ?? null);
      if (attribute != null) setCondition(conditionFromParams(undefined));
    }
  }, [attributes.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const attributeValues = useFilterOptions<ValuesResponse>(
    fileId,
    isAttributeRule && attribute
      ? { kind: "values", scope: attrScope, attribute, object_type: attrScope === "objects" ? objectType ?? undefined : undefined }
      : null,
  );

  // A numeric attribute defaults to the range editor.
  const appliedDefaultMode = useRef(existing != null);
  useEffect(() => {
    if (appliedDefaultMode.current || !attributeValues.data) return;
    appliedDefaultMode.current = true;
    if (attributeValues.data.numeric) setCondition((c) => ({ ...c, mode: "range" }));
  }, [attributeValues.data]);

  // -- relations ---------------------------------------------------------------
  const relP = existing as Partial<ObjectRelationParams> | undefined;
  const [relMode, setRelMode] = useState<"with" | "without">(relP?.mode ?? "with");
  const [qualifier, setQualifier] = useState<string | null>(relP?.qualifier ?? null);
  const [relatedType, setRelatedType] = useState<string | null>(relP?.related_type ?? null);
  const [direction, setDirection] = useState<"out" | "in" | "any">(relP?.direction ?? "any");
  const relations = useFilterOptions<RelationsResponse>(
    fileId,
    filterType === "object_relation" ? { kind: "relations" } : null,
  );
  const relationChoices = useMemo(() => {
    const qualifiers = new Map<string, number>();
    const related = new Map<string, number>();
    for (const r of relations.data?.relations ?? []) {
      const sides: [string, string][] = [];
      if (direction !== "in") sides.push([r.source_type, r.target_type]);
      if (direction !== "out") sides.push([r.target_type, r.source_type]);
      for (const [own, other] of sides) {
        if (objectType && own !== objectType) continue;
        if (r.qualifier != null && (!relatedType || other === relatedType)) {
          qualifiers.set(r.qualifier, (qualifiers.get(r.qualifier) ?? 0) + r.count);
        }
        if (!qualifier || r.qualifier === qualifier) related.set(other, (related.get(other) ?? 0) + r.count);
      }
    }
    return { qualifiers: [...qualifiers.entries()], related: [...related.entries()] };
  }, [relations.data, objectType, direction, qualifier, relatedType]);

  // -- start / end activity ------------------------------------------------------
  const seP = existing as Partial<StartEndActivityParams> | undefined;
  const [position, setPosition] = useState<"first" | "last">(seP?.position ?? "first");
  const [endpointSelection, setEndpointSelection] = useState<Set<string>>(new Set(seP?.include ?? []));
  const endpoints = useFilterOptions<EndpointResponse>(
    fileId,
    filterType === "start_end_activity"
      ? { kind: "endpoint_activities", position, object_type: objectType ?? undefined }
      : null,
  );

  // -- lifespan ------------------------------------------------------------------
  const lsP = existing as Partial<ObjectLifespanParams> | undefined;
  const [minSeconds, setMinSeconds] = useState<number | null>(lsP?.min_seconds ?? null);
  const [maxSeconds, setMaxSeconds] = useState<number | null>(lsP?.max_seconds ?? null);
  const lifespans = useFilterOptions<LifespansResponse>(
    fileId,
    filterType === "object_lifespan" ? { kind: "lifespans", object_type: objectType ?? undefined } : null,
  );
  const [unit, setUnit] = useState<string | null>(null);
  const effectiveUnit = unit ?? defaultUnit(lifespans.data?.max ?? maxSeconds);
  const [minText, setMinText] = useState<string | null>(null);
  const [maxText, setMaxText] = useState<string | null>(null);

  // -- variants ------------------------------------------------------------------
  const vP = existing as Partial<VariantParams> | undefined;
  const [variantColumn, setVariantColumn] = useState<string | null>(vP?.column ?? null);
  const [countColumn, setCountColumn] = useState<string | null>(vP?.count_column ?? null);
  const [variantMode, setVariantMode] = useState<"top" | "bottom" | "include">(vP?.mode ?? "top");
  const [percent, setPercent] = useState<string>(vP?.percent != null ? String(vP.percent) : "20");
  const [variantSelection, setVariantSelection] = useState<Set<string>>(new Set(vP?.include ?? []));
  const eventColumns = filterType === "variant" ? attributes.data?.attributes ?? [] : [];
  useEffect(() => {
    if (filterType !== "variant" || !attributes.data || vP) return;
    const names = attributes.data.attributes.map((a) => a.name);
    const variant = names.find((n) => /variant/i.test(n)) ?? names[0] ?? null;
    setVariantColumn(variant);
    setCountColumn(names.find((n) => /execution/i.test(n) && n !== variant) ?? null);
  }, [attributes.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const variantValues = useFilterOptions<ValuesResponse>(
    fileId,
    filterType === "variant" && variantColumn
      ? { kind: "values", scope: "events", attribute: variantColumn, count_by: countColumn ?? undefined, limit: "5000" }
      : null,
  );
  const variantKeep = useMemo(() => {
    const values = variantValues.data?.values ?? [];
    const pct = numberOrNull(percent);
    if (variantMode === "include" || pct == null || values.length === 0) return null;
    const k = Math.ceil((values.length * Math.min(100, Math.max(0, pct))) / 100);
    const ordered =
      variantMode === "top"
        ? values
        : [...values].sort((a, b) => a.count - b.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const kept = ordered.slice(0, k);
    const total = values.reduce((s, v) => s + v.count, 0);
    const covered = kept.reduce((s, v) => s + v.count, 0);
    return { k, n: values.length, covered, total };
  }, [variantValues.data, percent, variantMode]);

  // -- SQL -----------------------------------------------------------------------
  const sqlP = existing as Partial<SqlParams> | undefined;
  const [sqlObjects, setSqlObjects] = useState(sqlP?.objects ?? "");
  const [sqlEvents, setSqlEvents] = useState(sqlP?.events ?? "");

  // -- the rule being edited -----------------------------------------------------
  const params: AdvancedFilterParams | null = (() => {
    switch (filterType) {
      case "object_attribute": {
        const cond = conditionParams(condition);
        if (!attribute || !cond) return null;
        return { object_type: objectType, attribute, ...cond } as ObjectAttributeParams;
      }
      case "event_attribute": {
        const cond = conditionParams(condition);
        if (!attribute || !cond) return null;
        return { attribute, ...cond } as EventAttributeParams;
      }
      case "object_relation":
        return { object_type: objectType, qualifier, related_type: relatedType, direction, mode: relMode };
      case "start_end_activity":
        if (endpointSelection.size === 0) return null;
        return { object_type: objectType, position, include: [...endpointSelection].sort() };
      case "object_lifespan":
        if (minSeconds == null && maxSeconds == null) return null;
        if (minSeconds != null && maxSeconds != null && minSeconds > maxSeconds) return null;
        return { object_type: objectType, min_seconds: minSeconds, max_seconds: maxSeconds };
      case "variant": {
        if (!variantColumn) return null;
        if (variantMode === "include") {
          if (variantSelection.size === 0) return null;
          return { column: variantColumn, count_column: countColumn, mode: "include", include: [...variantSelection].sort() };
        }
        const pct = numberOrNull(percent);
        if (pct == null || pct <= 0 || pct > 100) return null;
        return { column: variantColumn, count_column: countColumn, mode: variantMode, percent: pct };
      }
      case "sql": {
        const objects = sqlObjects.trim() || null;
        const events = sqlEvents.trim() || null;
        if (!objects && !events) return null;
        return { objects, events };
      }
    }
  })();

  // A selection too large to send and store is refused here, with the reason,
  // rather than failing later when the filter is applied or saved.
  const sizeProblem = ruleSizeProblem(filterType, params);
  const preview = useRulePreview(fileId, filterType, sizeProblem ? null : params);
  const unchanged = existingRule != null && JSON.stringify(existingRule.params) === JSON.stringify(params);
  const canSubmit =
    params != null && !sizeProblem && !preview.error && !preview.loading && !!fileId && !unchanged;

  function submit() {
    if (!params || !canSubmit) return;
    onSubmit(params);
    onClose();
  }

  const objectNoun = objectType ? `objects of type ${objectType}` : "objects";

  // -- per-type bodies ---------------------------------------------------------
  let body: React.ReactNode;
  switch (filterType) {
    case "object_attribute":
    case "event_attribute":
      body = (
        <>
          {filterType === "object_attribute" && (
            <Field label="Object type">
              <ObjectTypeSelect
                value={objectType}
                onChange={(v) => {
                  setObjectType(v);
                  setCondition(conditionFromParams(undefined));
                  appliedDefaultMode.current = false;
                }}
                objectTypes={availableObjectTypes}
              />
            </Field>
          )}
          <Field label="Attribute">
            {attributes.data && attributes.data.attributes.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {filterType === "object_attribute"
                  ? `The ${objectType ?? ""} objects carry no attributes.`
                  : "The events carry no attributes."}
              </p>
            ) : (
              <SimpleSelect
                ariaLabel="Attribute"
                value={attribute}
                onChange={(v) => {
                  setAttribute(v);
                  setCondition(conditionFromParams(undefined));
                  appliedDefaultMode.current = false;
                }}
                placeholder={attributes.loading ? "Loading…" : "Choose an attribute"}
                options={(attributes.data?.attributes ?? []).map((a) => ({
                  value: a.name,
                  label: (
                    <span className="flex items-center gap-2">
                      {a.name}
                      <span className="text-[11px] text-muted-foreground">
                        {a.numeric ? "number" : `${a.distinct_count.toLocaleString()} values`}
                      </span>
                    </span>
                  ),
                }))}
              />
            )}
          </Field>
          {attribute && (
            <ConditionEditor
              values={attributeValues}
              state={condition}
              onChange={setCondition}
              elementNoun={filterType === "object_attribute" ? "objects" : "events"}
            />
          )}
        </>
      );
      break;

    case "object_relation":
      body = (
        <>
          <div className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-3">
            <Field label="Keep objects of type">
              <ObjectTypeSelect value={objectType} onChange={setObjectType} objectTypes={availableObjectTypes} />
            </Field>
            <Field label="that have">
              <SimpleSelect
                ariaLabel="With or without"
                value={relMode}
                onChange={(v) => setRelMode(v as "with" | "without")}
                options={[
                  { value: "with", label: "at least one" },
                  { value: "without", label: "no" },
                ]}
              />
            </Field>
          </div>
          <Field label="relation with qualifier">
            <SimpleSelect
              ariaLabel="Qualifier"
              value={qualifier ?? ANY}
              onChange={(v) => setQualifier(v === ANY ? null : v)}
              options={[
                { value: ANY, label: "any qualifier" },
                ...relationChoices.qualifiers.map(([q, n]) => ({ value: q, label: `${q} (${n.toLocaleString()})` })),
                ...(qualifier && !relationChoices.qualifiers.some(([q]) => q === qualifier)
                  ? [{ value: qualifier, label: qualifier }]
                  : []),
              ]}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="to an object of type">
              <SimpleSelect
                ariaLabel="Related object type"
                value={relatedType ?? ANY}
                onChange={(v) => setRelatedType(v === ANY ? null : v)}
                options={[
                  { value: ANY, label: "any type" },
                  ...availableObjectTypes.map((t) => {
                    const n = relationChoices.related.find(([name]) => name === t.name)?.[1];
                    return { value: t.name, label: n ? `${t.name} (${n.toLocaleString()})` : t.name };
                  }),
                ]}
              />
            </Field>
            <Field label="direction">
              <SimpleSelect
                ariaLabel="Direction"
                value={direction}
                onChange={(v) => setDirection(v as "out" | "in" | "any")}
                options={[
                  { value: "any", label: "either direction" },
                  { value: "out", label: "outgoing (source)" },
                  { value: "in", label: "incoming (target)" },
                ]}
              />
            </Field>
          </div>
          {relations.data && relations.data.relations.length === 0 && (
            <p className="text-xs text-muted-foreground">This log has no object-to-object relations.</p>
          )}
        </>
      );
      break;

    case "start_end_activity":
      body = (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Object type">
              <ObjectTypeSelect
                value={objectType}
                onChange={(v) => {
                  setObjectType(v);
                  setEndpointSelection(new Set());
                }}
                objectTypes={availableObjectTypes}
              />
            </Field>
            <Field label="Its">
              <Segmented
                ariaLabel="First or last event"
                value={position}
                onChange={(v) => {
                  setPosition(v);
                  setEndpointSelection(new Set());
                }}
                options={[
                  { value: "first", label: "First event" },
                  { value: "last", label: "Last event" },
                ]}
              />
            </Field>
          </div>
          <Field label={`${position === "first" ? "Starts" : "Ends"} with one of`} hint="Counts are objects.">
            <CheckList
              options={endpoints.data?.activities ?? []}
              selected={endpointSelection}
              onChange={setEndpointSelection}
              noun="activities"
              loading={endpoints.loading}
            />
          </Field>
        </>
      );
      break;

    case "object_lifespan": {
      const data = lifespans.data;
      body = (
        <>
          <Field label="Object type">
            <ObjectTypeSelect value={objectType} onChange={setObjectType} objectTypes={availableObjectTypes} />
          </Field>
          {lifespans.loading && <p className="text-xs text-muted-foreground">Loading lifespans…</p>}
          {data && data.count === 0 && <p className="text-xs text-muted-foreground">No {objectNoun} with events.</p>}
          {data && data.count > 0 && (
            <>
              <p className="text-[11px] text-muted-foreground">
                {data.count.toLocaleString()} {objectNoun} live {formatDuration(data.min ?? 0)} to{" "}
                {formatDuration(data.max ?? 0)} (first to last event)
              </p>
              <LifespanHistogram
                bins={data.bins}
                minSeconds={minSeconds}
                maxSeconds={maxSeconds}
                onRange={(lo, hi) => {
                  setMinSeconds(lo);
                  setMaxSeconds(hi);
                  setMinText(null);
                  setMaxText(null);
                }}
              />
            </>
          )}
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.9fr)] gap-3">
            <Field label="At least">
              <Input
                type="number"
                min={0}
                value={minText ?? toUnit(minSeconds, effectiveUnit)}
                placeholder="—"
                onChange={(e) => {
                  setMinText(e.target.value);
                  setMinSeconds(fromUnit(e.target.value, effectiveUnit));
                }}
              />
            </Field>
            <Field label="At most">
              <Input
                type="number"
                min={0}
                value={maxText ?? toUnit(maxSeconds, effectiveUnit)}
                placeholder="—"
                onChange={(e) => {
                  setMaxText(e.target.value);
                  setMaxSeconds(fromUnit(e.target.value, effectiveUnit));
                }}
              />
            </Field>
            <Field label="Unit">
              <SimpleSelect
                ariaLabel="Unit"
                value={effectiveUnit}
                onChange={(v) => {
                  setUnit(v);
                  setMinText(null);
                  setMaxText(null);
                }}
                options={UNITS.map((u) => ({ value: u.value, label: u.label }))}
              />
            </Field>
          </div>
          {minSeconds != null && maxSeconds != null && minSeconds > maxSeconds && (
            <p className="text-xs text-destructive">“At least” must not exceed “At most”.</p>
          )}
        </>
      );
      break;
    }

    case "variant":
      body = (
        <>
          {attributes.data && eventColumns.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              The log has no stored variants yet. Compute them in the Variants Explorer and switch on “Store in
              event log” (with “store variant id”) to burn a variant column into the log.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Variant column">
                  <SimpleSelect
                    ariaLabel="Variant column"
                    value={variantColumn}
                    onChange={(v) => {
                      setVariantColumn(v);
                      setVariantSelection(new Set());
                      if (countColumn === v) setCountColumn(null);
                    }}
                    placeholder={attributes.loading ? "Loading…" : "Choose a column"}
                    options={eventColumns.map((c) => ({ value: c.name, label: c.name }))}
                  />
                </Field>
                <Field label="Frequency counts">
                  <SimpleSelect
                    ariaLabel="Frequency counted by"
                    value={countColumn ?? ANY}
                    onChange={(v) => setCountColumn(v === ANY ? null : v)}
                    options={[
                      { value: ANY, label: "events" },
                      ...eventColumns
                        .filter((c) => c.name !== variantColumn)
                        .map((c) => ({ value: c.name, label: `distinct ${c.name}` })),
                    ]}
                  />
                </Field>
              </div>
              <Segmented<"top" | "bottom" | "include">
                ariaLabel="Which variants"
                value={variantMode}
                onChange={setVariantMode}
                options={[
                  { value: "top", label: "Most frequent" },
                  { value: "bottom", label: "Least frequent" },
                  { value: "include", label: "Choose" },
                ]}
              />
              {variantMode === "include" ? (
                <CheckList
                  options={variantValues.data?.values ?? []}
                  selected={variantSelection}
                  onChange={setVariantSelection}
                  noun="variants"
                  loading={variantValues.loading}
                  truncated={variantValues.data?.truncated}
                />
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min={1}
                      max={100}
                      step={1}
                      aria-label="Share of variants"
                      value={Math.min(100, Math.max(1, Math.round(numberOrNull(percent) ?? 1)))}
                      onChange={(e) => setPercent(e.target.value)}
                      className="min-w-0 flex-1 accent-[var(--primary)]"
                    />
                    <div className="flex shrink-0 items-center gap-1">
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step="any"
                        value={percent}
                        onChange={(e) => setPercent(e.target.value)}
                        className="h-8 w-20 text-right"
                        aria-label="Percent of variants"
                      />
                      <span className="text-xs text-muted-foreground">%</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {variantKeep
                      ? `Keeps the ${variantKeep.k.toLocaleString()} ${variantMode === "top" ? "most" : "least"} frequent of ${variantKeep.n.toLocaleString()} variants, covering ${variantKeep.covered.toLocaleString()} of ${variantKeep.total.toLocaleString()} ${countColumn ? "executions" : "events"} (${variantKeep.total > 0 ? Math.round((variantKeep.covered / variantKeep.total) * 100) : 0}%).`
                      : variantValues.loading
                        ? "Counting variants…"
                        : "Share of the variants (not of the executions) to keep, ranked by frequency."}
                  </p>
                </div>
              )}
            </>
          )}
        </>
      );
      break;

    case "sql":
      body = (
        <>
          <Field
            label="Objects: WHERE …"
            hint={
              <>
                Over <code>objects</code> (obj_id, obj_type, attributes). Objects that do not match are removed, of
                every type — e.g. <code>obj_type &lt;&gt; 'order' OR TRY_CAST(price AS DOUBLE) &gt; 100</code>.
              </>
            }
          >
            <Textarea
              value={sqlObjects}
              onChange={(e) => setSqlObjects(e.target.value)}
              placeholder="obj_type = 'order'"
              spellCheck={false}
              className="min-h-16 font-mono text-xs"
              aria-label="Objects WHERE clause"
            />
          </Field>
          <Field
            label="Events: WHERE …"
            hint={
              <>
                Over <code>events</code> (event_id, activity, timestamp_unix, attributes). Subqueries on{" "}
                <code>event_object</code>, <code>object_relations</code> and the other tables work too.
              </>
            }
          >
            <Textarea
              value={sqlEvents}
              onChange={(e) => setSqlEvents(e.target.value)}
              placeholder="activity <> 'cancel order'"
              spellCheck={false}
              className="min-h-16 font-mono text-xs"
              aria-label="Events WHERE clause"
            />
          </Field>
        </>
      );
      break;
  }

  // -- the preview line ----------------------------------------------------------
  const share = (p: PreviewPart) => (p.total > 0 ? ` (${Math.round((p.matched / p.total) * 100)}%)` : "");
  let previewLine: React.ReactNode = null;
  if (sizeProblem) {
    previewLine = <span className="text-destructive">{sizeProblem}</span>;
  } else if (preview.error) {
    previewLine = <span className="text-destructive">{preview.error}</span>;
  } else if (preview.loading) {
    previewLine = <span className="text-muted-foreground">Checking…</span>;
  } else if (preview.preview) {
    const parts: string[] = [];
    const o = preview.preview.objects;
    const e = preview.preview.events;
    if (o) {
      const noun = o.object_type ? `objects of type ${o.object_type}` : "objects";
      parts.push(`${o.matched.toLocaleString()} of ${o.total.toLocaleString()} ${noun}${share(o)}`);
    }
    if (e) parts.push(`${e.matched.toLocaleString()} of ${e.total.toLocaleString()} events${share(e)}`);
    previewLine = <span className="text-muted-foreground">Keeps {parts.join(" · ")}</span>;
  } else if (params == null) {
    previewLine = <span className="text-muted-foreground">Complete the filter to see what it keeps.</span>;
  }

  return (
    <>
      <DialogHeader className="border-b border-border px-6 pt-5 pb-4">
        <DialogTitle className="flex items-center gap-2.5 text-base">
          <Icon className="size-[18px] text-primary" />
          {existingRule ? `Edit ${meta.label.toLowerCase()} filter` : `${meta.label} filter`}
        </DialogTitle>
        <DialogDescription className="text-xs">
          {meta.description}. Evaluated on the whole log, before the other filters.
        </DialogDescription>
      </DialogHeader>
      <div className="flex max-h-[min(60vh,560px)] min-w-0 flex-col gap-4 overflow-y-auto px-6 py-4">
        {!fileId ? <p className="text-sm text-muted-foreground">Select an event log first.</p> : body}
      </div>
      <div className="min-h-9 border-t border-border px-6 py-2 text-xs" data-testid="advanced-filter-preview" aria-live="polite">
        {previewLine}
      </div>
      <DialogFooter className="flex-row items-center justify-end gap-2 border-t border-border px-6 py-3">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={!canSubmit}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
