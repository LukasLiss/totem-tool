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
