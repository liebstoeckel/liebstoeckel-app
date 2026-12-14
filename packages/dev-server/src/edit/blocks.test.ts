import { describe, expect, test } from "bun:test";
import { compile } from "@mdx-js/mdx";
import { applySplices } from "./splice";
import { mdxBlocks, type Block, type BlockTarget } from "./blocks";
import { planBlockAction } from "./page-ops";
import type { PlanContext } from "./plan";

/** The ranges the compiler stamps, by the stamp rules: top-level elements (not
 *  code) as blocks, every `li` as an item. */
async function compilerRanges(source: string): Promise<{ blocks: string[]; items: string[] }> {
  const blocks: string[] = [];
  const items: string[] = [];
  type N = { type: string; tagName?: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: N[] };
  const r = (n: N) => `${n.position!.start.offset}-${n.position!.end.offset}`;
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

function scanRanges(source: string): { blocks: string[]; items: string[] } {
  const all = mdxBlocks(source);
  const blocks = all.filter((b) => b.kind !== "esm" && b.kind !== "code" && b.kind !== "other").map((b) => `${b.from}-${b.to}`);
  const items: string[] = [];
  const walk = (list: Block[]) => {
    for (const b of list) {
      if (b.kind === "item") items.push(`${b.from}-${b.to}`);
      if (b.children) walk(b.children);
    }
  };
  walk(all);
  return { blocks, items: items.sort((a, b) => Number(a.split("-")[0]) - Number(b.split("-")[0])) };
}

const FIXTURES: Record<string, string> = {
  simple: "# Title\n\nA paragraph\nover two lines.\n\n- One\n- Two\n- Three\n",
  esm: 'import { Chart } from "./chart"\nexport const notes = "x"\n\n## Heading ##\n\nText with <Text tone="accent">colour</Text> inside.\n\n<Chart data={[1, 2]}\n  label="a, b" />\n\nAfter.\n',
  jsxBlankLines: "Intro\n\n<Columns>\n\n## Left\n\nWords.\n\n</Columns>\n\nOutro\n",
  nested: "- Top\n  - Inner one\n  - Inner two\n- Second\n\n1. First\n2. Second\n3. Third\n",
  loose: "- A\n\n- B\n\n- C\n\nParagraph\n",
  setext: "Title\n=====\n\nSub\n---\n\n***\n\n> quote\n> more\n",
  fence: "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nText\n\n~~~\nraw\n~~~\n",
  trailing: "# Hi   \n\nText   \n",
  trailingItems: "- One  \n- Two \n\n> q  \n\n<X />  \n",
  multiItem: "- Item one\n  continued here\n- Item two\n\n  second paragraph of two\n- Three\n",
  expr: "Before\n\n{[1, 2].map((n) => (\n  <p key={n}>{n}</p>\n))}\n\nAfter\n",
  table: "| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd\n",
  plusStar: "* star\n* star two\n\n+ plus\n",
  notesParagraphs: "# Hi\n\nexport const notes = `para one\n\npara two`\n\nText after.\n\n- One\n",
  esmComment: "import x from \"./x\"\n/* a note\n\nover lines */\n\nText after.\n",
  esmJsxText: "export const P = () => <p>Don't (see</p>\n\nText after.\n",
};

describe("the block scan agrees with the compiler's stamps", () => {
  for (const [name, source] of Object.entries(FIXTURES)) {
    test(name, async () => {
      const want = await compilerRanges(source);
      want.items.sort((a, b) => Number(a.split("-")[0]) - Number(b.split("-")[0]));
      expect(scanRanges(source)).toEqual(want);
    });
  }
});

function ctx(files: Record<string, string>, file = "slides/a.mdx"): PlanContext {
  return { read: (f) => files[f] ?? null, slide: { file, uses: [] } };
}

function run(source: string, target: BlockTarget, action: "up" | "down" | "delete") {
  const plan = planBlockAction(ctx({ "slides/a.mdx": source }), target, action);
  if (!plan.ok) return { refused: plan.refusal.code } as const;
  const r = applySplices(source, plan.splices);
  if (!r.ok) throw new Error("did not apply");
  return { text: r.text, select: plan.select } as const;
}

const at = (source: string, part: string, kind: "block" | "item" = "block"): BlockTarget => {
  const from = source.indexOf(part);
  return { kind, file: "slides/a.mdx", from, to: from + part.length };
};

describe("moving and removing blocks", () => {
  const src = "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- One\n- Two\n- Three\n";

  test("a block moves down past its neighbour, the blank line kept, and stays selected", () => {
    const r = run(src, at(src, "First paragraph."), "down");
    expect(r.text).toBe("# Title\n\nSecond paragraph.\n\nFirst paragraph.\n\n- One\n- Two\n- Three\n");
    expect(r.text!.slice(r.select!.from, r.select!.to)).toBe("First paragraph.");
  });

  test("a block moves up", () => {
    const r = run(src, at(src, "Second paragraph."), "up");
    expect(r.text).toBe("# Title\n\nSecond paragraph.\n\nFirst paragraph.\n\n- One\n- Two\n- Three\n");
    expect(r.text!.slice(r.select!.from, r.select!.to)).toBe("Second paragraph.");
  });

  test("a bullet moves within its list and is deleted alone", () => {
    const down = run(src, at(src, "- One", "item"), "down");
    expect(down.text).toBe("# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- Two\n- One\n- Three\n");
    expect(down.text!.slice(down.select!.from, down.select!.to)).toBe("- One");
    const del = run(src, at(src, "- Two", "item"), "delete");
    expect(del.text).toBe("# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- One\n- Three\n");
    const last = run(src, at(src, "- Three", "item"), "delete");
    expect(last.text).toBe("# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- One\n- Two\n");
  });

  test("a numbered list keeps counting from where it started", () => {
    const n = "1. First\n2. Second\n3. Third\n";
    const d = run(n, at(n, "1. First", "item"), "down");
    expect(d.text).toBe("1. Second\n2. First\n3. Third\n");
    expect(d.text!.slice(d.select!.from, d.select!.to)).toBe("2. First");
    expect(run(n, at(n, "1. First", "item"), "delete").text).toBe("1. Second\n3. Third\n");
  });

  test("deleting a block takes the blank line after it; the last one the blank line before it", () => {
    expect(run(src, at(src, "First paragraph."), "delete").text).toBe("# Title\n\nSecond paragraph.\n\n- One\n- Two\n- Three\n");
    const list = "- One\n- Two\n- Three";
    expect(run(src, at(src, list), "delete").text).toBe("# Title\n\nFirst paragraph.\n\nSecond paragraph.\n");
    const only = "# Only\n";
    expect(run(only, at(only, "# Only"), "delete").text).toBe("");
  });

  test("a nested item moves among its own siblings only", () => {
    const n = "- Top\n  - Inner one\n  - Inner two\n- Second\n";
    expect(run(n, at(n, "- Inner one", "item"), "down").text).toBe("- Top\n  - Inner two\n  - Inner one\n- Second\n");
    expect(run(n, at(n, "- Inner two", "item"), "down").refused).toBe("invalid");
  });

  test("blocks never trade places with the slide's code", () => {
    const n = 'import { X } from "./x"\n\nText\n\n```ts\ncode\n```\n';
    expect(run(n, at(n, "Text"), "up").refused).toBe("invalid");
    expect(run(n, at(n, "Text"), "down").refused).toBe("invalid");
  });

  test("a range that is not exactly one block is refused", () => {
    // A hostile page naming two paragraphs, or half of one.
    const two = { kind: "block" as const, file: "slides/a.mdx", from: src.indexOf("First"), to: src.indexOf("Second paragraph.") + "Second paragraph.".length };
    expect(run(src, two, "delete").refused).toBe("stale");
    expect(run(src, { ...at(src, "First paragraph."), to: src.indexOf("First") + 5 }, "delete").refused).toBe("stale");
    // A list item named as a block, a block named as an item.
    expect(run(src, at(src, "- Two"), "delete").refused).toBe("stale");
    expect(run(src, at(src, "First paragraph.", "item"), "delete").refused).toBe("stale");
  });

  test("only the slide's own MDX files", () => {
    const plan = planBlockAction(ctx({ "slides/b.mdx": src }), { kind: "block", file: "slides/b.mdx", from: 0, to: 7 }, "delete");
    expect(plan.ok ? null : plan.refusal.code).toBe("not-on-slide");
    const tsx = planBlockAction(ctx({ "slides/a.tsx": src }, "slides/a.tsx"), { kind: "block", file: "slides/a.tsx", from: 0, to: 7 }, "delete");
    expect(tsx.ok ? null : tsx.refusal.code).toBe("not-on-slide");
  });
});
