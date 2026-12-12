import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useContext, useEffect, useState, useMemo } from "react";
import { FileText } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";
import { DashboardContext } from "@/contexts/DashboardContext";
import { useModelAssetSelection } from "./useModelAssetSelection";
import { OcpnModelViewer } from "./OcpnModelViewer";
import { useFeatureOptions } from "./useFeatureOptions";
import { DecisionPointSettings, DEFAULT_PREDICTION_SETTINGS, type PredictionSettings } from "./DecisionPointSettings";
import { parseOcpnModelFile } from "@/editors/shared/model-types";
import { useDecisionPointRows } from "./useDecisionPointRows";
import { useDecisionPointTraining } from "./useDecisionPointTraining";
import { DecisionPointResults } from "./DecisionPointResults";
import type { ArcRules } from "./RuleArcEdge";
import type { DecisionRule } from "@/api/decisionPointApi";

const CANVAS_HEIGHT_CLASS = "h-[min(700px,70svh)]";

export function PredictionView() {
  const { selectedFile } = useContext(SelectedFileContext);
  const { setViewMode } = useContext(DashboardContext);
  const projectId = selectedFile?.project;
  const eventLogName = selectedFile?.file?.split("/").pop();
  const { models, selectedModelId, setSelectedModelId, selectedModel, loading } = useModelAssetSelection(projectId);
  const [focusedPlaceId, setFocusedPlaceId] = useState<string | null>(null);
  const [settings, setSettings] = useState<PredictionSettings>(DEFAULT_PREDICTION_SETTINGS);
  const focusedObjectType = useMemo(() => {
    if (!selectedModel || !focusedPlaceId) return undefined;
    const parsed = parseOcpnModelFile(selectedModel.content_json);
    if (parsed.ok === false) return undefined;
    return parsed.model.places.find((place) => place.id === focusedPlaceId)?.objectType;
  }, [selectedModel, focusedPlaceId]);
  const featureOptions = useFeatureOptions(selectedFile?.id, focusedObjectType);
  const decisionRows = useDecisionPointRows(selectedFile?.id, selectedModel?.id, focusedPlaceId);
  const training = useDecisionPointTraining(selectedFile?.id, selectedModel?.id, focusedPlaceId);
  const arcRules = useMemo((): ArcRules | undefined => {
    const result = training.result;
    if (!result?.rules) return undefined; // CatBoost, or not trained yet
    const byTransition: Record<string, DecisionRule[]> = {};
    for (const [branch, transitionId] of Object.entries(result.branch_transitions)) {
      byTransition[transitionId] = result.rules.filter((rule) => rule.branch === branch);
    }
    return { placeId: result.place_id, byTransition };
  }, [training.result]);


  // Another decision point has other dates: start again from the suggested cut-off
  useEffect(() => {
    setSettings((current) => ({ ...current, cutoffDate: "" }));
  }, [focusedPlaceId]);

  // Another decision point may have another type: drop the old type's attributes
  useEffect(() => {
    setSettings((current) => ({
      ...current,
      features: current.features.filter((f) => !f.startsWith("object_attribute:")),
    }));
  }, [focusedObjectType]);

  // Another model (or project) means the old decision point no longer exists
  useEffect(() => {
    setFocusedPlaceId(null);
  }, [selectedModelId]);

  return (
    <div className="flex flex-col md:min-h-full">
      <div className="flex-1 flex justify-center p-4 pt-4">
        <div className="w-full min-w-0 max-w-7xl">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>Decision Point and Outcome Prediction</CardTitle>
              </div>
            <CardDescription>
              Predictions for the object-centric event log
            </CardDescription>
            
            <div className="grid gap-4 pt-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label>Event log</Label>
                <div className="flex h-9 items-center gap-2 rounded-md border bg-background px-3 text-sm">
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{eventLogName ?? "No event log selected"}</span>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="prediction-model">OC Petri Net</Label>
                {!projectId ? (
                  <Select disabled>
                    <SelectTrigger id="prediction-model">
                      <SelectValue placeholder="Select an event log first" />
                    </SelectTrigger>
                  </Select>
                ) : loading ? (
                  <div className="flex h-9 items-center rounded-md border px-3 text-sm text-muted-foreground">
                    Loading models…
                  </div>
                ) : models.length === 0 ? (
                  <div className="flex h-9 items-center gap-2 rounded-md border border-dashed px-3 text-sm text-muted-foreground">
                    No OC Petri Nets saved in this project.
                    <Button variant="outline" size="sm" className="ml-auto h-7"
                      onClick={() => setViewMode({ type: "modelAssets" })}>
                      Model Assets
                    </Button>
                  </div>
                ) : (
                  <Select value={selectedModelId} onValueChange={setSelectedModelId}>
                    <SelectTrigger id="prediction-model">
                      <SelectValue placeholder="Select a saved OC Petri Net" />
                    </SelectTrigger>
                    <SelectContent>
                      {models.map((model) => (
                        <SelectItem key={model.id} value={String(model.id)}>
                          {model.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>
            {selectedModel && focusedPlaceId && (
              <>
                <DecisionPointSettings
                  placeId={focusedPlaceId}
                  objectTypes={featureOptions.objectTypes}
                  objectAttributes={featureOptions.objectAttributes}
                  loadingOptions={featureOptions.loading}
                  settings={settings}
                  onChange={setSettings}
                  onTrain={() => training.train(settings.model, settings.features, settings.cutoffDate)}
                  rows={decisionRows.rows}
                  pending={decisionRows.pending}
                  loadingRows={decisionRows.loading}
                  rowsError={decisionRows.error}
                  training={training.loading}
                />
                {training.error && <p className="mt-2 text-sm text-destructive">{training.error}</p>}
                {training.result && <DecisionPointResults result={training.result} />}
              </>
            )}

          </CardHeader>
            <CardContent className={`${CANVAS_HEIGHT_CLASS} p-0`}>
                {selectedModel ? (
                  <OcpnModelViewer 
                    key={selectedModel.id} 
                    model={selectedModel.content_json} 
                    highlightDecisionPoints 
                    onDecisionPointFocus={setFocusedPlaceId}
                    arcRules={arcRules}/>
                ) : (
                  <div className="h-full w-full flex items-center justify-center border-t border-dashed text-muted-foreground">
                    Choose an OC Petri Net to show it here
                  </div>
                )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}