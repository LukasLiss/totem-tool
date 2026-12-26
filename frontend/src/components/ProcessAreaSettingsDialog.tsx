/**
 * The process area widget's settings popup body: the discovery algorithm and,
 * for the advanced one, its five parameters (the settings the edit form
 * always had) beside a draft of the visualizer. It works on a draft of the
 * settings, mounted on every open, and only hands it over on Apply.
 */

import React, { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ProjectAsset } from "@/api/assetsApi";
import {
  PROCESS_AREA_ALGORITHM_LABELS,
  PROCESS_AREA_PARAM_RANGES,
  type ProcessAreaAlgorithm,
  type ProcessAreaParams,
} from "@/react_component/processAreaParams";
import {
  PROCESS_AREA_DETAIL_MODEL_LABELS,
  type ProcessAreaDetailModel,
} from "@/react_component/process-area/detailModel";
import { ChartSettingsLayout, SliderRow } from "./sql-widgets/chartSettings";
import ProcessAreaSketch from "./ProcessAreaSketch";

const PROCESS_AREA_PARAM_FIELDS: Array<{
  nodeKey: 'w_temporal' | 'w_cardinality' | 'w_divergence' | 'alpha' | 'beta';
  paramKey: keyof ProcessAreaParams;
  label: string;
}> = [
  { nodeKey: 'w_temporal', paramKey: 'wTemporal', label: 'Temporal weight' },
  { nodeKey: 'w_cardinality', paramKey: 'wCardinality', label: 'Cardinality weight' },
  { nodeKey: 'w_divergence', paramKey: 'wDivergence', label: 'Divergence weight' },
  { nodeKey: 'alpha', paramKey: 'alpha', label: 'Separation (α)' },
  { nodeKey: 'beta', paramKey: 'beta', label: 'Cohesion (β)' },
];

type ProcessAreaSettings = {
  algorithm: ProcessAreaAlgorithm;
  params: ProcessAreaParams;
  /** Stored composition to show; null = the discovered process areas. */
  compositionAssetId: number | null;
  /** The model opened process areas show. */
  detailModel: ProcessAreaDetailModel;
};

const ProcessAreaSettingsBody: React.FC<{
  id: string;
  initial: ProcessAreaSettings;
  /** Process-area compositions stored in the project assets. */
  storedCompositions: Pick<ProjectAsset, "id" | "name">[];
  /** Explanation of the draft, the same as in the edit tile. */
  sketchHint: string;
  onApply: (settings: ProcessAreaSettings) => void;
  onCancel: () => void;
}> = ({ id, initial, storedCompositions, sketchHint, onApply, onCancel }) => {
  const [algorithm, setAlgorithm] = useState(initial.algorithm);
  const [params, setParams] = useState(initial.params);
  const [compositionAssetId, setCompositionAssetId] = useState(initial.compositionAssetId);
  const [detailModel, setDetailModel] = useState(initial.detailModel);

  return (
    <ChartSettingsLayout
      heading="Process area settings"
      idPrefix={id}
      onApply={() => onApply({ algorithm, params, compositionAssetId, detailModel })}
      onCancel={onCancel}
      dataTab={
        <div className="space-y-4 text-left">
          <p className="text-sm text-muted-foreground">
            The Process Area visualizes the object-type hierarchy of your event log.
            Select an event log file to see the visualization.
          </p>
          <div className="space-y-2">
            <Label htmlFor={`${id}-composition`}>Shown process areas</Label>
            <Select
              value={compositionAssetId === null ? 'discovered' : String(compositionAssetId)}
              onValueChange={(value) =>
                setCompositionAssetId(value === 'discovered' ? null : Number(value))
              }
            >
              <SelectTrigger id={`${id}-composition`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="discovered">Discovered (algorithm below)</SelectItem>
                {storedCompositions.map((asset) => (
                  <SelectItem key={asset.id} value={String(asset.id)}>
                    {asset.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Compositions are adjusted with “Adjust” in view mode and stored in the project assets.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-detail-model`}>Model in opened process areas</Label>
            <Select
              value={detailModel}
              onValueChange={(value) => setDetailModel(value as ProcessAreaDetailModel)}
            >
              <SelectTrigger id={`${id}-detail-model`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PROCESS_AREA_DETAIL_MODEL_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between">
            <Label>Discovery algorithm</Label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="w-[240px] justify-between font-normal">
                  <span className="truncate">{PROCESS_AREA_ALGORITHM_LABELS[algorithm]}</span>
                  <ChevronDown className="h-4 w-4 opacity-50" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-[240px]">
                <DropdownMenuRadioGroup
                  value={algorithm}
                  onValueChange={(value) => setAlgorithm(value as ProcessAreaAlgorithm)}
                >
                  {(Object.keys(PROCESS_AREA_ALGORITHM_LABELS) as ProcessAreaAlgorithm[]).map(
                    (value) => (
                      <DropdownMenuRadioItem key={value} value={value}>
                        {PROCESS_AREA_ALGORITHM_LABELS[value]}
                      </DropdownMenuRadioItem>
                    ),
                  )}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {algorithm === 'advanced' &&
            PROCESS_AREA_PARAM_FIELDS.map(({ nodeKey, paramKey, label }) => (
              <SliderRow
                key={nodeKey}
                id={`${id}-${nodeKey}`}
                label={label}
                value={params[paramKey]}
                {...PROCESS_AREA_PARAM_RANGES[paramKey]}
                onChange={(next) => setParams({ ...params, [paramKey]: next })}
              />
            ))}
        </div>
      }
      sketch={<ProcessAreaSketch className="w-full max-w-xs md:max-w-md" />}
      sketchHint={sketchHint}
    />
  );
};

export default ProcessAreaSettingsBody;
