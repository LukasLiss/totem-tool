import { describe, expect, it } from "vitest";
import { handoverExportLegend, type HandoverLegendInput } from "./handoverExportLegend";

const base: HandoverLegendInput = {
  detail: "legend",
  resources: ["clerk", "driver"],
  objectTypes: ["orders", "packages"],
  colors: { clerk: "#111111", driver: "#222222", orders: "#333333", packages: "#444444" },
  scale: { overall: 0.5 },
  header: { fileName: "orders.jsonocel", exported: "14/12/2026" },
  settings: [{ label: "Max gap", value: "None" }],
  filters: [
    { label: "Clustering", value: "Active" },
    { label: "Centrality", value: null },
  ],
};

const titles = (input: HandoverLegendInput) => handoverExportLegend(input)?.sections.map((s) => s.title);

describe("handoverExportLegend", () => {
  it("has no legend for the graph alone", () => {
    expect(handoverExportLegend({ ...base, detail: "graph" })).toBeNull();
  });

  it("shows resources, object types and scale for the legend", () => {
    expect(titles(base)).toEqual(["Resources", "Handover object type", "Scale (weight of thickest arc)"]);
    const [resources, types, scale] = handoverExportLegend(base)!.sections;
    expect(resources.items[0]).toEqual({ label: "clerk", swatch: { kind: "dot", color: "#111111" } });
    expect(types.items[1]).toEqual({ label: "packages", swatch: { kind: "line", color: "#444444" } });
    expect(scale.items).toEqual([{ label: "= 0.5000", swatch: { kind: "line", color: "#374151" } }]);
  });

  it("gives the scale per object type when normalized per type", () => {
    const spec = handoverExportLegend({ ...base, scale: { perType: { orders: 0.25 } } })!;
    expect(spec.sections[2].items).toEqual([
      { label: "orders", value: "= 0.2500", swatch: { kind: "line", color: "#333333" } },
      { label: "packages", value: "= 0.0000", swatch: { kind: "line", color: "#444444" } },
    ]);
  });

  it("adds the header first and settings and filters last for legend & settings", () => {
    const input = { ...base, detail: "full" as const };
    expect(titles(input)).toEqual([
      "Export",
      "Resources",
      "Handover object type",
      "Scale (weight of thickest arc)",
      "Graph settings",
      "Filters",
    ]);
    const sections = handoverExportLegend(input)!.sections;
    expect(sections[0].items).toEqual([
      { label: "File", value: "orders.jsonocel" },
      { label: "Exported", value: "14/12/2026" },
    ]);
    expect(sections[5].items).toEqual([
      { label: "Clustering:", value: "Active" },
      { label: "Centrality:", value: "None" },
    ]);
  });

  it("leaves the file out of the header when there is none", () => {
    const spec = handoverExportLegend({ ...base, detail: "full", header: { exported: "14/12/2026" } })!;
    expect(spec.sections[0].items).toEqual([{ label: "Exported", value: "14/12/2026" }]);
  });
});
