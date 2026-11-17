import { describe, expect, test } from "bun:test";
import { compile } from "@mdx-js/mdx";
import { applySplices } from "../splice";
import { planCommit } from "../page-ops";
import { inlineCuts, mdxListTextAt, planMdxListKey } from "./mdx-blocks";
import { planOps } from "./ops";
import { readMdx } from "./read-mdx";

const FILE = "slides/a.mdx";

function key(src: string, path: string, k: "split" | "join" | "indent" | "outdent", at: number) {
  const p = planMdxListKey(FILE, src, path, k, at);
  if (!p.ok) return { refused: p.code, words: p.words };
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("did not apply");
  return { text: r.text, selection: p.selection };
}

/** What a source renders as (the list's items' text), to check nothing turned into markup. */
async function itemsOf(src: string): Promise<string[]> {
  const out: string[] = [];
  type N = { type: string; tagName?: string; value?: string; children?: N[] };
  const text = (n: N): string => (n.type === "text" ? n.value! : (n.children ?? []).map(text).join(""));
  const plugin = () => (tree: N) => {
    const walk = (n: N) => {
      if (n.type === "element" && n.tagName === "li") out.push(text(n));
      n.children?.forEach(walk);
    };
    walk(tree);
  };
  await compile(src, { rehypePlugins: [plugin] });
  return out;
}

describe("Enter in a list item", () => {
  const src = "# Title\n\n- One two\n- Three\n\nAfter\n";

  test("cuts the item in two at the caret; the new one is selected with the caret at its start", async () => {
    const r = key(src, "block.1.item.0", "split", 3);
    expect(r.text).toBe("# Title\n\n- One\n- two\n- Three\n\nAfter\n");
    expect(r.selection).toEqual({ path: "block.1.item.1", at: { kind: "item", from: 15, to: 20 }, text: { from: 0, to: 0, expect: "two" } });
    expect(await itemsOf(r.text!)).toEqual(["One", "two", "Three"]);
  });

  test("at the end: a new empty item, its no-break space selected so typing replaces it", () => {
    const r = key(src, "block.1.item.0", "split", 7);
    expect(r.text).toBe("# Title\n\n- One two\n- &nbsp;\n- Three\n\nAfter\n");
    expect(r.selection!.text).toEqual({ from: 0, to: 1, expect: " " });
  });

  test("at the start: an empty item before it, the caret stays in the text", () => {
    const r = key(src, "block.1.item.0", "split", 0);
    expect(r.text).toBe("# Title\n\n- &nbsp;\n- One two\n- Three\n\nAfter\n");
    expect(r.selection!.path).toBe("block.1.item.1");
  });

  test("a numbered list that counts up is numbered again; one written 1. 1. stays", () => {
    expect(key("1. a b\n2. c\n3. d\n", "block.0.item.0", "split", 1).text).toBe("1. a\n2. b\n3. c\n4. d\n");
    expect(key("3. a b\n4. c\n", "block.0.item.0", "split", 1).text).toBe("3. a\n4. b\n5. c\n");
    expect(key("1. a b\n1. c\n", "block.0.item.0", "split", 1).text).toBe("1. a\n1. b\n1. c\n");
  });

  test("marks stay on their words; a caret inside a mark is refused with words", async () => {
    const m = "- **bold** rest\n";
    const r = key(m, "block.0.item.0", "split", 4);
    expect(r.text).toBe("- **bold**\n- rest\n");
    expect(await itemsOf(r.text!)).toEqual(["bold", "rest"]);
    expect(key(m, "block.0.item.0", "split", 2).words).toContain("outside bold");
  });

  test("text moved onto its own line never becomes a heading, a list or a quote", async () => {
    for (const tail of ["# b", "1. b", "> b", "- b", "+ b"]) {
      const r = key(`- a ${tail}\n`, "block.0.item.0", "split", 2);
      expect(await itemsOf(r.text!)).toEqual(["a", tail]);
    }
  });

  test("an item over several lines, or with a list inside, does not take the keys", () => {
    expect(key("- a\n  more\n- b\n", "block.0.item.0", "split", 1).words).toContain("more than one line");
    expect(key("- a\n  - inner\n- b\n", "block.0.item.0", "split", 1).words).toContain("more than one line");
    expect(mdxListTextAt(readMdx(FILE, "- a\n  - inner\n"), "- a\n  - inner\n", 2, 3)).toBeNull();
    expect(mdxListTextAt(readMdx(FILE, "- a b\n"), "- a b\n", 2, 5)).toBe("item");
    // Inline code, JSX or an expression: the item is the assistant's to cut.
    expect(mdxListTextAt(readMdx(FILE, "- a `b`\n"), "- a `b`\n", 2, 4)).toBeNull();
  });

  test("Tab is said once to be the assistant's here", () => {
    const p = planMdxListKey(FILE, "- a\n- b\n", "block.0.item.1", "indent", 0);
    expect(p.ok).toBe(false);
    expect(!p.ok && "once" in p && p.once).toBe(true);
  });
});

describe("Backspace at the start of a list item", () => {
  test("joins it to the one before, the caret where they meet", () => {
    const r = key("- One\n- Two\n- Three\n", "block.0.item.1", "join", 0);
    expect(r.text).toBe("- OneTwo\n- Three\n");
    expect(r.selection).toEqual({ path: "block.0.item.0", at: { kind: "item", from: 0, to: 8 }, text: { from: 3, to: 3, expect: "OneTwo" } });
  });

  test("an empty item is taken out; a counting list counts on", () => {
    expect(key("1. a\n2. &nbsp;\n3. c\n", "block.0.item.1", "join", 0).text).toBe("1. a\n2. c\n");
  });

  test("the first item has nothing before it: nothing to say", () => {
    const p = planMdxListKey(FILE, "- a\n- b\n", "block.0.item.0", "join", 0);
    expect(!p.ok && p.code).toBe("quiet");
  });
});

describe("a typed change and a list key from the page are one change", () => {
  test("the typed words are saved with the key, as one splice", () => {
    const src = "- One\n- Two\n";
    const at = src.indexOf("One");
    const ctx = { read: (f: string) => (f === FILE ? src : null), slide: { file: FILE, uses: [] } };
    const p = planCommit(ctx, { changes: [{ target: { kind: "stamp", file: FILE, from: at, to: at + 3, exact: true, original: "One" }, now: "One more" }], list: { key: "split", at: 4 } });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.splices).toHaveLength(1);
    expect(applySplices(src, p.splices)).toMatchObject({ ok: true, text: "- One\n- more\n- Two\n" });
    expect(p.list).toEqual({ done: true, selection: { path: "block.0.item.1", at: { kind: "item", from: 6, to: 12 }, text: { from: 0, to: 0, expect: "more" } } });
  });

  test("a key the slide refuses still saves the typing, with the words why", () => {
    const src = "- **One** x\n";
    const at = src.indexOf(" x");
    const ctx = { read: (f: string) => (f === FILE ? src : null), slide: { file: FILE, uses: [] } };
    const p = planCommit(ctx, { changes: [{ target: { kind: "stamp", file: FILE, from: at, to: at + 2, exact: true, original: " x" }, now: " xy" }], list: { key: "split", at: 1 } });
    expect(p.ok && p.list).toEqual({ done: false, words: expect.stringContaining("outside bold") });
    expect(p.ok && applySplices(src, p.splices)).toMatchObject({ ok: true, text: "- **One** xy\n" });
  });
});

describe("blocks and items by path", () => {
  const src = "# Title\n\nFirst.\n\nSecond.\n\nThird.\n";

  test("a block moves more than one place, as one change, and stays selected", () => {
    const p = planOps(FILE, src, [{ op: "move", path: "block.1", to: { list: "block", index: 3 } }]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const r = applySplices(src, p.splices);
    expect(r).toMatchObject({ ok: true, text: "# Title\n\nSecond.\n\nThird.\n\nFirst.\n" });
    expect(p.selection!.path).toBe("block.3");
    expect(r.ok && r.text.slice(p.selection!.at!.from, p.selection!.at!.to)).toBe("First.");
  });

  test("a move into another list, or onto the slide's code, is refused", () => {
    expect(planOps(FILE, src, [{ op: "move", path: "block.1", to: { list: "block.0.item", index: 0 } }]).ok).toBe(false);
    const code = 'import { X } from "./x"\n\nText\n';
    const p = planOps(FILE, code, [{ op: "move", path: "block.1", to: { list: "block", index: 0 } }]);
    expect(!p.ok && p.words).toContain("next to the slide's code");
  });

  test("a block is wrapped in a Box by its override, then its numbers change", () => {
    const first = planOps(FILE, src, [{ op: "override", path: "block.1", patch: { kind: "move", dx: 40, dy: -8 } }]);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const r = applySplices(src, first.splices);
    expect(r.ok && r.text).toBe("# Title\n\n<Box x={40} y={-8}>\n\nFirst.\n\n</Box>\n\nSecond.\n\nThird.\n");
    const again = r.ok ? planOps(FILE, r.text, [{ op: "override", path: "block.1", patch: { kind: "move", dx: -40, dy: 8, w: 500 } }]) : null;
    expect(again?.ok && r.ok && applySplices(r.text, again.splices)).toMatchObject({ text: "# Title\n\n<Box w={500}>\n\nFirst.\n\n</Box>\n\nSecond.\n\nThird.\n" });
  });
});

describe("the shown text of an item and where it can be cut", () => {
  test("escapes and entities are one character; cuts outside marks only", () => {
    const r = inlineCuts("a \\*b\\* **c** [d](https://x.y) &amp; snake_case");
    expect(r!.text).toBe("a *b* c d & snake_case");
    // Before "c" the cut goes before its marks, after it after them.
    expect(r!.cuts[6]).toBe(8);
    expect(r!.cuts[7]).toBe(13);
    expect(inlineCuts("**ab** c")!.cuts[1]).toBeNull();
    expect(inlineCuts("a <Chart />")).toBeNull();
    expect(inlineCuts("a {x}")).toBeNull();
    expect(inlineCuts("**open")).toBeNull();
  });
});
