// @vitest-environment happy-dom

import axios from "axios";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("axios", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    isAxiosError: (err: unknown) => !!(err as { isAxiosError?: boolean })?.isAxiosError,
  },
}));

import { AdvancedFilterDialog } from "./AdvancedFilterDialog";

const get = vi.mocked(axios.get);
const post = vi.mocked(axios.post);

function renderDialog(props: Partial<React.ComponentProps<typeof AdvancedFilterDialog>> = {}) {
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  render(
    <AdvancedFilterDialog
      open
      onClose={onClose}
      filterType="sql"
      fileId={7}
      availableObjectTypes={[{ name: "order", count: 3 }]}
      onSubmit={onSubmit}
      {...props}
    />,
  );
  return { onSubmit, onClose };
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
});
afterEach(() => cleanup());

describe("AdvancedFilterDialog", () => {
  it("previews a SQL rule and submits it once the backend accepts it", async () => {
    post.mockResolvedValue({ data: { objects: null, events: { matched: 2, total: 6 } } });
    const { onSubmit, onClose } = renderDialog();
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toHaveProperty("disabled", true);

    fireEvent.change(screen.getByLabelText("Events WHERE clause"), { target: { value: "activity = 'pay'" } });
    await waitFor(() => expect(screen.getByTestId("advanced-filter-preview").textContent).toContain("2 of 6 events"));
    expect(post).toHaveBeenCalledWith(
      "/api/files/7/filter_rule_preview/",
      { rule: { type: "sql", params: { objects: null, events: "activity = 'pay'" } } },
      { _skipGlobalFilter: true },
    );

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(onSubmit).toHaveBeenCalledWith({ objects: null, events: "activity = 'pay'" });
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps Done disabled while the backend refuses the rule", async () => {
    post.mockRejectedValue({ isAxiosError: true, response: { data: { error: "the events clause failed: nope" } } });
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByLabelText("Objects WHERE clause"), { target: { value: "nope = 1" } });
    await waitFor(() =>
      expect(screen.getByTestId("advanced-filter-preview").textContent).toContain("the events clause failed"),
    );
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toHaveProperty("disabled", true);
    fireEvent.click(done);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("picks the stored variant and execution columns and keeps the top share", async () => {
    get.mockImplementation(async (_url: string, config?: { params?: Record<string, string> }) => {
      const kind = config?.params?.kind;
      if (kind === "attributes") {
        return {
          data: {
            total: 6,
            attributes: [
              { name: "resource", non_null_count: 4, distinct_count: 3, numeric: false },
              { name: "process execution", non_null_count: 6, distinct_count: 3, numeric: false },
              { name: "variant", non_null_count: 6, distinct_count: 2, numeric: false },
            ],
          },
        };
      }
      return {
        data: {
          values: [
            { name: "V1", count: 2 },
            { name: "V2", count: 1 },
          ],
          truncated: false,
          total: 6,
          non_null_count: 6,
          null_count: 0,
          distinct_count: 2,
          numeric: false,
          min: null,
          max: null,
        },
      };
    });
    post.mockResolvedValue({ data: { objects: null, events: { matched: 4, total: 6 } } });
    const { onSubmit } = renderDialog({ filterType: "variant" });

    await waitFor(() => expect(screen.getByText(/covering 2 of 3 executions/)).toBeTruthy());
    expect(get).toHaveBeenCalledWith(
      "/api/files/7/filter_options/",
      expect.objectContaining({
        params: expect.objectContaining({ kind: "values", attribute: "variant", count_by: "process execution" }),
      }),
    );
    fireEvent.change(screen.getByLabelText("Percent of variants"), { target: { value: "50" } });
    await waitFor(() => expect(screen.getByTestId("advanced-filter-preview").textContent).toContain("4 of 6 events"));
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(onSubmit).toHaveBeenCalledWith({
      column: "variant",
      count_column: "process execution",
      mode: "top",
      percent: 50,
    });
  });

  it("edits an existing rule and does not resubmit it unchanged", async () => {
    post.mockResolvedValue({ data: { objects: { matched: 1, total: 3, object_type: "order" }, events: null } });
    get.mockResolvedValue({ data: { count: 0, min: null, max: null, bins: [] } });
    renderDialog({
      filterType: "object_lifespan",
      existingRule: {
        id: "x",
        type: "object_lifespan",
        enabled: true,
        params: { object_type: "order", min_seconds: 3600, max_seconds: null },
      },
    });
    await waitFor(() => expect(screen.getByTestId("advanced-filter-preview").textContent).toContain("1 of 3 objects of type order"));
    expect(screen.getByRole("button", { name: "Done" })).toHaveProperty("disabled", true);
  });

  it("refuses a selection too large to store, saying why", async () => {
    // A few very long values: past the per-rule budget without rendering thousands of rows.
    const values = Array.from({ length: 40 }, (_, i) => ({ name: `customer-${i}-${"x".repeat(7000)}`, count: 1 }));
    get.mockImplementation(async (_url: string, config?: { params?: Record<string, string> }) =>
      config?.params?.kind === "attributes"
        ? { data: { total: 40, attributes: [{ name: "customer", non_null_count: 40, distinct_count: 40, numeric: false }] } }
        : {
            data: {
              values, truncated: false, total: 40, non_null_count: 40, null_count: 0,
              distinct_count: 40, numeric: false, min: null, max: null,
            },
          },
    );
    const { onSubmit } = renderDialog({ filterType: "event_attribute" });
    await waitFor(() => expect(screen.getByText(/^customer-0-/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /^Select all/ }));
    await waitFor(() =>
      expect(screen.getByTestId("advanced-filter-preview").textContent).toContain("Too many values selected (40)."),
    );
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toHaveProperty("disabled", true);
    fireEvent.click(done);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});
