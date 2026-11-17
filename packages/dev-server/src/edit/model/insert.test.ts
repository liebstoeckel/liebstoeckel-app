import { describe, expect, test } from "bun:test";
import catalogJson from "@liebstoeckel/registry/catalog.json";
import type { CatalogEntry } from "../components";
import { insertWhere, type InsertContext, type InsertPart } from "../insert";
import { blockPathAt, planInsertOp } from "./insert";
/** Insert as the editor plans it: the selected MDX block named by its place. */
function planInsert(ctx: InsertContext, part: InsertPart) {
  const file = ctx.files[ctx.slide];
  const src = file ? ctx.read(file) : null;
  const after = ctx.after && file && ctx.after.file === file && src !== null ? blockPathAt(src, ctx.after) : null;
  return planInsertOp(ctx, { op: "insert", list: "slide", after, value: part });
}

import { applySplices } from "../splice";
import { newSlideFile } from "../entry";
import { mdxBlocks } from "../blocks";

const catalog = catalogJson as unknown as CatalogEntry[];
const bar = catalog.find((c) => c.name === "bar-chart")!;

const MAIN = `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Present } from "@liebstoeckel/engine";
import "@liebstoeckel/theme/styles.css";
import Slide01 from "./slides/01-title";
import Slide02 from "./slides/02-bullets";

const root = (import.meta.hot.data.root ??= createRoot(document.getElementById("root")!));
root.render(
  <StrictMode>
    <Present title="Deck" brands={["noir"]} slides={[Slide01, Slide02]} />
  </StrictMode>,
);
`;
const LAYOUT = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default function Slide02() {\n  return <BulletsSlide title="Why" bullets={["One"]} />;\n}\n`;
const FREE = `export default function Slide01() {\n  return (\n    <div className="flex flex-col gap-6">\n      <h1>Hello</h1>\n    </div>\n  );\n}\n`;
const MDX = `# Ranking\n\nA paragraph.\n\nThe end.\n`;

/** Run a plan on a file map and return it. */
function apply(files: Record<string, string>, ctx: InsertContext, part: InsertPart) {
  const p = planInsert(ctx, part);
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

function deck(slide1 = FREE, slide2 = LAYOUT, extra: Record<string, string> = {}) {
  const files: Record<string, string> = { "main.tsx": MAIN, "slides/01-title.tsx": slide1, "slides/02-bullets.tsx": slide2, ...extra };
  const ctx = (slide: number, slideFiles = ["slides/01-title.tsx", "slides/02-bullets.tsx"]): InsertContext => ({ entry: "main.tsx", read: (f) => files[f] ?? null, exists: (f) => f in files, files: slideFiles, slide });
  return { files, ctx };
}

describe("where a part goes", () => {
  test("a plain root takes it on the slide, a layout gets a new slide, MDX takes it", () => {
    const d = deck();
    expect(insertWhere(d.ctx(0))).toEqual({ where: "slide" });
    expect(insertWhere(d.ctx(1))).toEqual({ where: "new-slide" });
    const m = deck(FREE, LAYOUT, { "slides/03.mdx": MDX });
    expect(insertWhere({ ...m.ctx(2, ["slides/01-title.tsx", "slides/02-bullets.tsx", "slides/03.mdx"]) })).toEqual({ where: "slide" });
  });

  test("a slide the entry does not list plainly cannot take a new slide", () => {
    const d = deck(FREE, LAYOUT, { "main.tsx": MAIN.replace("slides={[Slide01, Slide02]}", "slides={list}") });
    expect(insertWhere(d.ctx(1)).where).toBeNull();
  });
});

describe("inserting", () => {
  test("text on a plain slide: before the root's closing tag, with Text imported", () => {
    const d = deck();
    expect(apply(d.files, d.ctx(0), { kind: "text" }).ok).toBe(true);
    expect(d.files["slides/01-title.tsx"]).toBe(`import { Text } from "@liebstoeckel/components";\n\nexport default function Slide01() {\n  return (\n    <div className="flex flex-col gap-6">\n      <h1>Hello</h1>\n      <Text>New text</Text>\n    </div>\n  );\n}\n`);
  });

  test("a chart on a layout slide: a new slide after it, in the entry, with the chart's defaults", () => {
    const d = deck();
    const p = apply(d.files, d.ctx(1), { kind: "chart", item: bar, size: { width: 620, height: 440 } });
    expect(p.ok && p.needs).toEqual({ items: ["bar-chart"], packages: ["@liebstoeckel/components"] });
    expect(p.ok && p.focus).toBe(2);
    const created = d.files["slides/03-chart.tsx"]!;
    expect(created).toContain('import { BarChart } from "../charts/BarChart";');
    expect(created).toContain("export default function NewChart() {");
    expect(created).toContain('<BarChart data={[\n        { label: "Q1", value: 128 },');
    expect(created).toContain("width={620} height={440} />");
    expect(d.files["main.tsx"]).toContain('import Slide02 from "./slides/02-bullets";\nimport newChart from "./slides/03-chart";\n');
    expect(d.files["main.tsx"]).toContain("slides={[Slide01, Slide02, newChart]}");
  });

  test("a new slide's file is named for what it holds, numbered as the deck numbers its files, -2 on a clash", () => {
    const d = deck(FREE, LAYOUT, { "slides/03-text.tsx": "taken" });
    expect(apply(d.files, d.ctx(1), { kind: "text" }).ok).toBe(true);
    expect(d.files["slides/03-text-2.tsx"]).toContain("<BulletsSlide");
    expect(d.files["main.tsx"]).toContain('import newText from "./slides/03-text-2";');
    // Not numbered: the plain name, then -2.
    const plain = { "main.tsx": MAIN.replace("./slides/02-bullets", "./slides/bullets"), "slides/01-title.tsx": FREE, "slides/bullets.tsx": LAYOUT } as Record<string, string>;
    const ctx = (): InsertContext => ({ entry: "main.tsx", read: (f) => plain[f] ?? null, exists: (f) => f in plain, files: ["slides/01-title.tsx", "slides/bullets.tsx"], slide: 1 });
    expect(apply(plain, ctx(), { kind: "quote" }).ok).toBe(true);
    expect(plain["slides/quote.tsx"]).toContain("<QuoteSlide");
    expect(apply(plain, { ...ctx(), files: ["slides/01-title.tsx", "slides/bullets.tsx", "slides/quote.tsx"] }, { kind: "quote" }).ok).toBe(true);
    expect(plain["slides/quote-2.tsx"]).toContain("<QuoteSlide");
  });

  test("a slide inserted between numbered slides takes the number before it with a letter, never a number twice", () => {
    const d = deck(LAYOUT.replace("Slide02", "Slide01"), LAYOUT);
    // After slide 1, slide 2's file holds number 02: the new one goes in between as 01a.
    expect(apply(d.files, d.ctx(0), { kind: "text" }).ok).toBe(true);
    expect(Object.keys(d.files).filter((f) => f.startsWith("slides/01a-"))).toEqual(["slides/01a-text.tsx"]);
    // The next one after 01a: 01b.
    expect(apply(d.files, d.ctx(1, ["slides/01-title.tsx", "slides/01a-text.tsx", "slides/02-bullets.tsx"]), { kind: "quote" }).ok).toBe(true);
    expect("slides/01b-quote.tsx" in d.files).toBe(true);
    // Between 01 and 01a nothing sorts in between: the plain name, never 01c before 01a.
    expect(apply(d.files, d.ctx(0, ["slides/01-title.tsx", "slides/01a-text.tsx", "slides/01b-quote.tsx", "slides/02-bullets.tsx"]), { kind: "text" }).ok).toBe(true);
    expect("slides/text.tsx" in d.files).toBe(true);
    expect(Object.keys(d.files).some((f) => /^slides\/01c-/.test(f))).toBe(false);
  });

  test("a new slide's file never goes outside the folder of the slide before it", () => {
    const none = () => false;
    expect(newSlideFile("slides/02-a.tsx", "text", none)).toBe("slides/03-text.tsx");
    expect(newSlideFile("02-a.tsx", "text", none)).toBe("03-text.tsx");
    expect(newSlideFile("slides/../02-a.tsx", "text", none)).toBeNull();
    expect(newSlideFile("./02-a.tsx", "text", none)).toBeNull();
    expect(newSlideFile("slides/009_a.tsx", "chart", none)).toBe("slides/010_chart.tsx");
  });

  test("a poll: the question asked first, the plugin switched on in the entry, a second poll its own instance", () => {
    const d = deck();
    const p = apply(d.files, d.ctx(0), { kind: "poll", question: "Which one?", options: ["A", " B ", ""] });
    expect(p.ok && p.needs.packages.sort()).toEqual(["@liebstoeckel/engine", "@liebstoeckel/plugin-poll"]);
    expect(d.files["slides/01-title.tsx"]).toContain('<Plugin id="poll" props={{ question: "Which one?", options: ["A", "B"] }} />');
    expect(d.files["slides/01-title.tsx"]).toContain('import { Plugin } from "@liebstoeckel/engine";');
    expect(d.files["main.tsx"]).toContain('import poll from "@liebstoeckel/plugin-poll";');
    expect(d.files["main.tsx"]).toContain("slides={[Slide01, Slide02]} plugins={[poll]} />");
    apply(d.files, d.ctx(1), { kind: "poll", question: "And now?", options: ["Yes", "No"] });
    expect(d.files["slides/03-poll.tsx"]).toContain('<Plugin id="poll" instance="poll-2" props={{ question: "And now?"');
    // The plugin is listed once.
    expect(d.files["main.tsx"]!.match(/plugins=/g)!.length).toBe(1);
    expect(planInsert(d.ctx(0), { kind: "poll", question: "", options: ["a", "b"] }).ok).toBe(false);
    expect(planInsert(d.ctx(0), { kind: "poll", question: "q", options: ["a"] }).ok).toBe(false);
  });

  test("MDX: after the selected block, or at the end", () => {
    const d = deck(FREE, LAYOUT, { "slides/03.mdx": MDX });
    const files3 = ["slides/01-title.tsx", "slides/02-bullets.tsx", "slides/03.mdx"];
    const para = mdxBlocks(MDX).find((b) => MDX.slice(b.from, b.to) === "A paragraph.")!;
    apply(d.files, { ...d.ctx(2, files3), after: { file: "slides/03.mdx", from: para.from, to: para.to } }, { kind: "quote" });
    expect(d.files["slides/03.mdx"]).toBe("# Ranking\n\nA paragraph.\n\n> A quote\n\nThe end.\n");
    apply(d.files, d.ctx(2, files3), { kind: "chart", item: bar });
    expect(d.files["slides/03.mdx"]!.startsWith('import { BarChart } from "../charts/BarChart";\n\n# Ranking')).toBe(true);
    expect(d.files["slides/03.mdx"]!.endsWith('The end.\n\n<BarChart data={[\n  { label: "Q1", value: 128 },\n  { label: "Q2", value: 174 },\n  { label: "Q3", value: 96 },\n  { label: "Q4", value: 211 },\n  { label: "Q5", value: 152 },\n]} />\n')).toBe(true);
  });

  test("a name the slide already uses for something else is refused", () => {
    const d = deck(FREE.replace("<h1>Hello</h1>", "<h1>{Text}</h1>").replace("export default", 'const Text = "x";\nexport default'));
    const p = planInsert(d.ctx(0), { kind: "text" });
    expect(p.ok).toBe(false);
  });
});
