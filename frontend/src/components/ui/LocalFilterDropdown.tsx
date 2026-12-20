import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Filter, Calendar, Layers, Zap, X, ChevronRight, Boxes, SlidersHorizontal, Copy, ClipboardPaste, BarChart3 } from 'lucide-react';
import axios from 'axios';
import { toast } from 'sonner';
import { useLocalFilterClipboard } from '@/store/localFilterClipboard';
import { FilterConfigDialog } from '@/components/FilterConfigDialog';
import { ObjectConditionsDialog } from '@/components/ObjectConditionsDialog';
import { AdvancedFilterDialog } from '@/components/AdvancedFilterDialog';
import { AdvancedFilterMenu } from '@/components/AdvancedFilterMenu';
import { filterPillBox } from '@/components/ui/filterPillsOnHover';
import {
  FILTER_RULES_PARAM,
  advancedRuleSummary,
  decodeFilterRules,
  isAdvancedType,
  newRuleId,
} from '@/lib/filterRules';
import { buildFilterParams } from '@/store/filterStore';
import { describeCondition, parseObjectConditions } from '@/lib/objectConditions';
import {
  ACTIVITY_FREQUENCY_PARAM,
  activityFrequencyDescription,
  activityFrequencySummary,
  parseActivityFrequency,
} from '@/lib/activityFrequency';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type {
  AdvancedFilterParams,
  AdvancedFilterType,
  BasicFilterType,
  FilterRule,
  FilterType,
  TimeRangeParams,
  ObjectTypesParams,
  ActivityParams,
  ObjectCondition,
  ObjectRulesParams,
} from '@/contexts/FilterStackContext';

type OptionItem = { name: string; count: number };

// The pill's box is GlobalFilterToggle's (filterPillBox); these are its own.
const BUTTON_EXTRA: React.CSSProperties = { gap: 2, fontSize: 12, lineHeight: 1 } as const;

const stopPointerDown = (e: React.PointerEvent) => e.stopPropagation();

function clipButtonStyle(enabled: boolean): React.CSSProperties {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 4,
    fontSize: 12, padding: '5px 8px', borderRadius: 6,
    border: '1px solid var(--border)', background: 'transparent',
    color: enabled ? 'var(--foreground)' : 'var(--muted-foreground)',
    cursor: enabled ? 'pointer' : 'not-allowed',
    opacity: enabled ? 1 : 0.6,
  };
}

// The menu's distance from its button and from the window's edges, in px.
const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;
const MENU_MIN_WIDTH = 300;

/**
 * Where the menu goes on screen: below its button, left-aligned with it;
 * shifted left when it would leave the window on the right, and above the
 * button when there is no room below. The menu is rendered at the page's top
 * level (a portal), so a small card can't cut it off.
 */
function menuPosition(button: DOMRect, menu: { width: number; height: number }) {
  const width = Math.max(menu.width, MENU_MIN_WIDTH);
  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(button.left, window.innerWidth - VIEWPORT_MARGIN - width),
  );
  const below = button.bottom + MENU_GAP;
  const fitsBelow = below + menu.height <= window.innerHeight - VIEWPORT_MARGIN;
  const above = button.top - MENU_GAP - menu.height;
  const top = fitsBelow || above < VIEWPORT_MARGIN ? below : above;
  return { left, top };
}

type TypeMeta = { type: BasicFilterType; label: string; icon: React.ReactElement };

const FILTER_TYPES: TypeMeta[] = [
  { type: 'time_range',   label: 'Date Range',   icon: <Calendar size={16} /> },
  { type: 'object_types', label: 'Object Types', icon: <Layers   size={16} /> },
  { type: 'activity',     label: 'Activities',   icon: <Zap      size={16} /> },
  { type: 'object_rules', label: 'Object Conditions', icon: <Boxes size={16} /> },
];

function slotLabel(rule: FilterRule): string {
  switch (rule.type) {
    default:
      return advancedRuleSummary(rule);
    case 'time_range': {
      const p = rule.params as TimeRangeParams;
      const fmt = (u: number) => new Date(u * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      if (p.after != null && p.before != null) return `${fmt(p.after)} – ${fmt(p.before)}`;
      if (p.after  != null) return `After ${fmt(p.after)}`;
      if (p.before != null) return `Before ${fmt(p.before)}`;
      return 'Any time';
    }
    case 'object_types': {
      const { include } = rule.params as ObjectTypesParams;
      return include.length === 0 ? 'No types' : `${include.length} type${include.length !== 1 ? 's' : ''}`;
    }
    case 'activity': {
      const { include } = rule.params as ActivityParams;
      return include.length === 0 ? 'No activities' : `${include.length} activit${include.length !== 1 ? 'ies' : 'y'}`;
    }
    case 'object_rules': {
      const { rules } = rule.params as ObjectRulesParams;
      return rules.length === 1 ? describeCondition(rules[0]) : `${rules.length} conditions`;
    }
  }
}

/**
 * The local filter's rules: the basic ones by type (one each) plus the list
 * of advanced ones, which may repeat a type; and the activity-frequency entry
 * of the OC-DFG's event-type slider (its param's value, kept as it is: it is
 * set by the slider, here it is only shown and can be removed).
 */
type RuleMap = Partial<Record<BasicFilterType, FilterRule>> & { advanced?: FilterRule[]; frequency?: string };

function allRules(map: RuleMap): FilterRule[] {
  const { advanced = [], ...rest } = map;
  const basic = Object.entries(rest).filter(([key]) => key !== 'frequency').map(([, rule]) => rule);
  return [...(basic as FilterRule[]), ...advanced];
}

/** The flat params of the rules: `buildFilterParams`, plus the activity-frequency entry. */
function paramsOf(map: RuleMap): Record<string, string> {
  const params = buildFilterParams(allRules(map));
  if (map.frequency) params[ACTIVITY_FREQUENCY_PARAM] = map.frequency;
  return params;
}

/** Inverse of `buildFilterParams`: the rules a flat params dict stands for. */
function rulesFromParams(params: Record<string, string>): RuleMap {
  const rules: RuleMap = {};
  const advanced = decodeFilterRules(params[FILTER_RULES_PARAM]);
  if (advanced.length > 0) rules.advanced = advanced;
  const num = (v: string | undefined) => {
    if (v == null || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const after = num(params.after);
  const before = num(params.before);
  if (after != null || before != null) {
    rules.time_range = { id: 'time_range', type: 'time_range', enabled: true, params: { after, before } };
  }
  const list = (v: string | undefined) => (v ? v.split(',').filter(Boolean) : []);
  const objectTypes = list(params.object_types);
  if (objectTypes.length > 0) {
    rules.object_types = { id: 'object_types', type: 'object_types', enabled: true, params: { include: objectTypes } };
  }
  const activities = list(params.activities);
  if (activities.length > 0) {
    rules.activity = { id: 'activity', type: 'activity', enabled: true, params: { include: activities } };
  }
  const conditions = parseObjectConditions(params.object_rules);
  if (conditions.length > 0) {
    rules.object_rules = { id: 'object_rules', type: 'object_rules', enabled: true, params: { rules: conditions } };
  }
  if (parseActivityFrequency(params[ACTIVITY_FREQUENCY_PARAM])) rules.frequency = params[ACTIVITY_FREQUENCY_PARAM];
  return rules;
}

export interface LocalFilterDropdownProps {
  fileId?: number | string | null;
  onFilterChange: (params: Record<string, string>) => void;
  stopPropagation?: boolean;
  /** Current active filter params from the parent (flat key→value dict),
   *  e.g. a filter loaded from the backend. When given, the dropdown shows
   *  these rules as applied, so a saved filter can be seen and edited. */
  value?: Record<string, string>;
  /**
   * Only the icon, without the pill: shown when a filter is set (the
   * exception), hidden when none is. For a dashboard that shows its pills on
   * hover only (see WidgetTitle).
   */
  quiet?: boolean;
  /** Told when the menu opens or closes (WidgetTitle keeps the pills shown meanwhile). */
  onOpenChange?: (open: boolean) => void;
}

export function LocalFilterDropdown({
  fileId,
  onFilterChange,
  stopPropagation = false,
  value,
  quiet = false,
  onOpenChange,
}: LocalFilterDropdownProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => {
    onOpenChangeRef.current?.(dropdownOpen);
  }, [dropdownOpen]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [activeType, setActiveType] = useState<FilterType>('time_range');
  // The advanced rule being edited (undefined: adding a new one).
  const [editingAdvanced, setEditingAdvanced] = useState<FilterRule | undefined>();
  // The advanced filters section of the menu is folded away until asked for.
  const [moreOpen, setMoreOpen] = useState(false);

  // Pending rules: configured but not yet applied
  const [pending, setPending] = useState<RuleMap>(() => (value ? rulesFromParams(value) : {}));
  // Applied rules: what's been sent via onFilterChange
  const [applied, setApplied] = useState<RuleMap>(() => (value ? rulesFromParams(value) : {}));

  const [objectTypes, setObjectTypes] = useState<OptionItem[]>([]);
  const [activities,  setActivities]  = useState<OptionItem[]>([]);
  const [optionsLoaded, setOptionsLoaded] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  // The menu lives in a portal, outside the container; it counts as inside for outside clicks.
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const appliedRef = useRef(applied);
  appliedRef.current = applied;

  // Adopt the parent's filter (e.g. one loaded from the backend) whenever it
  // differs from what the applied rules produce.
  const valueJson = value ? JSON.stringify(value) : null;
  useEffect(() => {
    if (valueJson == null) return;
    const current = JSON.stringify(paramsOf(appliedRef.current));
    if (current === valueJson) return;
    const rules = rulesFromParams(JSON.parse(valueJson) as Record<string, string>);
    setApplied(rules);
    setPending(rules);
  }, [valueJson]);

  const clip = useLocalFilterClipboard((s) => s.clip);
  const copyToClipboard = useLocalFilterClipboard((s) => s.copy);

  const isActive = allRules(applied).length > 0 || applied.frequency != null;
  const pendingFrequency = parseActivityFrequency(pending.frequency);
  const pendingAdvanced = pending.advanced ?? [];
  const appliedAdvanced = applied.advanced ?? [];
  const changedAdvancedIds = new Set(
    pendingAdvanced
      .filter((rule) => {
        const before = appliedAdvanced.find((a) => a.id === rule.id);
        return !before || JSON.stringify(before.params) !== JSON.stringify(rule.params);
      })
      .map((rule) => rule.id),
  );
  const isDirty  = JSON.stringify(pending) !== JSON.stringify(applied);

  const prevFileIdRef = useRef<typeof fileId>(undefined);

  useEffect(() => {
    if (!dropdownOpen || optionsLoaded || !fileId) return;
    setOptionsLoaded(true);
    axios.get<OptionItem[]>(`/api/files/${fileId}/object_types/`, { _skipGlobalFilter: true })
      .then(({ data }) => setObjectTypes(Array.isArray(data) ? data : []))
      .catch(() => setObjectTypes([]));
    axios.get<OptionItem[]>(`/api/files/${fileId}/activities/`, { _skipGlobalFilter: true })
      .then(({ data }) => setActivities(Array.isArray(data) ? data : []))
      .catch(() => setActivities([]));
  }, [dropdownOpen, fileId, optionsLoaded]);

  // Reset when the user SWITCHES to a different file — but NOT on the initial
  // mount, when fileId goes from undefined/null to a valid value. Without this
  // guard, any saved local-filter that was just loaded from the backend would
  // be immediately wiped by this effect calling onFilterChange({}).
  useEffect(() => {
    const prev = prevFileIdRef.current;
    prevFileIdRef.current = fileId;
    if (prev == null || fileId == null || prev === fileId) return;
    setOptionsLoaded(false);
    setPending({});
    setApplied({});
    onFilterChange({});
  }, [fileId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset pending to applied whenever the dropdown closes without applying.
  useEffect(() => {
    if (!dropdownOpen) {
      setPending(appliedRef.current);
    }
  }, [dropdownOpen]);

  // Close on outside click, but not while the config dialog is open.
  // If there are unapplied changes, ask for confirmation first.
  useEffect(() => {
    if (!dropdownOpen) return;
    function onMouseDown(e: MouseEvent) {
      if (dialogOpen) return;
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (containerRef.current && !containerRef.current.contains(target)) {
        if (isDirty) {
          setConfirmClose(true);
        } else {
          setDropdownOpen(false);
        }
      }
    }
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [dropdownOpen, dialogOpen, isDirty]);

  // Place the menu at its button, and keep it there while the page scrolls or resizes.
  useLayoutEffect(() => {
    if (!dropdownOpen) {
      setMenuPos(null);
      return;
    }
    const place = () => {
      const button = containerRef.current?.getBoundingClientRect();
      const menu = menuRef.current;
      if (!button || !menu) return;
      setMenuPos(menuPosition(button, { width: menu.offsetWidth, height: menu.offsetHeight }));
    };
    place();
    // Capture: scrolling inside any container (the dashboard, a card) moves the button too.
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [dropdownOpen, pending, moreOpen]);

  function openType(type: FilterType) {
    setActiveType(type);
    setEditingAdvanced(undefined);
    setDialogOpen(true);
  }

  function openAdvanced(type: AdvancedFilterType, rule?: FilterRule) {
    setActiveType(type);
    setEditingAdvanced(rule);
    setDialogOpen(true);
  }

  function handleAdvancedSubmit(params: AdvancedFilterParams) {
    setPending(prev => {
      const list = prev.advanced ?? [];
      const next = editingAdvanced
        ? list.map(r => (r.id === editingAdvanced.id ? { ...r, params } : r))
        : [...list, { id: newRuleId(), type: activeType, enabled: true, params }];
      return { ...prev, advanced: next };
    });
  }

  function removeAdvanced(rule: FilterRule) {
    setPending(prev => {
      const next = (prev.advanced ?? []).filter(r => r.id !== rule.id);
      const out = { ...prev, advanced: next };
      if (next.length === 0) delete out.advanced;
      return out;
    });
  }

  function handleDialogSubmit(params: FilterRule['params']) {
    if (isAdvancedType(activeType)) return;
    const emptyInclude =
      (activeType === 'object_types' || activeType === 'activity') &&
      (params as { include: string[] }).include.length === 0;
    if (emptyInclude) {
      setPending(prev => { const next = { ...prev }; delete next[activeType]; return next; });
      return;
    }
    const rule: FilterRule = { id: activeType, type: activeType, enabled: true, params };
    setPending(prev => ({ ...prev, [activeType]: rule }));
  }

  function handleObjectRulesSubmit(conditions: ObjectCondition[]) {
    setPending(prev => {
      const next = { ...prev };
      if (conditions.length === 0) delete next.object_rules;
      else next.object_rules = { id: 'object_rules', type: 'object_rules', enabled: true, params: { rules: conditions } };
      return next;
    });
  }

  function removeFrequency(e: React.MouseEvent) {
    e.stopPropagation();
    setPending(prev => { const next = { ...prev }; delete next.frequency; return next; });
  }

  function removeFilter(type: BasicFilterType, e: React.MouseEvent) {
    e.stopPropagation();
    setPending(prev => { const next = { ...prev }; delete next[type]; return next; });
  }

  function handleApply() {
    if (!isDirty) return;
    setApplied(pending);
    onFilterChange(paramsOf(pending));
    setDropdownOpen(false);
  }

  function handleClearAll() {
    setPending({});
    setApplied({});
    onFilterChange({});
    setDropdownOpen(false);
  }

  const pendingParams = paramsOf(pending);
  const canCopy = Object.keys(pendingParams).length > 0;
  const canPaste = !!clip && JSON.stringify(clip.params) !== JSON.stringify(pendingParams);

  function handleCopy() {
    if (!canCopy) return;
    copyToClipboard({ params: pendingParams, fileId: fileId != null ? String(fileId) : null });
    toast.success('Local filter copied', { description: 'Open another component\'s local filter and choose Paste.' });
  }

  function handlePaste() {
    if (!clip) return;
    setPending(rulesFromParams(clip.params));
    const otherLog = clip.fileId != null && fileId != null && clip.fileId !== String(fileId);
    toast.info('Local filter pasted — press Apply to use it', {
      description: otherLog
        ? 'It was copied from another event log, so some activities or object types may not exist here.'
        : undefined,
    });
  }

  const activeConfig = FILTER_TYPES.find(f => f.type === activeType) ?? FILTER_TYPES[0];

  return (
    <div ref={containerRef} style={{ position: 'relative', display: 'inline-block' }}>
      <button
        onClick={() => setDropdownOpen(o => !o)}
        onPointerDown={stopPropagation ? stopPointerDown : undefined}
        title={isActive ? 'Local filter active' : 'Local filter'}
        aria-expanded={dropdownOpen}
        // Set: filled in the title's font color, as the global filter's "on".
        // Quiet: no pill; a set filter keeps its icon, in the grey of the
        // global filter's "off" as there is no fill behind it, and an unset
        // one takes no room.
        style={{
          ...filterPillBox(quiet, !isActive),
          ...BUTTON_EXTRA,
          backgroundColor: isActive && !quiet ? 'var(--foreground)' : 'transparent',
          borderColor:     quiet ? 'transparent' : isActive ? 'var(--foreground)' : '#cbd5e1',
          color:           isActive && !quiet ? 'var(--background)' : '#94a3b8',
        }}
      >
        <Filter size={12} strokeWidth={2.5} className="shrink-0" />
      </button>

      {dropdownOpen && createPortal(
        <div
          ref={menuRef}
          onPointerDown={stopPropagation ? stopPointerDown : undefined}
          style={{
            position: 'fixed',
            top: menuPos?.top ?? 0,
            left: menuPos?.left ?? 0,
            // Measured once before it is placed, so it doesn't flash in the corner.
            visibility: menuPos ? 'visible' : 'hidden',
            minWidth: MENU_MIN_WIDTH,
            background: 'var(--background)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
            zIndex: dialogOpen ? 40 : 9999,
            overflow: 'hidden',
          }}
        >
          {FILTER_TYPES.map(({ type, label, icon }) => {
            const rule = pending[type];
            return (
              <div
                key={type}
                role="button"
                tabIndex={0}
                onClick={() => openType(type)}
                onKeyDown={e => e.key === 'Enter' && openType(type)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  padding: '12px 16px', cursor: 'pointer',
                  borderBottom: '1px solid var(--border)',
                  transition: 'background 0.1s',
                  userSelect: 'none',
                }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--accent)'; }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent'; }}
              >
                <span style={{ color: rule ? 'var(--primary)' : 'var(--muted-foreground)', display: 'flex', flexShrink: 0 }}>
                  {icon}
                </span>
                <span style={{ fontSize: 14, flex: 1, color: 'var(--foreground)' }}>{label}</span>
                {rule && (
                  <span title={slotLabel(rule)} style={{
                    fontSize: 11, color: 'var(--primary)', fontWeight: 600,
                    maxWidth: 80, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                    {slotLabel(rule)}
                  </span>
                )}
                {rule && (
                  <button
                    onClick={e => removeFilter(type, e)}
                    title={`Remove ${label} filter`}
                    style={{
                      display: 'flex', alignItems: 'center', flexShrink: 0,
                      background: 'none', border: 'none', padding: 2,
                      cursor: 'pointer', color: 'var(--muted-foreground)',
                    }}
                  >
                    <X size={12} />
                  </button>
                )}
                <ChevronRight size={12} style={{ color: 'var(--muted-foreground)', flexShrink: 0 }} />
              </div>
            );
          })}
          <div
            role="button"
            tabIndex={0}
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen(o => !o)}
            onKeyDown={e => e.key === 'Enter' && setMoreOpen(o => !o)}
            style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '12px 16px', cursor: 'pointer',
              borderBottom: '1px solid var(--border)',
              userSelect: 'none',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--accent)'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent'; }}
          >
            <span style={{ color: pendingAdvanced.length > 0 ? 'var(--primary)' : 'var(--muted-foreground)', display: 'flex', flexShrink: 0 }}>
              <SlidersHorizontal size={16} />
            </span>
            <span style={{ fontSize: 14, flex: 1, color: 'var(--foreground)' }}>More filters</span>
            {pendingAdvanced.length > 0 && (
              <span style={{
                fontSize: 11, color: 'var(--primary)', fontWeight: 600,
                maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>
                {pendingAdvanced.length === 1 ? slotLabel(pendingAdvanced[0]) : `${pendingAdvanced.length} filters`}
              </span>
            )}
            <ChevronRight
              size={12}
              style={{
                color: 'var(--muted-foreground)', flexShrink: 0,
                transform: moreOpen ? 'rotate(90deg)' : 'none', transition: 'transform 120ms',
              }}
            />
          </div>
          {moreOpen && (
            <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', maxHeight: 320, overflowY: 'auto' }}>
              <AdvancedFilterMenu
                rules={pendingAdvanced}
                changedIds={changedAdvancedIds}
                disabled={!fileId}
                onEdit={(rule) => openAdvanced(rule.type as AdvancedFilterType, rule)}
                onRemove={removeAdvanced}
                onAdd={(type) => openAdvanced(type)}
              />
            </div>
          )}
          {pendingFrequency && (
            // Set with the OC-DFG's event-type slider: a note above the buttons, so it can be seen and removed.
            <div style={{ padding: '10px 12px 0' }}>
              <div
                data-testid="local-filter-activity-frequency"
                role="note"
                title={activityFrequencyDescription(pendingFrequency)}
                style={{
                  display: 'flex', alignItems: 'flex-start', gap: 8,
                  padding: '8px 8px 8px 10px', borderRadius: 8,
                  background: '#f8fafc', border: '1px solid #e2e8f0',
                }}
              >
                <span style={{ color: 'var(--primary)', display: 'flex', flexShrink: 0, marginTop: 1 }}>
                  <BarChart3 size={14} />
                </span>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2, lineHeight: 1.35 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--foreground)' }}>
                    Most frequent activities · {activityFrequencySummary(pendingFrequency)}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--muted-foreground)' }}>
                    Top {Math.round(pendingFrequency.share)}% kept, set with the DFG&rsquo;s Event types slider
                  </span>
                </span>
                <button
                  onClick={removeFrequency}
                  title="Remove the most frequent activities filter"
                  aria-label="Remove the most frequent activities filter"
                  style={{
                    display: 'flex', alignItems: 'center', flexShrink: 0,
                    background: 'none', border: 'none', padding: 2,
                    cursor: 'pointer', color: 'var(--muted-foreground)',
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '10px 16px' }}>
            <button
              onClick={handleClearAll}
              style={{
                fontSize: 13, background: 'none', border: 'none', padding: 0,
                color: isActive ? 'var(--foreground)' : 'var(--muted-foreground)',
                cursor: isActive ? 'pointer' : 'default',
              }}
            >
              Clear all
            </button>
            <div style={{ display: 'flex', gap: 4, marginLeft: 'auto', marginRight: 8 }}>
              <button
                onClick={handleCopy}
                disabled={!canCopy}
                title={canCopy ? 'Copy this selection to paste into another component' : 'Nothing to copy'}
                aria-label="Copy local filter"
                style={clipButtonStyle(canCopy)}
              >
                <Copy size={13} /> Copy
              </button>
              <button
                onClick={handlePaste}
                disabled={!canPaste}
                title={
                  !clip ? 'Copy a local filter from another component first'
                    : canPaste ? 'Replace this selection with the copied one'
                    : 'The copied filter is already selected'
                }
                aria-label="Paste local filter"
                style={clipButtonStyle(canPaste)}
              >
                <ClipboardPaste size={13} /> Paste
              </button>
            </div>
            <button
              onClick={handleApply}
              disabled={!isDirty}
              style={{
                fontSize: 13, padding: '6px 18px', borderRadius: 6, border: 'none',
                background: isDirty ? '#111827' : 'var(--muted)',
                color:      isDirty ? '#ffffff'  : 'var(--muted-foreground)',
                cursor:     isDirty ? 'pointer'  : 'not-allowed',
                transition: 'background 0.12s',
              }}
            >
              Apply
            </button>
          </div>
        </div>,
        document.body,
      )}

      {/* Confirmation dialog when closing with unapplied changes */}
      <Dialog open={confirmClose} onOpenChange={(o) => { if (!o) setConfirmClose(false); }}>
        <DialogContent className="sm:max-w-[360px]">
          <DialogHeader>
            <DialogTitle>Apply local filter?</DialogTitle>
          </DialogHeader>
          <p style={{ fontSize: 13, color: 'var(--muted-foreground)', margin: 0 }}>
            You have unapplied filter changes. Would you like to apply them before closing?
          </p>
          <DialogFooter style={{ gap: 8 }}>
            <Button
              variant="default"
              onClick={() => { setConfirmClose(false); setDropdownOpen(false); }}
            >
              No
            </Button>
            <Button
              variant="outline"
              onClick={() => { handleApply(); setConfirmClose(false); }}
            >
              Yes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {isAdvancedType(activeType) ? (
        <AdvancedFilterDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          filterType={activeType}
          existingRule={editingAdvanced}
          fileId={fileId != null ? Number(fileId) : undefined}
          availableObjectTypes={objectTypes}
          onSubmit={handleAdvancedSubmit}
        />
      ) : activeType === 'object_rules' ? (
        <ObjectConditionsDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          existing={(pending.object_rules?.params as ObjectRulesParams | undefined)?.rules}
          objectTypes={objectTypes}
          activities={activities}
          hasFile={!!fileId}
          onSubmit={handleObjectRulesSubmit}
        />
      ) : (
        <FilterConfigDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          filterType={activeType}
          existingRule={pending[activeType]}
          availableObjectTypes={objectTypes}
          availableActivities={activities}
          onSubmit={handleDialogSubmit}
          icon={activeConfig.icon}
          titleLabel={activeConfig.label}
          hasFile={!!fileId}
          fileId={fileId as number | undefined}
        />
      )}
    </div>
  );
}
