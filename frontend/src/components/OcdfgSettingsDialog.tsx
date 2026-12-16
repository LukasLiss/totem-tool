/**
 * The OCDFG widgets' settings popup body (OCDFG and OCDFG with variants):
 * the settings their edit forms always had beside a draft of the graph. It
 * works on a draft of the settings, mounted on every open, and only hands it
 * over on Apply.
 *
 * The map style decides what is offered: the settings both styles read
 * (shared: changed under one style, the other follows), then those of the
 * chosen style only. The flow direction set here is the one the widget opens
 * with (lanes only; the metro map always runs top to bottom). All but the
 * direction are layout options: set here or in the layout panel of the
 * widget's toolbar, they are stored with the widget either way, like the
 * rest of the layout.
 */

import React, { useState } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ASPECT_BY_KEY, MAP_STYLES } from "@/react_component/ocdfg-layout/options";
import type { MapStyle, MetroWidthScope } from "@/react_component/ocdfg-layout/types";
import { ChartSettingsLayout } from "./sql-widgets/chartSettings";
import { SegmentedControl } from "./sql-widgets/shared";
import OcdfgSketch from "./OcdfgSketch";

const LAYOUT_DIRECTION_OPTIONS: readonly { value: "TB" | "LR"; label: string }[] = [
  { value: "TB", label: "Top to Bottom" },
  { value: "LR", label: "Left to Right" },
];

const MAP_STYLE_OPTIONS = MAP_STYLES.map(({ value, label }) => ({ value, label }));

const WIDTH_SCOPE_OPTIONS: readonly { value: MetroWidthScope; label: string }[] = [
  { value: "type", label: "Per type" },
  { value: "map", label: "Whole map" },
];

/** The layout panel's explanation of the chosen value. */
const hintOf = (key: "metroWidthScope", value: string) =>
  ASPECT_BY_KEY[key]?.choices.find((c) => c.value === value)?.hint;

export type OcdfgSettings = {
  showControls: boolean;
  initialInteractionLocked: boolean;
  layoutDirection: "TB" | "LR";
  /** The layout options' map style: lanes or metro map. */
  mapStyle: MapStyle;
  /** "Show frequencies" of the layout options (both styles). */
  showFrequencies: boolean;
  /** "Frequency labels on arcs" of the layout options (lanes). */
  frequencyLabels: boolean;
  /** "Line width scale" of the layout options (metro). */
  metroWidthScope: MetroWidthScope;
};

/** A small heading over a group of settings. */
const GroupHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="pt-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{children}</p>
);

const OcdfgSettingsBody: React.FC<{
  id: string;
  heading: string;
  /** The widget's one-line description at the top of the form. */
  description: string;
  initial: OcdfgSettings;
  /** Explanation of the draft, the same as in the edit tile. */
  sketchHint: string;
  onApply: (settings: OcdfgSettings) => void;
  onCancel: () => void;
}> = ({ id, heading, description, initial, sketchHint, onApply, onCancel }) => {
  const [settings, setSettings] = useState<OcdfgSettings>(initial);
  const set = <K extends keyof OcdfgSettings>(key: K) => (value: OcdfgSettings[K]) =>
    setSettings((prev) => ({ ...prev, [key]: value }));
  const s = settings;
  const metro = s.mapStyle === "metro";
  const toggle = (key: "showControls" | "initialInteractionLocked" | "showFrequencies" | "frequencyLabels", label: string, hint?: string) => (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <Label htmlFor={`${id}-${key}`}>{label}</Label>
        <Switch id={`${id}-${key}`} checked={s[key]} onCheckedChange={set(key)} />
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );

  return (
    <ChartSettingsLayout
      heading={heading}
      idPrefix={id}
      onApply={() => onApply(settings)}
      onCancel={onCancel}
      dataTab={
        <div className="space-y-4 text-left">
          <p className="text-sm text-muted-foreground">{description}</p>
          {toggle("showControls", "Show Controls Panel")}
          {toggle("initialInteractionLocked", "Lock Interactions Initially")}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Map style</Label>
              <SegmentedControl<MapStyle> ariaLabel="Map style" value={s.mapStyle} options={MAP_STYLE_OPTIONS} onChange={set("mapStyle")} />
            </div>
            <p className="text-xs text-muted-foreground">
              {MAP_STYLES.find((st) => st.value === s.mapStyle)?.hint} Viewers can switch it in the
              widget&apos;s top right; that is stored with this widget too.
            </p>
          </div>

          <GroupHeading>Both styles</GroupHeading>
          {toggle("showFrequencies", "Show frequencies")}

          {metro ? (
            <>
              <GroupHeading>Metro map</GroupHeading>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <Label>Line width scale</Label>
                  <SegmentedControl<MetroWidthScope> ariaLabel="Line width scale" value={s.metroWidthScope} options={WIDTH_SCOPE_OPTIONS} onChange={set("metroWidthScope")} />
                </div>
                <p className="text-xs text-muted-foreground">{hintOf("metroWidthScope", s.metroWidthScope)}</p>
              </div>
              <p className="text-xs text-muted-foreground">The metro map always runs top to bottom.</p>
            </>
          ) : (
            <>
              <GroupHeading>Lanes</GroupHeading>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Flow direction</Label>
                  <SegmentedControl<"TB" | "LR"> ariaLabel="Flow direction" value={s.layoutDirection} options={LAYOUT_DIRECTION_OPTIONS} onChange={set("layoutDirection")} />
                </div>
                <p className="text-xs text-muted-foreground">
                  The direction the graph opens with. Changing it in the layout panel of the
                  widget&apos;s toolbar applies while the dashboard is open; the next time the
                  graph is shown, it starts in this direction again.
                </p>
              </div>
              {toggle("frequencyLabels", "Frequency labels on arcs")}
            </>
          )}
          <p className="text-xs text-muted-foreground">
            These can also be changed in the layout panel of the widget&apos;s toolbar. The rest of
            the layout is changed there and stored with this widget.
          </p>
        </div>
      }
      sketch={
        <OcdfgSketch
          mapStyle={s.mapStyle}
          layoutDirection={s.layoutDirection}
          showControls={s.showControls}
          interactionLocked={s.initialInteractionLocked}
          showFrequencies={s.showFrequencies}
          frequencyLabels={s.frequencyLabels}
          className="w-full max-w-xs md:max-w-md"
        />
      }
      sketchHint={sketchHint}
    />
  );
};

export default OcdfgSettingsBody;
