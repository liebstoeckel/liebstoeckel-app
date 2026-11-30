import { describe, expect, test } from "bun:test";
import { applySplices, type Splice } from "./splice";
import { LAYOUT_SCHEMA } from "@liebstoeckel/components/markup";
import { PART_NAME, layoutParts, partName, partNoun, partOptions, readParts } from "./parts";
import { partChangeOps } from "./model";
import { planSlideOps } from "./page-ops";
import { editFrame } from "./frame";
import { layoutOptions, type LayoutContext } from "./layout";
import { planDrag } from "./page-ops";
import { readFrameEdit, readLayoutTarget } from "./messages";
import { scanCode, flatten } from "./jsx-scan";

const FILE = "slides/02-plan.tsx";
const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";

export default function Plan() {
  return <BulletsSlide kicker="The plan" title="Grow where we already win" bullets={["Same-day delivery in Vienna", { text: "Two more depots", detail: "Leipzig and Graz" }]} />;
}
`;

function apply(src: string, splices: readonly Splice[]): string {
  if (!splices.length) return src;
  const r = applySplices(src, splices);
  if (!r.ok) throw new Error(r.reason);
  return r.text;
}


describe("hostile pages", () => {
  test("the page's message is checked before anything is planned", () => {
    expect(readLayoutTarget({ kind: "part", part: "title" })).toEqual({ kind: "part", part: "title" });
    for (const part of ["__proto__", "Title", "bullets.100", "a.b.c.d", 5, null, "x".repeat(50)]) expect(readLayoutTarget({ kind: "part", part })).toBeNull();
    const msg = readFrameEdit({ source: "s", type: "edit-hit", how: "pick", seq: 1, slide: 0, what: { kind: "part", part: "bullets.1" }, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100 }, "s");
    expect(msg).toMatchObject({ type: "edit-hit", what: { kind: "part", part: "bullets.1" } });
    expect(readFrameEdit({ source: "s", type: "edit-hit", how: "pick", seq: 1, slide: 0, what: { kind: "part", part: "constructor()" }, rect: { x: 0, y: 0, w: 1, h: 1 }, vw: 1, vh: 1 }, "s")).toBeNull();
    // A drag on the page: the editor's bars step aside meanwhile.
    expect(readFrameEdit({ source: "s", type: "edit-drag", phase: "start" }, "s")).toEqual({ type: "edit-drag", phase: "start" });
    expect(readFrameEdit({ source: "s", type: "edit-drag", phase: "yes" }, "s")).toBeNull();
    // At its end, where the part shows now (clamped fractions of the page).
    expect(readFrameEdit({ source: "s", type: "edit-drag", phase: "end", rect: { x: 10, y: 20, w: 50, h: 10 }, vw: 100, vh: 100 }, "s")).toMatchObject({ type: "edit-drag", phase: "end", box: { x: 0.1, y: 0.2, w: 0.5 } });
  });
  test("readParts reads only plain data", () => {
    const el = (src: string) => flatten(scanCode(src)!).find((e) => e.name === "BulletsSlide")!;
    const src = BULLETS.replace("/>;", `parts={{ title: { x: 4 }, "bullets.0": { tone: "accent" } }} />;`);
    expect(readParts(src, el(src))).toEqual({ title: { x: 4 }, "bullets.0": { tone: "accent" } });
  });
});

describe("through the layout planner", () => {
  const ctx = (src: string): LayoutContext => ({ read: (f) => (f === FILE ? src : null), slide: { file: FILE, uses: [] }, catalog: [] });
  test("a part target moves and resizes; restyling is an override op", () => {
    expect(layoutOptions(ctx(BULLETS), { kind: "part", part: "title" })).toEqual({ move: true, resize: true, why: null, component: null });
    const moved = planDrag(ctx(BULLETS), { kind: "part", part: "title" }, { dx: 24, dy: 0 });
    expect(moved.ok && apply(BULLETS, moved.splices)).toContain(`parts={{ title: { x: 24 } }}`);
    const styled = planSlideOps(ctx(BULLETS), partChangeOps("bullets.0", { kind: "style", tone: "primary" }));
    expect(styled.ok && apply(BULLETS, styled.splices)).toContain(`parts={{ "bullets.0": { tone: "primary" } }}`);
        const gone = layoutOptions(ctx(BULLETS), { kind: "part", part: "bullets.5" });
    expect("ok" in gone && gone.refusal.code).toBe("stale");
  });
  test("a chart in a chart slide moves with its part and resizes through its own size", () => {
    const src = `import { ChartSlide } from "@liebstoeckel/components";\nimport { Bar } from "../charts/Bar";\nexport default () => <ChartSlide title="Phone">\n  <svg width={620} height={420} />\n</ChartSlide>;\n`;
    const t = { kind: "sized" as const, width: 620, height: 420, nth: 0, of: 1 };
    expect(layoutOptions(ctx(src), t)).toMatchObject({ move: true, resize: true });
    const r = planDrag(ctx(src), t, { dx: -40, dy: 8, w: 660 });
    const out = r.ok ? apply(src, r.splices) : "";
    expect(out).toContain(`<ChartSlide title="Phone" parts={{ chart: { x: -40, y: 8 } }}>`);
    expect(out).toContain(`<svg width={660} height={420} />`);
  });
});

test("part names in words", () => {
  expect(["title", "bullets.2", "bullets.0.detail", "stat.1.label", "stat.0.note", "left", "nope"].map(partNoun)).toEqual(["the heading", "bullet 3", "the second line of bullet 1", "the label of figure 2", "the note under figure 1", "the left column", "this part"]);
  expect(["left.bullets.0", "right.bullets.2.detail", "right"].map(partNoun)).toEqual(["bullet 1 in the left column", "the second line of bullet 3 in the right column", "the right column"]);
});

describe("bullets inside a two-column slide's columns", () => {
  const TWO = `import { TwoColumnSlide } from "@liebstoeckel/components";

export default function Compare() {
  return <TwoColumnSlide title="Today against tomorrow" left={{ heading: "Today", bullets: ["Phone orders", { text: "Paper lists", detail: "One per depot" }] }} right={{ heading: "Tomorrow", text: "One app." }} />;
}
`;
  test("the page may name them; the page's own copy of the name pattern is the editor's", () => {
    expect(readLayoutTarget({ kind: "part", part: "left.bullets.1" })).toEqual({ kind: "part", part: "left.bullets.1" });
    expect(readLayoutTarget({ kind: "part", part: "right.bullets.0.detail" })).toEqual({ kind: "part", part: "right.bullets.0.detail" });
    for (const part of ["left.bullets.1.detail.x", "a.b.c", "left..bullets.1", "Left.bullets.1"]) expect(readLayoutTarget({ kind: "part", part })).toBeNull();
    expect(editFrame.toString()).toContain(PART_NAME.source);
  });
});

// The part names each layout documented before the schema existed: the schema has to
// say exactly these, so `parts` keys in existing decks keep their meaning.
const BEFORE: Record<string, { fixed: string[]; indexed: string[]; arrays: Record<string, string>; containers: string[] }> = {
  TitleSlide: { fixed: ["kicker", "title", "subtitle", "byline", "image"], indexed: [], arrays: {}, containers: ["image"] },
  SectionSlide: { fixed: ["index", "title", "subtitle"], indexed: [], arrays: {}, containers: ["index"] },
  BulletsSlide: { fixed: ["kicker", "title", "list"], indexed: ["bullets", "bullets.detail"], arrays: { bullets: "bullets" }, containers: ["list"] },
  TwoColumnSlide: {
    fixed: ["kicker", "title", "left", "right"],
    indexed: ["left.bullets", "left.bullets.detail", "right.bullets", "right.bullets.detail"],
    arrays: { "left.bullets": "left.bullets", "right.bullets": "right.bullets" },
    containers: ["left", "right"],
  },
  QuoteSlide: { fixed: ["quote", "attribution"], indexed: [], arrays: {}, containers: [] },
  BigStatSlide: { fixed: ["kicker", "title", "stats", "aside"], indexed: ["stat", "stat.label", "stat.note"], arrays: { stat: "stats" }, containers: ["stats", "aside"] },
  ChartSlide: { fixed: ["kicker", "title", "insight", "aside", "chart"], indexed: [], arrays: {}, containers: ["aside", "chart"] },
  ClosingSlide: { fixed: ["title", "subtitle", "contact"], indexed: [], arrays: {}, containers: [] },
  ImageSlide: { fixed: ["kicker", "title", "image", "caption"], indexed: [], arrays: {}, containers: ["image"] },
};

const sorted = (xs: readonly string[]) => [...xs].sort();

describe("layoutParts", () => {
  test("the part names read from the layout schema are the ones the layouts documented", () => {
    expect(sorted(Object.keys(LAYOUT_SCHEMA))).toEqual(sorted(Object.keys(BEFORE)));
    for (const [layout, want] of Object.entries(BEFORE)) {
      const got = layoutParts(layout)!;
      expect({ fixed: sorted(got.fixed), indexed: sorted(got.indexed), arrays: got.arrays, containers: sorted(got.containers) }, layout).toEqual({
        fixed: sorted(want.fixed),
        indexed: sorted(want.indexed),
        arrays: want.arrays,
        containers: sorted(want.containers),
      });
    }
  });
  test("the chart slide's chart frame is the one part that frames a chart", () => {
    for (const layout of Object.keys(LAYOUT_SCHEMA)) expect(layoutParts(layout)!.charts, layout).toEqual(layout === "ChartSlide" ? ["chart"] : []);
    const src = `import { ChartSlide } from "@liebstoeckel/components";\nexport default () => <ChartSlide title="Phone" aside={<p>Legend</p>}>\n  <svg width={620} height={420} />\n</ChartSlide>;\n`;
    expect(partOptions("slides/03.tsx", src, "chart")).toMatchObject({ ok: true, text: false, chart: true });
    expect(partOptions("slides/03.tsx", src, "aside")).toMatchObject({ ok: true, text: false, chart: false });
    expect(partOptions("slides/03.tsx", src, "title")).toMatchObject({ ok: true, text: true, chart: false });
  });
  test("a name that is no layout has none", () => {
    expect(layoutParts("toString")).toBeNull();
    expect(layoutParts("Nope")).toBeNull();
  });
});
