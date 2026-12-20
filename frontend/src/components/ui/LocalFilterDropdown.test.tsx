// @vitest-environment happy-dom

import axios from "axios";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("axios", () => ({ default: { get: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), info: vi.fn() } }));

import { toast } from "sonner";
import { LocalFilterDropdown } from "./LocalFilterDropdown";
import { useLocalFilterClipboard } from "@/store/localFilterClipboard";

const SOURCE = {
  activities: "Pay,Ship",
  object_rules: JSON.stringify([{ kind: "event_count", object_type: "order", min: 2, max: null }]),
};

function open(button: HTMLElement) {
  fireEvent.click(button);
}

beforeEach(() => {
  vi.mocked(axios.get).mockResolvedValue({ data: [] });
  useLocalFilterClipboard.setState({ clip: null });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("copying a local filter between components", () => {
  it("pastes the copied selection into another component, applied on Apply", () => {
    const onTargetChange = vi.fn();
    render(
      <>
        <div data-testid="source"><LocalFilterDropdown fileId={1} value={SOURCE} onFilterChange={vi.fn()} /></div>
        <div data-testid="target"><LocalFilterDropdown fileId={1} onFilterChange={onTargetChange} /></div>
      </>,
    );
    const [sourceButton, targetButton] = screen.getAllByTitle(/^Local filter/);

    open(sourceButton);
    fireEvent.click(screen.getByRole("button", { name: "Copy local filter" }));
    expect(useLocalFilterClipboard.getState().clip).toEqual({ params: SOURCE, fileId: "1" });
    open(sourceButton); // close

    open(targetButton);
    fireEvent.click(screen.getByRole("button", { name: "Paste local filter" }));
    expect(onTargetChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onTargetChange).toHaveBeenCalledWith(SOURCE);
    expect(vi.mocked(toast.info).mock.calls[0][1]?.description).toBeUndefined();
  });

  it("warns when the copy came from another event log", () => {
    useLocalFilterClipboard.getState().copy({ params: SOURCE, fileId: "99" });
    render(<LocalFilterDropdown fileId={1} onFilterChange={vi.fn()} />);
    open(screen.getByTitle("Local filter"));
    fireEvent.click(screen.getByRole("button", { name: "Paste local filter" }));
    expect(vi.mocked(toast.info).mock.calls[0][1]?.description).toMatch(/another event log/);
  });

  it("offers nothing to copy or paste when both are empty", () => {
    render(<LocalFilterDropdown fileId={1} onFilterChange={vi.fn()} />);
    open(screen.getByTitle("Local filter"));
    expect((screen.getByRole("button", { name: "Copy local filter" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Paste local filter" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the copy across reloads", () => {
    useLocalFilterClipboard.getState().copy({ params: SOURCE, fileId: "1" });
    expect(JSON.parse(localStorage.getItem("totem_local_filter_clipboard")!)).toEqual({ params: SOURCE, fileId: "1" });
  });
});

describe("the activity-frequency entry of the DFG's event-type slider", () => {
  const ENTRY = JSON.stringify({ share: 80, keep: ["Pay", "Ship"] });
  const WITH_ENTRY = { ...SOURCE, activity_frequency: ENTRY };

  it("is shown as its own row, apart from the user's activities", () => {
    render(<LocalFilterDropdown fileId={1} value={WITH_ENTRY} onFilterChange={vi.fn()} />);
    open(screen.getByTitle(/^Local filter/));
    const row = screen.getByTestId("local-filter-activity-frequency");
    expect(row.textContent).toMatch(/Most frequent activities/);
    expect(row.textContent).toMatch(/Top 80% kept/);
    expect(row.textContent).toMatch(/2 kept/);
    expect(row.getAttribute("title")).toMatch(/Kept: Pay, Ship/);
  });

  it("is kept when another rule is removed, and can be removed alone", () => {
    const onChange = vi.fn();
    render(<LocalFilterDropdown fileId={1} value={WITH_ENTRY} onFilterChange={onChange} />);
    open(screen.getByTitle(/^Local filter/));
    fireEvent.click(screen.getByTitle("Remove Activities filter"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith({ object_rules: SOURCE.object_rules, activity_frequency: ENTRY });

    open(screen.getByTitle(/^Local filter/));
    fireEvent.click(screen.getByRole("button", { name: "Remove the most frequent activities filter" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith({ object_rules: SOURCE.object_rules });
  });

  it("is copied and pasted with the rest of the local filter", () => {
    const onTargetChange = vi.fn();
    render(
      <>
        <LocalFilterDropdown fileId={1} value={WITH_ENTRY} onFilterChange={vi.fn()} />
        <LocalFilterDropdown fileId={1} onFilterChange={onTargetChange} />
      </>,
    );
    const [sourceButton, targetButton] = screen.getAllByTitle(/^Local filter/);
    open(sourceButton);
    fireEvent.click(screen.getByRole("button", { name: "Copy local filter" }));
    expect(useLocalFilterClipboard.getState().clip?.params).toEqual(WITH_ENTRY);
    open(sourceButton); // close

    open(targetButton);
    fireEvent.click(screen.getByRole("button", { name: "Paste local filter" }));
    expect(screen.getByTestId("local-filter-activity-frequency")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onTargetChange).toHaveBeenCalledWith(WITH_ENTRY);
  });
});
