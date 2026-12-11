import { afterEach, describe, expect, it } from "vitest";

import type { FilterRule } from "@/contexts/FilterStackContext";
import { buildFilterParams, getEffectiveFilterConfig, useFilterStore } from "@/store/filterStore";
import {
  advancedRuleSummary,
  decodeFilterRules,
  encodeFilterRules,
  formatDuration,
  mergeFilterRulesParam,
} from "./filterRules";

const attributeRule: FilterRule = {
  id: "a",
  type: "object_attribute",
  enabled: true,
  params: { object_type: "order", attribute: "price", min: 100, max: null, keep_missing: false },
};
const sqlRule: FilterRule = {
  id: "b",
  type: "sql",
  enabled: true,
  params: { objects: null, events: "activity <> 'cancel'" },
};
const timeRule: FilterRule = { id: "t", type: "time_range", enabled: true, params: { after: 10, before: 20 } };

afterEach(() => useFilterStore.getState().clear());

describe("the filter_rules parameter", () => {
  it("carries only the enabled advanced rules, without their ids", () => {
    const raw = encodeFilterRules([timeRule, attributeRule, { ...sqlRule, enabled: false }]);
    expect(JSON.parse(raw!)).toEqual([{ type: "object_attribute", params: attributeRule.params }]);
    expect(encodeFilterRules([timeRule])).toBeUndefined();
  });

  it("round-trips through decode", () => {
    const decoded = decodeFilterRules(encodeFilterRules([attributeRule, sqlRule]));
    expect(decoded.map((r) => [r.type, r.params])).toEqual([
      ["object_attribute", attributeRule.params],
      ["sql", sqlRule.params],
    ]);
    expect(decoded.every((r) => r.enabled && r.id)).toBe(true);
  });

  it("ignores what it cannot read", () => {
    expect(decodeFilterRules("not json")).toEqual([]);
    expect(decodeFilterRules('{"type":"sql"}')).toEqual([]);
    expect(decodeFilterRules('[{"type":"time_range","params":{}},{"type":"sql"},null]')).toEqual([]);
  });

  it("merges global and local rules by concatenation", () => {
    const merged = mergeFilterRulesParam(encodeFilterRules([attributeRule]), encodeFilterRules([sqlRule]));
    expect(JSON.parse(merged!).map((r: { type: string }) => r.type)).toEqual(["object_attribute", "sql"]);
    expect(mergeFilterRulesParam(undefined, undefined)).toBeUndefined();
  });
});

describe("buildFilterParams and the global/local merge", () => {
  it("adds the advanced rules next to the basic parameters", () => {
    const params = buildFilterParams([timeRule, attributeRule]);
    expect(params.after).toBe("10");
    expect(params.before).toBe("20");
    expect(JSON.parse(params.filter_rules)).toHaveLength(1);
  });

  it("applies both the global and the local advanced rules", () => {
    useFilterStore.getState().setApplied([attributeRule]);
    const local = buildFilterParams([sqlRule]);
    const config = getEffectiveFilterConfig(local, true);
    expect(config._skipGlobalFilter).toBe(true);
    expect(JSON.parse(config.params!.filter_rules).map((r: { type: string }) => r.type)).toEqual([
      "object_attribute",
      "sql",
    ]);
  });

  it("keeps the global advanced rules when the local filter only sets a basic one", () => {
    useFilterStore.getState().setApplied([attributeRule]);
    const config = getEffectiveFilterConfig({ activities: "pay" }, true);
    expect(config.params!.activities).toBe("pay");
    expect(JSON.parse(config.params!.filter_rules)).toHaveLength(1);
  });

  it("uses only the local rules when the global filter is switched off", () => {
    useFilterStore.getState().setApplied([attributeRule]);
    const config = getEffectiveFilterConfig(buildFilterParams([sqlRule]), false);
    expect(JSON.parse(config.params!.filter_rules).map((r: { type: string }) => r.type)).toEqual(["sql"]);
  });
});

describe("summaries", () => {
  it("describes each rule type briefly", () => {
    expect(advancedRuleSummary(attributeRule)).toBe("order: price ≥ 100");
    expect(advancedRuleSummary(sqlRule)).toBe("SQL (events)");
    expect(
      advancedRuleSummary({
        id: "c",
        type: "start_end_activity",
        enabled: true,
        params: { object_type: "order", position: "first", include: ["place order"] },
      }),
    ).toBe("order: starts with place order");
    expect(
      advancedRuleSummary({
        id: "d",
        type: "variant",
        enabled: true,
        params: { column: "variant", count_column: "execution", mode: "top", percent: 20 },
      }),
    ).toBe("Top 20% variants");
    expect(
      advancedRuleSummary({
        id: "e",
        type: "object_lifespan",
        enabled: true,
        params: { object_type: null, min_seconds: 3600, max_seconds: 172800 },
      }),
    ).toBe("lifespan 1 h–2 d");
    expect(
      advancedRuleSummary({
        id: "f",
        type: "object_relation",
        enabled: true,
        params: { object_type: "order", qualifier: "contains", related_type: null, direction: "any", mode: "without" },
      }),
    ).toBe('order: without "contains"');
  });

  it("formats durations", () => {
    expect(formatDuration(40)).toBe("40 s");
    expect(formatDuration(90)).toBe("1.5 min");
    expect(formatDuration(86400 * 12)).toBe("12 d");
  });
});
