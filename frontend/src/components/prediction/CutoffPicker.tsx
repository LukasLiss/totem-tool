import { useEffect, useMemo } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  type DecisionPointRow,
  type PendingRow,
  allowedCutoffs,
  clampDay,
  sortedArrivals,
  splitAtCutoff,
} from "./decisionPointRows";

// Show "YYYY-MM-DD" in the user's date format, without shifting the day
const formatDay = (day: string) => new Date(day).toLocaleDateString(undefined, { timeZone: "UTC" });

export function CutoffPicker({
  rows,
  pending,
  value,
  onChange,
}: {
  rows: DecisionPointRow[];
  pending: PendingRow[];
  value: string; // "YYYY-MM-DD", "" = not set yet
  onChange: (cutoff: string) => void;
}) {
  const arrivals = useMemo(() => sortedArrivals(rows), [rows]);
  const allowed = useMemo(() => (arrivals.length > 0 ? allowedCutoffs(arrivals) : null), [arrivals]);
  const split = useMemo(() => (value ? splitAtCutoff(rows, pending, value) : null), [rows, pending, value]);

  // No cut-off yet: start at the suggested day
  useEffect(() => {
    if (value === "" && allowed) onChange(allowed.suggested);
  }, [value, allowed, onChange]);

  if (!allowed) {
    return (
      <div className="space-y-2">
        <Label>Train / test cut-off date</Label>
        <p className="text-sm text-muted-foreground">No objects reached this decision point.</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <Label htmlFor="prediction-cutoff">Train / test cut-off date</Label>
      <Input
        id="prediction-cutoff"
        type="date"
        className="bg-background"
        min={allowed.min}
        max={allowed.max}
        value={value}
        onChange={(event) => {
          // Ignore clearing the field; keep a typed date inside the limits
          if (event.target.value) onChange(clampDay(event.target.value, allowed.min, allowed.max));
        }}
      />
      <p className="text-xs text-muted-foreground">
        Between {formatDay(allowed.min)} and {formatDay(allowed.max)}, so 60–90% of the rows
        train the model. Suggested: {formatDay(allowed.suggested)}.
      </p>

      {split && (
        <ul className="space-y-0.5 text-sm">
          <li>
            <span className="font-medium tabular-nums">{split.train}</span> training rows
          </li>
          <li>
            <span className="font-medium tabular-nums">{split.test}</span> test rows
          </li>
          <li className="text-muted-foreground">
            <span className="tabular-nums">{split.runningObjects}</span> objects still running at the
            cut-off (left out)
          </li>
        </ul>
      )}
    </div>
  );
}