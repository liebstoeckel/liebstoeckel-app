import { describe, expect, test } from "bun:test";
import { compile } from "@mdx-js/mdx";
import { boxOpen } from "./box";
import { textOpen } from "./mdx-text";
import { MDX_WORDS, componentIsOurs, mdxListItems, mdxNodeAround, mdxNodeAt, mdxPathAt, mdxTexts, readMdx } from "./read-mdx";

/** The ranges the compiler stamps: top-level elements (not code) as blocks, every
 *  `li` as an item. */
async function compilerRanges(source: string): Promise<{ blocks: Array<[number, number]>; items: Array<[number, number]> }> {
  const blocks: Array<[number, number]> = [];
  const items: Array<[number, number]> = [];
  type N = { type: string; tagName?: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: N[] };
  const r = (n: N): [number, number] => [n.position!.start.offset!, n.position!.end.offset!];
  const plugin = () => (tree: N) => {
    for (const c of tree.children ?? []) {
      if (!["element", "mdxJsxFlowElement", "mdxJsxTextElement"].includes(c.type) || c.tagName === "pre" || c.tagName === "code" || !c.position) continue;
      blocks.push(r(c));
    }
    const walk = (n: N) => {
      if (n.type === "element" && (n.tagName === "pre" || n.tagName === "code")) return;
      if (n.type === "element" && n.tagName === "li" && n.position) items.push(r(n));
      n.children?.forEach(walk);
    };
    walk(tree);
  };
  await compile(source, { rehypePlugins: [plugin] });
  return { blocks, items };
}

const FIXTURES: Record<string, string> = {
  simple: "# Title\n\nA paragraph\nover two lines.\n\n- One\n- Two\n- Three\n",
  esm: 'import { Chart } from "./chart"\nexport const notes = "x"\n\n## Heading ##\n\nText with <Text tone="accent">colour</Text> inside.\n\n<Chart data={[1, 2]}\n  label="a, b" />\n\nAfter.\n',
  nested: "- Top\n  - Inner one\n  - Inner two\n- Second\n\n1. First\n2. Second\n3. Third\n",
  loose: "- A\n\n- B\n\n- C\n\nParagraph\n",
  box: "# Title\n\n<Box x={40} y={-8}>\n\nMoved words.\n\n</Box>\n\nAfter.\n",
};

describe("every block and item the compiler stamps has a path", () => {
  for (const [name, source] of Object.entries(FIXTURES)) {
    test(name, async () => {
      const doc = readMdx("slides/a.mdx", source);
      const want = await compilerRanges(source);
      for (const [from, to] of want.blocks) {
        const path = mdxPathAt(doc, { kind: "block", from, to });
        expect(path).toMatch(/^block\.\d+$/);
        expect(mdxNodeAt(doc, path!)!.range).toEqual({ from, to });
      }
      for (const [from, to] of want.items) {
        const path = mdxPathAt(doc, { kind: "item", from, to });
        expect(path).toMatch(/^block\.\d+(\.item\.\d+)+$/);
        expect(mdxNodeAt(doc, path!)!.range).toEqual({ from, to });
      }
    });
  }
});

describe("the reading", () => {
  test("blocks in file order, the slide's code included and named as such", () => {
    const doc = readMdx("slides/a.mdx", FIXTURES.esm!);
    expect(doc.nodes.filter((n) => !n.path.includes(".item.")).map((n) => [n.path, n.kind, !!n.why])).toEqual([
      ["block.0", "esm", true],
      ["block.1", "heading", false],
      ["block.2", "paragraph", false],
      ["block.3", "jsx", false],
      ["block.4", "paragraph", false],
    ]);
    // The import is never a block a page may name.
    const esm = doc.nodes[0]!;
    expect(mdxPathAt(doc, { kind: "block", ...esm.range })).toBeNull();
  });

  test("items of a list and of a list inside an item", () => {
    const doc = readMdx("slides/a.mdx", FIXTURES.nested!);
    expect(mdxListItems(doc, "block.0.item").map((n) => n.path)).toEqual(["block.0.item.0", "block.0.item.1"]);
    expect(mdxListItems(doc, "block.0.item.0.item").map((n) => n.path)).toEqual(["block.0.item.0.item.0", "block.0.item.0.item.1"]);
    expect(mdxListItems(doc, "block.1.item")).toHaveLength(3);
    // A text's stamp is in the innermost item around it.
    const at = FIXTURES.nested!.indexOf("Inner two");
    expect(mdxNodeAround(doc, at, at + 9)!.path).toBe("block.0.item.0.item.1");
  });

  test("a Box of the components' around a block is that block's place", () => {
    const doc = readMdx("slides/a.mdx", FIXTURES.box!);
    expect(doc.boxOurs).toBe(true);
    expect(mdxNodeAt(doc, "block.1")!.box).toEqual({ x: 40, y: -8, w: null, h: null });
    const own = readMdx("slides/a.mdx", 'import { Box } from "./box"\n\n' + FIXTURES.box!);
    expect(own.boxOurs).toBe(false);
    expect(mdxNodeAt(own, "block.2")!.box).toBeUndefined();
  });

  test("a range that is not exactly one block or item names nothing", () => {
    const src = FIXTURES.simple!;
    const doc = readMdx("slides/a.mdx", src);
    const one = src.indexOf("- One");
    expect(mdxPathAt(doc, { kind: "item", from: one, to: one + 5 })).toBe("block.2.item.0");
    expect(mdxPathAt(doc, { kind: "block", from: one, to: one + 5 })).toBeNull();
    expect(mdxPathAt(doc, { kind: "item", from: one, to: one + 4 })).toBeNull();
  });
});

describe("hand state the reading marks", () => {
  const SRC = `## Revenue\n\n<Box x={40} y={-16}>\n\n## Where they come from\n\n</Box>\n\nMost of it from <Text tone="accent">the Nordics</Text> and <Text size={"lg"} tone='primary'>DACH</Text>.\n\n<Text tone={t}>code</Text> <Text>plain</Text>\n\n\`\`\`mdx\n<Text tone="accent">x</Text>\n\`\`\`\n`;
  test("a Box knows the source it wraps", () => {
    const doc = readMdx("s.mdx", SRC);
    const box = doc.nodes.find((n) => n.box)!;
    expect(box.box).toEqual({ x: 40, y: -16, w: null, h: null });
    expect(SRC.slice(box.inside!.from, box.inside!.to).trim()).toBe("## Where they come from");
    expect(boxOpen(box.box!)).toBe("<Box x={40} y={-16}>");
  });
  test("a Text of the components' with its colour and size as plain strings, outside code", () => {
    const texts = mdxTexts(readMdx("s.mdx", SRC), SRC);
    expect(texts.map((t) => [t.tone, t.size, SRC.slice(t.inside.from, t.inside.to)])).toEqual([
      ["accent", null, "the Nordics"],
      ["primary", "lg", "DACH"],
    ]);
    expect(textOpen(texts[1]!)).toBe('<Text tone="primary" size="lg">');
  });
  test("a highlight on a Text and an underline are hand marks too", () => {
    const src = `Grow <Text highlight="accent">fast</Text> in <u>Vienna</u>, <Text tone="accent-soft" highlight={x}>not this</Text>.\n`;
    const texts = mdxTexts(readMdx("s.mdx", src), src);
    expect(texts.map((t) => [t.tone, t.highlight, t.underline ?? false, src.slice(t.inside.from, t.inside.to)])).toEqual([
      [null, "accent", false, "fast"],
      [null, null, true, "Vienna"],
    ]);
    expect(textOpen({ tone: "accent-soft", highlight: "primary" })).toBe('<Text tone="accent-soft" highlight="primary">');
  });
  test("a file with a Box or Text of its own has none of ours", () => {
    expect(componentIsOurs(SRC, "Text")).toBe(true);
    const own = `import { Text } from "./type"\n\n${SRC}`;
    expect(componentIsOurs(own, "Text")).toBe(false);
    expect(componentIsOurs(own, "Box")).toBe(true);
    expect(mdxTexts(readMdx("s.mdx", own), own)).toEqual([]);
    expect(componentIsOurs("export const Box = () => null\n\nx\n", "Box")).toBe(false);
  });
});

describe("the free layer in an MDX slide", () => {
  const src = '# Title\n\n<Layer items={[{ id: "t1", kind: "text", x: 900, y: 40, w: 300, text: "Callout" }]} />\n\nAfter.\n';
  test("is a block that is not changed, moved or deleted by hand here", async () => {
    const { planMdxMove, planMdxRemove } = await import("./mdx-blocks");
    const doc = readMdx("s.mdx", src);
    const node = mdxNodeAt(doc, "block.1")!;
    expect(node.kind).toBe("jsx");
    expect(node.why).toBe(MDX_WORDS.layer);
    expect(planMdxRemove("s.mdx", src, "block.1")).toMatchObject({ ok: false, words: MDX_WORDS.layer });
    expect(planMdxMove("s.mdx", src, "block.1", { list: "block", index: 0 })).toMatchObject({ ok: false, words: MDX_WORDS.layer });
    // The blocks around it still move as before.
    expect(planMdxMove("s.mdx", src, "block.2", { list: "block", index: 0 }).ok).toBe(true);
  });
  test("a Layer of the file's own is the file's", () => {
    const own = 'import { Layer } from "./layer"\n\n' + src;
    expect(readMdx("s.mdx", own).nodes.some((n) => n.why === MDX_WORDS.layer)).toBe(false);
  });
});
