import { describe, expect, it } from "vitest";
import { colorsFromLogTypes } from "@/utils/objectColors";
import { categoryFills, OTHER_COLOR, resolveChartColors, UNMATCHED_TYPE_COLOR } from "./chartColors";
import { matchObjectTypes, objectTypeMatchNotice } from "./objectTypeChartColors";

const LOG = ["customers", "items", "orders", "packages"];

describe("matchObjectTypes", () => {
  it("matches only exact type names", () => {
    const match = matchObjectTypes(["orders", "Orders", "order s", "items", "foo"], LOG);
    expect(match.matched).toEqual(["orders", "items"]);
    expect(match.unmatched).toEqual(["Orders", "order s", "foo"]);
    expect(Object.keys(match.colors).sort()).toEqual(["items", "orders"]);
  });

  it("gives the process graphs' colors, which depend on the whole log", () => {
    const graphs = colorsFromLogTypes(LOG, LOG);
    const { colors } = matchObjectTypes(["packages"], LOG);
    expect(colors.packages).toBe(graphs.packages);
  });
});

describe("objectTypeChartColors in resolveChartColors", () => {
  const scheme = { scheme: "objectTypes" as const };

  it("colors matches by type, the rest grey, overrides win", () => {
    const typeColors = matchObjectTypes(["orders", "foo", "items"], LOG).colors;
    const fills = resolveChartColors(
      ["orders", "foo", "items"],
      { ...scheme, overrides: { items: "#ff0000" } },
      undefined,
      typeColors
    );
    expect(fills).toEqual([typeColors.orders, UNMATCHED_TYPE_COLOR, "#ff0000"]);
  });

  it("keeps the Other slice neutral", () => {
    const typeColors = matchObjectTypes(["orders"], LOG).colors;
    const fills = categoryFills(
      [{ label: "orders" }, { label: "Other", other: true }],
      scheme,
      typeColors
    );
    expect(fills).toEqual([typeColors.orders, OTHER_COLOR]);
  });

  it("shows no type color before anything is matched", () => {
    expect(resolveChartColors(["orders"], scheme, undefined, {})).toEqual([UNMATCHED_TYPE_COLOR]);
  });
});

describe("objectTypeMatchNotice", () => {
  it("is fine when all categories match", () => {
    expect(objectTypeMatchNotice(["orders", "items"], LOG).tone).toBe("ok");
  });

  it("names near misses with the type they nearly are", () => {
    const notice = objectTypeMatchNotice(["orders", "Items"], LOG);
    expect(notice.tone).toBe("warning");
    expect(notice.text).toContain("1 of 2");
    expect(notice.text).toContain("“Items” (the type is “items”)");
  });

  it("lists the log's types when nothing matches", () => {
    const notice = objectTypeMatchNotice(["Orders"], LOG);
    expect(notice.text).toContain("None of the categories");
    expect(notice.text).toContain("“customers”");
  });
});
