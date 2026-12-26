// @vitest-environment happy-dom

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProcessAreaComponent, VariantsComponent } from "@/components/componentMap";
import type { ComponentProps } from "@/components/componentMap";
import { useProcessAreaAssetsStore } from "@/store/processAreaAssetsStore";

/**
 * Dashboard widgets are mounted in React roots of their own, so nothing here
 * provides a SelectedFileContext: the project has to come from `selectedFile`.
 */
const seen = vi.hoisted(() => ({
  layers: [] as unknown[],
  runs: [] as unknown[],
}));

vi.mock("@/api/processAreaAssetsApi", async (original) => ({
  ...(await original<object>()),
  listProcessAreaAssets: vi.fn(async (projectId: number) => [
    {
      id: 7,
      project: projectId,
      name: "My areas",
      updated_at: "2026-01-01",
      content_json: {
        levels: [{ level: 0, areas: [{ id: "a", name: "Ordering", objectTypes: ["order"], activities: [] }] }],
      },
    },
  ]),
}));

vi.mock("@/react_component/TotemVisualizer", () => ({
  default: ({ compositionLayers }: { compositionLayers?: unknown }) => {
    seen.layers.push(compositionLayers);
    return null;
  },
}));

vi.mock("@/react_component/variants/variantsApi", async (original) => ({
  ...(await original<object>()),
  fetchObjectTypes: vi.fn(async () => ["order"]),
  fetchActivities: vi.fn(async () => ["place order"]),
  fetchStoredVariantsList: vi.fn(async () => []),
  computeProcessAreaVariants: vi.fn((_fileId: number, areas: unknown) => {
    seen.runs.push(areas);
    return new Promise(() => {});
  }),
}));

const widgetProps = (settings: Record<string, unknown>): ComponentProps => ({
  node: { component_id: 1, ...settings } as unknown as ComponentProps["node"],
  selectedFile: { id: 3, project: 5 },
  dashboardId: 1,
  isEditMode: false,
  onUpdate: vi.fn(),
});

beforeEach(() => {
  seen.layers = [];
  seen.runs = [];
  useProcessAreaAssetsStore.setState({ byProject: {} });
});
afterEach(cleanup);

describe("a dashboard widget with a stored composition", () => {
  it("shows it in the process area widget", async () => {
    render(<ProcessAreaComponent {...widgetProps({ composition_asset: 7 })} />);
    await waitFor(() =>
      expect(seen.layers.at(-1)).toMatchObject([{ areas: [{ name: "Ordering", objectTypes: ["order"] }] }]),
    );
  });

  it("keeps the discovery when none is chosen", async () => {
    render(<ProcessAreaComponent {...widgetProps({})} />);
    await waitFor(() => expect(useProcessAreaAssetsStore.getState().byProject[5]?.loaded).toBe(true));
    expect(seen.layers.at(-1)).toBeNull();
  });

  it("computes the variants of its areas", async () => {
    render(
      <VariantsComponent
        {...widgetProps({ process_area_asset: 7, variants_mode: "process_areas", automatic_loading: true })}
      />,
    );
    await waitFor(() => expect(seen.runs).toMatchObject([[{ object_types: ["order"] }]]));
  });
});
