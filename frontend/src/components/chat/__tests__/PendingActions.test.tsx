// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/assistantApi", () => ({
  confirmAction: vi.fn(async (id: string, approved: boolean) => ({ status: approved ? "executed" : "cancelled", pending_action_id: id, result: {} })),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { confirmAction } from "@/api/assistantApi";
import { PendingActions, type PendingActionItem } from "../PendingActions";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const dashboard: PendingActionItem = {
  id: "a1",
  name: "create_dashboard",
  description: 'Create dashboard "Orders" with 3 components',
  arguments: {
    name: "Orders",
    components: [
      { component_name: "KpiComponent", x: 0, y: 0, w: 3, h: 2, props: { title: "Orders", query: "SELECT 1" } },
      { component_name: "TextBoxComponent", x: 3, y: 0, w: 9, h: 2, props: { text: "## Findings\nPayment reminders slow orders down" } },
      { component_name: "NewOCDFGComponent", x: 0, y: 2, w: 12, h: 7, filter: { object_types: ["orders"] } },
    ],
  },
};
const rename: PendingActionItem = { id: "a2", name: "rename_dashboard", description: 'Rename dashboard 4 to "Ops"', arguments: { dashboard_id: 4, name: "Ops" } };

describe("PendingActions", () => {
  it("previews the proposed dashboard: layout, widget titles and filters", () => {
    render(<PendingActions actions={[dashboard]} onResolved={() => {}} />);
    const preview = screen.getByTestId("proposal-preview");
    expect(screen.getByLabelText("Layout preview").children).toHaveLength(3);
    expect(preview.textContent).toContain("KPI");
    expect(preview.textContent).toContain("Orders");
    expect(preview.textContent).toContain("Findings"); // a text box shows its first line without markdown
    expect(preview.textContent).toContain("Process map");
    expect(preview.textContent).toContain("orders"); // the widget's own filter
    expect(screen.queryByTestId("pending-actions-bulk")).toBeNull(); // one proposal: no bulk buttons
  });

  it("approves every proposal in order with Approve all", async () => {
    const onResolved = vi.fn();
    render(<PendingActions actions={[dashboard, rename]} onResolved={onResolved} />);
    expect(screen.getByTestId("pending-actions-bulk").textContent).toContain("2 changes need your approval");
    fireEvent.click(screen.getByRole("button", { name: /Approve all/ }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(2));
    expect(vi.mocked(confirmAction).mock.calls).toEqual([["a1", true], ["a2", true]]);
    expect(onResolved.mock.calls.map((c) => c.slice(0, 2))).toEqual([["a1", "executed"], ["a2", "executed"]]);
  });
});
