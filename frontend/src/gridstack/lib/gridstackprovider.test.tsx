// @vitest-environment happy-dom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useGrid, type GridContextValue, type GridLayoutItem } from "./gridContext";
import GridProvider from "./gridstackprovider";

// Plain tiles instead of the real widgets: this is about what the provider
// carries, and the real diagrams never settle in a DOM without sizes.
vi.mock("../../components/componentMapRegistry", () => ({ componentMap: {} }));

afterEach(cleanup);

/** The real provider around a real GridStack. */
function mountGrid() {
  let ctx: GridContextValue | undefined;
  const Probe = () => {
    ctx = useGrid();
    return <div className="grid-stack" />;
  };
  render(
    <GridProvider>
      <Probe />
    </GridProvider>,
  );
  return () => ctx!;
}

const widget = (component_name: string, settings: Partial<GridLayoutItem>): GridLayoutItem => ({
  component_name,
  id: 1,
  x: 0,
  y: 0,
  w: 6,
  h: 6,
  ...settings,
});

describe.each([
  ["ProcessAreaComponent", "composition_asset"],
  ["VariantsComponent", "process_area_asset"],
] as const)("the stored composition of a %s", (name, field) => {
  it("reaches the widget when a dashboard loads, and is saved again", () => {
    const grid = mountGrid();
    act(() => grid().loadLayout([widget(name, { [field]: 7 })]));

    // What the widget reads its setting from. Only the field is compared: a
    // failure would otherwise print the node with its whole DOM.
    expect(grid().grid!.engine.nodes[0][field]).toBe(7);
    expect(grid().getLayout()).toMatchObject([{ component_name: name, [field]: 7 }]);
  });

  it("is saved after it is chosen in the widget", () => {
    const grid = mountGrid();
    act(() => grid().loadLayout([widget(name, {})]));
    expect(grid().getLayout()).toMatchObject([{ [field]: null }]);

    // The provider's onUpdate writes a widget's changes onto its node.
    Object.assign(grid().grid!.engine.nodes[0], { [field]: 7 });
    expect(grid().getLayout()).toMatchObject([{ [field]: 7 }]);
  });

  it("comes back when undo places a removed widget again", () => {
    const grid = mountGrid();
    act(() => grid().loadLayout([widget(name, { [field]: 7 })]));
    const [saved] = grid().getLayout();
    act(() => {
      grid().grid!.removeAll();
      grid().placeLayoutItem(saved);
    });

    expect(grid().getLayout()).toMatchObject([{ [field]: 7 }]);
  });
});
