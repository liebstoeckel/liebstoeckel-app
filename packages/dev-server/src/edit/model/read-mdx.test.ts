import { describe, expect, test } from "bun:test";
import { compile } from "@mdx-js/mdx";
import { mdxListItems, mdxNodeAround, mdxNodeAt, mdxPathAt, readMdx } from "./read-mdx";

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
