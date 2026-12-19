import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { formatDuration } from '@/lib/filterRules';
import {
  formatBin,
  formatMean,
  formatShare,
  satisfiesCardinality,
  type TotemObjectTypeAnnotation,
  type TotemRelationAnnotation,
} from './totemAnnotations';

/** What of the model the card explains. */
export type TotemAnnotationContent =
  | {
      kind: 'event';
      /** Both directions, each with the event cardinality the model states. */
      directions: { annotation: TotemRelationAnnotation; symbol: string | null }[];
    }
  | { kind: 'log'; annotation: TotemRelationAnnotation; symbol: string | null }
  | {
      kind: 'temporal';
      annotation: TotemRelationAnnotation;
      relation: string;
      /** Share of the pairs each temporal relation holds for (D, Di, I, Ii). */
      shares: Record<string, number>;
      objectTypes: Record<string, TotemObjectTypeAnnotation>;
    };

type TotemAnnotationCardProps = {
  content: TotemAnnotationContent;
  /** Where the card opens, in viewport coordinates. */
  anchor: { x: number; y: number };
  typeColors: Record<string, string>;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
};

const CARD_WIDTH = 392;
const CARD_OFFSET = 14;
const VIEWPORT_MARGIN = 8;

// "None" recedes; one and several are two steps of one hue (an ordered scale).
const COUNT_STYLES = [
  { key: 'zero', label: 'none', background: '#e2e8f0', color: '#334155' },
  { key: 'one', label: 'one', background: '#84b9f3', color: '#0f172a' },
  { key: 'many', label: 'several', background: '#1757ac', color: '#ffffff' },
] as const;
const FITS_COLOR = '#257de0';
const DEVIATES_COLOR = '#cbd5e1';
const DEFAULT_TYPE_COLOR = '#2563eb';
/** Segments narrower than this share have no room for their percentage. */
const MIN_LABELLED_SHARE = 0.2;

/**
 * The hover card of one element of a TOTeM model. It stays open while the
 * pointer is on it, so long activity lists can be scrolled, and is portalled
 * out of the (clipped) canvas.
 */
export function TotemAnnotationCard({
  content,
  anchor,
  typeColors,
  onPointerEnter,
  onPointerLeave,
}: TotemAnnotationCardProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const place = (at: number, size: number, limit: number) => {
      const after = at + CARD_OFFSET;
      const start = after + size > limit - VIEWPORT_MARGIN ? at - CARD_OFFSET - size : after;
      return Math.max(VIEWPORT_MARGIN, Math.min(start, limit - VIEWPORT_MARGIN - size));
    };
    setPosition({
      left: place(anchor.x, rect.width, window.innerWidth),
      top: place(anchor.y, rect.height, window.innerHeight),
    });
  }, [anchor, content]);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      data-testid="totem-annotation-card"
      className="overflow-y-auto rounded-md border border-slate-200 bg-white p-3 text-xs text-slate-600 shadow-lg"
      style={{
        position: 'fixed',
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: position ? 'visible' : 'hidden',
        width: CARD_WIDTH,
        maxWidth: `calc(100vw - ${2 * VIEWPORT_MARGIN}px)`,
        maxHeight: 'min(520px, calc(100vh - 16px))',
        zIndex: 9999,
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {content.kind === 'event' && <EventCardinality {...content} typeColors={typeColors} />}
      {content.kind === 'log' && <LogCardinality {...content} typeColors={typeColors} />}
      {content.kind === 'temporal' && <TemporalRelation {...content} typeColors={typeColors} />}
    </div>,
    document.body,
  );
}

type TypeColors = { typeColors: Record<string, string> };

function TypeName({ name, typeColors }: { name: string } & TypeColors) {
  // The dot and the first word stay on one line.
  const [first, ...rest] = name.split(' ');
  return (
    <span className="font-semibold text-slate-800">
      <span className="whitespace-nowrap">
        <span
          aria-hidden
          className="mr-1 inline-block h-2 w-2 rounded-sm"
          style={{ background: typeColors[name] ?? DEFAULT_TYPE_COLOR }}
        />
        {first}
      </span>
      {rest.length > 0 && ` ${rest.join(' ')}`}
    </span>
  );
}

function CardTitle({ children }: { children: ReactNode }) {
  return <div className="mb-2 text-[13px] font-semibold text-slate-800">{children}</div>;
}

function Swatch({ color }: { color: string }) {
  return (
    <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
  );
}

/** How much of the log the model's symbol covers. */
function Fit({ symbol, fitting, total, unit }: {
  symbol: string | null;
  fitting: number;
  total: number;
  unit: string;
}) {
  if (!symbol) return null;
  return (
    <>
      <span className="font-semibold text-slate-800">{symbol}</span> holds for{' '}
      {formatShare(fitting, total)} of {total.toLocaleString()} {unit}
    </>
  );
}

function EventCardinality({ directions, typeColors }: Extract<TotemAnnotationContent, { kind: 'event' }> & TypeColors) {
  return (
    <>
      <CardTitle>Event cardinality per activity</CardTitle>
      <div className="mb-2 flex gap-3">
        {COUNT_STYLES.map((style) => (
          <span key={style.key} className="flex items-center gap-1">
            <Swatch color={style.background} /> {style.label}
          </span>
        ))}
      </div>
      {directions.map(({ annotation, symbol }) => {
        const data = annotation.event_cardinality;
        if (!data) return null;
        const sum = (key: 'zero' | 'one' | 'many') =>
          data.activities.reduce((total, entry) => total + entry[key], 0);
        const fitting =
          (satisfiesCardinality(symbol, 0) ? sum('zero') : 0) +
          (satisfiesCardinality(symbol, 1) ? sum('one') : 0) +
          (satisfiesCardinality(symbol, 2) ? sum('many') : 0);
        return (
          <section key={`${annotation.from}→${annotation.to}`} className="mt-3 border-t border-slate-100 pt-2">
            <div>
              How many <TypeName name={annotation.to} typeColors={typeColors} /> are in an event with{' '}
              <TypeName name={annotation.from} typeColors={typeColors} />?
            </div>
            <div className="mb-1.5 text-slate-500">
              <Fit symbol={symbol} fitting={fitting} total={data.total} unit="events" />
            </div>
            <div
              className="grid items-center gap-x-2 gap-y-1"
              style={{ gridTemplateColumns: '140px minmax(0, 1fr) auto' }}
            >
              {data.activities.map((entry) => (
                <ActivityRow key={entry.activity} entry={entry} target={annotation.to} />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

function ActivityRow({ entry, target }: {
  entry: NonNullable<TotemRelationAnnotation['event_cardinality']>['activities'][number];
  target: string;
}) {
  const details = COUNT_STYLES.map(
    (style) => `${style.label}: ${entry[style.key].toLocaleString()}`,
  ).join(', ');
  const title = `${entry.activity}, ${entry.total.toLocaleString()} events. ${target} per event: ${details}; average ${formatMean(entry.mean)}, at most ${entry.max.toLocaleString()}`;
  return (
    <>
      <span className="truncate" title={entry.activity}>{entry.activity}</span>
      <div className="flex h-4 gap-[2px]" role="img" aria-label={title} title={title}>
        {COUNT_STYLES.map((style) => {
          const count = entry[style.key];
          if (count === 0) return null;
          return (
            <div
              key={style.key}
              className="flex min-w-[2px] items-center justify-center overflow-hidden rounded-[2px] text-[10px] font-medium"
              style={{ flex: `${count} 1 0`, background: style.background, color: style.color }}
            >
              {count / entry.total >= MIN_LABELLED_SHARE && formatShare(count, entry.total)}
            </div>
          );
        })}
      </div>
      <span className="text-right tabular-nums text-slate-500">{entry.total.toLocaleString()}</span>
    </>
  );
}

function LogCardinality({ annotation, symbol, typeColors }: Extract<TotemAnnotationContent, { kind: 'log' }> & TypeColors) {
  const data = annotation.log_cardinality;
  if (!data) return null;
  const fits = (count: number) => satisfiesCardinality(symbol, count);
  const fitting = data.bins.reduce((sum, bin) => sum + (fits(bin.min) ? bin.count : 0), 0);
  const largest = Math.max(...data.bins.map((bin) => bin.count), 1);
  return (
    <>
      <CardTitle>Log cardinality distribution</CardTitle>
      <div>
        How many <TypeName name={annotation.to} typeColors={typeColors} /> is each{' '}
        <TypeName name={annotation.from} typeColors={typeColors} /> object related to?
      </div>
      <div className="mb-2 text-slate-500">
        <Fit symbol={symbol} fitting={fitting} total={data.total} unit="objects" />
      </div>
      <div
        className="grid items-center gap-x-2 gap-y-[3px]"
        style={{ gridTemplateColumns: 'auto minmax(0, 1fr) auto' }}
      >
        {data.bins.map((bin) => {
          const label = `${formatBin(bin)} ${annotation.to}: ${bin.count.toLocaleString()} ${annotation.from}`;
          return (
            <div key={bin.min} className="contents" title={label}>
              <span className="text-right tabular-nums text-slate-700">{formatBin(bin)}</span>
              <div className="h-3 border-l border-slate-300" role="img" aria-label={label} title={label}>
                <div
                  className="h-full rounded-r-[3px]"
                  style={{
                    width: `${(bin.count / largest) * 100}%`,
                    minWidth: bin.count > 0 ? 2 : 0,
                    background: fits(bin.min) ? FITS_COLOR : DEVIATES_COLOR,
                  }}
                />
              </div>
              <span className="text-right tabular-nums text-slate-500">
                {bin.count > 0 ? `${bin.count.toLocaleString()} (${formatShare(bin.count, data.total)})` : '0'}
              </span>
            </div>
          );
        })}
      </div>
      {symbol && fitting < data.total && (
        <div className="mt-2 flex gap-3">
          <span className="flex items-center gap-1"><Swatch color={FITS_COLOR} /> fits {symbol}</span>
          <span className="flex items-center gap-1"><Swatch color={DEVIATES_COLOR} /> deviates</span>
        </div>
      )}
      <div className="mt-2 border-t border-slate-100 pt-2 tabular-nums">
        average {formatMean(data.mean)} · median {data.median.toLocaleString()} · max {data.max.toLocaleString()}
      </div>
    </>
  );
}

const RELATION_VERBS: Record<string, string> = { D: 'during', I: 'precedes', P: 'parallel to' };

function TemporalRelation({
  annotation,
  relation,
  shares,
  objectTypes,
  typeColors,
}: Extract<TotemAnnotationContent, { kind: 'temporal' }> & TypeColors) {
  const data = annotation.temporal;
  if (!data) return null;
  const { from, to } = annotation;
  const sides = [
    { type: from, side: data.source },
    { type: to, side: data.target },
  ];
  const candidates = [
    { key: 'D', label: `${from} during ${to}` },
    { key: 'Di', label: `${to} during ${from}` },
    { key: 'I', label: `${from} precedes ${to}` },
    { key: 'Ii', label: `${to} precedes ${from}` },
  ];
  return (
    <>
      <div className="mb-1 text-[13px]">
        <TypeName name={from} typeColors={typeColors} /> {RELATION_VERBS[relation] ?? relation}{' '}
        <TypeName name={to} typeColors={typeColors} />
      </div>
      <div className="mb-2 text-slate-500">
        When {data.pairs.toLocaleString()} related pairs are alive, from the first event of either object
      </div>

      {sides.map(({ type, side }) => (
        <LifespanStrip
          key={type}
          type={type}
          side={side}
          pairs={data.pairs}
          horizon={data.horizon}
          color={typeColors[type] ?? DEFAULT_TYPE_COLOR}
        />
      ))}
      <div className="flex justify-between tabular-nums text-slate-500">
        {data.horizon > 0 ? (
          [0, 0.5, 1].map((at) => (
            <span key={at}>{at === 0 ? 'start' : `+${formatDuration(data.horizon * at)}`}</span>
          ))
        ) : (
          <span>All related objects share a single point in time</span>
        )}
      </div>
      <div className="mt-1.5 text-[11px] text-slate-500">
        Darker: more of the objects are alive. Line: average lifespan.
        {data.max_duration > data.horizon &&
          ` The longest pairs run on, up to ${formatDuration(data.max_duration)}.`}
      </div>

      <table className="mt-2 w-full border-t border-slate-100 tabular-nums">
        <thead>
          <tr className="text-slate-500">
            <th className="pt-2 text-left font-normal">Lifespan of all objects</th>
            <th className="pt-2 text-right font-normal">average</th>
            <th className="pt-2 text-right font-normal">median</th>
          </tr>
        </thead>
        <tbody>
          {[from, to].map((type) => {
            const stats = objectTypes[type];
            if (!stats) return null;
            return (
              <tr key={type}>
                <td><TypeName name={type} typeColors={typeColors} /></td>
                <td className="text-right">{formatDuration(stats.mean_lifespan)}</td>
                <td className="text-right">{formatDuration(stats.median_lifespan)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="mt-2 border-t border-slate-100 pt-2 text-slate-500">
        Share of pairs per relation (equal lifespans count for several)
      </div>
      <div className="grid gap-x-2" style={{ gridTemplateColumns: 'minmax(0, 1fr) 90px 34px' }}>
        {candidates.map(({ key, label }) => {
          const share = shares[key] ?? 0;
          return (
            <div key={key} className="contents">
              <span className={`truncate ${key === relation ? 'font-semibold text-slate-800' : ''}`} title={label}>
                {label}
              </span>
              <div className="h-2 self-center border-l border-slate-300" aria-hidden>
                <div
                  className="h-full rounded-r-[3px]"
                  style={{ width: `${share * 100}%`, background: key === relation ? FITS_COLOR : DEVIATES_COLOR }}
                />
              </div>
              <span className="text-right tabular-nums">{formatShare(share, 1)}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** One row of the heatmap: the share of a type's objects alive per time step. */
function LifespanStrip({ type, side, pairs, horizon, color }: {
  type: string;
  side: { mean_start: number; mean_end: number; alive: number[] };
  pairs: number;
  horizon: number;
  color: string;
}) {
  const step = horizon / side.alive.length;
  const at = (seconds: number) => (horizon > 0 ? Math.min(100, (seconds / horizon) * 100) : 0);
  const summary = `${type}: on average alive from +${formatDuration(side.mean_start)} to +${formatDuration(side.mean_end)}`;
  return (
    <div className="mb-1.5">
      <div className="mb-0.5 truncate font-medium text-slate-700">{type}</div>
      <div className="flex h-5 overflow-hidden rounded-[3px] bg-slate-100" role="img" aria-label={summary}>
        {side.alive.map((count, index) => (
          <div
            key={index}
            className="h-full flex-1"
            style={{ background: color, opacity: pairs > 0 ? count / pairs : 0 }}
            title={`+${formatDuration(index * step)} to +${formatDuration((index + 1) * step)}: ${formatShare(count, pairs)} alive`}
          />
        ))}
      </div>
      <div className="relative mt-0.5 h-[3px]" title={summary}>
        <div
          className="absolute h-full min-w-[3px] rounded-full bg-slate-700"
          style={{ left: `min(${at(side.mean_start)}%, calc(100% - 3px))`, width: `${at(side.mean_end) - at(side.mean_start)}%` }}
        />
      </div>
    </div>
  );
}
