/**
 * Components shared by the SQL-driven dashboard widgets (KPI, bar chart,
 * scatter plot, pie chart): the edit-mode query section with column
 * discovery, column inputs, and view-mode status placeholders. Non-component
 * helpers live in sqlWidgetUtils.ts.
 */

import React from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ExpectedResult } from "@/react_component/SqlQueryEditor";
import type { LinkedQuery } from "@/react_component/sql/linkedQuery";
import { SqlQueryField } from "@/react_component/sql/SqlQueryField";
import { cn } from "@/lib/utils";
import { WidgetStatus } from "@/components/ui/WidgetStatus";
import type { ColumnDiscovery } from "./sqlWidgetUtils";

/* ------------------------------------------------------------------ */
/* Edit-mode pieces                                                    */
/* ------------------------------------------------------------------ */

export function QuerySection({
  widgetId,
  query,
  onQueryChange,
  linkedQuery,
  onLinkChange,
  fileId,
  projectId,
  expectedResult,
  editorTitle,
  discovery,
  growQuery = false,
  className,
  rowLimit,
  onRowLimitChange,
}: {
  widgetId: number;
  query: string;
  onQueryChange: (q: string) => void;
  linkedQuery: LinkedQuery | null;
  onLinkChange: (l: LinkedQuery | null) => void;
  fileId?: number;
  projectId?: number;
  /** What the widget reads from the result; omit when any result is fine. */
  expectedResult?: ExpectedResult | null;
  editorTitle: string;
  discovery: ColumnDiscovery;
  /** let the query box grow to the whole query (see SqlQueryField `grow`) */
  growQuery?: boolean;
  className?: string;
  /** rows per page for the SQL editor's page selector (see SqlQueryField) */
  rowLimit?: number;
  onRowLimitChange?: (rowLimit: number) => void;
}) {
  return (
    <div className={cn("grid gap-2", className)}>
      <div className="flex items-center justify-between">
        <Label htmlFor={`sql-widget-query-${widgetId}`}>SQL query</Label>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 gap-1.5 px-2 text-xs"
          onClick={() => void discovery.discover()}
          disabled={discovery.loading}
        >
          <RefreshCw className={cn("size-3", discovery.loading && "animate-spin")} />
          Detect columns
        </Button>
      </div>
      <SqlQueryField
        id={`sql-widget-query-${widgetId}`}
        value={query}
        onChange={onQueryChange}
        linkedQuery={linkedQuery}
        onLinkChange={onLinkChange}
        fileId={fileId}
        projectId={projectId}
        expectedResult={expectedResult ?? null}
        editorTitle={editorTitle}
        grow={growQuery}
        // A result run in the SQL editor fills in the columns without querying again.
        onRunResult={(result, q, link) => discovery.accept(result, q, link?.id)}
        rowLimit={rowLimit}
        onRowLimitChange={onRowLimitChange}
      />
      {expectedResult?.description && (
        <p className="text-xs text-muted-foreground">{expectedResult.description}</p>
      )}
      {discovery.error && (
        <p className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertCircle className="size-3.5" /> {discovery.error}
        </p>
      )}
      {discovery.columns.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Columns: <span className="font-mono">{discovery.columns.join(", ")}</span>
        </p>
      )}
    </div>
  );
}

export function ColumnInput({
  id,
  label,
  value,
  onChange,
  columns,
  placeholder,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  columns: string[];
  placeholder?: string;
  hint?: string;
}) {
  const listId = `${id}-columns`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        list={columns.length ? listId : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? (columns[0] ? `e.g. ${columns[0]}` : "column name")}
        className="font-mono text-xs"
      />
      {columns.length > 0 && (
        <datalist id={listId}>
          {columns.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      )}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** A row of mutually exclusive options drawn as one connected strip. */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn("inline-flex rounded-md border bg-muted/40 p-0.5", disabled && "opacity-50")}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors",
            value === option.value
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground"
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* View-mode pieces                                                    */
/* ------------------------------------------------------------------ */

// The header row of the chart widgets: WidgetHeader (components/ui/WidgetTitle),
// always shown, also without a title, so the filters stay reachable.

// A chart's status in its content area: the shared quiet status (WidgetStatus).
export function WidgetMessage({
  children,
  tone = "muted",
}: {
  children: React.ReactNode;
  tone?: "muted" | "error";
}) {
  return tone === "error" ? (
    <WidgetStatus kind="error" message={children} />
  ) : (
    <WidgetStatus kind="empty" message={children} />
  );
}

// A chart's query running (the SQL widgets' data request).
export function WidgetQueryRunning({ fileId }: { fileId?: number | string | null }) {
  return <WidgetStatus kind="running" label="Running the query…" fileId={fileId} urlIncludes="/execute_query/" />;
}
