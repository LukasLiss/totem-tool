import { describe, expect, it } from "vitest";

import {
  applyProcessArea,
  columnNameError,
  matchingProcessAreaId,
  processAreaOptionLabel,
  settingsBlocker,
  storedMatchesSettings,
  summarizeSettings,
  toAdvancedSettings,
} from "./settings";
import { DEFAULT_STORE_SETTINGS, type ExecutionSettings } from "./types";

const leading: ExecutionSettings = {
  extraction: "leading_1hop",
  leadingType: "order",
  businessObjectTypes: [],
  businessActivities: [],
};
const resourceAware: ExecutionSettings = {
  extraction: "resource_aware",
  leadingType: "",
  businessObjectTypes: ["item", "order"],
  businessActivities: ["place order"],
};
const area = {
  id: "level-0-area-0",
  level: 0,
  label: "order & item",
  objectTypes: ["order", "item"],
  activities: ["place order"],
};

describe("columnNameError", () => {
  it("accepts plain names and rejects fixed or malformed ones", () => {
    expect(columnNameError("process execution")).toBeNull();
    expect(columnNameError("exec_id-1")).toBeNull();
    expect(columnNameError("")).toMatch(/Enter/);
    expect(columnNameError("event_id")).toMatch(/fixed column/);
    expect(columnNameError('bad"name')).toMatch(/Use 1–64/);
    expect(columnNameError("a".repeat(65))).toMatch(/Use 1–64/);
  });
});

describe("settingsBlocker", () => {
  it("requires a leading type for leading extractions", () => {
    expect(settingsBlocker({ ...leading, leadingType: "" }, DEFAULT_STORE_SETTINGS)).toMatch(/leading/);
    expect(settingsBlocker(leading, DEFAULT_STORE_SETTINGS)).toBeNull();
  });

  it("requires business object types for the resource-aware extraction", () => {
    expect(
      settingsBlocker({ ...resourceAware, businessObjectTypes: [] }, DEFAULT_STORE_SETTINGS),
    ).toMatch(/business object type/);
    expect(settingsBlocker(resourceAware, DEFAULT_STORE_SETTINGS)).toBeNull();
  });

  it("validates the store columns only when storing is enabled", () => {
    expect(
      settingsBlocker(leading, { ...DEFAULT_STORE_SETTINGS, executionColumn: "" }),
    ).toBeNull();
    expect(
      settingsBlocker(leading, { ...DEFAULT_STORE_SETTINGS, enabled: true, executionColumn: "" }),
    ).toMatch(/Execution column/);
    expect(
      settingsBlocker(leading, {
        enabled: true,
        executionColumn: "exec",
        computeVariants: true,
        storeVariantColumn: true,
        variantColumn: "exec",
      }),
    ).toMatch(/must differ/);
    expect(
      settingsBlocker(leading, {
        enabled: true,
        executionColumn: "exec",
        computeVariants: false,
        storeVariantColumn: true,
        variantColumn: "",
      }),
    ).toBeNull();
  });
});

describe("process areas", () => {
  it("applies an area as business objects and activities", () => {
    const next = applyProcessArea(leading, area);
    expect(next.extraction).toBe("resource_aware");
    expect(next.businessObjectTypes).toEqual(["item", "order"]);
    expect(next.businessActivities).toEqual(["place order"]);
    expect(next.leadingType).toBe("order");
  });

  it("recognises the area matching the current selection", () => {
    expect(matchingProcessAreaId(resourceAware, [area])).toBe(area.id);
    expect(matchingProcessAreaId({ ...resourceAware, businessActivities: [] }, [area])).toBeNull();
    expect(matchingProcessAreaId(leading, [area])).toBeNull();
  });

  it("labels areas by their object types and level", () => {
    expect(processAreaOptionLabel(area)).toBe("order, item · level 0");
    expect(
      processAreaOptionLabel({ ...area, objectTypes: ["a", "b", "c", "d"] }, 2),
    ).toBe("a, b +2 more · level 0");
  });
});

describe("summaries and persistence", () => {
  it("summarises the active settings in one line", () => {
    expect(summarizeSettings(leading, "wl+vf2", DEFAULT_STORE_SETTINGS)).toBe(
      "Leading type — 1-hop · leading: order · WL + VF2",
    );
    expect(
      summarizeSettings(resourceAware, "exact", {
        ...DEFAULT_STORE_SETTINGS,
        enabled: true,
        computeVariants: false,
      }),
    ).toBe("Resource-aware · 2 business object types · 1 business activity · store executions only");
  });

  it("converts to the dashboard-persisted shape", () => {
    expect(toAdvancedSettings(resourceAware, "wl", 30, "custom")).toEqual({
      mode: "custom",
      area_execution_column: "process-executions-cc-process-areas",
      area_variant_column: "variant-cc-process-areas",
      extraction: "resource_aware",
      iso: "wl",
      timeout_s: 30,
      leading_type: "",
      business_object_types: ["item", "order"],
      business_activities: ["place order"],
      process_area_asset: null,
    });
  });
});

describe("storedMatchesSettings", () => {
  const areaStored = {
    kind: "process_areas" as const,
    metadata: {
      iso: "wl+vf2" as const,
      areas: [
        { label: "order", object_types: ["order", "item"], activities: ["place order", "pick item"] },
        { label: "worker", object_types: ["worker"], activities: [] },
      ],
    },
  };
  const areaRequests = [
    { label: "worker", object_types: ["worker"], activities: [] },
    { label: "Orders", object_types: ["item", "order"], activities: ["pick item", "place order"] },
  ];

  it("accepts process-area results with the same grouping and areas", () => {
    expect(storedMatchesSettings(areaStored, "process_areas", leading, "wl+vf2", areaRequests)).toBe(true);
    // Unknown areas (not computed yet) are not held against the stored result.
    expect(storedMatchesSettings(areaStored, "process_areas", leading, "wl+vf2", null)).toBe(true);
  });

  it("rejects process-area results with other grouping, areas or kind", () => {
    expect(storedMatchesSettings(areaStored, "process_areas", leading, "trace", null)).toBe(false);
    expect(
      storedMatchesSettings(areaStored, "process_areas", leading, "wl+vf2", areaRequests.slice(1)),
    ).toBe(false);
    expect(storedMatchesSettings(areaStored, "custom", leading, "wl+vf2")).toBe(false);
  });

  it("compares the activities of every process area as a set", () => {
    const otherActivities = [
      areaRequests[0],
      { ...areaRequests[1], activities: ["place order"] },
    ];
    expect(storedMatchesSettings(areaStored, "process_areas", leading, "wl+vf2", otherActivities)).toBe(false);
    // Activities moved from one area to the other: same object types, other areas.
    const moved = [
      { ...areaRequests[0], activities: ["pick item"] },
      { ...areaRequests[1], activities: ["place order"] },
    ];
    expect(storedMatchesSettings(areaStored, "process_areas", leading, "wl+vf2", moved)).toBe(false);
  });

  it("does not show results stored without activities as current", () => {
    const legacy = {
      kind: "process_areas" as const,
      metadata: {
        iso: "wl+vf2" as const,
        areas: [
          { label: "order", object_types: ["order", "item"] },
          { label: "worker", object_types: ["worker"] },
        ],
      },
    };
    expect(storedMatchesSettings(legacy, "process_areas", leading, "wl+vf2", areaRequests)).toBe(false);
  });

  it("compares the extraction parameters in custom mode", () => {
    const stored = {
      kind: "custom" as const,
      metadata: {
        iso: "wl+vf2" as const,
        extraction: "resource_aware" as const,
        business_object_types: ["order", "item"],
        business_activities: ["place order"],
      },
    };
    expect(storedMatchesSettings(stored, "custom", resourceAware, "wl+vf2")).toBe(true);
    expect(
      storedMatchesSettings(stored, "custom", { ...resourceAware, businessActivities: [] }, "wl+vf2"),
    ).toBe(false);
    expect(storedMatchesSettings(stored, "custom", leading, "wl+vf2")).toBe(false);
    expect(
      storedMatchesSettings(
        { kind: "custom", metadata: { iso: "wl+vf2", extraction: "leading_1hop", leading_type: "order" } },
        "custom",
        leading,
        "wl+vf2",
      ),
    ).toBe(true);
  });
});
