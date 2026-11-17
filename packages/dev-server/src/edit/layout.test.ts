import { describe, expect, test } from "bun:test";
import { compile } from "@mdx-js/mdx";
import catalogJson from "@liebstoeckel/registry/catalog.json";
import { mdxBlocks } from "./blocks";
import type { CatalogEntry } from "./components";
import { layoutOptions, LAYOUT_WORDS, type LayoutChange, type LayoutContext, type LayoutTarget } from "./layout";
import { planLayout } from "./parity";
import { applySplices } from "./splice";

const catalog = catalogJson as unknown as CatalogEntry[];

const MDX = `import { BarChart } from "../charts/BarChart";

## Where they come from

Revenue by region, last quarter.

- Nordics
- DACH

<BarChart width={600} height={320} />
`;

// How the hosted assistant writes a chart slide.
const TSX = `import { ChartSlide } from "@liebstoeckel/components";
import { BarChart } from "../charts/BarChart";

const data = [{ label: "Nordics", value: 1.8 }];

export default function Slide03() {
  return (
    <ChartSlide title="Where they come from.">
      <BarChart data={data} width={620} height={440} />
    </ChartSlide>
  );
}
`;

function ctxOf(files: Record<string, string>, slideFile: string, withCatalog = true): LayoutContext & { files: Record<string, string> } {
  return { files, read: (f) => files[f] ?? null, slide: { file: slideFile, uses: [] }, ...(withCatalog ? { catalog } : {}) };
}

/** A block target for the block whose text starts with `start`. */
function blockOf(src: string, file: string, start: string): LayoutTarget {
  const b = mdxBlocks(src).find((x) => src.slice(x.from, x.to).startsWith(start));
  if (!b) throw new Error(`no block ${start}`);
  return { kind: "block", file, from: b.from, to: b.to };
}

/** Plan and apply; the file's new text. */
function run(c: ReturnType<typeof ctxOf>, target: LayoutTarget, change: LayoutChange) {
  const p = planLayout(c, target, change);
  if (!p.ok) return p;
  const r = applySplices(c.files[p.file]!, p.splices);
  if (!r.ok) throw new Error("planned splices did not apply");
  c.files[p.file] = r.text;
  return p;
}

const FILE = "slides/02-regions.mdx";

describe("moving and resizing a block of an MDX slide", () => {
  test("the first move wraps the block in a Box on lines of its own; the file still compiles", async () => {
    const c = ctxOf({ [FILE]: MDX }, FILE);
    const p = run(c, blockOf(MDX, FILE, "## Where"), { dx: 40, dy: -16 });
    expect(p.ok).toBe(true);
    expect(c.files[FILE]).toContain("<Box x={40} y={-16}>\n\n## Where they come from\n\n</Box>\n\nRevenue by region");
    // The page selects the Box afterwards: its range is the block the scan finds.
    if (!p.ok) return;
    const after = c.files[FILE]!;
    expect(after.slice(p.select!.from, p.select!.to)).toBe("<Box x={40} y={-16}>\n\n## Where they come from\n\n</Box>");
    expect(mdxBlocks(after).some((b) => b.from === p.select!.from && b.to === p.select!.to && b.kind === "jsx")).toBe(true);
    await compile(after);
  });

  test("later moves change only the numbers; back home drops them", () => {
    const c = ctxOf({ [FILE]: MDX }, FILE);
    const first = run(c, blockOf(MDX, FILE, "## Where"), { dx: 40, dy: -16 });
    if (!first.ok) throw new Error("first move refused");
    const before = c.files[FILE]!;
    const second = run(c, { kind: "block", ...first.select! }, { dx: 8, dy: 0 });
    if (!second.ok) throw new Error("second move refused");
    expect(second.splices).toEqual([{ from: before.indexOf("{40}"), to: before.indexOf("{40}") + 4, expect: "{40}", insert: "{48}" }]);
    expect(c.files[FILE]).toContain("<Box x={48} y={-16}>");
    const home = run(c, { kind: "block", ...second.select! }, { dx: -48, dy: 16 });
    expect(home.ok).toBe(true);
    expect(c.files[FILE]).toContain("<Box>\n\n## Where they come from\n\n</Box>");
  });

  test("a resize writes the Box's width and height, and only the ones that changed", () => {
    const c = ctxOf({ [FILE]: MDX }, FILE);
    const p = run(c, blockOf(MDX, FILE, "Revenue"), { dx: 0, dy: 0, w: 520, h: 96 });
    if (!p.ok) throw new Error("refused");
    expect(c.files[FILE]).toContain("<Box w={520} h={96}>\n\nRevenue by region, last quarter.\n\n</Box>");
    const q = run(c, { kind: "block", ...p.select! }, { dx: 16, dy: 0, w: 504 });
    if (!q.ok) throw new Error("refused");
    // A new attribute keeps the order x y w h.
    expect(c.files[FILE]).toContain("<Box x={16} w={504} h={96}>");
  });

  test("a list is wrapped whole and still parses as a list", async () => {
    const c = ctxOf({ [FILE]: MDX }, FILE);
    const p = run(c, blockOf(MDX, FILE, "- Nordics"), { dx: 0, dy: 24 });
    expect(p.ok).toBe(true);
    expect(c.files[FILE]).toContain("<Box y={24}>\n\n- Nordics\n- DACH\n\n</Box>");
    const out = String(await compile(c.files[FILE]!));
    expect(out).toContain('"li"');
  });

  test("values are kept on the canvas", () => {
    const c = ctxOf({ [FILE]: MDX }, FILE);
    run(c, blockOf(MDX, FILE, "Revenue"), { dx: 99_999, dy: -99_999, w: 1, h: 99_999 });
    expect(c.files[FILE]).toContain("<Box x={1280} y={-720} w={8} h={720}>");
  });

  test("refused: a range that is not a block, another slide's file, a Box the file brings, a Box set in code", () => {
    const c = ctxOf({ [FILE]: MDX, "slides/other.mdx": MDX }, FILE);
    const t = blockOf(MDX, FILE, "## Where") as Extract<LayoutTarget, { kind: "block" }>;
    expect(planLayout(c, { ...t, to: t.to - 2 }, { dx: 8, dy: 0 })).toMatchObject({ ok: false, refusal: { code: "stale" } });
    expect(planLayout(c, { ...t, file: "slides/other.mdx" }, { dx: 8, dy: 0 })).toMatchObject({ ok: false, refusal: { code: "not-on-slide" } });
    expect(planLayout(c, { ...t, file: "slides/02-regions.tsx" }, { dx: 8, dy: 0 })).toMatchObject({ ok: false, refusal: { code: "not-on-slide" } });
    const own = `import { Box } from "../elements/Box";\n\n## Title\n`;
    const c2 = ctxOf({ [FILE]: own }, FILE);
    expect(planLayout(c2, blockOf(own, FILE, "## Title"), { dx: 8, dy: 0 })).toMatchObject({ ok: false, refusal: { words: LAYOUT_WORDS.ownBox } });
    const coded = `## Title\n\n<Box x={offset}>\n\nText\n\n</Box>\n`;
    const c3 = ctxOf({ [FILE]: coded }, FILE);
    expect(planLayout(c3, blockOf(coded, FILE, "<Box"), { dx: 8, dy: 0 })).toMatchObject({ ok: false, refusal: { words: LAYOUT_WORDS.placeInCode } });
    // ESM is not a part on the slide.
    expect(planLayout(c, blockOf(MDX, FILE, "import"), { dx: 8, dy: 0 })).toMatchObject({ ok: false, refusal: { code: "invalid" } });
  });
});

describe("parts sized by their props", () => {
  const chart = (of = 1, nth = 0, width = 600, height = 320): LayoutTarget => ({ kind: "sized", width, height, nth, of });

  test("a chart in MDX: a resize rewrites its width and height, a move wraps it, a resize of its Box rewrites the chart", async () => {
    const c = ctxOf({ [FILE]: MDX }, FILE);
    const opts = layoutOptions(c, chart());
    expect(opts).toMatchObject({ move: true, resize: true, why: null, component: { file: FILE, tag: "BarChart" } });
    const p = run(c, chart(), { dx: 0, dy: 0, w: 640, h: 360 });
    expect(p).toMatchObject({ ok: true, size: { width: 640, height: 360 } });
    expect(c.files[FILE]).toContain("<BarChart width={640} height={360} />");
    const m = run(c, chart(1, 0, 640, 360), { dx: -24, dy: 8 });
    if (!m.ok) throw new Error("move refused");
    expect(c.files[FILE]).toContain("<Box x={-24} y={8}>\n\n<BarChart width={640} height={360} />\n\n</Box>");
    // The Box selected afterwards: resizing it rewrites the chart, never stretches the Box.
    const r = run(c, { kind: "block", ...m.select! }, { dx: 0, dy: 0, w: 480, h: 300 });
    expect(r).toMatchObject({ ok: true, size: { width: 480, height: 300 } });
    expect(c.files[FILE]).toContain("<Box x={-24} y={8}>\n\n<BarChart width={480} height={300} />\n\n</Box>");
    // And by size again, as the page finds it after the rebuild: move and resize at once.
    const both = run(c, chart(1, 0, 480, 300), { dx: 24, dy: 0, w: 500 });
    expect(both.ok).toBe(true);
    expect(c.files[FILE]).toContain("<Box y={8}>\n\n<BarChart width={500} height={300} />\n\n</Box>");
    await compile(c.files[FILE]!);
  });

  test("a chart at its default size is found by the schema's default, and the resize writes it out", () => {
    const src = MDX.replace("<BarChart width={600} height={320} />", "<BarChart />");
    const c = ctxOf({ [FILE]: src }, FILE);
    const p = run(c, chart(1, 0, 560, 360), { dx: 0, dy: 0, w: 600, h: 400 });
    expect(p.ok).toBe(true);
    expect(c.files[FILE]).toContain("<BarChart width={600} height={400} />");
  });

  test("a chart on a TSX slide the assistant wrote: resized through its props, moved with the layout's chart part", () => {
    const file = "slides/03-chart.tsx";
    const c = ctxOf({ [file]: TSX }, file);
    expect(layoutOptions(c, chart(1, 0, 620, 440))).toMatchObject({ move: true, resize: true, why: null, component: { file, tag: "BarChart" } });
    const p = run(c, chart(1, 0, 620, 440), { dx: 0, dy: 0, w: 700, h: 480 });
    expect(p.ok).toBe(true);
    expect(c.files[file]).toContain("<BarChart data={data} width={700} height={480} />");
    expect(c.files[file]!.split("\n").length).toBe(TSX.split("\n").length);
    expect(run(c, chart(1, 0, 700, 480), { dx: 16, dy: 0 }).ok).toBe(true);
    expect(c.files[file]).toContain(`<ChartSlide title="Where they come from." parts={{ chart: { x: 16 } }}>`);
    // A chart the layout does not hold alone (beside other children) is placed by the slide.
    const two = ctxOf({ [file]: TSX.replace("<BarChart data", "<p>Note</p>\n      <BarChart data") }, file);
    expect(layoutOptions(two, chart(1, 0, 620, 440))).toMatchObject({ move: false, resize: true, why: LAYOUT_WORDS.layout });
  });

  test("two charts of one size: by their order on the page; a count that differs is refused", () => {
    const src = `${MDX}\n<BarChart width={600} height={320} />\n`;
    const c = ctxOf({ [FILE]: src }, FILE);
    expect(planLayout(c, chart(1, 0), { dx: 0, dy: 0, w: 640 })).toMatchObject({ ok: false, refusal: { code: "ambiguous" } });
    const p = run(c, chart(2, 1), { dx: 0, dy: 0, w: 640 });
    expect(p.ok).toBe(true);
    expect(c.files[FILE]).toContain("<BarChart width={600} height={320} />\n\n<BarChart width={640} height={320} />");
  });

  test("a size the file leaves to code: not resized, and no other part of that slide is guessed at", () => {
    const file = "slides/03-chart.tsx";
    const coded = TSX.replace("width={620}", "width={wide ? 900 : 620}");
    const c = ctxOf({ [file]: coded + `\nexport const Other = () => <img src="a.png" width={300} height={200} />;\n` }, file);
    expect(planLayout(c, chart(1, 0, 300, 200), { dx: 0, dy: 0, w: 320 })).toMatchObject({ ok: false, refusal: { code: "ambiguous" } });
  });

  test("any element that states its width and height, without the registry", () => {
    const src = `## Logo\n\n<img src="logo.png" width={400} height="300" />\n`;
    const c = ctxOf({ [FILE]: src }, FILE, false);
    const p = run(c, chart(1, 0, 400, 300), { dx: 0, dy: 0, w: 200, h: 150 });
    expect(p.ok).toBe(true);
    expect(c.files[FILE]).toContain('<img src="logo.png" width={200} height={150} />');
  });

  test("an Image in MDX: a move wraps it in a Box, a resize rewrites its own width and height", async () => {
    const src = `import photo from "../assets/counter.webp";\n\n## Fresh today\n\n<Image src={photo} alt="Loaves on the counter" width={560} height={420} focus="50% 30%" />\n`;
    const c = ctxOf({ [FILE]: src }, FILE);
    expect(layoutOptions(c, chart(1, 0, 560, 420))).toMatchObject({ move: true, resize: true, why: null });
    const m = run(c, chart(1, 0, 560, 420), { dx: 320, dy: 40, w: 640, h: 360 });
    if (!m.ok) throw new Error("move refused");
    expect(c.files[FILE]).toContain('<Box x={320} y={40}>\n\n<Image src={photo} alt="Loaves on the counter" width={640} height={360} focus="50% 30%" />\n\n</Box>');
    // The Box selected afterwards: a resize of it rewrites the Image, never the Box.
    const r = run(c, { kind: "block", ...m.select! }, { dx: 0, dy: 0, w: 480, h: 270 });
    expect(r).toMatchObject({ ok: true, size: { width: 480, height: 270 } });
    expect(c.files[FILE]).toContain("width={480} height={270}");
    await compile(c.files[FILE]!);
  });

  test("a chart nested in other markup is resized but not moved", () => {
    const src = `## Chart\n\n<div className="grid">\n  <BarChart width={600} height={320} />\n</div>\n`.replace("## Chart", `import { BarChart } from "../charts/BarChart";\n\n## Chart`);
    const c = ctxOf({ [FILE]: src }, FILE);
    expect(layoutOptions(c, chart())).toMatchObject({ move: false, resize: true, why: LAYOUT_WORDS.markup });
    expect(planLayout(c, chart(), { dx: 8, dy: 0 })).toMatchObject({ ok: false, refusal: { words: LAYOUT_WORDS.markup } });
  });
});

describe("layout messages from the page", () => {
  test("whole canvas pixels within bounds; anything else is dropped", async () => {
    const { readLayoutChange, readLayoutTarget } = await import("./messages");
    expect(readLayoutChange({ dx: 40, dy: -8, w: 300 })).toEqual({ dx: 40, dy: -8, w: 300 });
    for (const bad of [{ dx: 0.5, dy: 0 }, { dx: 1e9, dy: 0 }, { dx: 0, dy: 0, w: 2 }, { dx: 0, dy: 0, h: 99_999 }, { dx: "1", dy: 0 }, null]) expect(readLayoutChange(bad)).toBeNull();
    expect(readLayoutTarget({ kind: "sized", width: 620, height: 440, nth: 0, of: 1 })).toEqual({ kind: "sized", width: 620, height: 440, nth: 0, of: 1 });
    expect(readLayoutTarget({ kind: "sized", width: 620, height: 440, nth: 1, of: 1 })).toBeNull();
    expect(readLayoutTarget({ kind: "block", file: "slides/a.mdx", from: 3, to: 9 })).toEqual({ kind: "block", file: "slides/a.mdx", from: 3, to: 9 });
    expect(readLayoutTarget({ kind: "block", file: "../a.mdx", from: 3, to: 9 })).toBeNull();
    expect(readLayoutTarget({ kind: "item", file: "slides/a.mdx", from: 3, to: 9 })).toBeNull();
  });
});
