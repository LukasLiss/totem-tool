// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import type { ProjectAsset } from "@/api/assetsApi";

import {
  canRunOcdfgConformance,
  formatLastChanged,
  getSelectableOcdfgAssets,
  resolveOcdfgAssetSelection,
} from "./selection";

function asset(overrides: Partial<ProjectAsset> = {}): ProjectAsset {
  return {
    id: 1,
    project: 7,
    name: "model",
    asset_type: "OCDFG",
    content_json: {},
    metadata: {},
    created_by: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    ...overrides,
  } as ProjectAsset;
}

describe("getSelectableOcdfgAssets", () => {
  it("keeps only OC-DFG assets of the given project", () => {
    const assets = [
      asset({ id: 1 }),
      asset({ id: 2, asset_type: "TOTEM" }),
      asset({ id: 3, project: 99 }),
    ];
    expect(getSelectableOcdfgAssets(assets, 7).map((a) => a.id)).toEqual([1]);
  });

  it("sorts most recently changed first, then by name, then by id", () => {
    const assets = [
      asset({ id: 1, name: "b", updated_at: "2026-12-01T10:00:00Z" }),
      asset({ id: 2, name: "a", updated_at: "2026-12-02T10:00:00Z" }),
      asset({ id: 3, name: "a", updated_at: "2026-12-01T10:00:00Z" }),
    ];
    expect(getSelectableOcdfgAssets(assets, 7).map((a) => a.id)).toEqual([2, 3, 1]);
  });

  it("returns nothing without a project", () => {
    expect(getSelectableOcdfgAssets([asset()], null)).toEqual([]);
    expect(getSelectableOcdfgAssets([asset()], 0)).toEqual([]);
  });
});

describe("resolveOcdfgAssetSelection", () => {
  it("drops a selection that is no longer in the list", () => {
    expect(resolveOcdfgAssetSelection(5, [asset({ id: 1 })])).toBeNull();
    expect(resolveOcdfgAssetSelection(1, [asset({ id: 1 })])).toBe(1);
    expect(resolveOcdfgAssetSelection(null, [asset({ id: 1 })])).toBeNull();
  });
});

describe("canRunOcdfgConformance", () => {
  const base = {
    eventLogId: 3,
    projectId: 7,
    selectedAssetId: 1,
    assets: [asset({ id: 1 })],
  };

  it("is true when everything lines up", () => {
    expect(canRunOcdfgConformance(base)).toBe(true);
  });

  it.each([
    ["no event log", { eventLogId: null }],
    ["no project", { projectId: null }],
    ["no selection", { selectedAssetId: null }],
    ["assets still loading", { assetsLoading: true }],
    ["already running", { running: true }],
  ])("is false with %s", (_label, overrides) => {
    expect(canRunOcdfgConformance({ ...base, ...overrides })).toBe(false);
  });

  it("re-checks the asset type client-side", () => {
    expect(
      canRunOcdfgConformance({
        ...base,
        assets: [asset({ id: 1, asset_type: "TOTEM" })],
      })
    ).toBe(false);
  });
});

describe("formatLastChanged", () => {
  it("survives an unparseable date", () => {
    expect(formatLastChanged("not a date")).toBe("Unknown date");
  });
});
