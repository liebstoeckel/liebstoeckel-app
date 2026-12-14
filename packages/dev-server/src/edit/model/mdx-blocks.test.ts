import { describe, expect, test } from "bun:test";
import { compile } from "@mdx-js/mdx";
import { applySplices } from "../splice";
import { planCommit } from "../page-ops";
import { MDX_KEY_WORDS, inlineCuts, mdxListTextAt, planMdxListKey } from "./mdx-blocks";
import type { ListKey } from "./keys";
import { planOps } from "./ops";
import { readMdx } from "./read-mdx";

const FILE = "slides/a.mdx";

function key(src: string, path: string, k: ListKey, at: number) {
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

  test("text moved onto its own line starting with import or export stays an item's text", async () => {
    const r = key("- duties import rose\n", "block.0.item.0", "split", 7);
    expect(r.text).toBe("- duties\n- &#105;mport rose\n");
    expect(r.selection!.text).toEqual({ from: 0, to: 0, expect: "import rose" });
    expect(await itemsOf(r.text!)).toEqual(["duties", "import rose"]);
  });

  test("an item over several lines, or with a list inside, does not take the keys", () => {
    expect(key("- a\n  more\n- b\n", "block.0.item.0", "split", 1).words).toContain("more than one line");
    expect(key("- a\n  - inner\n- b\n", "block.0.item.0", "split", 1).words).toContain("more than one line");
    expect(mdxListTextAt(readMdx(FILE, "- a\n  - inner\n"), "- a\n  - inner\n", 2, 3)).toBeNull();
    expect(mdxListTextAt(readMdx(FILE, "- a b\n"), "- a b\n", 2, 5)).toBe("item");
    // Inline code, JSX or an expression: the item is the assistant's to cut.
    expect(mdxListTextAt(readMdx(FILE, "- a `b`\n"), "- a `b`\n", 2, 4)).toBeNull();
  });

});

describe("Tab and Shift+Tab in a list item", () => {
  test("Tab puts the item under the one above, a new list there; the text and the caret stay", async () => {
    const r = key("- a\n- b\n- c\n", "block.0.item.1", "indent", 1);
    expect(r.text).toBe("- a\n  - b\n- c\n");
    expect(r.selection).toEqual({ path: "block.0.item.0.item.0", at: { kind: "item", from: 6, to: 9 }, text: { from: 1, to: 1, expect: "b" } });
    expect((await itemsOf(r.text!)).map((t) => t.split("\n")[0])).toEqual(["a", "b", "c"]);
    // Under an item that has a list already: its last item, as that list writes them.
    expect(key("- a\n  * x\n- b\n", "block.0.item.1", "indent", 0).text).toBe("- a\n  * x\n  * b\n");
  });

  test("numbered lists: a new list under a number starts at 1, both lists count on", () => {
    expect(key("1. a\n2. b\n3. c\n", "block.0.item.1", "indent", 0).text).toBe("1. a\n   1. b\n2. c\n");
    expect(key("1. a\n   1. x\n2. b\n3. c\n", "block.0.item.1", "indent", 0).text).toBe("1. a\n   1. x\n   2. b\n2. c\n");
    // A bullet list under a number stays a bullet list.
    expect(key("1. a\n   - x\n2. b\n", "block.0.item.1", "indent", 0).text).toBe("1. a\n   - x\n   - b\n");
  });

  test("Shift+Tab brings an item out after the one it was under; the items after it stay under it", async () => {
    expect(key("- a\n  - b\n- c\n", "block.0.item.0.item.0", "outdent", 1).text).toBe("- a\n- b\n- c\n");
    const r = key("- a\n  - b\n  - c\n  - d\n- e\n", "block.0.item.0.item.1", "outdent", 1);
    expect(r.text).toBe("- a\n  - b\n- c\n  - d\n- e\n");
    expect(r.selection).toMatchObject({ path: "block.0.item.1", text: { from: 1, to: 1, expect: "c" } });
    expect((await itemsOf(r.text!)).map((t) => t.split("\n")[0])).toEqual(["a", "b", "c", "d", "e"]);
    // Numbered: the outer list counts on, the items left under it start again.
    expect(key("1. a\n   1. b\n   2. c\n2. e\n", "block.0.item.0.item.0", "outdent", 0).text).toBe("1. a\n2. b\n   1. c\n3. e\n");
  });

  test("Tab and back again is the file as it was", () => {
    const src = "1. one\n2. two\n3. three\n";
    const r = key(src, "block.0.item.1", "indent", 2);
    expect(key(r.text!, r.selection!.path, "outdent", 2).text).toBe(src);
  });

  test("refusals: the first item, an item over several lines, the items after it indented otherwise", () => {
    expect(key("- a\n- b\n", "block.0.item.0", "indent", 0).words).toBe(MDX_KEY_WORDS.first);
    expect(key("- a\n- b\n  more\n", "block.0.item.1", "indent", 0).words).toBe(MDX_KEY_WORDS.nestLines);
    expect(key("- a\n  more\n- b\n", "block.0.item.1", "indent", 0).words).toBe(MDX_KEY_WORDS.nestLines);
    expect(key("10. a\n    - b\n    - c\n", "block.0.item.0.item.0", "outdent", 0).refused).toBeUndefined();
    expect(key("1. a\n   - b\n   - c\n", "block.0.item.0.item.0", "outdent", 0).refused).toBeUndefined();
    expect(key("- a\n    - b\n    - c\n", "block.0.item.0.item.0", "outdent", 0).words).toBe(MDX_KEY_WORDS.outdentRest);
    // Shift+Tab on an item of the slide's own list: nothing to say.
    expect(key("- a\n- b\n", "block.0.item.1", "outdent", 0).refused).toBe("quiet");
  });

  test("an item under another takes the list keys as one that is nested", () => {
    const src = "- a\n  - b\n";
    expect(mdxListTextAt(readMdx(FILE, src), src, 8, 9)).toBe("nested");
  });
});

describe("Delete at the end, Up and Down at the edges of a list item", () => {
  test("Delete joins the next item to it, the caret where they meet", () => {
    const r = key("- One\n- Two\n- Three\n", "block.0.item.0", "joinNext", 3);
    expect(r.text).toBe("- OneTwo\n- Three\n");
    expect(r.selection).toMatchObject({ path: "block.0.item.0", text: { from: 3, to: 3, expect: "OneTwo" } });
    expect(key("- a\n- b\n", "block.0.item.1", "joinNext", 1).refused).toBe("quiet");
  });

  test("marks at the seam: the same mark on both sides becomes one, others stay as they are", async () => {
    expect(key("- **One**\n- **Two**\n", "block.0.item.0", "joinNext", 3).text).toBe("- **OneTwo**\n");
    expect(key("- *One*\n- *Two* x\n", "block.0.item.0", "joinNext", 3).text).toBe("- *OneTwo* x\n");
    const r = key("- One\n- **Two** x\n", "block.0.item.0", "joinNext", 3);
    expect(r.text).toBe("- One**Two** x\n");
    expect(await itemsOf(r.text!)).toEqual(["OneTwo x"]);
  });

  test("Up and Down go to the item above or below at any depth; nothing past the ends", () => {
    const src = "- a\n  - b\n- c\n";
    expect(planMdxListKey(FILE, src, "block.0.item.0.item.0", "down", 1)).toMatchObject({ ok: true, splices: [], selection: { path: "block.0.item.1", text: { from: 0, to: 0, expect: "c" } } });
    expect(planMdxListKey(FILE, src, "block.0.item.1", "up", 0)).toMatchObject({ ok: true, selection: { path: "block.0.item.0.item.0", text: { from: 1, to: 1, expect: "b" } } });
    expect(planMdxListKey(FILE, src, "block.0.item.0.item.0", "up", 0)).toMatchObject({ ok: true, selection: { path: "block.0.item.0", text: { from: 1, to: 1, expect: "a" } } });
    expect(key(src, "block.0.item.1", "down", 1).refused).toBe("quiet");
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
  test("Up and Down from the page: the typed words are saved, the caret goes on, nothing else changes", () => {
    const src = "- One\n- Two\n";
    const at = src.indexOf("Two");
    const ctx = { read: (f: string) => (f === FILE ? src : null), slide: { file: FILE, uses: [] } };
    const still = planCommit(ctx, { changes: [{ target: { kind: "stamp", file: FILE, from: at, to: at + 3, exact: true, original: "Two" }, now: "Two" }], list: { key: "up", at: 0 } });
    expect(still).toMatchObject({ ok: true, splices: [], list: { done: true, selection: { path: "block.0.item.0", text: { from: 3, to: 3, expect: "One" } } } });
    const typed = planCommit(ctx, { changes: [{ target: { kind: "stamp", file: FILE, from: at, to: at + 3, exact: true, original: "Two" }, now: "Two more" }], list: { key: "up", at: 0 } });
    expect(typed.ok && applySplices(src, typed.splices)).toMatchObject({ ok: true, text: "- One\n- Two more\n" });
    const layout = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default () => <BulletsSlide title="Plan" bullets={["One", "Two"]} />;\n`;
    const lctx = { read: (f: string) => (f === "slides/b.tsx" ? layout : null), slide: { file: "slides/b.tsx", uses: [] } };
    expect(planCommit(lctx, { changes: [{ target: { kind: "rich", original: "Two", nth: 0, of: 1 }, now: "Two" }], list: { key: "up", at: 0 } })).toMatchObject({ ok: true, splices: [], list: { done: true, selection: { path: "bullets.0" } } });
  });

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
