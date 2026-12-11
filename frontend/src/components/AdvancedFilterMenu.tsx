/**
 * The advanced filters of a filter (global bar or a component's local
 * filter): the rules that are set — click to edit, ✕ to remove — followed by
 * the types that can be added, grouped by what they filter.
 *
 * Keeping them in one menu behind a single "More" entry is what keeps the
 * filter bar as short as it was: only the three basic filters get chips of
 * their own.
 */
import { Plus, X } from "lucide-react";
import type { AdvancedFilterType, FilterRule } from "@/contexts/FilterStackContext";
import {
  ADVANCED_FILTER_TYPES,
  ADVANCED_TYPE_META,
  advancedRuleSummary,
  type AdvancedTypeMeta,
} from "@/lib/filterRules";
import { cn } from "@/lib/utils";

const GROUPS: AdvancedTypeMeta["group"][] = ["Objects", "Events", "Custom"];

export function AdvancedFilterMenu({
  rules,
  changedIds,
  onEdit,
  onRemove,
  onAdd,
  disabled = false,
}: {
  /** The advanced rules currently set. */
  rules: FilterRule[];
  /** Rules that differ from what is applied (marked with a dot). */
  changedIds?: Set<string>;
  onEdit: (rule: FilterRule) => void;
  onRemove: (rule: FilterRule) => void;
  onAdd: (type: AdvancedFilterType) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex w-full min-w-0 flex-col text-sm" data-testid="advanced-filter-menu">
      {rules.length > 0 && (
        <div className="flex flex-col gap-0.5 border-b border-border pb-1.5 mb-1.5">
          {rules.map((rule) => {
            const meta = ADVANCED_TYPE_META[rule.type as AdvancedFilterType];
            const Icon = meta.icon;
            const summary = advancedRuleSummary(rule);
            return (
              <div key={rule.id} className="group flex min-w-0 items-center gap-1 rounded-md hover:bg-accent">
                <button
                  type="button"
                  onClick={() => onEdit(rule)}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                  title={`Edit: ${summary}`}
                >
                  <Icon className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate text-xs">{summary}</span>
                  {changedIds?.has(rule.id) && (
                    <span aria-label="Not applied yet" className="size-2 shrink-0 rounded-full bg-amber-500" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(rule)}
                  aria-label={`Remove ${meta.label.toLowerCase()} filter`}
                  title="Remove"
                  className="mr-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {GROUPS.map((group) => (
        <div key={group} className="flex flex-col">
          <div className="px-2 pt-1 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            {group}
          </div>
          {ADVANCED_FILTER_TYPES.filter((t) => ADVANCED_TYPE_META[t].group === group).map((type) => {
            const meta = ADVANCED_TYPE_META[type];
            const Icon = meta.icon;
            return (
              <button
                key={type}
                type="button"
                disabled={disabled}
                onClick={() => onAdd(type)}
                title={meta.description}
                className={cn(
                  "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left",
                  disabled ? "cursor-not-allowed opacity-50" : "hover:bg-accent",
                )}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-xs">{meta.label}</span>
                <Plus className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
