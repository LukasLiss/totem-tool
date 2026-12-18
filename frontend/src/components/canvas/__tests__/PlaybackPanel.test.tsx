// @vitest-environment happy-dom

import { createRef, type RefObject } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaybackPanel, type PlaybackPanelProps } from '../PlaybackPanel';
import { activityStrip, FLASH_STEPS, flashIndex, fmtPlaybackClock, fmtPlaybackDate, loadFlashSeconds, saveFlashSeconds, type ActivitySeries } from '../playback';

const KEY = 'test.playbackPanelSize';
const DAY = 86400;
// Local midnight, so the clock reads the same in every time zone.
const START = new Date(2024, 2, 1).getTime() / 1000;
const TIMELINE = { start: START, end: START + 10 * DAY };

afterEach(() => {
  cleanup();
  localStorage.removeItem(`${KEY}.expanded`);
});

function panel(props: Partial<PlaybackPanelProps> = {}) {
  const handlers = {
    onClose: vi.fn(),
    onPlay: vi.fn(),
    onPause: vi.fn(),
    onLoopChange: vi.fn(),
    onStop: vi.fn(),
    onSpeedChange: vi.fn(),
    onScrub: vi.fn(),
  };
  const chartMovers: RefObject<((t: number) => void) | null>[] = [];
  const utils = render(
    <PlaybackPanel
      open
      status={{ kind: 'ready' }}
      timeline={TIMELINE}
      time={START}
      renderChart={(height, mover) => {
        chartMovers.push(mover);
        return <div data-testid="chart" data-height={height} />;
      }}
      playing={false}
      loop={false}
      speed={100}
      sizeKey={KEY}
      {...handlers}
      {...props}
    />,
  );
  const expand = () => fireEvent.click(utils.getByRole('button', { name: 'Show the chart' }));
  return { ...utils, ...handlers, expand, chartMovers };
}

describe('PlaybackPanel', () => {
  it('is compact: play and stop, the moment, the speed and the time slider; no chart', () => {
    const utils = panel();
    fireEvent.click(utils.getByTitle('Play'));
    expect(utils.onPlay).toHaveBeenCalled();
    fireEvent.click(utils.getByTitle('Stop'));
    expect(utils.onStop).toHaveBeenCalled();
    expect(utils.getByTestId('playback-animation-date').textContent).toBe(fmtPlaybackDate(START));
    expect(utils.getByText(fmtPlaybackClock(START, TIMELINE))).not.toBeNull();
    expect(utils.getByRole('button', { name: 'Playback speed: 100×' })).not.toBeNull();
    expect(utils.getByRole('slider', { name: 'Point in time' })).not.toBeNull();
    expect(utils.queryByTestId('chart')).toBeNull();
    fireEvent.click(utils.getByRole('button', { name: 'Loop', pressed: false }));
    expect(utils.onLoopChange).toHaveBeenCalledWith(true);
  });

  it('pauses while playing', () => {
    const utils = panel({ playing: true });
    fireEvent.click(utils.getByTitle('Pause'));
    expect(utils.onPause).toHaveBeenCalled();
  });

  it('jumps to the moment clicked on the time slider, and moves with the keys', () => {
    const utils = panel({ time: START + 5 * DAY });
    const slider = utils.getByRole('slider', { name: 'Point in time' });
    slider.getBoundingClientRect = () => ({ left: 100, width: 200, top: 0, height: 28, right: 300, bottom: 28, x: 100, y: 0, toJSON: () => ({}) });
    // happy-dom has no pointer capture.
    Object.assign(slider, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
    fireEvent.pointerDown(slider, { clientX: 150, pointerId: 1 });
    expect(utils.onScrub).toHaveBeenLastCalledWith(START + 2.5 * DAY);
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(utils.onScrub).toHaveBeenLastCalledWith(START + 5.1 * DAY);
    fireEvent.keyDown(slider, { key: 'End' });
    expect(utils.onScrub).toHaveBeenLastCalledWith(TIMELINE.end);
  });

  it('is inset as the chart’s plot, so the thumb sits above the playhead', () => {
    const utils = panel();
    expect(utils.getByRole('slider', { name: 'Point in time' }).className.split(' ')).toContain('mx-2');
  });

  it('goes into the host, if given', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const utils = panel({ host });
    expect(utils.container.innerHTML).toBe('');
    expect(host.querySelector('[data-testid="playback-animation-panel"]')).not.toBeNull();
    host.remove();
  });

  it('expands to the chart and the extra row, and remembers it', () => {
    let utils = panel({ extraRow: <span>Connectors</span> });
    expect(utils.queryByText('Connectors')).toBeNull();
    utils.expand();
    expect(utils.getByTestId('chart')).not.toBeNull();
    expect(utils.getByText('Connectors')).not.toBeNull();
    cleanup();
    utils = panel();
    expect(utils.getByTestId('chart')).not.toBeNull();
    fireEvent.click(utils.getByRole('button', { name: 'Hide the chart' }));
    expect(utils.queryByTestId('chart')).toBeNull();
  });

  it('has a grip for the width only while compact, for the chart’s height too when expanded', () => {
    const utils = panel();
    expect(utils.getByRole('separator', { name: 'Resize animation panel' }).getAttribute('title')).toBe('Drag to change the width');
    utils.expand();
    expect(utils.getByRole('separator', { name: 'Resize animation panel' }).getAttribute('title')).toBe('Drag to resize');
  });

  it('opens the speed slider from the chip', () => {
    const utils = panel();
    fireEvent.click(utils.getByRole('button', { name: 'Playback speed: 100×' }));
    expect(utils.getByRole('slider', { name: 'Playback speed' })).not.toBeNull();
  });

  it('sets the flash length under the speed, only when given', () => {
    let utils = panel();
    fireEvent.click(utils.getByRole('button', { name: 'Playback speed: 100×' }));
    expect(utils.queryByRole('slider', { name: 'Flash length' })).toBeNull();
    cleanup();
    const onChange = vi.fn();
    utils = panel({ flash: { seconds: 0.3, onChange } });
    fireEvent.click(utils.getByRole('button', { name: 'Playback speed: 100×' }));
    const slider = utils.getByRole('slider', { name: 'Flash length' });
    expect(utils.getByText('0.3 s')).not.toBeNull();
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith(0.5);
  });

  it('draws the activity strip, the part already played darker', () => {
    const utils = panel({ strip: [0, 0.5, 1, 0.25], time: START + 5 * DAY });
    const bars = [...utils.getByRole('slider', { name: 'Point in time' }).parentElement!.querySelectorAll('[aria-hidden] > div')] as HTMLElement[];
    expect(bars).toHaveLength(4);
    expect(bars.map((b) => b.style.height)).toEqual(['2px', '7px', '14px', '4px']);
    const played = bars.map((b) => b.style.background.includes('148, 163, 184') || b.style.background === '#94a3b8');
    expect(played).toEqual([true, true, false, false]);
  });

  it('moves the slider, the moment and the chart’s playhead through the mover, without a render', () => {
    const moverRef = createRef<((t: number) => void) | null>() as RefObject<((t: number) => void) | null>;
    const utils = panel({ moverRef });
    utils.expand();
    const chartMove = vi.fn();
    utils.chartMovers.at(-1)!.current = chartMove;
    const t = START + 5 * DAY + 3600;
    act(() => moverRef.current!(t));
    expect(utils.getByTestId('playback-animation-date').textContent).toBe(fmtPlaybackDate(t));
    expect(utils.getByText(fmtPlaybackClock(t, TIMELINE))).not.toBeNull();
    expect(chartMove).toHaveBeenCalledWith(t);
    cleanup();
    expect(moverRef.current).toBeNull();
  });

  it('shows the loading line, and a message with Stop, instead of the controls', () => {
    let utils = panel({ status: { kind: 'loading', text: 'Loading the handovers…' } });
    expect(utils.getByText('Loading the handovers…')).not.toBeNull();
    expect(utils.queryByRole('slider', { name: 'Point in time' })).toBeNull();
    cleanup();
    utils = panel({ status: { kind: 'message', text: 'Nothing to animate.' } });
    fireEvent.click(utils.getByTitle('Stop'));
    expect(utils.onStop).toHaveBeenCalled();
  });

  it('while recording: a red mark in place of play, compact, the controls inert, Escape keeps it open', () => {
    localStorage.setItem(`${KEY}.expanded`, 'true');
    const utils = panel({ recording: true });
    expect(utils.queryByTitle('Play')).toBeNull();
    expect(utils.getByTestId('playback-recording').tagName).not.toBe('BUTTON');
    // The chart (it could move the playhead) is hidden, and the chevron is off.
    expect(utils.queryByTestId('chart')).toBeNull();
    const card = utils.getByRole('group', { name: 'Animation, recording a video' });
    expect(card.querySelectorAll('[inert]').length).toBe(3);
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(utils.onClose).not.toHaveBeenCalled();
  });

  it('the strip follows the mover', () => {
    const moverRef = createRef<((t: number) => void) | null>() as RefObject<((t: number) => void) | null>;
    const utils = panel({ moverRef, strip: [1, 1, 1, 1], time: START });
    const bars = () => [...utils.getByRole('slider', { name: 'Point in time' }).parentElement!.querySelectorAll('[aria-hidden] > div')] as HTMLElement[];
    const played = () => bars().map((b) => b.style.background.includes('148, 163, 184') || b.style.background === '#94a3b8');
    expect(played()).toEqual([false, false, false, false]);
    act(() => moverRef.current!(START + 8 * DAY));
    expect(played()).toEqual([true, true, true, false]);
  });

  it('closes the speed slider on a press elsewhere, even one the card stops', () => {
    const utils = panel();
    fireEvent.click(utils.getByRole('button', { name: 'Playback speed: 100×' }));
    expect(utils.queryByRole('slider', { name: 'Playback speed' })).not.toBeNull();
    // A press in the card, which stops pointer events from reaching the page.
    act(() => {
      utils.getByTestId('playback-animation-date').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(utils.queryByRole('slider', { name: 'Playback speed' })).toBeNull();
  });

  it('hides on Escape', () => {
    const utils = panel();
    fireEvent.keyDown(utils.getByRole('group', { name: 'Animation' }), { key: 'Escape' });
    expect(utils.onClose).toHaveBeenCalled();
  });

  it('renders nothing while closed', () => {
    const utils = panel({ open: false });
    expect(utils.container.innerHTML).toBe('');
  });
});

describe('playback helpers', () => {
  it('reads the clock with the day of the log, the day only over two days or more', () => {
    expect(fmtPlaybackClock(START + 2 * DAY + 3600, TIMELINE)).toMatch(/· day 3 of 10$/);
    expect(fmtPlaybackClock(START + 3600, { start: START, end: START + DAY })).not.toMatch(/day/);
  });

  it('sums the lines into a strip of bins, scaled to the busiest', () => {
    const series = {
      kind: 'step',
      lines: [{ key: 'a', label: 'a', color: '#000', points: [] }],
      valueAt: (t: number) => ({ a: t < START + 5 * DAY ? 2 : -4, b: Number.NaN }),
      format: String,
    } as ActivitySeries;
    expect(activityStrip(series, TIMELINE, 4)).toEqual([0.5, 0.5, 1, 1]);
    expect(activityStrip({ ...series, lines: [] }, TIMELINE, 4)).toEqual([]);
  });
});

describe('flash length', () => {
  it('snaps to its steps and is kept per key, a stored value off the steps ignored', () => {
    expect(FLASH_STEPS[flashIndex(0.3)]).toBe(0.3);
    expect(FLASH_STEPS[flashIndex(0.9)]).toBe(1);
    const key = 'test.flashSeconds';
    expect(loadFlashSeconds(key, 0.3)).toBe(0.3);
    saveFlashSeconds(key, 1.5);
    expect(loadFlashSeconds(key, 0.3)).toBe(1.5);
    localStorage.setItem(key, '7');
    expect(loadFlashSeconds(key, 0.3)).toBe(0.3);
    localStorage.removeItem(key);
  });
});
