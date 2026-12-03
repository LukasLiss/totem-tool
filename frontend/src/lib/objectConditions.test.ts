import { describe, expect, it } from "vitest";
import { buildFilterParams, getEffectiveFilterConfig, useFilterStore } from "@/store/filterStore";
import { conditionProblem, describeCondition, newCondition, parseObjectConditions } from "./objectConditions";
import type { ObjectCondition } from "@/contexts/FilterStackContext";

describe("object conditions", () => {
  it("encode as one JSON query param", () => {
    const rules: ObjectCondition[] = [
      { kind: "activity", object_type: "order", mode: "none", activities: ["Cancel"] },
    ];
    const params = buildFilterParams([
      { id: "a", type: "object_rules", enabled: true, params: { rules } },
      { id: "b", type: "activity", enabled: true, params: { include: ["Pay"] } },
    ]);
    expect(JSON.parse(params.object_rules)).toEqual(rules);
    expect(params.activities).toBe("Pay");
  });

  it("send nothing when disabled or empty", () => {
    expect(buildFilterParams([
      { id: "a", type: "object_rules", enabled: false, params: { rules: [newCondition("duration", "order")] } },
      { id: "b", type: "object_rules", enabled: true, params: { rules: [] } },
    ])).toEqual({});
  });

  it("report what is missing", () => {
    expect(conditionProblem(newCondition("duration", "order"))).toMatch(/minimum/);
    expect(conditionProblem({ kind: "event_count", object_type: "order", min: 5, max: 2 })).toMatch(/above/);
    expect(conditionProblem(newCondition("follows", "order"))).toMatch(/both/);
    expect(conditionProblem({ kind: "endpoints", object_type: "order", start: ["Create"], end: [] })).toBeNull();
  });

  it("parse back from a saved local filter, dropping junk and filling defaults", () => {
    const saved = JSON.stringify([
      { kind: "duration", object_type: "order", min: 60 },
      { kind: "bogus", object_type: "order" },
      "not a condition",
    ]);
    expect(parseObjectConditions(saved)).toEqual([
      { kind: "duration", object_type: "order", min: 60, max: null, unit: "days" },
    ]);
    expect(parseObjectConditions("{broken")).toEqual([]);
    expect(parseObjectConditions(undefined)).toEqual([]);
  });

  it("apply both the global and the local conditions when combined", () => {
    const global: ObjectCondition = { kind: "event_count", object_type: "order", min: 2, max: null };
    const local: ObjectCondition = { kind: "activity", object_type: "item", mode: "any", activities: ["Pick"] };
    useFilterStore.getState().setApplied([{ id: "g", type: "object_rules", enabled: true, params: { rules: [global] } }]);
    try {
      const { params } = getEffectiveFilterConfig({ object_rules: JSON.stringify([local]) }, true);
      expect(JSON.parse(params!.object_rules)).toEqual([global, local]);
      // With the global filter switched off, only the widget's own conditions apply.
      const off = getEffectiveFilterConfig({ object_rules: JSON.stringify([local]) }, false);
      expect(JSON.parse(off.params!.object_rules)).toEqual([local]);
    } finally {
      useFilterStore.getState().clear();
    }
  });

  it("describe themselves in the given unit", () => {
    expect(describeCondition({ kind: "duration", object_type: "order", min: 2 * 86400, max: null, unit: "days" }))
      .toBe("order: lasts ≥ 2 days");
    expect(describeCondition({ kind: "follows", object_type: "order", from: "Pay", to: "Ship", negate: true }))
      .toBe("order: never Pay → Ship");
  });
});
