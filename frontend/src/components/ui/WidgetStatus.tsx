/**
 * What a visualizer shows instead of its result, in one quiet style for every
 * widget: centred on the white tile, no card.
 *
 * - empty:   no event log selected. One line, no icon.
 * - idle:    not computed yet. One line and a black start button.
 * - running: a progress ring (filling with the backend's fraction where it
 *            reports one, a turning arc otherwise) with the stop button
 *            inside where the computation can be cancelled; below it the
 *            step and the elapsed time.
 * - error:   a small red icon, the message and an outline "Try again".
 *
 * Fills the box it is put in (a canvas, a card's content). `overlay` lays it
 * over a result still shown (a re-run): the box is covered in frosted white
 * and must be positioned.
 *
 * The running state reads the computation tracker (store/computationStore):
 * progress and start time of the tracked request, and Cancel stops it on the
 * backend too. Without a tracked request it counts from its own mount.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  AlertCircle,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  selectComputations,
  useComputationStore,
} from "@/store/computationStore";

type Action = {
  label: string;
  onClick: () => void;
  icon?: LucideIcon;
  /** The longer explanation, as the button's tooltip. */
  title?: string;
  disabled?: boolean;
};

type Common = {
  /** Over a result still shown: covers the (positioned) parent in frosted white. */
  overlay?: boolean;
};

export type WidgetStatusProps = Common &
  (
    | { kind: "empty"; message: ReactNode }
    | { kind: "idle"; message?: ReactNode; action: Action }
    | {
        kind: "running";
        /** The step, e.g. "Discovering OC Petri net…". */
        label: string;
        /** Which tracked request this widget waits on. */
        fileId?: number | string | null;
        urlIncludes?: string | string[];
        /** The host's own stop (abort its request, leave the loading state). */
        onCancel?: () => void;
        /** Offer Cancel for the tracked request also without `onCancel` (the
         *  host handles a cancelled request, as with ComputationStatus). */
        cancellable?: boolean;
      }
    | { kind: "error"; message: ReactNode; action?: Action }
  );

const TEXT = "text-[13px] leading-snug text-slate-500";

function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function Shell({
  overlay,
  children,
}: {
  overlay?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="widget-status"
      role="status"
      className={
        overlay
          ? "absolute inset-0 z-30 flex flex-col items-center justify-center gap-2.5 bg-white/70 p-4 text-center backdrop-blur-sm"
          : "relative flex h-full w-full flex-col items-center justify-center gap-2.5 p-4 text-center"
      }
    >
      {children}
    </div>
  );
}

function ActionButton({
  action,
  variant,
}: {
  action: Action;
  variant: "default" | "outline";
}) {
  const Icon = action.icon;
  return (
    // The app's standard buttons (as the widgets had them): the start button
    // full size, "Try again" small and outlined.
    <Button
      size={variant === "outline" ? "sm" : "default"}
      variant={variant}
      onClick={action.onClick}
      disabled={action.disabled}
      title={action.title}
      className="mt-1"
    >
      {Icon && <Icon className="mr-1 h-4 w-4" />}
      {action.label}
    </Button>
  );
}

function Running({
  label,
  fileId,
  urlIncludes,
  onCancel,
  cancellable = false,
  overlay,
}: Extract<WidgetStatusProps, { kind: "running" }>) {
  const jobs = useComputationStore((s) => s.jobs);
  const cancelJob = useComputationStore((s) => s.cancel);
  const job = selectComputations(jobs, { fileId, urlIncludes })[0] ?? null;

  const [mountedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const fraction = job?.fraction ?? null;
  const determinate = fraction !== null && fraction > 0;
  const cancelling = job?.status === "cancelling";
  const elapsed = formatElapsed(now - (job?.startedAt ?? mountedAt));

  const cancel = () => {
    if (job) cancelJob(job.id);
    onCancel?.();
  };

  const canCancel = Boolean(onCancel || (cancellable && job)) && !cancelling;

  return (
    <Shell overlay={overlay}>
      <ProgressRing
        label={label}
        fraction={determinate ? fraction : null}
        muted={cancelling}
        onCancel={canCancel ? cancel : undefined}
      />
      <p className={`${TEXT} mt-0.5`} aria-live="polite">
        {cancelling ? "Cancelling…" : label}{" "}
        <span className="tabular-nums text-slate-400">
          {determinate ? `${Math.round(fraction * 100)}% · ` : ""}
          {elapsed}
        </span>
      </p>
      {job?.message && !cancelling && (
        <p className="-mt-1.5 max-w-xs truncate text-[11px] text-slate-400">
          {job.message}
        </p>
      )}
    </Shell>
  );
}

const RING_SIZE = 36;
const RING_STROKE = 2.5;
const RING_R = (RING_SIZE - RING_STROKE) / 2;
const RING_C = 2 * Math.PI * RING_R;

/**
 * The progress as a ring (filling with the backend's fraction, a spinning
 * arc without one) and, where the computation can be stopped, the stop
 * button inside it (a square, as in download and upload lists).
 */
function ProgressRing({
  label,
  fraction,
  muted,
  onCancel,
}: {
  label: string;
  fraction: number | null;
  muted?: boolean;
  onCancel?: () => void;
}) {
  const arc = muted ? "stroke-slate-300" : "stroke-slate-900";
  const ring = (
    <svg
      width={RING_SIZE}
      height={RING_SIZE}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      // Indeterminate: a quarter arc turning; determinate: the arc from the top.
      className={fraction === null ? "animate-spin" : "-rotate-90"}
      style={fraction === null ? { animationDuration: "1.1s" } : undefined}
      aria-hidden
    >
      <circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_R}
        fill="none"
        strokeWidth={RING_STROKE}
        className="stroke-slate-200"
      />
      <circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_R}
        fill="none"
        strokeWidth={RING_STROKE}
        strokeLinecap="round"
        strokeDasharray={RING_C}
        strokeDashoffset={RING_C * (1 - (fraction === null ? 0.25 : Math.min(1, fraction)))}
        className={`${arc} transition-[stroke-dashoffset] duration-300`}
      />
    </svg>
  );

  const progressProps = {
    role: "progressbar" as const,
    "aria-label": label,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": fraction === null ? undefined : Math.round(fraction * 100),
  };

  if (!onCancel) {
    return (
      <div {...progressProps} className="relative" style={{ width: RING_SIZE, height: RING_SIZE }}>
        {ring}
      </div>
    );
  }
  return (
    <div {...progressProps} className="relative" style={{ width: RING_SIZE, height: RING_SIZE }}>
      {ring}
      <button
        type="button"
        onClick={onCancel}
        title="Cancel"
        aria-label="Cancel"
        className="group absolute inset-[5px] flex items-center justify-center rounded-full transition-colors hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-400"
      >
        <span className="h-2.5 w-2.5 rounded-[2px] bg-slate-500 transition-colors group-hover:bg-slate-900" />
      </button>
    </div>
  );
}

export function WidgetStatus(props: WidgetStatusProps) {
  if (props.kind === "running") return <Running {...props} />;

  if (props.kind === "error") {
    return (
      <Shell overlay={props.overlay}>
        <AlertCircle className="h-5 w-5 text-red-500" aria-hidden />
        <p role="alert" className={`${TEXT} max-w-md text-red-600`}>
          {props.message}
        </p>
        {props.action && (
          <ActionButton action={props.action} variant="outline" />
        )}
      </Shell>
    );
  }

  return (
    <Shell overlay={props.overlay}>
      {props.message && <p className={`${TEXT} max-w-xs`}>{props.message}</p>}
      {props.kind === "idle" && (
        <ActionButton action={props.action} variant="default" />
      )}
    </Shell>
  );
}
