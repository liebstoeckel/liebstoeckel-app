import { describe, expect, test } from "bun:test";
import catalogJson from "@liebstoeckel/registry/catalog.json";
import { findComponents, type CatalogEntry } from "../components";
import { applySplices } from "../splice";
import { componentAt, componentPath, planComponentOp, type ComponentOp } from "./component";
import { planOps } from "./ops";

const catalog = catalogJson as unknown as CatalogEntry[];
const FILE = "slides/03-chart.tsx";

const SLIDE = `import { ChartSlide } from "@liebstoeckel/components";
import { BarChart } from "../charts/BarChart";

export default function Slide() {
  return (
    <ChartSlide title="Regions">
      <BarChart
        data={[
          { label: "North", value: 1 },
          { label: "South", value: 2 },
        ]}
        width={620}
        height={440}
      />
    </ChartSlide>
  );
}
`;

function apply(src: string, op: ComponentOp) {
  const p = planComponentOp(FILE, src, op, catalog);
  if (!p.ok) return { refused: p.code, words: p.words } as const;
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("did not apply");
  return { text: r.text, selection: p.selection } as const;
}

describe("registry components as nodes", () => {
  test("paths: the component, a prop, a row, a cell", () => {
    expect(componentAt("component.0")).toEqual({ index: 0, prop: null, row: null, key: null });
    expect(componentAt("component.1.data.2.value")).toEqual({ index: 1, prop: "data", row: 2, key: "value" });
    expect(componentAt("component.01")).toBeNull();
    expect(componentAt("component.0.data.x")).toBeNull();
    expect(componentAt("components.0")).toBeNull();
  });

  test("a component named by where it starts: its path now, or none once it moved", () => {
    const c = findComponents(FILE, SLIDE, catalog)[0]!;
    const ref = { file: FILE, from: c.from, tag: c.tag };
    expect(componentPath(FILE, SLIDE, catalog, ref)).toBe("component.0");
    const shifted = SLIDE.replace('title="Regions"', 'title="All regions"');
    expect(componentPath(FILE, shifted, catalog, ref)).toBeNull();
    expect(componentPath("slides/other.tsx", SLIDE, catalog, ref)).toBeNull();
  });

  test("a row inserted before another takes the rows' style and is selected", () => {
    const r = apply(SLIDE, { op: "insert", list: "component.0.data", index: 1 });
    expect(r.text).toContain('{ label: "North", value: 1 },\n          { label: "New", value: 0 },\n          { label: "South", value: 2 },');
    expect(r.selection).toEqual({ path: "component.0.data.1" });
    // At the end, as before.
    const end = apply(SLIDE, { op: "insert", list: "component.0.data", index: 2 });
    expect(end.text).toContain('{ label: "South", value: 2 },\n          { label: "New", value: 0 },\n        ]}');
    expect(apply(SLIDE, { op: "insert", list: "component.0.data", index: 3 }).refused).toBe("invalid");
  });

  test("the chart type takes only a catalog item with the same rows", () => {
    const donut = apply(SLIDE, { op: "set", path: "component.0", value: "donut-chart" });
    expect(donut.text).toContain("<DonutChart");
    expect(donut.text).toContain('import { DonutChart } from "../charts/DonutChart";');
    expect(donut.text).not.toContain("BarChart");
    // Another kind of rows: not by hand.
    expect(apply(SLIDE, { op: "set", path: "component.0", value: "line-chart" }).refused).toBe("invalid");
    expect(apply(SLIDE, { op: "set", path: "component.0", value: "Evil" }).refused).toBe("invalid");
    expect(apply(SLIDE, { op: "set", path: "component.0", value: "../../etc/passwd" }).refused).toBe("invalid");
    expect(apply(SLIDE, { op: "set", path: "component.0", value: { name: "line-chart" } }).refused).toBe("invalid");
  });

  test("a component that is not there any more, and ops that are not a component's", () => {
    expect(apply(SLIDE, { op: "set", path: "component.1.width", value: 10 }).refused).toBe("stale");
    expect(apply(SLIDE, { op: "remove", path: "component.0.data" }).refused).toBe("invalid");
    expect(apply(SLIDE, { op: "move", path: "component.0.data.0", to: { list: "component.0.labels", index: 0 } }).refused).toBe("invalid");
    // Through planOps, text and overrides on a component path refuse.
    expect(planOps(FILE, SLIDE, [{ op: "override", path: "component.0", patch: { kind: "hide", hidden: true } }], { catalog }).ok).toBe(false);
    expect(planOps(FILE, SLIDE, [{ op: "set", path: "component.0.width", value: 500 }], { catalog }).ok).toBe(true);
  });
});
