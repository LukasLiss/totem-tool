import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { ChevronDown, Play  } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CutoffPicker } from "./CutoffPicker";
import type { DecisionPointRow, PendingRow } from "./decisionPointRows";


export type PredictionModel = "catboost" | "decision_tree";

/** What the user chose for the focused decision point. */
export type PredictionSettings = {
  /** Ids of the chosen features, e.g. "hour", "related_count:Truck", "object_attribute:weight" */
  features: string[];
  model: PredictionModel;
  /** "YYYY-MM-DD", or "" when not chosen yet */
  cutoffDate: string;
};

const BASIC_FEATURES = [
  { id: "last_activity", label: "Last activity" },
  { id: "num_events", label: "Number of events so far" },
  { id: "time_since_start", label: "Time since the start" },
  { id: "time_since_last_event", label: "Time since the last event" },
  { id: "weekday", label: "Weekday" },
  { id: "hour", label: "Hour" },
];

const MODELS: { id: PredictionModel; label: string }[] = [
  { id: "catboost", label: "Gradient boosting (CatBoost)" },
  { id: "decision_tree", label: "Decision tree (rules on the arcs)" },
];

export const DEFAULT_PREDICTION_SETTINGS: PredictionSettings = {
  features: BASIC_FEATURES.map((feature) => feature.id),
  model: "catboost",
  cutoffDate: "",
};

export function DecisionPointSettings({
  placeId,
  objectTypes,
  objectAttributes,
  loadingOptions,
  settings,
  onChange,
  onTrain,
  rows,
  pending,
  loadingRows,
  rowsError,
  training,
}: {
  placeId: string;
  objectTypes: string[];
  objectAttributes: string[];
  loadingOptions: boolean;
  settings: PredictionSettings;
  onChange: (settings: PredictionSettings) => void;
  onTrain: () => void;
  rows: DecisionPointRow[];
  pending: PendingRow[];
  loadingRows: boolean;
  rowsError: string | null;
  training: boolean;
}) {
  // Add the feature if it's not chosen yet, remove it if it is
  const toggleFeature = (id: string) => {
    const features = settings.features.includes(id)
      ? settings.features.filter((feature) => feature !== id)
      : [...settings.features, id];
    onChange({ ...settings, features });
  };

  // Training needs at least one feature and a date to split train from test
  const canTrain = settings.features.length > 0 && settings.cutoffDate !== "";

  // Objects whose token is in this place with no decision in the log (yet).
  // A Set, because in a loop one object can have two tokens waiting.
  const waitingObjects = new Set(pending.map((row) => row.object_id)).size;

  const featureItem = (id: string, label: string) => (
    <DropdownMenuCheckboxItem
      key={id}
      checked={settings.features.includes(id)}
      onCheckedChange={() => toggleFeature(id)}
      onSelect={(event) => event.preventDefault()} // keep the menu open after ticking
    >
      {label}
    </DropdownMenuCheckboxItem>
  );

  return (
    <section className="mt-4 space-y-4 rounded-lg border bg-muted/50 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">
            Decision point <span className="font-mono text-muted-foreground">{placeId}</span>
          </h3>
          {!loadingRows && !rowsError && (
            <p className="text-sm text-muted-foreground">
              <span className="tabular-nums">{waitingObjects}</span> objects waiting here (no decision
              in the log yet)
            </p>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          onClick={onTrain}
          disabled={!canTrain || training}
          title={canTrain ? undefined : "Choose at least one feature and a cut-off date"}
          className="shrink-0"
        >
          <Play className="h-4 w-4" />
          {training ? "Training…" : "Train model"}
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {/* 1. Features */}
        <div className="space-y-2">
          <Label>Features</Label>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="w-full justify-between bg-background font-normal">
                {settings.features.length === 0
                  ? "Select features"
                  : `${settings.features.length} features selected`}
                <ChevronDown className="size-4 opacity-50" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
              {BASIC_FEATURES.map((feature) => featureItem(feature.id, feature.label))}

              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Number of related objects per type
              </DropdownMenuLabel>
              {loadingOptions ? (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading…</p>
              ) : (
                objectTypes.map((type) => featureItem(`related_count:${type}`, type))
              )}

              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Object attributes
              </DropdownMenuLabel>
              {loadingOptions ? (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading…</p>
              ) : objectAttributes.length === 0 ? (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">No object attributes</p>
              ) : (
                objectAttributes.map((name) => featureItem(`object_attribute:${name}`, name))
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* 2. Model */}
        <div className="space-y-2">
          <Label htmlFor="prediction-classifier">Model</Label>
          <Select
            value={settings.model}
            onValueChange={(value) => onChange({ ...settings, model: value as PredictionModel })}
          >
            <SelectTrigger id="prediction-classifier" className="w-full bg-background">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MODELS.map((model) => (
                <SelectItem key={model.id} value={model.id}>
                  {model.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 3. Cut-off date */}
        {rowsError ? (
          <p className="text-sm text-destructive">{rowsError}</p>
        ) : loadingRows ? (
          <p className="text-sm text-muted-foreground">Finding the decisions at this place…</p>
        ) : (
          <CutoffPicker
            rows={rows}
            pending={pending}
            value={settings.cutoffDate}
            onChange={(cutoffDate) => onChange({ ...settings, cutoffDate })}
          />
        )}
      </div>
    </section>
  );
}