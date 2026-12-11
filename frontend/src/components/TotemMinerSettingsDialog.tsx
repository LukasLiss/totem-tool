/**
 * The TOTeM Miner widget's settings popup body: the τ the canvas opens with,
 * beside a draft of the model. It works on a draft of the setting, mounted on
 * every open, and only hands it over on Apply. On the dashboard the τ slider
 * in the canvas' control pill starts there and can still be moved freely.
 */

import React, { useState } from "react";
import { ChartSettingsLayout, SliderRow } from "./sql-widgets/chartSettings";
import TotemModelSketch from "./TotemModelSketch";

const TotemMinerSettingsBody: React.FC<{
  id: string;
  initialTau: number;
  /** Explanation of the draft, the same as in the edit tile. */
  sketchHint: string;
  onApply: (tau: number) => void;
  onCancel: () => void;
}> = ({ id, initialTau, sketchHint, onApply, onCancel }) => {
  const [tau, setTau] = useState(initialTau);

  return (
    <ChartSettingsLayout
      heading="TOTeM Miner settings"
      idPrefix={id}
      onApply={() => onApply(tau)}
      onCancel={onCancel}
      dataTab={
        <div className="space-y-4 text-left">
          <p className="text-sm text-muted-foreground">
            Temporal object type model (TOTeM) discovered from the log: object types and the
            relations between them, with their cardinalities.
          </p>
          <div className="space-y-1">
            <SliderRow
              id={`${id}-tau`}
              label="Starting τ"
              value={tau}
              min={0}
              max={1}
              step={0.01}
              onChange={setTau}
            />
            <p className="text-xs text-muted-foreground">
              The share a relation needs to be shown. The dashboard opens the model at this
              value; the τ slider on the canvas can still change it.
            </p>
          </div>
        </div>
      }
      sketch={<TotemModelSketch className="w-full max-w-xs md:max-w-md" />}
      sketchHint={sketchHint}
    />
  );
};

export default TotemMinerSettingsBody;
