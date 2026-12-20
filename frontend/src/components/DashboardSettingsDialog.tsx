/**
 * Settings of the dashboard itself (not of a widget), opened from the edit
 * mode's bar: whether the graph widgets' control pills and legends start
 * collapsed, and whether the widgets' filter pills only show on hover. Works on a draft and stores it on Apply, right away — it is not
 * part of the layout that Save stores.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { DashboardSettings } from "@/api/dashboardApi";

function SettingsBody({
  initial,
  onApply,
  onCancel,
}: {
  initial: DashboardSettings;
  onApply: (settings: DashboardSettings) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [pillsCollapsed, setPillsCollapsed] = useState(initial.pills_collapsed);
  const [legendsCollapsed, setLegendsCollapsed] = useState(initial.legends_collapsed);
  const [filterPillsOnHover, setFilterPillsOnHover] = useState(initial.filter_pills_on_hover);
  const [saving, setSaving] = useState(false);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Dashboard settings</DialogTitle>
        <DialogDescription>
          Settings of this dashboard as a whole. They are stored when you apply them.
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-start justify-between gap-4 py-2">
        <div className="space-y-1">
          <Label htmlFor="dashboard-pills-collapsed">Collapse control pills on startup</Label>
          <p className="text-xs text-muted-foreground">
            The graph widgets open with their control bar collapsed to its grip. Viewers
            can still open it with a click.
          </p>
        </div>
        <Switch
          id="dashboard-pills-collapsed"
          checked={pillsCollapsed}
          onCheckedChange={setPillsCollapsed}
        />
      </div>
      <div className="flex items-start justify-between gap-4 py-2">
        <div className="space-y-1">
          <Label htmlFor="dashboard-legends-collapsed">Collapse legends on startup</Label>
          <p className="text-xs text-muted-foreground">
            The graph widgets open with their object type legend collapsed to a small chip.
            Viewers can still open it with a click.
          </p>
        </div>
        <Switch
          id="dashboard-legends-collapsed"
          checked={legendsCollapsed}
          onCheckedChange={setLegendsCollapsed}
        />
      </div>
      <div className="flex items-start justify-between gap-4 py-2">
        <div className="space-y-1">
          <Label htmlFor="dashboard-filter-pills-on-hover">Show filter buttons only on hover</Label>
          <p className="text-xs text-muted-foreground">
            The global and local filter buttons next to each widget's title appear when the
            pointer is over the widget. On touch screens they appear when you tap the widget.
          </p>
        </div>
        <Switch
          id="dashboard-filter-pills-on-hover"
          checked={filterPillsOnHover}
          onCheckedChange={setFilterPillsOnHover}
        />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button
          onClick={async () => {
            setSaving(true);
            const ok = await onApply({
              pills_collapsed: pillsCollapsed,
              legends_collapsed: legendsCollapsed,
              filter_pills_on_hover: filterPillsOnHover,
            });
            setSaving(false);
            if (ok) onCancel();
          }}
          disabled={saving}
        >
          {saving ? "Saving…" : "Apply"}
        </Button>
      </DialogFooter>
    </>
  );
}

export function DashboardSettingsDialog({
  open,
  onOpenChange,
  settings,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: DashboardSettings;
  /** Stores the settings; resolves to whether that worked (the dialog closes then). */
  onApply: (settings: DashboardSettings) => Promise<boolean>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[460px]">
        {/* Mounted on every open, so it starts from the stored settings. */}
        {open && (
          <SettingsBody initial={settings} onApply={onApply} onCancel={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

export default DashboardSettingsDialog;
