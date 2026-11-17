import { describe, expect, test } from "bun:test";
import catalogJson from "@liebstoeckel/registry/catalog.json";
import { findComponents, inspectComponent, parseNumber, sameShape, specFor, type CatalogEntry, type ComponentEdit } from "./components";
import { componentEditOp, componentPath, planOps } from "./model";

type ComponentContext = { read(file: string): string | null; catalog: readonly CatalogEntry[]; slideFile: string | null };

/** An inspector edit as the editor plans it: the component named by its path in the
 *  file as it is now, its edit as an op. */
function planComponentEdit(ctx: ComponentContext, ref: { file: string; from: number; tag: string }, edit: ComponentEdit) {
  const src = ctx.slideFile === ref.file ? ctx.read(ref.file) : null;
  const path = src === null ? null : componentPath(ref.file, src, ctx.catalog, ref);
  if (src === null || path === null) return { ok: false as const, refusal: { code: "stale", words: "stale" } };
  const c = findComponents(ref.file, src, ctx.catalog).find((x) => x.from === ref.from && x.tag === ref.tag)!;
  const p = planOps(ref.file, src, [componentEditOp(path, inspectComponent(c, src), edit)], { catalog: ctx.catalog });
  if (!p.ok) return { ok: false as const, refusal: { code: p.code, words: p.words } };
  return { ok: true as const, changes: p.splices.length ? [{ file: ref.file, splices: p.splices }] : [] };
}
import { flatten, scanCode } from "./jsx-scan";
import { quoteString, readLiteral, valueOf } from "./literal-value";
import { applySplices } from "./splice";

const catalog = catalogJson as unknown as CatalogEntry[];

// How the hosted assistant writes a chart slide.
const CHART = `import { ChartSlide } from "@liebstoeckel/components";
import { BarChart } from "../charts/BarChart";

const data = [
  { label: "Nordics", value: 1.8 },
  { label: "DACH", value: 3.2 },
  { label: "Benelux", value: 2.4 },
];

export const notes = <p>Don't read the numbers out.</p>;

export default function Slide03() {
  return (
    <ChartSlide
      title="Where they come from."
      insight="DACH leads."
    >
      <BarChart data={data} width={620} height={440} />
    </ChartSlide>
  );
}
`;

function ctxOf(files: Record<string, string>, slideFile = "slides/03-chart-bar.tsx"): ComponentContext & { files: Record<string, string> } {
  return { files, read: (f) => files[f] ?? null, catalog, slideFile };
}

function run(c: ReturnType<typeof ctxOf>, edit: ComponentEdit, file = c.slideFile!) {
  const found = findComponents(file, c.files[file]!, catalog);
  const p = planComponentEdit(c, { file, from: found[0]!.from, tag: found[0]!.tag }, edit);
  if (!p.ok) return p;
  for (const ch of p.changes) {
    if (!("splices" in ch)) continue;
    const r = applySplices(c.files[ch.file]!, ch.splices);
    if (!r.ok) throw new Error("planned splices did not apply");
    c.files[ch.file] = r.text;
  }
  return p;
}

describe("jsx-scan", () => {
  test("finds elements through strings, comments, JSX text with quotes, and arrow functions", () => {
    const src = `const a = "<B/>"; // <C/>\n/* <D/> */\nconst f = <T,>(x: T) => x;\nexport const n = <p>Don't {"<E/>"} <F a={<G/>} /></p>;\nconst g = x < y && y > z;\nconst r = /<H>/g;`;
    const names = flatten(scanCode(src)!).map((e) => e.name);
    expect(names).toEqual(["p", "F", "G"]);
  });

  test("an element's ranges: opening tag, attributes, children, closing tag", () => {
    const els = flatten(scanCode(CHART)!);
    const bar = els.find((e) => e.name === "BarChart")!;
    expect(CHART.slice(bar.from, bar.to)).toBe("<BarChart data={data} width={620} height={440} />");
    expect(bar.attrs.map((a) => a.name)).toEqual(["data", "width", "height"]);
    const slide = els.find((e) => e.name === "ChartSlide")!;
    expect(CHART.slice(slide.closeFrom, slide.to)).toBe("</ChartSlide>");
  });
});

describe("literal-value", () => {
  test("reads plain data with ranges, refuses code", () => {
    const src = `[{ label: 'A', "value": -1.5, ok: true, n: null }, /* c */ { label: "B\\u00e9", value: 2e3, }]`;
    const lit = readLiteral(src, 0)!;
    expect(valueOf(lit)).toEqual([{ label: "A", value: -1.5, ok: true, n: null }, { label: "Bé", value: 2000 }]);
    for (const code of ["[a]", "{ label }", "{ ...x }", "{ [k]: 1 }", "`a${b}`", "f()", "[1, 2"]) expect(readLiteral(code, 0)).toBeNull();
  });

  test("strings are written as quoted literals, escaped", () => {
    expect(quoteString(`a"b\\c\n\u2028`, '"')).toBe('"a\\"b\\\\c\\n\\u2028"');
    expect(quoteString("it's", "'")).toBe("'it\\'s'");
  });
});

describe("components on a slide", () => {
  test("a registry chart is found by its import from the deck's charts, a layout is not", () => {
    const found = findComponents("slides/03-chart-bar.tsx", CHART, catalog);
    expect(found.map((f) => [f.tag, f.item.name])).toEqual([["BarChart", "bar-chart"]]);
    // An import from somewhere else is not the registry's chart.
    expect(findComponents("slides/x.tsx", CHART.replace("../charts/BarChart", "@acme/charts"), catalog)).toEqual([]);
    // A rename is followed.
    const renamed = CHART.replace("import { BarChart }", "import { BarChart as Bars }").replace("<BarChart", "<Bars");
    expect(findComponents("slides/x.tsx", renamed, catalog).map((f) => f.tag)).toEqual(["Bars"]);
  });

  test("the inspector reads the const behind data and the literal sizes", () => {
    const [c] = findComponents("slides/03-chart-bar.tsx", CHART, catalog);
    const view = inspectComponent(c!, CHART);
    expect(view.title).toBe("Bars");
    const data = view.props.find((p) => p.name === "data")!;
    expect(data).toMatchObject({ field: "table", state: "literal", via: "data" });
    expect(data.columns!.map((x) => x.key)).toEqual(["label", "value"]);
    expect(view.props.find((p) => p.name === "width")).toMatchObject({ state: "literal", value: 620 });
  });

  test("props the file does not state as literals show why", () => {
    const computed = CHART.replace("data={data}", "data={rows.map((r) => r)}");
    const v1 = inspectComponent(findComponents("slides/s.tsx", computed, catalog)[0]!, computed);
    expect(v1.props.find((p) => p.name === "data")).toMatchObject({ state: "code" });
    const imported = CHART.replace("const data = [", "import { data } from \"../data\";\nconst unused = [");
    const v2 = inspectComponent(findComponents("slides/s.tsx", imported, catalog)[0]!, imported);
    expect(v2.props.find((p) => p.name === "data")!.state).toBe("elsewhere");
    const shared = CHART.replace('insight="DACH leads."', "insight={String(data.length)}");
    const v3 = inspectComponent(findComponents("slides/s.tsx", shared, catalog)[0]!, shared);
    expect(v3.props.find((p) => p.name === "data")!.state).toBe("shared");
  });

  test("a cell is one value, in the file's quote style", () => {
    const c = ctxOf({ "slides/03-chart-bar.tsx": CHART });
    expect(run(c, { kind: "cell", prop: "data", row: 0, key: "value", value: 2.1 }).ok).toBe(true);
    expect(c.files["slides/03-chart-bar.tsx"]).toContain('{ label: "Nordics", value: 2.1 }');
    run(c, { kind: "cell", prop: "data", row: 1, key: "label", value: 'D"A"CH' });
    expect(c.files["slides/03-chart-bar.tsx"]).toContain('{ label: "D\\"A\\"CH", value: 3.2 }');
    // A value of the wrong type is refused.
    const bad = run(c, { kind: "cell", prop: "data", row: 0, key: "value", value: "many" as unknown as number });
    expect(bad.ok).toBe(false);
  });

  test("rows are added in the rows' own style, deleted with their comma, moved by swapping", () => {
    const c = ctxOf({ "slides/03-chart-bar.tsx": CHART });
    run(c, { kind: "add-row", prop: "data" });
    expect(c.files["slides/03-chart-bar.tsx"]).toContain('  { label: "Benelux", value: 2.4 },\n  { label: "New", value: 0 },\n];');
    run(c, { kind: "delete-row", prop: "data", row: 1 });
    expect(c.files["slides/03-chart-bar.tsx"]).not.toContain(`label: "DACH"`);
    run(c, { kind: "move-row", prop: "data", row: 0, to: 1 });
    expect(c.files["slides/03-chart-bar.tsx"]).toContain('const data = [\n  { label: "Benelux", value: 2.4 },\n  { label: "Nordics", value: 1.8 },');
    // The last row stays.
    const one = ctxOf({ "s.tsx": `import { BarChart } from "./charts/BarChart";\nexport default () => <BarChart data={[{ label: "A", value: 1 }]} />;\n` }, "s.tsx");
    const r = run(one, { kind: "delete-row", prop: "data", row: 0 }, "s.tsx");
    expect(r.ok ? "" : r.refusal.words).toBe("A chart needs at least one row.");
  });

  test("setting a prop the element does not state adds it; a stated one changes in place", () => {
    const src = `import { Legend } from "../charts/Legend";\nexport default () => <Legend items={[{ label: "A", color: "#fff" }]} />;\n`;
    const c = ctxOf({ "slides/a.tsx": src }, "slides/a.tsx");
    run(c, { kind: "set", prop: "direction", value: "column" }, "slides/a.tsx");
    expect(c.files["slides/a.tsx"]).toContain('<Legend items={[{ label: "A", color: "#fff" }]} direction="column" />');
    run(c, { kind: "set", prop: "direction", value: "row" }, "slides/a.tsx");
    expect(c.files["slides/a.tsx"]).toContain('direction="row"');
    expect(run(c, { kind: "set", prop: "direction", value: "diagonal" }, "slides/a.tsx").ok).toBe(false);
    // Colour cells come from the brand.
    expect(run(c, { kind: "cell", prop: "items", row: 0, key: "color", value: "#000" }, "slides/a.tsx").ok).toBe(false);
  });

  test("a table at its default is written out with the change", () => {
    const src = `import { BarChart } from "../charts/BarChart";\nexport default () => <BarChart />;\n`;
    const c = ctxOf({ "slides/a.tsx": src }, "slides/a.tsx");
    expect(run(c, { kind: "cell", prop: "data", row: 0, key: "value", value: 5 }, "slides/a.tsx").ok).toBe(true);
    expect(c.files["slides/a.tsx"]).toContain('<BarChart data={[{ label: "Q1", value: 5 }, { label: "Q2", value: 174 }');
  });

  test("the chart type: same rows only, the tag and the import change", () => {
    const bar = catalog.find((x) => x.name === "bar-chart")!;
    expect(sameShape(bar, catalog).map((x) => x.name).sort()).toEqual(["bar-chart", "donut-chart", "hello-chart", "horizontal-bar-chart", "radial-bar-chart"]);
    const c = ctxOf({ "slides/03-chart-bar.tsx": CHART });
    const donut = catalog.find((x) => x.name === "donut-chart")!;
    expect(run(c, { kind: "switch", to: donut }).ok).toBe(true);
    const out = c.files["slides/03-chart-bar.tsx"]!;
    expect(out).toContain('import { DonutChart } from "../charts/DonutChart";\n');
    expect(out).not.toContain("BarChart");
    expect(out).toContain("<DonutChart data={data} width={620} height={440} />");
    const line = catalog.find((x) => x.name === "line-chart")!;
    expect(run(c, { kind: "switch", to: line }).ok).toBe(false);
  });

  test("MDX: a chart in a JSX block, with its data inline", () => {
    const mdx = `import { HorizontalBarChart } from "../charts/HorizontalBarChart";\n\n# Ranking\n\n<HorizontalBarChart\n  data={[\n    { label: 'Rust', value: 82 },\n  ]}\n/>\n`;
    const c = ctxOf({ "slides/r.mdx": mdx }, "slides/r.mdx");
    run(c, { kind: "cell", prop: "data", row: 0, key: "label", value: "Go" }, "slides/r.mdx");
    expect(c.files["slides/r.mdx"]).toContain("{ label: 'Go', value: 82 },\n  ]}");
    run(c, { kind: "add-row", prop: "data" }, "slides/r.mdx");
    expect(c.files["slides/r.mdx"]).toContain("{ label: 'Go', value: 82 },\n    { label: 'New', value: 0 },\n  ]}");
  });

  test("only the slide's own file, and only the element the ref names", () => {
    const c = ctxOf({ "slides/03-chart-bar.tsx": CHART }, "slides/other.tsx");
    const found = findComponents("slides/03-chart-bar.tsx", CHART, catalog);
    expect(planComponentEdit(c, { file: "slides/03-chart-bar.tsx", from: found[0]!.from, tag: "BarChart" }, { kind: "add-row", prop: "data" }).ok).toBe(false);
    const c2 = ctxOf({ "slides/03-chart-bar.tsx": CHART });
    expect(planComponentEdit(c2, { file: "slides/03-chart-bar.tsx", from: found[0]!.from + 1, tag: "BarChart" }, { kind: "add-row", prop: "data" }).ok).toBe(false);
  });

  test("numbers as people type them", () => {
    expect(parseNumber("2,1")).toBe(2.1);
    expect(parseNumber(" 1 200 ")).toBe(1200);
    expect(parseNumber("1,200.5")).toBe(1200.5);
    expect(parseNumber("1.200,5")).toBe(1200.5);
    expect(parseNumber("-.5")).toBe(-0.5);
    expect(parseNumber("12abc")).toBeNull();
    expect(parseNumber("")).toBeNull();
  });

  test("specifiers between deck files", () => {
    expect(specFor("slides/a.tsx", "charts/BarChart.tsx")).toBe("../charts/BarChart");
    expect(specFor("main.tsx", "charts/BarChart.tsx")).toBe("./charts/BarChart");
    expect(specFor("slides/x/a.mdx", "slides/y.tsx")).toBe("../y");
  });
});
