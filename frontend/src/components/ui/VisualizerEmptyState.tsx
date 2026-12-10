/**
 * What a visualizer shows while no event log is selected: the shared quiet
 * status (WidgetStatus), so every view says it the same way.
 */
import { WidgetStatus } from '@/components/ui/WidgetStatus';

interface VisualizerEmptyStateProps {
  /** The view's name (the title around already shows it; kept for the callers). */
  label?: string;
  message: string;
  /** Covers the canvas — the parent must be positioned. Pass false to fill a card slot instead. */
  overlay?: boolean;
}

export function VisualizerEmptyState({ message, overlay = true }: VisualizerEmptyStateProps) {
  return <WidgetStatus kind="empty" message={message} overlay={overlay} />;
}
