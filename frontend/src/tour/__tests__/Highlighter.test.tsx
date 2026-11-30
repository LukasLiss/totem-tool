// @vitest-environment happy-dom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Highlighter } from "../Highlighter";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const step = { label: "Type a name for your dashboard.", onNext: () => {}, onSkip: () => {}, showNav: true, currentIndex: 2, totalSteps: 6, isLastStep: false };

describe("Highlighter", () => {
  // Seen in the team's testing: "Next Step" was pressed instead of opening the dialog, so the
  // step pointed at an input that was not on screen and nothing explained why.
  it("says when the step's element is not on screen, and highlights it once it appears", () => {
    render(<Highlighter tourId="dashboard-name-input" {...step} />);
    expect(screen.queryByTestId("tour-target-missing")).toBeNull(); // still within the grace period
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByTestId("tour-target-missing")).toBeTruthy();
    expect(screen.queryByTestId("tour-spotlight")).toBeNull();

    // The user opens the dialog later (well after the old 3 s polling window).
    act(() => void vi.advanceTimersByTime(5000));
    const input = document.createElement("input");
    input.setAttribute("data-tour-id", "dashboard-name-input");
    document.body.appendChild(input);
    act(() => void vi.advanceTimersByTime(300));
    expect(screen.getByTestId("tour-spotlight")).toBeTruthy();
    expect(screen.queryByTestId("tour-target-missing")).toBeNull();
  });
});
