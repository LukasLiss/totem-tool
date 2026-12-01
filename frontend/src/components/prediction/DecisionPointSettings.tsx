import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type PredictionModel = "catboost" | "logistic_regression";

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
  { id: "logistic_regression", label: "Logistic regression" },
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
}: {
  placeId: string;
  objectTypes: string[];
  objectAttributes: string[];
  loadingOptions: boolean;
  settings: PredictionSettings;
  onChange: (settings: PredictionSettings) => void;
}) {
  // Add the feature if it's not chosen yet, remove it if it is
  const toggleFeature = (id: string) => {
    const features = settings.features.includes(id)
      ? settings.features.filter((feature) => feature !== id)
      : [...settings.features, id];
    onChange({ ...settings, features });
  };

  const featureCheckbox = (id: string, label: string) => (
    <label key={id} className="flex cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        className="size-4 accent-primary"
        checked={settings.features.includes(id)}
        onChange={() => toggleFeature(id)}
      />
      {label}
    </label>
  );

  return (
    <section className="mt-4 space-y-4 border-t pt-4">
      <h3 className="font-semibold">
        Decision point <span className="font-mono text-muted-foreground">{placeId}</span>
      </h3>

      <div className="grid gap-6 md:grid-cols-3">
        {/* 1. Features */}
        <div className="space-y-3 md:col-span-2">
          <Label>Features</Label>
          <div className="grid gap-2 sm:grid-cols-2">
            {BASIC_FEATURES.map((feature) => featureCheckbox(feature.id, feature.label))}
          </div>

          <p className="pt-2 text-xs font-medium text-muted-foreground">
            Number of related objects per type
          </p>
          {loadingOptions ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {objectTypes.map((type) => featureCheckbox(`related_count:${type}`, type))}
            </div>
          )}

          <p className="pt-2 text-xs font-medium text-muted-foreground">Object attributes</p>
          {loadingOptions ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : objectAttributes.length === 0 ? (
            <p className="text-sm text-muted-foreground">This event log has no object attributes.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {objectAttributes.map((name) => featureCheckbox(`object_attribute:${name}`, name))}
            </div>
          )}
        </div>

        <div className="space-y-4">
          {/* 2. Model */}
          <div className="space-y-2">
            <Label htmlFor="prediction-classifier">Model</Label>
            <Select
              value={settings.model}
              onValueChange={(value) => onChange({ ...settings, model: value as PredictionModel })}
            >
              <SelectTrigger id="prediction-classifier">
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
          <div className="space-y-2">
            <Label htmlFor="prediction-cutoff">Train / test cut-off date</Label>
            <Input
              id="prediction-cutoff"
              type="date"
              value={settings.cutoffDate}
              onChange={(event) => onChange({ ...settings, cutoffDate: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              Decisions before this date train the model; decisions from this date on test it.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}