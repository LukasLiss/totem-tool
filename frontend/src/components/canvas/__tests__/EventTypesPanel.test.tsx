// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventTypesPanel } from '../EventTypesPanel';

afterEach(cleanup);

const counts = { Ship: 1, Create: 10, Pay: 5, Pack: 5 };

function panel(share: number, collapsed = false) {
  return render(
    <EventTypesPanel
      testId="events"
      share={share}
      counts={counts}
      onPreview={vi.fn()}
      onCommit={vi.fn()}
      collapsed={collapsed}
      onCollapsedChange={vi.fn()}
    />,
  );
}

describe('EventTypesPanel', () => {
  it('lists the activities, the most frequent first, with their counts', () => {
    panel(100);
    const rows = within(screen.getByTestId('events-list')).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-activity'))).toEqual(['Create', 'Pack', 'Pay', 'Ship']);
    expect(rows[0].textContent).toBe('Create10');
    expect(rows.every((r) => r.hasAttribute('data-kept'))).toBe(true);
  });

  it('greys out what the share drops, ties kept together', () => {
    // 25% of 4 = 1 activity: Create only.
    panel(25);
    let kept = within(screen.getByTestId('events-list'))
      .getAllByRole('listitem')
      .filter((r) => r.hasAttribute('data-kept'))
      .map((r) => r.getAttribute('data-activity'));
    expect(kept).toEqual(['Create']);
    cleanup();
    // 50% of 4 = 2: Create and Pack, and Pay as frequent as Pack.
    panel(50);
    kept = within(screen.getByTestId('events-list'))
      .getAllByRole('listitem')
      .filter((r) => r.hasAttribute('data-kept'))
      .map((r) => r.getAttribute('data-activity'));
    expect(kept).toEqual(['Create', 'Pack', 'Pay']);
    expect(screen.getByTestId('events-caption').textContent).toBe('Keeps 3 of 4 activities (tie)');
  });

  it('shows the kept count on the collapsed chip', () => {
    panel(50, true);
    expect(screen.getByTestId('events').textContent).toContain('Event types · 3/4');
  });
});

describe('EventTypesPanel list controls', () => {
  it('folds the list away and back', () => {
    panel(100);
    fireEvent.click(screen.getByRole('button', { name: 'Hide the activities' }));
    expect(screen.queryByTestId('events-list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the activities' }));
    expect(screen.getByTestId('events-list')).toBeTruthy();
  });

  it('orders the least frequent first on request, equal counts by name', () => {
    panel(100);
    fireEvent.click(screen.getByTestId('events-order'));
    const rows = within(screen.getByTestId('events-list')).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-activity'))).toEqual(['Ship', 'Pack', 'Pay', 'Create']);
  });
});
