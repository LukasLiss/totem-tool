// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectAsset } from "@/api/assetsApi";
import type { OcdfgConformanceResponse } from "@/api/ocdfgConformanceApi";
import { SelectedFileContext } from "@/contexts/SelectedFileContext";

vi.mock("@/components/ui/sidebar", () => ({
  SidebarTrigger: () => null,
}));

vi.mock("./OcdfgAssetSelector", () => ({
  OcdfgAssetSelector: () => <div data-testid="asset-selector" />,
}));

vi.mock("./useOcdfgConformanceWorkflow", () => ({
  useOcdfgConformanceWorkflow: vi.fn(),
}));

import { OcdfgConformanceView } from "./OcdfgConformanceView";
import { useOcdfgConformanceWorkflow } from "./useOcdfgConformanceWorkflow";

const mockedWorkflow = vi.mocked(useOcdfgConformanceWorkflow);

const ASSET = {
  id: 4,
  project: 7,
  name: "logistics model",
  asset_type: "OCDFG",
  content_json: {
    schema: "ocdfg",
    version: 1,
    object_types: ["item"],
    activities: ["pick item"],
    edges: [],
  },
  metadata: {},
  created_by: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
} as unknown as ProjectAsset;

function result(
  overrides: Partial<OcdfgConformanceResponse> = {}
): OcdfgConformanceResponse {
  return {
    file_id: 3,
    asset_id: 4,
    max_objects: 100000,
    timeout_s: 120,
    fitness: 0.82,
    fitness_by_object_type: { item: 0.82 },
    object_type_metrics: {
      item: {
        objects: 10,
        fitting_objects: 8,
        deviating_objects: 2,
        unalignable_objects: 0,
        total_cost: 4,
        fitness: 0.82,
      },
    },
    object_counts: { item: 10 },
    deviation_arcs: [],
    unmapped_activities: [],
    object_types_not_in_model: [],
    object_types_not_in_log: [],
    object_types_without_path: [],
    truncated: false,
    ...overrides,
  };
}

function workflowState(overrides: Record<string, unknown> = {}) {
  return {
    assetSelection: {
      assets: [ASSET],
      selectedAssetId: ASSET.id,
      selectedAsset: ASSET,
      loading: false,
      error: null,
      selectAsset: vi.fn(),
      retry: vi.fn(),
    },
    canRun: true,
    running: false,
    result: null,
    error: null,
    run: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useOcdfgConformanceWorkflow>;
}

/** The view reads the selected log from context; give it a real provider. */
function renderView() {
  return render(
    <SelectedFileContext.Provider
      value={{
        selectedFile: { id: 3, project: 7, file: "logistics.duckdb" },
        setSelectedFile: vi.fn(),
      }}
    >
      <OcdfgConformanceView />
    </SelectedFileContext.Provider>
  );
}

beforeEach(() => {
  mockedWorkflow.mockReset();
});

afterEach(cleanup);

describe("OcdfgConformanceView", () => {
  it("names itself", () => {
    mockedWorkflow.mockReturnValue(workflowState());
    renderView();
    expect(
      screen.getByRole("heading", { name: "OC-DFG Conformance" })
    ).toBeTruthy();
  });

  it("shows the error the workflow reports", () => {
    mockedWorkflow.mockReturnValue(workflowState({ error: "the log exploded" }));
    renderView();
    expect(screen.getByRole("alert").textContent).toContain("the log exploded");
  });

  it("disables the run button while a run is in flight", () => {
    mockedWorkflow.mockReturnValue(
      workflowState({ running: true, canRun: false })
    );
    renderView();
    const button = screen.getByRole("button", { name: /Running/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("runs the check when the button is pressed", () => {
    const run = vi.fn();
    mockedWorkflow.mockReturnValue(workflowState({ run }));
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /Run conformance/ }));
    expect(run).toHaveBeenCalledOnce();
  });

  it("shows the summary once a matching result arrives", () => {
    mockedWorkflow.mockReturnValue(workflowState({ result: result() }));
    renderView();

    expect(
      screen.getByRole("heading", { name: "Conformance result" })
    ).toBeTruthy();
    // Once in the overall tile, once in the item row of the per-type table.
    expect(screen.getAllByText("0.82")).toHaveLength(2);
  });

  it("warns about object types and activities left out", () => {
    mockedWorkflow.mockReturnValue(
      workflowState({
        result: result({
          object_types_not_in_model: ["package"],
          unmapped_activities: ["inspect item"],
        }),
      })
    );
    renderView();
    const notice = screen
      .getAllByRole("status")
      .map((node) => node.textContent ?? "")
      .join(" ");
    expect(notice).toContain("package");
    expect(notice).toContain("inspect item");
  });

  it("says when a layer has no route from its start to its end", () => {
    mockedWorkflow.mockReturnValue(
      workflowState({
        result: result({ object_types_without_path: ["Handling Unit"] }),
      })
    );
    renderView();
    const notice = screen
      .getAllByRole("status")
      .map((node) => node.textContent ?? "")
      .join(" ");
    expect(notice).toContain("No route from start to end");
    expect(notice).toContain("Handling Unit");
  });

  it("does not draw a result that belongs to another model", () => {
    mockedWorkflow.mockReturnValue(
      workflowState({ result: result({ asset_id: 999 }) })
    );
    renderView();
    expect(screen.queryByRole("heading", { name: "Conformance result" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Result context changed"
    );
  });
});
