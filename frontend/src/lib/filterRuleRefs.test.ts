import type { InternalAxiosRequestConfig } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FilterRule } from "@/contexts/FilterStackContext";
import {
  clearFilterRulesKeys,
  filterRulesKey,
  INLINE_FILTER_RULES_LIMIT,
  retryWithFreshFilterRules,
  shortenFilterRules,
} from "./filterRuleRefs";
import { largestRuleMessage, MAX_RULE_BYTES, ruleSizeProblem } from "./filterRules";

const variants = (n: number) =>
  JSON.stringify([
    {
      type: "variant",
      params: {
        column: "variant",
        count_column: null,
        mode: "include",
        include: Array.from({ length: n }, (_, i) => `items+orders/variant_${i}`),
      },
    },
  ]);

const config = (c: Partial<InternalAxiosRequestConfig>) => c as InternalAxiosRequestConfig;

beforeEach(() => clearFilterRulesKeys());

describe("shortenFilterRules", () => {
  it("leaves short filters inline", async () => {
    const register = vi.fn();
    const raw = variants(2);
    expect(raw.length).toBeLessThan(INLINE_FILTER_RULES_LIMIT);
    const out = await shortenFilterRules(config({ url: "/api/files/1/statistics/", params: { filter_rules: raw } }), register);
    expect(out.params).toEqual({ filter_rules: raw });
    expect(register).not.toHaveBeenCalled();
  });

  it("swaps a long filter in the params for its key, keeping the other params", async () => {
    const register = vi.fn().mockResolvedValue("k1");
    const raw = variants(700);
    const out = await shortenFilterRules(
      config({ url: "/api/files/1/statistics/", params: { filter_rules: raw, activities: "pay" } }),
      register,
    );
    expect(out.params).toEqual({ filter_rules_ref: "k1", activities: "pay" });
    expect(register).toHaveBeenCalledWith(raw);
  });

  it("also swaps a long filter baked into a hand-built URL", async () => {
    const register = vi.fn().mockResolvedValue("k2");
    const raw = variants(700);
    const query = new URLSearchParams({ file_id: "3", filter_rules: raw, after: "5" });
    const out = await shortenFilterRules(
      config({ url: `http://localhost:8000/api/files/3/discover_process_areas/?${query}` }),
      register,
    );
    const url = new URL(out.url!);
    expect(url.pathname).toBe("/api/files/3/discover_process_areas/");
    expect(url.searchParams.get("filter_rules")).toBeNull();
    expect(url.searchParams.get("filter_rules_ref")).toBe("k2");
    expect(url.searchParams.get("after")).toBe("5");
    expect(out.url!.length).toBeLessThan(300);
  });

  it("registers each filter once, and retries after a failure", async () => {
    const raw = variants(700);
    const register = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("k3");
    await expect(filterRulesKey(raw, register)).rejects.toThrow("offline");
    const [a, b] = await Promise.all([filterRulesKey(raw, register), filterRulesKey(raw, register)]);
    expect([a, b]).toEqual(["k3", "k3"]);
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("registers again after the keys were cleared (login/logout)", async () => {
    const raw = variants(700);
    const register = vi.fn().mockResolvedValueOnce("alice").mockResolvedValueOnce("bob");
    expect(await filterRulesKey(raw, register)).toBe("alice");
    expect(await filterRulesKey(raw, register)).toBe("alice");
    clearFilterRulesKeys();
    expect(await filterRulesKey(raw, register)).toBe("bob");
    expect(register).toHaveBeenCalledTimes(2);
  });
});

describe("retryWithFreshFilterRules", () => {
  const unknownRef = (cfg: InternalAxiosRequestConfig, code = "unknown_filter_ref", status = 400) => ({
    config: cfg,
    response: { status, data: { code, error: "Unknown filter reference." } },
  });

  it("drops the stale key, re-registers and resends once (params)", async () => {
    const raw = variants(700);
    const register = vi.fn().mockResolvedValueOnce("stale").mockResolvedValueOnce("fresh");
    const sent = await shortenFilterRules(
      config({ url: "/api/files/1/statistics/", params: { filter_rules: raw, activities: "pay" } }),
      register,
    );
    expect(sent.params).toEqual({ filter_rules_ref: "stale", activities: "pay" });

    // The resend goes through the interceptors again, as axios(config) would.
    const send = vi.fn((c: InternalAxiosRequestConfig) => shortenFilterRules(c, register));
    const resent = await retryWithFreshFilterRules(unknownRef(sent), send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(resent!.params).toEqual({ filter_rules_ref: "fresh", activities: "pay" });
    expect(register).toHaveBeenCalledTimes(2);

    // A second refusal of the resent request is not retried again.
    expect(retryWithFreshFilterRules(unknownRef(resent!), send)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("restores a hand-built URL before resending", async () => {
    const raw = variants(700);
    const register = vi.fn().mockResolvedValueOnce("stale").mockResolvedValueOnce("fresh");
    const original = `/api/files/3/discover_process_areas/?${new URLSearchParams({ filter_rules: raw, after: "5" })}`;
    const sent = await shortenFilterRules(config({ url: original }), register);
    expect(sent.url).toContain("filter_rules_ref=stale");

    const send = vi.fn((c: InternalAxiosRequestConfig) => {
      expect(c.url).toBe(original);
      return shortenFilterRules(c, register);
    });
    const resent = await retryWithFreshFilterRules(unknownRef(sent), send);
    const url = new URL(resent!.url!, "http://x");
    expect(url.searchParams.get("filter_rules_ref")).toBe("fresh");
    expect(url.searchParams.get("after")).toBe("5");
  });

  it("leaves other errors and requests without a ref of ours alone", async () => {
    const raw = variants(700);
    const sent = await shortenFilterRules(
      config({ url: "/api/files/1/statistics/", params: { filter_rules: raw } }),
      vi.fn().mockResolvedValue("k"),
    );
    const send = vi.fn();
    expect(retryWithFreshFilterRules(unknownRef(sent, "too_large"), send)).toBeNull();
    expect(retryWithFreshFilterRules(unknownRef(sent, "unknown_filter_ref", 500), send)).toBeNull();
    expect(retryWithFreshFilterRules(new Error("offline"), send)).toBeNull();
    const handBuilt = config({ url: "/api/files/1/statistics/", params: { filter_rules_ref: "k" } });
    expect(retryWithFreshFilterRules(unknownRef(handBuilt), send)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a fresh registration a concurrent retry already started", async () => {
    const raw = variants(700);
    let resolveFresh: (key: string) => void = () => {};
    const register = vi
      .fn()
      .mockResolvedValueOnce("stale")
      .mockReturnValueOnce(new Promise<string>((r) => { resolveFresh = r; }));
    const mk = () => config({ url: "/api/files/1/statistics/", params: { filter_rules: raw } });
    const [a, b] = await Promise.all([shortenFilterRules(mk(), register), shortenFilterRules(mk(), register)]);

    const send = (c: InternalAxiosRequestConfig) => shortenFilterRules(c, register);
    const first = retryWithFreshFilterRules(unknownRef(a), send)!;
    const second = retryWithFreshFilterRules(unknownRef(b), send)!;
    resolveFresh("fresh");
    const [ra, rb] = await Promise.all([first, second]);
    expect(ra.params).toEqual({ filter_rules_ref: "fresh" });
    expect(rb.params).toEqual({ filter_rules_ref: "fresh" });
    expect(register).toHaveBeenCalledTimes(2);
  });
});

describe("size messages", () => {
  const rule = (n: number): FilterRule => ({
    id: "v",
    type: "variant",
    enabled: true,
    params: JSON.parse(variants(n))[0].params,
  });

  it("accepts a few thousand variants and names the problem beyond the budget", () => {
    expect(ruleSizeProblem("variant", rule(3000).params)).toBeNull();
    const tooMany = Math.ceil(MAX_RULE_BYTES / 20);
    expect(ruleSizeProblem("variant", rule(tooMany).params)).toBe(
      `Too many variants selected (${tooMany.toLocaleString()}). ` +
        "Select fewer, or keep the most or least frequent variants instead.",
    );
  });

  it("explains a filter too large to save by its largest rule", () => {
    const small: FilterRule = { id: "t", type: "time_range", enabled: true, params: { after: 1 } };
    expect(largestRuleMessage([small, rule(700)])).toMatch(/^Too many variants selected \(700\)\./);
    expect(
      largestRuleMessage([
        { id: "a", type: "event_attribute", enabled: true, params: { attribute: "x", values: ["a", "b"] } },
      ]),
    ).toMatch(/^Too many values selected \(2\)\. .*numeric range/);
  });
});
