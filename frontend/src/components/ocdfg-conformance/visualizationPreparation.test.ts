// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import type { ProjectAsset } from "@/api/assetsApi";
import type { OcdfgConformanceResponse } from "@/api/ocdfgConformanceApi";

import {
  isDeviationArc,
  isOcdfgAssetContent,
  isValidConformanceResponse,
  prepareOcdfgVisualization,
} from "./visualizationPreparation";

const CONTENT = {
  schema: "ocdfg",
  version: 1,
  object_types: ["item"],
  activities: ["pick item"],
  edges: [{ source: "__start__:item", target: "pick item", object_type: "item" }],
};

function asset(overrides: Partial<ProjectAsset> = {}): ProjectAsset {
  return {
    id: 4,
    project: 7,
    name: "model",
    asset_type: "OCDFG",
    content_json: CONTENT,
    metadata: {},
    created_by: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    ...overrides,
  } as ProjectAsset;
}

function response(
  overrides: Partial<OcdfgConformanceResponse> = {}
): OcdfgConformanceResponse {
  return {
    file_id: 3,
    asset_id: 4,
    max_objects: 100000,
    timeout_s: 120,
    fitness: 0.8,
    fitness_by_object_type: { item: 0.8 },
    object_type_metrics: {
      item: {
        objects: 10,
        fitting_objects: 8,
        deviating_objects: 2,
        unalignable_objects: 0,
        total_cost: 2,
        fitness: 0.8,
      },
    },
    object_counts: { item: 10 },
    deviation_arcs: [
      {
        object_type: "item",
        source: "pick item",
        target: "pick item",
        kind: "logMove",
        objects: 1,
        events: 1,
      },
    ],
    unmapped_activities: [],
    object_types_not_in_model: [],
    object_types_not_in_log: [],
    object_types_without_path: [],
    truncated: false,
    ...overrides,
  };
}

describe("prepareOcdfgVisualization", () => {
  it("is ready when the result matches the selected asset and log", () => {
    const prepared = prepareOcdfgVisualization(asset(), response(), 3);
    expect(prepared.status).toBe("ready");
  });

  it("is unavailable without an asset or a result", () => {
    expect(prepareOcdfgVisualization(null, response(), 3).status).toBe(
      "unavailable"
    );
    expect(prepareOcdfgVisualization(asset(), null, 3).status).toBe(
      "unavailable"
    );
  });

  it("refuses a result from a different log or a different model", () => {
    expect(prepareOcdfgVisualization(asset(), response(), 99).status).toBe(
      "unavailable"
    );
    expect(
      prepareOcdfgVisualization(asset({ id: 42 }), response(), 3).status
    ).toBe("unavailable");
  });

  it("flags a malformed payload rather than drawing it", () => {
    const broken = { ...response(), object_counts: { item: "ten" } };
    const prepared = prepareOcdfgVisualization(
      asset(),
      broken as unknown as OcdfgConformanceResponse,
      3
    );
    expect(prepared.status).toBe("invalid");
  });

  it("flags an asset that is not a canonical OC-DFG document", () => {
    const prepared = prepareOcdfgVisualization(
      asset({ content_json: { schema: "totem", version: 1 } }),
      response(),
      3
    );
    expect(prepared.status).toBe("invalid");
  });

  it("is empty when the model and log share no object type", () => {
    const prepared = prepareOcdfgVisualization(
      asset(),
      response({ object_type_metrics: {}, fitness_by_object_type: {} }),
      3
    );
    expect(prepared.status).toBe("empty");
  });
});

describe("isValidConformanceResponse", () => {
  it("accepts the contract and rejects near misses", () => {
    expect(isValidConformanceResponse(response())).toBe(true);
    expect(isValidConformanceResponse(null)).toBe(false);
    expect(isValidConformanceResponse({ ...response(), fitness: "high" })).toBe(
      false
    );
    expect(
      isValidConformanceResponse({ ...response(), deviation_arcs: [{}] })
    ).toBe(false);
  });

  it("accepts a null fitness, which is how 'no data' is spelled", () => {
    expect(
      isValidConformanceResponse(
        response({ fitness: null, fitness_by_object_type: { item: null } })
      )
    ).toBe(true);
  });
});

describe("isDeviationArc", () => {
  it("requires a known kind", () => {
    const arc = response().deviation_arcs[0];
    expect(isDeviationArc(arc)).toBe(true);
    expect(isDeviationArc({ ...arc, kind: "somethingElse" })).toBe(false);
  });
});

describe("isOcdfgAssetContent", () => {
  it("checks schema and version", () => {
    expect(isOcdfgAssetContent(CONTENT)).toBe(true);
    expect(isOcdfgAssetContent({ ...CONTENT, version: 2 })).toBe(false);
    expect(isOcdfgAssetContent({ ...CONTENT, schema: "ocpn" })).toBe(false);
  });
});
