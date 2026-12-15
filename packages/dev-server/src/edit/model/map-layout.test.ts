import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LAYOUT_SCHEMA } from "@liebstoeckel/components/markup";
import { applySplices } from "../splice";
import { changeLayoutWhy, LAYOUT_PATH, MAP_WORDS, planLayoutChange, type LayoutChangeOptions } from "./map-layout";
import { freeChart } from "./layer-chart";
import { planOp } from "./ops";
import { readSlide } from "./read";

const head = (layout: string, more = "") => `import { ${layout} } from "@liebstoeckel/components";\n${more}\nexport default function Slide() {\n  return (\n`;
const tail = `  );\n}\n`;
const LAYER = `layer={[{ id: "t1", kind: "text", x: 900, y: 80, w: 240, text: "Draft" }]}`;

/** A slide of each layout with everything it can hold: marks, a moved part, the layer. */
const FIXTURES: Record<string, string> = {
  BulletsSlide: `${head("BulletsSlide")}    <BulletsSlide
      kicker="Q3 review"
      title="Why [now]{tone=accent}"
      bullets={[
        "Costs are down",
        { text: "Teams [grew]{tone=accent2}", detail: "From 4 to 9" },
        "Churn halved",
        "One tool, not five",
      ]}
      parts={{ "bullets.2": { x: 24, y: -8 }, title: { tone: "primary" } }}
      ${LAYER}
    />
${tail}`,
  TwoColumnSlide: `${head("TwoColumnSlide")}    <TwoColumnSlide
      kicker="Options"
      title="Build or buy"
      left={{ heading: "Build", bullets: ["Own it", "Slow start"] }}
      right={{ heading: "Buy", bullets: ["Fast", { text: "Licence fees", detail: "Every year" }] }}
      parts={{ "right.bullets.0": { x: 10 } }}
      ${LAYER}
    />
${tail}`,
  BigStatSlide: `${head("BigStatSlide")}    <BigStatSlide
      kicker="Results"
      title="The year in numbers"
      stats={[
        { value: 40, suffix: "%", label: "Fewer tickets" },
        { value: 3, suffix: "x", label: "Faster builds", note: "Since May" },
      ]}
      parts={{ "stat.1.label": { tone: "accent" } }}
      ${LAYER}
    />
${tail}`,
  ChartSlide: `${head("ChartSlide", 'import { BarChart } from "../charts/BarChart";\n')}    <ChartSlide kicker="Growth" title="Revenue by quarter" insight="Q4 [doubled]{tone=accent}" parts={{ chart: { x: 8 } }} ${LAYER}>
      <BarChart data={[{ label: "Q1", value: 10 }]} width={620} height={440} />
    </ChartSlide>
${tail}`,
  ClosingSlide: `${head("ClosingSlide")}    <ClosingSlide title="Thank you" subtitle="Questions welcome" contact="ada@example.com" url="example.com" ${LAYER} />
${tail}`,
  ImageSlide: `${head("ImageSlide", 'import hero from "../assets/hero.webp";\n')}    <ImageSlide image={{ src: hero, alt: "A hill" }} kicker="Field trip" title="The site" caption="Taken in May" ${LAYER} />
${tail}`,
  QuoteSlide: `${head("QuoteSlide")}    <QuoteSlide quote="Simple is [hard]{tone=accent}" attribution="Ada Lovelace" role="Mathematician" parts={{ quote: { tone: "accent" } }} ${LAYER} />
${tail}`,
  SectionSlide: `${head("SectionSlide")}    <SectionSlide index={2} title="The plan" subtitle="What we do next" ${LAYER} />
${tail}`,
  TitleSlide: `${head("TitleSlide", 'import hero from "../assets/hero.webp";\n')}    <TitleSlide kicker="All hands" title="Q3 [review]{tone=accent}" subtitle="Where we stand" byline="Ada" date="May 2026" image={{ src: hero, alt: "Office" }} ${LAYER} />
${tail}`,
};

const FILE = "slides/03-slide.tsx";

function change(src: string, to: string, opts?: LayoutChangeOptions) {
  const p = planLayoutChange(FILE, src, to, opts);
  if (!p.ok) throw new Error(`${to}: ${p.words}`);
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error(`${to}: splices do not apply`);
  return { text: r.text, lost: p.lost };
}

const values = (src: string) =>
  Object.fromEntries(
    readSlide(FILE, src)!
      .nodes.filter((n) => n.range && n.value !== undefined)
      .map((n) => [n.path, n.value]),
  );

// A deck folder the changed files are compiled in, as new-slide.test.ts does.
const dir = mkdtempSync(join(tmpdir(), "lst-map-layout-"));
symlinkSync(join(import.meta.dir, "../../../node_modules"), join(dir, "node_modules"), "dir");
mkdirSync(join(dir, "charts"), { recursive: true });
writeFileSync(join(dir, "charts/BarChart.tsx"), `export function BarChart(p: { data?: unknown[] }) {\n  return <svg data-chart="bar" data-rows={p.data?.length ?? 0} />;\n}\n`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// The stub's path as the slide's import names it: with "/" on Windows too, since a backslash inside the
// import's string literal would be read as an escape.
const BAR_CHART = join(dir, "charts", "BarChart").split(sep).join("/");

async function render(text: string, name: string): Promise<string> {
  const at = join(dir, name, FILE);
  mkdirSync(dirname(at), { recursive: true });
  const code = text.replaceAll("../charts/BarChart", BAR_CHART).replace(/import (\w+) from "\.\.\/assets\/[^"]+";/g, 'const $1 = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";');
  writeFileSync(at, code);
  const mod = (await import(at)) as { default: ComponentType };
  return renderToStaticMarkup(createElement(mod.default));
}

describe("every layout to every other", () => {
  const layouts = Object.keys(FIXTURES);
  test("the fixtures cover every layout of the schema", () => {
    expect(layouts.sort()).toEqual(Object.keys(LAYOUT_SCHEMA).sort());
  });
  for (const from of layouts) {
    for (const to of layouts) {
      if (from === to || to === "ChartSlide") continue;
      test(`${from} to ${to}: builds, reads back editable, keeps the layer, lists what goes`, async () => {
        const src = FIXTURES[from]!;
        const { text, lost } = change(src, to);
        const doc = readSlide(FILE, text);
        expect(doc?.layout).toBe(to);
        // Nothing it wrote is code; a picture's file stays an import the picture reads.
        expect(doc!.problems.filter((p) => p.path !== "image")).toEqual([]);
        expect(text).toContain(LAYER);
        expect(text).not.toContain(`import { ${from} }`);
        // The heading, or the quote, always comes along.
        const title = Object.entries(readSlide(FILE, src)!.nodes.find((n) => n.path === "title" || n.path === "quote") ?? {}).length ? (readSlide(FILE, src)!.nodes.find((n) => n.path === "title" || n.path === "quote")!.value as string) : null;
        if (title) expect(Object.values(values(text))).toContain(title);
        // No em dash and no markup it did not carry.
        expect(text).not.toContain(String.fromCharCode(0x2014));
        for (const l of lost) expect(l.length).toBeGreaterThan(3);
        const html = await render(text, `${from}-${to}`);
        expect(html).toContain("Draft");
      });
    }
  }
});

describe("bullets and columns", () => {
  test("four bullets become two columns of two with the same heading, and back is the same file", () => {
    const src = FIXTURES.BulletsSlide!;
    const two = change(src, "TwoColumnSlide");
    const v = values(two.text);
    expect(v.title).toBe("Why [now]{tone=accent}");
    expect(v["left.bullets"]).toEqual(["Costs are down", { text: "Teams [grew]{tone=accent2}", detail: "From 4 to 9" }]);
    expect(v["right.bullets"]).toEqual(["Churn halved", "One tool, not five"]);
    expect(two.lost).toEqual([]);
    const back = change(two.text, "BulletsSlide");
    expect(back.lost).toEqual([]);
    expect(values(back.text)).toEqual(values(src));
    // And once more: the file the change writes comes back to itself.
    expect(change(change(back.text, "TwoColumnSlide").text, "BulletsSlide").text).toBe(back.text);
  });

  test("an odd count gives the left column one more", () => {
    const src = FIXTURES.BulletsSlide!.replace('        "One tool, not five",\n', "");
    const v = values(change(src, "TwoColumnSlide").text);
    expect((v["left.bullets"] as unknown[]).length).toBe(2);
    expect((v["right.bullets"] as unknown[]).length).toBe(1);
  });

  test("a coloured word and a moved bullet keep their colour and offset", () => {
    const two = change(FIXTURES.BulletsSlide!, "TwoColumnSlide").text;
    const doc = readSlide(FILE, two)!;
    // The mark is in the text it was in; the bullet moved by hand moved with its item.
    expect(doc.nodes.find((n) => n.path === "left.bullets.1")!.value).toEqual({ text: "Teams [grew]{tone=accent2}", detail: "From 4 to 9" });
    expect(doc.nodes.find((n) => n.path === "right.bullets.0")!.override).toEqual({ x: 24, y: -8 });
    expect(doc.nodes.find((n) => n.path === "title")!.override).toEqual({ tone: "primary" });
    const back = readSlide(FILE, change(two, "BulletsSlide").text)!;
    expect(back.nodes.find((n) => n.path === "bullets.2")!.override).toEqual({ x: 24, y: -8 });
  });

  test("column headings have no place in a list of bullets and are named before they go", () => {
    const { lost, text } = change(FIXTURES.TwoColumnSlide!, "BulletsSlide");
    expect(lost).toEqual(['the heading of the left column: "Build"', 'the heading of the right column: "Buy"']);
    expect(values(text).bullets).toEqual(["Own it", "Slow start", "Fast", { text: "Licence fees", detail: "Every year" }]);
    expect(readSlide(FILE, text)!.nodes.find((n) => n.path === "bullets.2")!.override).toEqual({ x: 10 });
  });

  test("bullets past the new list's maximum are listed, the last ones", () => {
    const many = Array.from({ length: 14 }, (_, i) => `"Point ${i + 1}"`).join(", ");
    const src = `${head("TwoColumnSlide")}    <TwoColumnSlide title="Lots" left={{ bullets: [${many.split(", ").slice(0, 7).join(", ")}] }} right={{ bullets: [${many.split(", ").slice(7).join(", ")}] }} />\n${tail}`;
    const { lost, text } = change(src, "BulletsSlide");
    expect((values(text).bullets as unknown[]).length).toBe(12);
    expect(lost).toEqual(['the last 2 of 14 bullets: "Point 13" and "Point 14"']);
  });
});

describe("figures and bullets", () => {
  test("a bullet's text is a figure's label and its second line the note; the figure starts at the new item's value", () => {
    const { text, lost } = change(FIXTURES.BulletsSlide!, "BigStatSlide");
    expect(lost).toEqual([]);
    const v = values(text);
    expect(v.stat).toEqual([
      { value: 0, label: "Costs are down" },
      { value: 0, label: "Teams [grew]{tone=accent2}", note: "From 4 to 9" },
      { value: 0, label: "Churn halved" },
      { value: 0, label: "One tool, not five" },
    ]);
    expect(readSlide(FILE, text)!.nodes.find((n) => n.path === "stat.2")!.override).toEqual({ x: 24, y: -8 });
  });

  test("a figure's number has no place in a bullet, and is named", () => {
    const { text, lost } = change(FIXTURES.BigStatSlide!, "BulletsSlide");
    expect(values(text).bullets).toEqual(["Fewer tickets", { text: "Faster builds", detail: "Since May" }]);
    // The label's own colour has no part in a bullet (the bullet's text is the item).
    expect(lost).toEqual(["the figures 40% and 3x", "the look you gave the label of figure 2"]);
  });
});

describe("what has no place", () => {
  test("a chart slide to a quote slide names the chart, and keeps the heading as the quote", () => {
    const { text, lost } = change(FIXTURES.ChartSlide!, "QuoteSlide");
    expect(lost).toContain("the bar chart");
    expect(lost).toContain('the line above the heading: "Growth"');
    expect(lost).toContain('the sentence under the heading: "Q4 doubled"');
    expect(values(text).quote).toBe("Revenue by quarter");
    // The chart's own import goes with it; the chart's look goes with the chart.
    expect(text).not.toContain("BarChart");
    expect(text).not.toContain("chart:");
  });

  test("the picture moves between layouts with a picture place, and is named where there is none", () => {
    const toTitle = change(FIXTURES.ImageSlide!, "TitleSlide");
    expect(toTitle.text).toContain("image={{ src: hero, alt: \"A hill\" }}");
    expect(toTitle.text).toContain('import hero from "../assets/hero.webp";');
    // The caption is the picture's sentence: a title slide's subtitle takes it.
    expect(toTitle.lost).toEqual([]);
    expect(values(toTitle.text).subtitle).toBe("Taken in May");
    expect(change(FIXTURES.ImageSlide!, "BulletsSlide").lost).toContain("the picture");
  });

  test("props with no role are named with their words", () => {
    expect(change(FIXTURES.QuoteSlide!, "SectionSlide").lost).toEqual(['who said it: "Ada Lovelace"', `the speaker's role: "Mathematician"`]);
    expect(change(FIXTURES.TitleSlide!, "SectionSlide").lost).toEqual(['the line above the heading: "All hands"', "the picture", `the line with the speaker's name: "Ada"`, 'the date: "May 2026"']);
    expect(change(FIXTURES.SectionSlide!, "ClosingSlide").lost).toEqual(["the section number"]);
  });

  test("a required list with nothing to carry starts from the layout's placeholder", () => {
    const v = values(change(FIXTURES.QuoteSlide!, "BulletsSlide").text);
    expect(v.title).toBe("Simple is [hard]{tone=accent}");
    expect(v.bullets).toEqual(LAYOUT_SCHEMA.BulletsSlide!.props.bullets!.placeholder);
  });
});

describe("any layout to Chart, with the chart the person chose", () => {
  const BAR = freeChart("bar-chart")!;
  for (const from of Object.keys(FIXTURES)) {
    if (from === "ChartSlide") continue;
    test(`${from} to ChartSlide: the chart with its sample rows and its import, the layer kept, builds`, async () => {
      const { text } = change(FIXTURES[from]!, "ChartSlide", { chart: { item: BAR, size: { width: 620, height: 440 } } });
      expect(readSlide(FILE, text)?.layout).toBe("ChartSlide");
      expect(text).toContain('import { BarChart } from "../charts/BarChart";');
      expect(text).toMatch(/<ChartSlide\n[\s\S]*\n    >\n      <BarChart data=\{\[\n[\s\S]*width=\{620\} height=\{440\} \/>\n    <\/ChartSlide>/);
      expect(text).toContain(LAYER);
      const html = await render(text, `${from}-ChartSlide`);
      expect(html).toContain('data-chart="bar" data-rows="5"');
    });
  }
  test("the chart's name taken by something else in the file is refused", () => {
    const src = FIXTURES.BulletsSlide!.replace("export default", "const BarChart = 1;\nexport default");
    expect(planLayoutChange(FILE, src, "ChartSlide", { chart: { item: BAR } })).toMatchObject({ ok: false, words: MAP_WORDS.taken });
  });
});

describe("refused", () => {
  test("a chart slide needs a chart", () => {
    const p = planLayoutChange(FILE, FIXTURES.BulletsSlide!, "ChartSlide");
    expect(p).toMatchObject({ ok: false, words: MAP_WORDS.chart });
  });

  test("MDX slides, code slides, props written as code, the same layout and unknown layouts", () => {
    expect(planLayoutChange("slides/01.mdx", "# Hi\n\n- one\n", "BulletsSlide")).toMatchObject({ ok: false, code: "not-layout" });
    expect(planLayoutChange(FILE, "export default function S() {\n  return <div>Hi</div>;\n}\n", "BulletsSlide")).toMatchObject({ ok: false, code: "not-layout" });
    const code = `${head("BulletsSlide")}    <BulletsSlide title={heading} bullets={["a"]} />\n${tail}`;
    expect(planLayoutChange(FILE, code, "TwoColumnSlide")).toMatchObject({ ok: false, words: MAP_WORDS.code });
    const items = `${head("BulletsSlide")}    <BulletsSlide title="T" bullets={points} />\n${tail}`;
    expect(planLayoutChange(FILE, items, "TwoColumnSlide")).toMatchObject({ ok: false, words: MAP_WORDS.code });
    const spread = `${head("BulletsSlide")}    <BulletsSlide {...props} />\n${tail}`;
    expect(changeLayoutWhy(FILE, spread)).toBe(MAP_WORDS.code);
    expect(planLayoutChange(FILE, FIXTURES.BulletsSlide!, "BulletsSlide")).toMatchObject({ ok: false, words: MAP_WORDS.same });
    expect(planLayoutChange(FILE, FIXTURES.BulletsSlide!, "__proto__")).toMatchObject({ ok: false, code: "unknown" });
    expect(changeLayoutWhy(FILE, FIXTURES.BulletsSlide!)).toBeNull();
    expect(changeLayoutWhy("slides/01.mdx", "# Hi\n")).toBe(MAP_WORDS.notLayout);
  });

  test("text a person typed is never written as code", () => {
    const src = `${head("BulletsSlide")}    <BulletsSlide title={"a\\" onClick={alert(1)} b={\`\${x}\`"} bullets={["}{alert(2)}", "<script>"]} />\n${tail}`;
    const { text } = change(src, "TwoColumnSlide");
    const v = values(text);
    expect(v.title).toBe('a" onClick={alert(1)} b={`${x}`');
    expect(v["left.bullets"]).toEqual(["}{alert(2)}"]);
    expect(v["right.bullets"]).toEqual(["<script>"]);
    expect(readSlide(FILE, text)!.element.attrs.map((a) => a.name)).toEqual(["title", "left", "right"]);
  });
});

describe("as an op of the document model", () => {
  test("a set of the slide's layout plans the same splices", () => {
    const op = planOp(FILE, FIXTURES.BulletsSlide!, { op: "set", path: LAYOUT_PATH, value: "TwoColumnSlide" });
    const direct = planLayoutChange(FILE, FIXTURES.BulletsSlide!, "TwoColumnSlide");
    expect(op.ok && direct.ok && op.splices).toEqual(direct.ok ? direct.splices : []);
  });

  test("another import from the layouts' package stays, and a layout imported already is used", () => {
    const src = FIXTURES.BulletsSlide!.replace('import { BulletsSlide } from "@liebstoeckel/components";', 'import { BulletsSlide, Text } from "@liebstoeckel/components";');
    expect(change(src, "QuoteSlide").text).toContain('import { Text, QuoteSlide } from "@liebstoeckel/components";');
  });
});

describe("a part placed freely", () => {
  const freed = (layout: string, props: string, part: string, item: string) =>
    `import { ${layout} } from "@liebstoeckel/components";\n\nexport default function S() {\n  return (\n    <${layout} ${props} parts={{ ${part}: { hidden: "keep-space" } }} layer={[\n      ${item},\n    ]} />\n  );\n}\n`;
  test("keeps its link where the new layout has the same part, and the confirm step names the link that goes", () => {
    const title = freed("BulletsSlide", 'title="Plan" bullets={["One"]}', "title", '{ id: "title", kind: "text", look: "title", x: 96, y: 80, w: 900, text: "Plan" }');
    expect(change(title, "TwoColumnSlide").lost.filter((l) => l.includes("placed freely"))).toEqual([]);
    const kicker = freed("BulletsSlide", 'kicker="Q3" title="Plan" bullets={["One"]}', "kicker", '{ id: "kicker", kind: "text", look: "kicker", x: 96, y: 80, w: 300, text: "Q3" }');
    const lost = change(kicker, "QuoteSlide").lost;
    expect(lost.filter((l) => l.includes("placed freely"))).toEqual(["the link of the line above the heading you placed freely: its text box stays where it is, but cannot go back into the layout"]);
  });
});
