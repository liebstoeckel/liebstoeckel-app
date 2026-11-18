import { describe, expect, test } from "bun:test";
import { LAYOUT_PARTS } from "@liebstoeckel/components/markup";
import { readLiteral } from "../literal-value";
import { partName } from "../parts";
import corpus from "./fixtures/assistant-slides.json";
import { MODEL_WORDS, nodeAt, readSlide } from "./read";

const SLIDES = corpus as Record<string, string>;
const layoutOf = (src: string) => /<([A-Z]\w*Slide)\b/.exec(src)?.[1] ?? null;

describe("readSlide on slides the assistant wrote", () => {
  test("the corpus has every layout it uses read, with no problems", () => {
    const seen = new Set<string>();
    for (const [name, src] of Object.entries(SLIDES)) {
      const doc = readSlide(`slides/${name}`, src);
      expect(doc, name).not.toBeNull();
      seen.add(doc!.layout);
      expect(doc!.layout, name).toBe(layoutOf(src)!);
      expect(doc!.problems, name).toEqual([]);
      for (const n of doc!.nodes) {
        // Every written node sits in the element, and a text holds its value there.
        if (n.range) {
          expect(n.range.from, `${name} ${n.path}`).toBeGreaterThanOrEqual(doc!.element.from);
          expect(n.range.to, `${name} ${n.path}`).toBeLessThanOrEqual(doc!.element.to);
          const raw = src.slice(n.range.from, n.range.to);
          if (n.kind === "text" && typeof n.value === "string" && raw[0] !== "{") expect(readLiteral(src, n.range.from, n.range.to) ?? { value: n.value }, `${name} ${n.path}`).toMatchObject({ value: n.value });
        }
        // A part's path is a part name of its layout, checked like the editor checks one.
        if (n.part && n.kind !== "container") expect(partName(doc!.layout, n.path), `${name} ${n.path}`).not.toBeNull();
      }
    }
    expect([...seen].sort()).toEqual(["BigStatSlide", "BulletsSlide", "ChartSlide", "ClosingSlide", "QuoteSlide", "TitleSlide", "TwoColumnSlide"]);
  });

  test("every item of every list is a node with its place, its text and its range", () => {
    let items = 0;
    for (const [name, src] of Object.entries(SLIDES)) {
      const doc = readSlide(`slides/${name}`, src)!;
      for (const list of doc.nodes.filter((n) => n.kind === "list" && n.range)) {
        for (let i = 0; i < list.list!.count; i++) {
          const it = nodeAt(doc, `${list.path}.${i}`);
          expect(it?.kind, `${name} ${list.path}.${i}`).toBe("item");
          expect(it!.item).toEqual({ list: list.path, index: i });
          // The item's literal is in the list's range.
          expect(it!.range!.from).toBeGreaterThan(list.range!.from);
          expect(it!.range!.to).toBeLessThan(list.range!.to);
          items++;
        }
      }
    }
    expect(items).toBeGreaterThan(100);
  });
});

const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";

export default function S() {
  return <BulletsSlide kicker='Plan' title="Next steps" bullets={["One", { text: "Two", detail: "More" }]} parts={{ "bullets.1": { x: 12 }, title: { tone: "accent" } }} />;
}
`;

describe("readSlide paths and ranges", () => {
  test("a bullets slide: props, the list, its items and their pieces, overrides on their nodes", () => {
    const doc = readSlide("slides/a.tsx", BULLETS)!;
    expect(doc.layout).toBe("BulletsSlide");
    expect(doc.nodes.map((n) => n.path)).toEqual(["kicker", "title", "list", "bullets", "bullets.0", "bullets.1", "bullets.1.detail"]);
    const at = (p: string) => {
      const n = nodeAt(doc, p)!;
      return BULLETS.slice(n.range!.from, n.range!.to);
    };
    expect(at("kicker")).toBe("'Plan'");
    expect(at("title")).toBe('"Next steps"');
    expect(at("bullets")).toBe('["One", { text: "Two", detail: "More" }]');
    expect(at("bullets.0")).toBe('"One"');
    expect(at("bullets.1")).toBe('{ text: "Two", detail: "More" }');
    expect(at("bullets.1.detail")).toBe('"More"');
    expect(nodeAt(doc, "bullets.1")!.text).toEqual({ range: { from: BULLETS.indexOf('"Two"'), to: BULLETS.indexOf('"Two"') + 5 }, value: "Two" });
    expect(nodeAt(doc, "bullets")!.list).toMatchObject({ part: "bullets", container: "list", min: 1, max: 12, count: 2 });
    expect(nodeAt(doc, "bullets.1")!.override).toEqual({ x: 12 });
    expect(nodeAt(doc, "title")!.override).toEqual({ tone: "accent" });
    expect(nodeAt(doc, "title")!.value).toBe("Next steps");
  });

  test("a two-column slide: each column's bullets by the column's name, a column without bullets as an empty list", () => {
    const src = `import { TwoColumnSlide } from "@liebstoeckel/components";
export default () => <TwoColumnSlide title="Then and now" left={{ heading: "Then", bullets: ["a", "b"] }} right={{ heading: "Now", text: "Later." }} />;
`;
    const doc = readSlide("slides/b.tsx", src)!;
    const paths = doc.nodes.map((n) => n.path);
    expect(paths).toContain("left.bullets.1");
    expect(paths).toContain("left.heading");
    expect(nodeAt(doc, "left.heading")!.part).toBe(false);
    expect(nodeAt(doc, "left")!.part).toBe(true);
    expect(nodeAt(doc, "right.bullets")).toMatchObject({ kind: "list", range: null, list: { count: 0, min: 0, max: 8 } });
  });

  test("a big-number slide: figures as stat.N with their label and note", () => {
    const doc = readSlide("slides/c.tsx", `import { BigStatSlide } from "@liebstoeckel/components";
export default () => <BigStatSlide stats={[{ value: 12, label: "Up", note: "since May" }, { value: "24/7", label: "Open" }]} />;
`)!;
    expect(doc.nodes.filter((n) => n.path.startsWith("stat")).map((n) => `${n.path}:${n.kind}`)).toEqual([
      "stats:container",
      "stat:list",
      "stat.0:item",
      "stat.0.value:number-or-text",
      "stat.0.label:text",
      "stat.0.prefix:text",
      "stat.0.suffix:text",
      "stat.0.decimals:number",
      "stat.0.note:text",
      "stat.1:item",
      "stat.1.value:number-or-text",
      "stat.1.label:text",
      "stat.1.prefix:text",
      "stat.1.suffix:text",
      "stat.1.decimals:number",
      "stat.1.note:text",
    ]);
    expect(nodeAt(doc, "stat.1.note")!.range).toBeNull();
    expect(nodeAt(doc, "stat.0.label")!.part).toBe(true);
    expect(nodeAt(doc, "stat.0.value")!.part).toBe(false);
  });

  test("code, spreads and keys written twice are reported with reasons", () => {
    const code = readSlide("s.tsx", `import { BulletsSlide } from "@liebstoeckel/components";
const items = ["a"];
export default () => <BulletsSlide title={name} bullets={items} />;
`)!;
    expect(nodeAt(code, "title")!.why).toBe(MODEL_WORDS.code);
    expect(nodeAt(code, "bullets")!.why).toBe(MODEL_WORDS.code);
    expect(code.problems.map((p) => p.path)).toEqual(["title", "bullets"]);

    const spread = readSlide("s.tsx", `import { BulletsSlide } from "@liebstoeckel/components";
export default (p) => <BulletsSlide {...p} title="x" bullets={["a"]} />;
`)!;
    expect(spread.problems[0]).toEqual({ path: "", why: MODEL_WORDS.spread });
    expect(nodeAt(spread, "bullets")!.why).toBe(MODEL_WORDS.spread);

    const twice = readSlide("s.tsx", `import { BulletsSlide } from "@liebstoeckel/components";
export default () => <BulletsSlide title="x" title="y" bullets={[{ text: "a", text: "b" }]} />;
`)!;
    expect(nodeAt(twice, "title")!.why).toBe(MODEL_WORDS.twice);
    expect(nodeAt(twice, "bullets.0")!.why).toBe(MODEL_WORDS.twice);

    const parts = readSlide("s.tsx", `import { BulletsSlide } from "@liebstoeckel/components";
export default () => <BulletsSlide title="x" bullets={["a"]} parts={look} />;
`)!;
    expect(parts.parts).toEqual({ attr: true, why: MODEL_WORDS.partsCode });
  });

  test("a slide that is not one layout element is another reader's", () => {
    expect(readSlide("s.tsx", `export default () => <div>Hi</div>;`)).toBeNull();
    expect(readSlide("s.mdx", `# Hi`)).toBeNull();
  });

  test("the layouts the model reads are the layouts the parts table names", () => {
    for (const layout of Object.keys(LAYOUT_PARTS)) {
      const doc = readSlide("s.tsx", `import { ${layout} } from "@liebstoeckel/components";\nexport default () => <${layout} title="x" />;\n`);
      expect(doc?.layout, layout).toBe(layout);
    }
  });
});

describe("readSlide and the free layer", () => {
  test("a slide with a layer reads as it does without one: the layer is no node and no problem", () => {
    const body = 'title="Hello" bullets={["One"]}';
    const plain = `import { BulletsSlide } from "@liebstoeckel/components";\nexport default () => <BulletsSlide ${body} />;\n`;
    const layered = `import { BulletsSlide } from "@liebstoeckel/components";\nexport default () => <BulletsSlide ${body} layer={[{ id: "t1", kind: "text", x: 900, y: 40, w: 300, text: "Callout" }]} />;\n`;
    const a = readSlide("s.tsx", plain)!;
    const b = readSlide("s.tsx", layered)!;
    expect(b.problems).toEqual([]);
    expect(b.nodes.map((n) => n.path)).toEqual(a.nodes.map((n) => n.path));
    expect(b.nodes.some((n) => n.path.startsWith("layer"))).toBe(false);
  });
});
