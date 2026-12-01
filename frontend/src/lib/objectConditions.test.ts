import { describe, expect, it } from "vitest";
import { buildFilterParams } from "@/store/filterStore";
import { conditionProblem, describeCondition, newCondition } from "./objectConditions";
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

  it("describe themselves in the given unit", () => {
    expect(describeCondition({ kind: "duration", object_type: "order", min: 2 * 86400, max: null, unit: "days" }))
      .toBe("order: lasts ≥ 2 days");
    expect(describeCondition({ kind: "follows", object_type: "order", from: "Pay", to: "Ship", negate: true }))
      .toBe("order: never Pay → Ship");
  });
});
