import { useEffect, useState } from "react";
import { Boxes, Plus, Search, X } from "lucide-react";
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
import type {
  DurationUnit,
  ObjectCondition,
  ObjectConditionKind,
} from "@/contexts/FilterStackContext";
import {
  CONDITION_KINDS,
  DURATION_UNIT_SECONDS,
  conditionProblem,
  newCondition,
} from "@/lib/objectConditions";

type OptionItem = { name: string; count: number };

function parseBound(raw: string, factor: number, integer: boolean): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  const value = n * factor;
  return integer ? Math.round(value) : value;
}

function showBound(value: number | null, factor: number): string {
  if (value == null) return "";
  const n = value / factor;
  return String(Number.isInteger(n) ? n : Number(n.toFixed(4)));
}

function BoundInputs({
  id,
  min,
  max,
  factor,
  integer,
  onChange,
}: {
  id: string;
  min: number | null;
  max: number | null;
  factor: number;
  integer: boolean;
  onChange: (min: number | null, max: number | null) => void;
}) {
  // Typed text is kept locally so "1." or an emptied field don't get
  // normalised away mid-edit; the parsed value goes up on every change.
  const [minText, setMinText] = useState(() => showBound(min, factor));
  const [maxText, setMaxText] = useState(() => showBound(max, factor));
  useEffect(() => {
    setMinText(showBound(min, factor));
    setMaxText(showBound(max, factor));
    // Only a unit change re-renders the stored values in the new unit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [factor]);

  return (
    <div className="flex flex-wrap gap-3">
      {(["min", "max"] as const).map((which) => (
        <div key={which} className="flex min-w-[110px] flex-1 flex-col gap-1.5">
          <Label htmlFor={`${id}-${which}`} className="text-xs text-muted-foreground">
            {which === "min" ? "At least" : "At most"}
          </Label>
          <Input
            id={`${id}-${which}`}
            type="number"
            inputMode="decimal"
            min={0}
            step={integer ? 1 : "any"}
            placeholder="No limit"
            value={which === "min" ? minText : maxText}
            onChange={(e) => {
              const text = e.target.value;
              if (which === "min") {
                setMinText(text);
                onChange(parseBound(text, factor, integer), max);
              } else {
                setMaxText(text);
                onChange(min, parseBound(text, factor, integer));
              }
            }}
          />
        </div>
      ))}
    </div>
  );
}

function ActivityPicker({
  id,
  label,
  options,
  selected,
  onChange,
}: {
  id: string;
  label: string;
  options: OptionItem[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const chosen = new Set(selected);
  const shown = search
    ? options.filter((o) => o.name.toLowerCase().includes(search.toLowerCase()))
    : options;

  function toggle(name: string) {
    onChange(chosen.has(name) ? selected.filter((s) => s !== name) : [...selected, name]);
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
        {selected.length > 0 && (
          <button
            type="button"
            className="text-xs text-muted-foreground underline-offset-2 hover:underline"
            onClick={() => onChange([])}
          >
            Clear ({selected.length})
          </button>
        )}
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          id={id}
          placeholder="Search activities…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 pl-8 text-sm"
        />
      </div>
      <div className="max-h-[128px] overflow-y-auto rounded-md border" role="listbox" aria-multiselectable="true">
        {shown.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {options.length === 0 ? "No activities in this log." : `No matches for "${search}".`}
          </p>
        ) : (
          shown.map((opt) => {
            const on = chosen.has(opt.name);
            return (
              <button
                key={opt.name}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => toggle(opt.name)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              >
                <span
                  aria-hidden
                  className={`flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border ${on ? "border-primary bg-primary text-primary-foreground" : "border-input"}`}
                >
                  {on && (
                    <svg width="8" height="6" viewBox="0 0 10 8" fill="none">
                      <path d="M1 4L3.5 6.5L9 1" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{opt.name}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{opt.count.toLocaleString()}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function ActivitySelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: OptionItem[];
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex min-w-[140px] flex-1 flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder="Choose activity" />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.name} value={o.name}>{o.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ConditionEditor({
  id,
  condition,
  activities,
  onChange,
}: {
  id: string;
  condition: ObjectCondition;
  activities: OptionItem[];
  onChange: (c: ObjectCondition) => void;
}) {
  const c = condition;
  switch (c.kind) {
    case "duration":
      return (
        <div className="flex flex-col gap-3">
          <BoundInputs
            id={id}
            min={c.min}
            max={c.max}
            factor={DURATION_UNIT_SECONDS[c.unit]}
            integer={false}
            onChange={(min, max) => onChange({ ...c, min, max })}
          />
          <div className="flex items-center gap-2">
            <Label htmlFor={`${id}-unit`} className="text-xs text-muted-foreground">Unit</Label>
            <Select
              value={c.unit}
              onValueChange={(unit) => {
                // Keep the typed numbers, reading them in the new unit.
                const ratio = DURATION_UNIT_SECONDS[unit as DurationUnit] / DURATION_UNIT_SECONDS[c.unit];
                onChange({
                  ...c,
                  unit: unit as DurationUnit,
                  min: c.min == null ? null : c.min * ratio,
                  max: c.max == null ? null : c.max * ratio,
                });
              }}
            >
              <SelectTrigger id={`${id}-unit`} size="sm" className="w-[110px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="minutes">minutes</SelectItem>
                <SelectItem value="hours">hours</SelectItem>
                <SelectItem value="days">days</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      );
    case "event_count":
      return (
        <BoundInputs
          id={id}
          min={c.min}
          max={c.max}
          factor={1}
          integer
          onChange={(min, max) => onChange({ ...c, min, max })}
        />
      );
    case "activity":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Label htmlFor={`${id}-mode`} className="text-xs text-muted-foreground">Keep objects that</Label>
            <Select value={c.mode} onValueChange={(mode) => onChange({ ...c, mode: mode as typeof c.mode })}>
              <SelectTrigger id={`${id}-mode`} size="sm" className="w-[150px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">have any of</SelectItem>
                <SelectItem value="all">have all of</SelectItem>
                <SelectItem value="none">have none of</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <ActivityPicker
            id={`${id}-acts`}
            label="Activities"
            options={activities}
            selected={c.activities}
            onChange={(acts) => onChange({ ...c, activities: acts })}
          />
        </div>
      );
    case "endpoints":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <ActivityPicker
            id={`${id}-start`}
            label="First activity is one of"
            options={activities}
            selected={c.start}
            onChange={(start) => onChange({ ...c, start })}
          />
          <ActivityPicker
            id={`${id}-end`}
            label="Last activity is one of"
            options={activities}
            selected={c.end}
            onChange={(end) => onChange({ ...c, end })}
          />
        </div>
      );
    case "follows":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Label htmlFor={`${id}-neg`} className="text-xs text-muted-foreground">Keep objects where it</Label>
            <Select
              value={c.negate ? "never" : "happens"}
              onValueChange={(v) => onChange({ ...c, negate: v === "never" })}
            >
              <SelectTrigger id={`${id}-neg`} size="sm" className="w-[150px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="happens">happens</SelectItem>
                <SelectItem value="never">never happens</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <ActivitySelect id={`${id}-from`} label="Activity" value={c.from} options={activities} onChange={(from) => onChange({ ...c, from })} />
            <span aria-hidden className="pb-2 text-muted-foreground">→</span>
            <ActivitySelect id={`${id}-to`} label="Directly followed by" value={c.to} options={activities} onChange={(to) => onChange({ ...c, to })} />
          </div>
        </div>
      );
  }
}

export function ObjectConditionsDialog({
  open,
  onClose,
  existing,
  objectTypes,
  activities,
  hasFile,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  existing: ObjectCondition[] | undefined;
  objectTypes: OptionItem[];
  activities: OptionItem[];
  hasFile: boolean;
  onSubmit: (rules: ObjectCondition[]) => void;
}) {
  const [drafts, setDrafts] = useState<ObjectCondition[]>([]);
  // Stable keys for the cards; conditions have no ids of their own.
  const [keys, setKeys] = useState<number[]>([]);
  const [nextKey, setNextKey] = useState(0);

  useEffect(() => {
    if (!open) return;
    const initial = existing ?? [];
    setDrafts(initial);
    setKeys(initial.map((_, i) => i));
    setNextKey(initial.length);
  }, [open, existing]);

  function add(kind: ObjectConditionKind) {
    const type = drafts[drafts.length - 1]?.object_type ?? objectTypes[0]?.name ?? "";
    setDrafts((d) => [...d, newCondition(kind, type)]);
    setKeys((k) => [...k, nextKey]);
    setNextKey((n) => n + 1);
  }

  function update(index: number, c: ObjectCondition) {
    setDrafts((d) => d.map((old, i) => (i === index ? c : old)));
  }

  function remove(index: number) {
    setDrafts((d) => d.filter((_, i) => i !== index));
    setKeys((k) => k.filter((_, i) => i !== index));
  }

  const incomplete = drafts.some((c) => conditionProblem(c) !== null);
  const unchanged = JSON.stringify(drafts) === JSON.stringify(existing ?? []);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] gap-0 p-0 sm:max-w-[560px]">
        <DialogHeader className="border-b px-6 pb-4 pt-5">
          <DialogTitle className="flex items-center gap-2.5 text-base">
            <Boxes className="size-[18px] text-primary" />
            Object Conditions
          </DialogTitle>
          <DialogDescription className="text-xs">
            Keep only the objects that meet every condition. A condition checks objects of its own
            type against their full history; a rejected object is removed with all of its events.
          </DialogDescription>
        </DialogHeader>

        <div className="flex max-h-[min(60svh,560px)] flex-col gap-3 overflow-y-auto px-6 py-4">
          {!hasFile ? (
            <p className="text-sm text-muted-foreground">Select an event log first to add object conditions.</p>
          ) : (
            <>
              {drafts.length === 0 && (
                <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                  No conditions yet. Add one below — for example, only orders that took longer than 10 days.
                </p>
              )}

              {drafts.map((c, i) => {
                const id = `oc-${keys[i]}`;
                const problem = conditionProblem(c);
                const meta = CONDITION_KINDS.find((k) => k.kind === c.kind)!;
                return (
                  <section key={keys[i]} aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-lg border p-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 id={`${id}-title`} className="text-sm font-semibold">{meta.label}</h3>
                      <span className="text-xs text-muted-foreground">for</span>
                      <Select value={c.object_type} onValueChange={(t) => update(i, { ...c, object_type: t })}>
                        <SelectTrigger id={`${id}-type`} size="sm" aria-label="Object type" className="min-w-[120px] max-w-[200px]">
                          <SelectValue placeholder="Object type" />
                        </SelectTrigger>
                        <SelectContent>
                          {objectTypes.map((o) => (
                            <SelectItem key={o.name} value={o.name}>{o.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="ml-auto size-7"
                        aria-label={`Remove ${meta.label} condition`}
                        onClick={() => remove(i)}
                      >
                        <X className="size-4" />
                      </Button>
                    </div>
                    <ConditionEditor id={id} condition={c} activities={activities} onChange={(next) => update(i, next)} />
                    {problem && <p className="text-xs text-destructive">{problem}</p>}
                  </section>
                );
              })}

              <div className="flex flex-col gap-2 pt-1">
                <span className="text-xs font-medium text-muted-foreground">Add a condition</span>
                <div className="flex flex-wrap gap-2">
                  {CONDITION_KINDS.map(({ kind, label, hint }) => (
                    <Button
                      key={kind}
                      type="button"
                      variant="outline"
                      size="sm"
                      title={hint}
                      disabled={objectTypes.length === 0}
                      onClick={() => add(kind)}
                    >
                      <Plus className="size-3.5" />
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        <DialogFooter className="flex-row items-center justify-between border-t px-6 py-3 sm:justify-between">
          <Button
            variant="ghost"
            className="px-1 text-sm"
            disabled={drafts.length === 0}
            onClick={() => { setDrafts([]); setKeys([]); }}
          >
            Remove all
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button
              disabled={!hasFile || incomplete || unchanged}
              title={incomplete ? "Complete or remove the highlighted conditions" : undefined}
              onClick={() => { onSubmit(drafts); onClose(); }}
            >
              Done
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
