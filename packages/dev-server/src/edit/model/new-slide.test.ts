import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import catalogJson from "@liebstoeckel/registry/catalog.json";
import { LAYOUT_SCHEMA, type LayoutSchema } from "@liebstoeckel/components/markup";
import type { CatalogEntry } from "../components";
import type { InsertContext, InsertPart } from "../insert";
import { applySplices } from "../splice";
import { planInsertOp } from "./insert";
import { readSlide } from "./read";
import { galleryLayouts, layoutSlideText, newSlideTitle } from "./new-slide";

const catalog = catalogJson as unknown as CatalogEntry[];
const bar = catalog.find((c) => c.name === "bar-chart")!;

const MAIN = (list: string, imports = 'import Slide01 from "./slides/01-title";\nimport Slide02 from "./slides/02-bullets";\n') => `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Present } from "@liebstoeckel/engine";
import "@liebstoeckel/theme/styles.css";
${imports}
const root = (import.meta.hot.data.root ??= createRoot(document.getElementById("root")!));
root.render(
  <StrictMode>
    <Present title="Deck" brands={["noir"]} slides={${list}} />
  </StrictMode>,
);
`;
const TITLE = `import { TitleSlide } from "@liebstoeckel/components";\n\nexport default function Slide01() {\n  return <TitleSlide title="Hello" />;\n}\n`;
const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default function Slide02() {\n  return <BulletsSlide title="Why" bullets={["One"]} />;\n}\n`;

function deck(main = MAIN("[Slide01, Slide02]")) {
  const files: Record<string, string> = { "main.tsx": main, "slides/01-title.tsx": TITLE, "slides/02-bullets.tsx": BULLETS };
  const ctx = (slide: number): InsertContext => ({ entry: "main.tsx", read: (f) => files[f] ?? null, exists: (f) => f in files, files: ["slides/01-title.tsx", "slides/02-bullets.tsx"], slide });
  return { files, ctx };
}

/** Plan a new slide of `layout` after slide `slide` and apply it to the files. */
function add(files: Record<string, string>, ctx: InsertContext, part: InsertPart) {
  const p = planInsertOp(ctx, { op: "insert", list: "slide", value: part });
  if (!p.ok) return p;
  for (const c of p.changes) {
    if ("create" in c) files[c.file] = c.create;
    else {
      const r = applySplices(files[c.file]!, c.splices);
      if (!r.ok) throw new Error(`splices on ${c.file} did not apply`);
      files[c.file] = r.text;
    }
  }
  return p;
}

const partFor = (layout: string): InsertPart => (galleryLayouts().find((g) => g.layout === layout)?.chart ? { kind: "layout", layout, chart: bar, size: { width: 620, height: 440 } } : { kind: "layout", layout });

// A deck folder the new files are compiled in: the package's own modules, the chart a
// stand-in at the chart's place (its own build is the registry's tests' business).
const dir = mkdtempSync(join(tmpdir(), "lst-new-slide-"));
symlinkSync(join(import.meta.dir, "../../../node_modules"), join(dir, "node_modules"), "dir");
mkdirSync(join(dir, "charts"), { recursive: true });
writeFileSync(join(dir, "charts/BarChart.tsx"), `export function BarChart(p: { data?: unknown[]; width?: number; height?: number }) {\n  return <svg data-chart="bar" data-rows={p.data?.length ?? 0} width={p.width} height={p.height} />;\n}\n`);
// The stub's path as the slide's import names it: with "/" on Windows too, since a backslash inside the
// import's string literal would be read as an escape.
const BAR_CHART = join(dir, "charts", "BarChart").split(sep).join("/");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the gallery", () => {
  test("offers every layout of the components, the opener first and the closing last, each with plain words", () => {
    const g = galleryLayouts();
    expect(g.map((l) => l.layout).sort()).toEqual(Object.keys(LAYOUT_SCHEMA).sort());
    expect(g[0]!.layout).toBe("TitleSlide");
    expect(g[g.length - 1]!.layout).toBe("ClosingSlide");
    for (const l of g) {
      // Names a person reads, never a component's name.
      expect(l.name, l.layout).not.toMatch(/Slide|[a-z][A-Z]/);
      expect(l.summary.length, l.layout).toBeGreaterThan(10);
      expect(l.summary, l.layout).toMatch(/\.$/);
    }
    expect(g.filter((l) => l.chart).map((l) => l.layout)).toEqual(["ChartSlide"]);
  });

  test("a layout added to the schema appears in the gallery and gets a file without other code", () => {
    const schema: Record<string, LayoutSchema> = {
      ...LAYOUT_SCHEMA,
      AgendaSlide: { name: "Agenda", summary: "The parts of the talk, numbered.", props: { title: { kind: "text", required: true, part: "title", role: "title", placeholder: "Agenda" } } },
      // Nothing for a required prop: not offered, since a new slide could not be written.
      BrokenSlide: { name: "Broken", summary: "No placeholder.", props: { title: { kind: "text", required: true, part: "title", role: "title" } } },
    };
    const g = galleryLayouts(schema);
    expect(g.find((l) => l.layout === "AgendaSlide")).toEqual({ layout: "AgendaSlide", name: "Agenda", summary: "The parts of the talk, numbered.", chart: false });
    expect(g.some((l) => l.layout === "BrokenSlide")).toBe(false);
    // After the known ones, before nothing.
    expect(g.findIndex((l) => l.layout === "AgendaSlide")).toBe(g.length - 1);
    expect(layoutSlideText("AgendaSlide", null, schema)).toContain('<AgendaSlide\n      title="Agenda"\n    />');
    expect(newSlideTitle("AgendaSlide", schema)).toEqual({ part: "title", text: "Agenda" });
  });

  test("each layout's heading is selected for typing in a new slide", () => {
    for (const l of galleryLayouts()) {
      const t = newSlideTitle(l.layout);
      expect(t, l.layout).not.toBeNull();
      expect(t!.text.length, l.layout).toBeGreaterThan(0);
    }
    expect(newSlideTitle("QuoteSlide")).toEqual({ part: "quote", text: "The words you quote" });
    expect(newSlideTitle("NoSuchSlide")).toBeNull();
  });
});

describe("a new slide's file", () => {
  for (const l of galleryLayouts()) {
    test(`${l.name}: builds, renders its placeholder words, and reads back as editable by hand`, async () => {
      const { files, ctx } = deck();
      const p = add(files, ctx(0), partFor(l.layout));
      if (!p.ok) throw new Error(p.words);
      expect(p.focus).toBe(1);
      const file = p.file!;
      const text = files[file]!;
      // No marks a person did not write, and no em dash in what it writes.
      expect(text).not.toContain(String.fromCharCode(0x2014));
      // Compiled and rendered as the deck would.
      const at = join(dir, `${l.layout}-${Math.random().toString(36).slice(2)}`, file);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, text.replaceAll("../charts/BarChart", BAR_CHART));
      const mod = (await import(at)) as { default: ComponentType };
      const html = renderToStaticMarkup(createElement(mod.default));
      const title = newSlideTitle(l.layout)!;
      expect(html, l.layout).toContain(title.text);
      if (l.chart) expect(html).toContain('data-chart="bar"');
      // A picture place with no picture shows where one goes.
      if (l.layout === "ImageSlide") expect(html).toContain("data-empty-picture");
      // The document model reads every node it wrote, with nothing it could not.
      const doc = readSlide(file, text);
      expect(doc, l.layout).not.toBeNull();
      expect(doc!.layout).toBe(l.layout);
      expect(doc!.problems, l.layout).toEqual([]);
      const written = doc!.nodes.filter((n) => n.range !== null);
      expect(written.length, l.layout).toBeGreaterThan(0);
      for (const n of written) expect(n.why, `${l.layout} ${n.path}`).toBeUndefined();
      const heading = doc!.nodes.find((n) => n.path === title.part);
      expect(heading?.value, l.layout).toBe(title.text);
      // Every list it starts has items within its bounds.
      for (const n of doc!.nodes) if (n.list && n.range) expect(n.list.count, `${l.layout} ${n.path}`).toBeGreaterThanOrEqual(Math.max(1, n.list.min));
    });
  }

  test("a picture slide starts with its picture place empty, which Insert's picture fills", () => {
    const text = layoutSlideText("ImageSlide")!;
    expect(text).not.toContain("image=");
    expect(text).toContain('title="Title"');
  });

  test("a chart layout needs its chart, and a chart is refused on a layout without one", () => {
    expect(layoutSlideText("ChartSlide")).toBeNull();
    const { ctx } = deck();
    const refused = planInsertOp(ctx(0), { op: "insert", list: "slide", value: { kind: "layout", layout: "ChartSlide" } });
    expect(refused.ok).toBe(false);
    const wrong = planInsertOp(ctx(0), { op: "insert", list: "slide", value: { kind: "layout", layout: "BulletsSlide", chart: bar } });
    expect(wrong.ok).toBe(false);
    const unknown = planInsertOp(ctx(0), { op: "insert", list: "slide", value: { kind: "layout", layout: "../../evil" } });
    expect(unknown.ok).toBe(false);
  });

  test("a chart slide asks for the chart's registry files and imports it from where they go", () => {
    const { files, ctx } = deck();
    const p = add(files, ctx(1), partFor("ChartSlide"));
    if (!p.ok) throw new Error(p.words);
    expect(p.needs.items).toEqual(["bar-chart"]);
    expect(files[p.file!]).toContain('import { BarChart } from "../charts/BarChart";');
    expect(files[p.file!]).toContain("<BarChart data={[");
  });
});

describe("the change to the deck's entry", () => {
  test("names do not clash: two new slides of one layout get their own files and import names", () => {
    const { files, ctx } = deck();
    const a = add(files, ctx(0), { kind: "layout", layout: "TwoColumnSlide" });
    if (!a.ok) throw new Error(a.words);
    const second: InsertContext = { ...ctx(0), files: ["slides/01-title.tsx", a.file!, "slides/02-bullets.tsx"] };
    const b = add(files, second, { kind: "layout", layout: "TwoColumnSlide" });
    if (!b.ok) throw new Error(b.words);
    expect(a.file).not.toBe(b.file);
    expect(files["main.tsx"]).toContain("slides={[Slide01, newTwoColumn2, newTwoColumn, Slide02]}");
    expect(files["main.tsx"]).toMatch(/import newTwoColumn from "\.\/slides\/[^"]+";/);
    expect(files["main.tsx"]).toMatch(/import newTwoColumn2 from "\.\/slides\/[^"]+";/);
    expect(files[a.file!]).toContain("export default function NewTwoColumn()");
    expect(files[b.file!]).toContain("export default function NewTwoColumn2()");
  });

  test("a name the entry already uses is not taken", () => {
    const main = MAIN("[Slide01, Slide02]", 'import Slide01 from "./slides/01-title";\nimport Slide02 from "./slides/02-bullets";\nconst newBullets = 1;\n');
    const { files, ctx } = deck(main);
    const p = add(files, ctx(1), { kind: "layout", layout: "BulletsSlide" });
    if (!p.ok) throw new Error(p.words);
    expect(files["main.tsx"]).toContain("slides={[Slide01, Slide02, newBullets2]}");
  });

  test("the list keeps its comments and a skipped neighbour as they are", () => {
    const list = `[\n      // The opener\n      { slide: Slide01, skip: true },\n      /* the reasons */ Slide02,\n    ]`;
    const { files, ctx } = deck(MAIN(list));
    const p = add(files, ctx(0), { kind: "layout", layout: "QuoteSlide" });
    if (!p.ok) throw new Error(p.words);
    expect(files["main.tsx"]).toContain(`[\n      // The opener\n      { slide: Slide01, skip: true },\n      newQuote,\n      /* the reasons */ Slide02,\n    ]`);
    // One change set: the entry and the new file.
    expect(p.changes.map((c) => c.file).sort()).toEqual(["main.tsx", p.file!].sort());
  });

  test("a slide the entry builds in code gets no new slide after it, with why", () => {
    const { files, ctx } = deck(MAIN("[Slide01, makeSlide()]"));
    void files;
    const p = planInsertOp(ctx(1), { op: "insert", list: "slide", value: { kind: "layout", layout: "BulletsSlide" } });
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.words).toContain("built in code");
  });
});
