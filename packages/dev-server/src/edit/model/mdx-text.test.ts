import { describe, expect, test } from "bun:test";
import { compile } from "@mdx-js/mdx";
import { WORDS, checkTarget, type EditTarget, type PlanContext } from "../plan";
import { planCommit } from "../page-ops";
import { findLiterals } from "../literals";
import { applySplices, minimalSplice } from "../splice";
import { barState, readFrameEdit, readColor } from "../messages";

const MDX = "# Hello deck\n\nA code-first deck engine.\n\nBuilt with **Bun** and <Text tone=\"accent\">MDX</Text>.\n";
const TSX = `import { BulletsSlide } from "@liebstoeckel/components";

export default function S() {
  return <BulletsSlide title="Where they come from." bullets={["Yes", 'No', "Yes"]} className="Yes" />;
}
`;

function ctx(files: Record<string, string>, slide = { file: "slides/a.mdx", uses: [] as string[] }): PlanContext & { files: Record<string, string> } {
  return { files, read: (f) => files[f] ?? null, slide };
}

/** Apply a planned commit to the context's file. */
function run(c: ReturnType<typeof ctx>, commit: Parameters<typeof planCommit>[1]) {
  const p = planCommit(c, commit);
  if (!p.ok) return p;
  const r = applySplices(c.files[p.file]!, p.splices);
  if (!r.ok) throw new Error("planned splices did not apply");
  c.files[p.file] = r.text;
  return { ...p, text: r.text, inverse: r.inverse };
}

const stamp = (source: string, text: string, file = "slides/a.mdx", nth = 0): Extract<EditTarget, { kind: "stamp" }> => {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = source.indexOf(text, at + 1);
  return { kind: "stamp", file, from: at, to: at + text.length, exact: true, original: text };
};

describe("splices", () => {
  test("all or nothing; a stale splice is refused; the inverse undoes", () => {
    const r = applySplices("hello world", [{ from: 0, to: 5, expect: "hello", insert: "HELLO" }]);
    expect(r).toEqual({ ok: true, text: "HELLO world", inverse: [{ from: 0, to: 5, expect: "HELLO", insert: "hello", before: "", after: " world" }] });
    expect(applySplices("hallo world", [{ from: 0, to: 5, expect: "hello", insert: "x" }])).toEqual({ ok: false, reason: "stale" });
    expect(applySplices("abc", [{ from: 0, to: 2, expect: "ab", insert: "" }, { from: 1, to: 3, expect: "bc", insert: "" }])).toEqual({ ok: false, reason: "invalid" });
    expect(minimalSplice(10, "deck", "slide")).toEqual({ from: 10, to: 14, expect: "deck", insert: "slide" });
  });
});

describe("MDX text by stamp", () => {
  test("typing changes only the typed characters, escaped", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    const r = run(c, { changes: [{ target: stamp(MDX, "A code-first deck engine."), now: "A code-first *slide* engine {x}." }] });
    expect(r.ok).toBe(true);
    expect(c.files["slides/a.mdx"]).toContain("A code-first \\*slide\\* engine \\{x\\}.");
  });

  test("a no-break space a browser typed is a space", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    run(c, { changes: [{ target: stamp(MDX, "Hello deck"), now: "Hello big deck" }] });
    expect(c.files["slides/a.mdx"]).toStartWith("# Hello big deck\n");
  });

  test("a heading's typed start that would be markup is escaped at a line start", () => {
    const source = "Plain line\n";
    const c = ctx({ "slides/a.mdx": source });
    run(c, { changes: [{ target: stamp(source, "Plain line"), now: "# not a heading" }] });
    expect(c.files["slides/a.mdx"]).toBe("\\# not a heading\n");
  });

  test("a stale stamp is refused, the file is untouched", () => {
    const c = ctx({ "slides/a.mdx": MDX.replace("deck engine", "slide engine") });
    const p = planCommit(c, { changes: [{ target: stamp(MDX, "A code-first deck engine."), now: "x" }] });
    expect(p).toMatchObject({ ok: false, refusal: { code: "stale" } });
  });

  test("a stamp outside the slide's files, or not MDX, is refused", () => {
    const c = ctx({ "slides/a.mdx": MDX, "slides/b.mdx": MDX });
    expect(planCommit(c, { changes: [{ target: stamp(MDX, "Hello deck", "slides/b.mdx"), now: "x" }] })).toMatchObject({ ok: false, refusal: { code: "not-on-slide" } });
    const uses = ctx({ "slides/a.mdx": MDX, "parts/b.mdx": MDX }, { file: "slides/a.mdx", uses: ["parts/b.mdx"] });
    expect(planCommit(uses, { changes: [{ target: stamp(MDX, "Hello deck", "parts/b.mdx"), now: "x" }] }).ok).toBe(true);
  });

  test("a forged stamp over code or JSX is refused, whatever it claims", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    const jsx = '<Text tone="accent">MDX</Text>';
    expect(planCommit(c, { changes: [{ target: stamp(MDX, jsx), now: "x" }] })).toMatchObject({ ok: false, refusal: { code: "stale" } });
    const esm = "import x from './y'\n\n# T\n";
    const c2 = ctx({ "slides/a.mdx": esm });
    expect(planCommit(c2, { changes: [{ target: stamp(esm, "import x from './y'"), now: "x" }] }).ok).toBe(false);
  });

  test("a non-verbatim node is matched by what it renders and rewritten whole", () => {
    const source = "Tom &amp; Jerry\n";
    const c = ctx({ "slides/a.mdx": source });
    const t = { kind: "stamp" as const, file: "slides/a.mdx", from: 0, to: 15, exact: false, original: "Tom & Jerry" };
    expect(checkTarget(c, t)).toEqual({ ok: true, file: "slides/a.mdx", marks: true });
    // The entity stays as it is; only the typed part is new.
    run(c, { changes: [{ target: t, now: "Tom & Jerry show" }] });
    expect(c.files["slides/a.mdx"]).toBe("Tom &amp; Jerry show\n");
    // Marks land at the right place in the escaped source.
    run(c, { changes: [{ target: { ...t, to: 20, original: "Tom & Jerry show" }, now: "Tom & Jerry show" }], op: { op: "wrap", a: 6, b: 11, with: { kind: "format", format: "bold" } } });
    expect(c.files["slides/a.mdx"]).toBe("Tom &amp; **Jerry** show\n");
    const escaped = "Now \\*fast\\* deck\n";
    const e = ctx({ "slides/a.mdx": escaped });
    const te = { kind: "stamp" as const, file: "slides/a.mdx", from: 0, to: escaped.length - 1, exact: false, original: "Now *fast* deck" };
    run(e, { changes: [{ target: te, now: "Now *fast* deck" }], op: { op: "wrap", a: 11, b: 15, with: { kind: "format", format: "italic" } } });
    expect(e.files["slides/a.mdx"]).toBe("Now \\*fast\\* *deck*\n");
  });

  test("bold, italic, strikethrough, a link, a colour and a size are one-line changes", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    const line = "A code-first deck engine.";
    run(c, { changes: [{ target: stamp(MDX, line), now: line }], op: { op: "wrap", a: 13, b: 17, with: { kind: "format", format: "bold" } } });
    expect(c.files["slides/a.mdx"]).toContain("A code-first **deck** engine.");
    const s1 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s1, "A code-first "), now: "A code-first " }], op: { op: "wrap", a: 2, b: 6, with: { kind: "link", href: "https://liebstoeckel.app" } } });
    expect(c.files["slides/a.mdx"]).toContain("A [code](https://liebstoeckel.app)-first **deck** engine.");
    const s2 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s2, " engine."), now: " engine." }], op: { op: "wrap", a: 1, b: 7, with: { kind: "text", attr: "tone", value: "accent" } } });
    expect(c.files["slides/a.mdx"]).toContain('**deck** <Text tone="accent">engine</Text>.');
    // A free colour or an unsafe link is refused.
    const s3 = c.files["slides/a.mdx"]!;
    expect(planCommit(c, { changes: [{ target: stamp(s3, "Hello deck"), now: "Hello deck" }], op: { op: "wrap", a: 0, b: 5, with: { kind: "link", href: "javascript:alert(1)" } } }).ok).toBe(false);
    expect(planCommit(c, { changes: [{ target: stamp(s3, "Hello deck"), now: "Hello deck" }], op: { op: "wrap", a: 0, b: 5, with: { kind: "text", attr: "tone", value: "#ff0000" } } }).ok).toBe(false);
  });

  test("typing and a mark in one commit", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    const line = "A code-first deck engine.";
    run(c, { changes: [{ target: stamp(MDX, line), now: "A code-first slide engine." }], op: { op: "wrap", a: 13, b: 18, with: { kind: "format", format: "italic" } } });
    expect(c.files["slides/a.mdx"]).toContain("A code-first *slide* engine.");
  });

  test("removing a mark deletes its markers; a colour on a Text changes its attribute", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    run(c, { changes: [{ target: stamp(MDX, "Bun"), now: "Bun" }], op: { op: "unwrap", mark: "bold" } });
    expect(c.files["slides/a.mdx"]).toContain("Built with Bun and");
    const s1 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s1, "MDX", "slides/a.mdx", 0), now: "MDX" }], op: { op: "restyle", attr: "tone", value: "primary" } });
    expect(c.files["slides/a.mdx"]).toContain('<Text tone="primary">MDX</Text>');
    const s2 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s2, "Bun"), now: "Bun" }], op: { op: "restyle", attr: "size", value: "lg" } });
    expect(c.files["slides/a.mdx"]).toContain('<Text size="lg">Bun</Text>');
  });

  test("underline is <u>, a highlight and a wider tone go on a Text; each comes off again", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    const line = "A code-first deck engine.";
    run(c, { changes: [{ target: stamp(MDX, line), now: line }], op: { op: "wrap", a: 13, b: 17, with: { kind: "format", format: "underline" } } });
    expect(c.files["slides/a.mdx"]).toContain("A code-first <u>deck</u> engine.");
    const s1 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s1, "deck", "slides/a.mdx", 1), now: "deck" }], op: { op: "unwrap", mark: "underline" } });
    expect(c.files["slides/a.mdx"]).toContain("A code-first deck engine.");
    const s2 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s2, line), now: line }], op: { op: "wrap", a: 18, b: 24, with: { kind: "text", attr: "highlight", value: "accent" } } });
    expect(c.files["slides/a.mdx"]).toContain('A code-first deck <Text highlight="accent">engine</Text>.');
    // On a Text that has a tone: the highlight is one more attribute (after the name, as
    // any attribute the editor adds), and goes again alone.
    const s3 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s3, "MDX", "slides/a.mdx", 0), now: "MDX" }], op: { op: "restyle", attr: "highlight", value: "primary" } });
    expect(c.files["slides/a.mdx"]).toContain('<Text highlight="primary" tone="accent">MDX</Text>');
    const s4 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s4, "MDX", "slides/a.mdx", 0), now: "MDX" }], op: { op: "restyle", attr: "tone", value: "accent2-deep" } });
    expect(c.files["slides/a.mdx"]).toContain('<Text highlight="primary" tone="accent2-deep">MDX</Text>');
    const s5 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s5, "MDX", "slides/a.mdx", 0), now: "MDX" }], op: { op: "unwrap", mark: "tone" } });
    expect(c.files["slides/a.mdx"]).toContain('<Text highlight="primary">MDX</Text>');
    const s6 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s6, "MDX", "slides/a.mdx", 0), now: "MDX" }], op: { op: "unwrap", mark: "highlight" } });
    run(c, { changes: [{ target: stamp(c.files["slides/a.mdx"]!, "engine", "slides/a.mdx", 0), now: "engine" }], op: { op: "unwrap", mark: "highlight" } });
    expect(c.files["slides/a.mdx"]).toBe("# Hello deck\n\nA code-first deck engine.\n\nBuilt with **Bun** and MDX.\n");
    // Nothing to take off, a highlight outside its colours: refused.
    const s7 = c.files["slides/a.mdx"]!;
    expect(planCommit(c, { changes: [{ target: stamp(s7, "MDX"), now: "MDX" }], op: { op: "unwrap", mark: "tone" } }).ok).toBe(false);
    expect(planCommit(c, { changes: [{ target: stamp(s7, line), now: line }], op: { op: "wrap", a: 2, b: 6, with: { kind: "text", attr: "highlight", value: "text" } } }).ok).toBe(false);
  });

  test("sizes in steps: words wrapped in <Text step>, a Text's step moved, a fixed size turned into steps, all of it taken off", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    const line = "A code-first deck engine.";
    // Some words: a Text around them, which goes from the size around it.
    run(c, { changes: [{ target: stamp(MDX, line), now: line }], op: { op: "step", by: 1, a: 13, b: 17 } });
    expect(c.files["slides/a.mdx"]).toContain("A code-first <Text step={1}>deck</Text> engine.");
    // All of a node in a Text: its step moves; back to none takes the Text away.
    const s1 = c.files["slides/a.mdx"]!;
    run(c, { changes: [{ target: stamp(s1, "deck", "slides/a.mdx", 1), now: "deck" }], op: { op: "step", by: 1, a: 0, b: 4 } });
    expect(c.files["slides/a.mdx"]).toContain("<Text step={2}>deck</Text>");
    for (let i = 0; i < 2; i++) {
      const s = c.files["slides/a.mdx"]!;
      run(c, { changes: [{ target: stamp(s, "deck", "slides/a.mdx", 1), now: "deck" }], op: { op: "step", by: -1, a: 0, b: 4 } });
    }
    expect(c.files["slides/a.mdx"]).toBe(MDX);
    // A Text with a tone keeps it; a fixed size becomes the first step past it (32 px in 24 px text: step 3).
    const sized = ctx({ "slides/a.mdx": 'Built with <Text tone="accent" size="lg">MDX</Text>.\n' });
    run(sized, { changes: [{ target: stamp(sized.files["slides/a.mdx"]!, "MDX"), now: "MDX" }], op: { op: "step", by: 1, own: 24, a: 0, b: 3 } });
    expect(sized.files["slides/a.mdx"]).toBe('Built with <Text tone="accent" step={3}>MDX</Text>.\n');
    // As the slide sets it: the size comes off, the Text keeps its tone.
    run(sized, { changes: [{ target: stamp(sized.files["slides/a.mdx"]!, "MDX"), now: "MDX" }], op: { op: "unwrap", mark: "size" } });
    expect(sized.files["slides/a.mdx"]).toBe('Built with <Text tone="accent">MDX</Text>.\n');
    // At the end of the range, or a fixed size without the page's size: refused in words.
    const top = ctx({ "slides/a.mdx": "Built with <Text step={8}>MDX</Text>.\n" });
    const p = planCommit(top, { changes: [{ target: stamp(top.files["slides/a.mdx"]!, "MDX"), now: "MDX" }], op: { op: "step", by: 1, a: 0, b: 3 } });
    expect(p.ok ? null : p.refusal.words).toBe("These words are as large as a size by hand goes here (8 steps up).");
    const unseen = ctx({ "slides/a.mdx": 'Built with <Text size="lg">MDX</Text>.\n' });
    const q = planCommit(unseen, { changes: [{ target: stamp(unseen.files["slides/a.mdx"]!, "MDX"), now: "MDX" }], op: { op: "step", by: 1, a: 0, b: 3 } });
    expect(q.ok ? null : q.refusal.words).toBe("The slide has not shown this text's size yet. Try again in a moment.");
    // A step written as a string is not one `<Text>` takes: left alone.
    const str = ctx({ "slides/a.mdx": 'Built with <Text step="2">MDX</Text>.\n' });
    expect(planCommit(str, { changes: [{ target: stamp(str.files["slides/a.mdx"]!, "MDX"), now: "MDX" }], op: { op: "step", by: 1, a: 0, b: 3 } }).ok).toBe(false);
  });

  test("undo is the inverse, refused once the text changed since", () => {
    const c = ctx({ "slides/a.mdx": MDX });
    const r = run(c, { changes: [{ target: stamp(MDX, "Hello deck"), now: "Hello slide" }] });
    if (!("inverse" in r)) throw new Error("expected an edit");
    expect(applySplices(c.files["slides/a.mdx"]!, r.inverse)).toMatchObject({ ok: true, text: MDX });
    const changed = c.files["slides/a.mdx"]!.replace("Hello slide", "Hello sliding");
    expect(applySplices(changed, r.inverse)).toEqual({ ok: false, reason: "stale" });
  });
});

/** What the MDX compiler makes of a file's first block: its element and its text
 *  children, each as the stamp the build writes for it (range, verbatim or not). */
async function firstBlock(source: string): Promise<{ tag: string; text: string; stamps: Extract<EditTarget, { kind: "stamp" }>[] }> {
  type N = { type: string; tagName?: string; value?: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: N[] };
  let out: { tag: string; text: string; stamps: Extract<EditTarget, { kind: "stamp" }>[] } | null = null;
  const plugin = () => (tree: N) => {
    const el = tree.children!.find((c) => c.type === "element")!;
    const texts = (el.children ?? []).filter((c) => c.type === "text");
    out = {
      tag: el.tagName!,
      text: texts.map((t) => t.value).join(""),
      stamps: texts.map((t) => {
        const from = t.position!.start.offset!;
        const to = t.position!.end.offset!;
        return { kind: "stamp" as const, file: "slides/a.mdx", from, to, exact: source.slice(from, to) === t.value, original: t.value! };
      }),
    };
  };
  await compile(source, { rehypePlugins: [plugin] });
  return out!;
}

describe("text typed at the start of an MDX paragraph", () => {
  /** Type `now` over the paragraph's one text node, as the page would. */
  async function typeOver(c: ReturnType<typeof ctx>, now: string, op?: Parameters<typeof planCommit>[1]["op"]) {
    const before = await firstBlock(c.files["slides/a.mdx"]!);
    expect(before.tag).toBe("p");
    expect(before.stamps).toHaveLength(1);
    const r = run(c, { changes: [{ target: before.stamps[0]!, now }], op });
    expect(r.ok).toBe(true);
    return firstBlock(c.files["slides/a.mdx"]!);
  }

  for (const [typed, source] of [
    ["1. Hello", "1\\. Hello\n"],
    ["12) Hello", "12\\) Hello\n"],
    ["# Hello", "\\# Hello\n"],
    ["- Hello", "\\- Hello\n"],
    ["+ Hello", "\\+ Hello\n"],
    ["> Hello", "\\> Hello\n"],
    ["  3. Hello", "  3\\. Hello\n"],
  ] as const) {
    test(`"${typed}" shows as typed, and the next edit finds it`, async () => {
      const c = ctx({ "slides/a.mdx": "Hello\n" });
      const shown = await typeOver(c, typed);
      expect(c.files["slides/a.mdx"]).toBe(source);
      expect(shown).toMatchObject({ tag: "p", text: typed.trimStart() });
      // The escape is one character of the text: a second edit of the paragraph
      // finds the node by its stamp and keeps the rest as it is.
      const again = await typeOver(c, `${typed.trimStart()} world`);
      expect(c.files["slides/a.mdx"]).toBe(`${source.slice(0, -1)} world\n`);
      expect(again).toMatchObject({ tag: "p", text: `${typed.trimStart()} world` });
    });
  }

  test("typed a key at a time, the number and its dot stay text", async () => {
    const c = ctx({ "slides/a.mdx": "Hello\n" });
    for (const now of ["1Hello", "1.Hello", "1. Hello", "10. Hello"]) {
      const shown = await typeOver(c, now);
      expect(shown).toMatchObject({ tag: "p", text: now });
    }
    expect(c.files["slides/a.mdx"]).toBe("10\\. Hello\n");
  });

  test("a number typed before a dot already there is escaped there", async () => {
    const c = ctx({ "slides/a.mdx": ". Hello\n" });
    expect(await typeOver(c, "1. Hello")).toMatchObject({ tag: "p", text: "1. Hello" });
    expect(c.files["slides/a.mdx"]).toBe("1\\. Hello\n");
    const d = ctx({ "slides/a.mdx": "x- Hello\n" });
    expect(await typeOver(d, "- Hello")).toMatchObject({ tag: "p", text: "- Hello" });
    expect(d.files["slides/a.mdx"]).toBe("\\- Hello\n");
  });

  test("a mark over typed text lands beside the escape", async () => {
    const c = ctx({ "slides/a.mdx": "Hello\n" });
    await typeOver(c, "1. Hello", { op: "wrap", a: 3, b: 8, with: { kind: "format", format: "bold" } });
    expect(c.files["slides/a.mdx"]).toBe("1\\. **Hello**\n");
    const d = ctx({ "slides/a.mdx": "Hello\n" });
    await typeOver(d, "1. Hello", { op: "wrap", a: 0, b: 2, with: { kind: "format", format: "italic" } });
    expect(d.files["slides/a.mdx"]).toBe("*1\\.* Hello\n");
  });

  for (const [typed, source] of [
    ["import duties rose", "&#105;mport duties rose\n"],
    ["export const x = 1", "&#101;xport const x = 1\n"],
    ["export default 1", "&#101;xport default 1\n"],
  ] as const) {
    test(`"${typed}" stays prose: no module code, and the next edit finds it`, async () => {
      const c = ctx({ "slides/a.mdx": "Hello\n" });
      const shown = await typeOver(c, typed);
      expect(c.files["slides/a.mdx"]).toBe(source);
      expect(shown).toMatchObject({ tag: "p", text: typed });
      const built = String(await compile(c.files["slides/a.mdx"]!));
      expect(built).not.toMatch(/^export const x|^export default 1/m);
      expect(built).toContain(JSON.stringify(typed));
      const again = await typeOver(c, `${typed} again`);
      expect(c.files["slides/a.mdx"]).toBe(`${source.slice(0, -1)} again\n`);
      expect(again).toMatchObject({ tag: "p", text: `${typed} again` });
    });
  }

  test("a word deleted before `import` escapes it; a mark over it keeps the escape inside", async () => {
    const c = ctx({ "slides/a.mdx": "Duties: import rose\n" });
    expect(await typeOver(c, "import rose")).toMatchObject({ tag: "p", text: "import rose" });
    expect(c.files["slides/a.mdx"]).toBe("&#105;mport rose\n");
    const d = ctx({ "slides/a.mdx": "Hello\n" });
    await typeOver(d, "export now", { op: "wrap", a: 7, b: 10, with: { kind: "format", format: "bold" } });
    expect(d.files["slides/a.mdx"]).toBe("&#101;xport **now**\n");
    const e = ctx({ "slides/a.mdx": "Hello\n" });
    await typeOver(e, "export now", { op: "wrap", a: 0, b: 6, with: { kind: "format", format: "italic" } });
    expect(e.files["slides/a.mdx"]).toBe("*&#101;xport* now\n");
    expect(String(await compile(e.files["slides/a.mdx"]!))).toContain("_components.em");
  });

  test("`important` and `Import` are prose already and stay as typed", async () => {
    const c = ctx({ "slides/a.mdx": "Hello\n" });
    expect(await typeOver(c, "important Imports")).toMatchObject({ tag: "p", text: "important Imports" });
    expect(c.files["slides/a.mdx"]).toBe("important Imports\n");
  });

  test("away from a line's start nothing is escaped", async () => {
    const c = ctx({ "slides/a.mdx": "Step one\n" });
    expect(await typeOver(c, "Step 1. - # Go")).toMatchObject({ tag: "p", text: "Step 1. - # Go" });
    expect(c.files["slides/a.mdx"]).toBe("Step 1. - # Go\n");
  });
});

describe("text typed on a paragraph's second line", () => {
  /** Type `now` over the first block's one text node and compile the result. */
  async function typeOver(c: ReturnType<typeof ctx>, now: string, op?: Parameters<typeof planCommit>[1]["op"]) {
    const before = await firstBlock(c.files["slides/a.mdx"]!);
    expect(before.stamps).toHaveLength(1);
    const r = run(c, { changes: [{ target: before.stamps[0]!, now }], op });
    expect(r.ok).toBe(true);
    return firstBlock(c.files["slides/a.mdx"]!);
  }

  for (const [typed, line] of [
    ["===", "\\==="],
    ["=", "\\="],
    ["---", "\\---"],
    ["-", "\\-"],
  ] as const) {
    test(`a line "${typed}" stays text, and the next edit finds it`, async () => {
      const c = ctx({ "slides/a.mdx": "Hello\nworld\n" });
      const shown = await typeOver(c, `Hello\n${typed}`);
      expect(c.files["slides/a.mdx"]).toBe(`Hello\n${line}\n`);
      expect(shown).toMatchObject({ tag: "p", text: `Hello\n${typed.trimStart()}` });
      const again = await typeOver(c, `Hello\n${typed.trimStart()} more`);
      expect(c.files["slides/a.mdx"]).toBe(`Hello\n${line} more\n`);
      expect(again).toMatchObject({ tag: "p", text: `Hello\n${typed.trimStart()} more` });
    });
  }

  test("an indented line of = stays text", async () => {
    const c = ctx({ "slides/a.mdx": "Hello\nworld\n" });
    expect(await typeOver(c, "Hello\n  ===")).toMatchObject({ tag: "p", text: "Hello\n===" });
    expect(c.files["slides/a.mdx"]).toBe("Hello\n  \\===\n");
  });

  test("typed a key at a time, a line of = stays text", async () => {
    const c = ctx({ "slides/a.mdx": "Hello\nworld\n" });
    for (const now of ["Hello\n=world", "Hello\n=", "Hello\n==", "Hello\n==="]) {
      expect(await typeOver(c, now)).toMatchObject({ tag: "p", text: now });
    }
    expect(c.files["slides/a.mdx"]).toBe("Hello\n\\===\n");
  });

  test("a mark character already on the line is escaped when the edit makes it markup", async () => {
    for (const [source, now, after] of [
      ["Hello\n=x=\n", "Hello\n==", "Hello\n\\==\n"],
      ["Hello\n-x-\n", "Hello\n--", "Hello\n\\--\n"],
      ["#tag topic\n", "# topic", "\\# topic\n"],
      ["+x item\n", "+ item", "\\+ item\n"],
      ["x\\* item\n", "* item", "\\* item\n"],
    ] as const) {
      const c = ctx({ "slides/a.mdx": source });
      expect(await typeOver(c, now)).toMatchObject({ tag: "p", text: now });
      expect(c.files["slides/a.mdx"]).toBe(after);
    }
  });

  test("a mark over the line lands beside the escape", async () => {
    const c = ctx({ "slides/a.mdx": "#tag topic\n" });
    await typeOver(c, "# topic", { op: "wrap", a: 2, b: 7, with: { kind: "format", format: "bold" } });
    expect(c.files["slides/a.mdx"]).toBe("\\# **topic**\n");
  });

  test("the text of a list item or a heading keeps its markup", async () => {
    const list = ctx({ "slides/a.mdx": "- item\n" });
    run(list, { changes: [{ target: stamp("- item\n", "item"), now: "item two" }] });
    expect(list.files["slides/a.mdx"]).toBe("- item two\n");
    run(list, { changes: [{ target: stamp(list.files["slides/a.mdx"]!, "item two"), now: "# not a heading" }] });
    expect(list.files["slides/a.mdx"]).toBe("- \\# not a heading\n");
    const heading = ctx({ "slides/a.mdx": "## Title\n" });
    run(heading, { changes: [{ target: stamp("## Title\n", "Title"), now: "Title two" }] });
    expect(heading.files["slides/a.mdx"]).toBe("## Title two\n");
    const quote = ctx({ "slides/a.mdx": "> Hello\n" });
    run(quote, { changes: [{ target: stamp("> Hello\n", "Hello"), now: "# Hello" }] });
    expect(quote.files["slides/a.mdx"]).toBe("> \\# Hello\n");
    expect(String(await compile(quote.files["slides/a.mdx"]!))).not.toContain("_components.h1");
  });
});

describe("text matched by value (TSX)", () => {
  const tsx = () => ctx({ "slides/a.tsx": TSX }, { file: "slides/a.tsx", uses: [] });

  test("a quoted prop is found and rewritten in place", () => {
    const c = tsx();
    const t = { kind: "literal" as const, original: "Where they come from.", nth: 0, of: 1 };
    expect(checkTarget(c, t)).toEqual({ ok: true, file: "slides/a.tsx", marks: false });
    run(c, { changes: [{ target: t, now: "Where they all come from." }] });
    expect(c.files["slides/a.tsx"]).toContain('title="Where they all come from."');
  });

  test("equal texts: by order when the slide shows as many as the file has", () => {
    const c = tsx();
    // "Yes" twice in the bullets; the className is never text.
    expect(findLiterals(TSX, "Yes")).toHaveLength(2);
    expect(checkTarget(c, { kind: "literal", original: "Yes", nth: 0, of: 1 })).toMatchObject({ ok: false, refusal: { code: "ambiguous" } });
    run(c, { changes: [{ target: { kind: "literal", original: "Yes", nth: 1, of: 2 }, now: "Maybe" }] });
    expect(c.files["slides/a.tsx"]).toContain('bullets={["Yes", \'No\', "Maybe"]}');
  });

  test("a typed quote switches the string's quotes; both kinds are refused", () => {
    const c = tsx();
    run(c, { changes: [{ target: { kind: "literal", original: "No", nth: 0, of: 1 }, now: "Don't" }] });
    expect(c.files["slides/a.tsx"]).toContain('"Don\'t"');
    const p = planCommit(c, { changes: [{ target: { kind: "literal", original: "Don't", nth: 0, of: 1 }, now: `"Don't"` }] });
    expect(p.ok).toBe(false);
  });

  test("module specifiers, template strings and text the file does not state are refused", () => {
    const c = tsx();
    expect(checkTarget(c, { kind: "literal", original: "@liebstoeckel/components", nth: 0, of: 1 })).toMatchObject({ ok: false, refusal: { code: "from-code" } });
    const tpl = ctx({ "slides/a.tsx": "export default () => <p>{`Hi there`}</p>;\n" }, { file: "slides/a.tsx", uses: [] });
    expect(checkTarget(tpl, { kind: "literal", original: "Hi there", nth: 0, of: 1 }).ok).toBe(false);
    expect(checkTarget(c, { kind: "literal", original: "Not in the file", nth: 0, of: 1 })).toMatchObject({ ok: false, refusal: { code: "from-code" } });
    expect(planCommit(c, { changes: [{ target: { kind: "literal", original: "No", nth: 0, of: 1 }, now: "No" }], op: { op: "wrap", a: 0, b: 1, with: { kind: "format", format: "bold" } } })).toMatchObject({ ok: false, refusal: { code: "no-marks" } });
  });

  test("JSX text: plain when it can be, a quoted expression when it holds code characters", () => {
    const source = "export default function S() {\n  return (\n    <h1>\n      Hello there\n    </h1>\n  );\n}\n";
    const c = ctx({ "slides/a.tsx": source }, { file: "slides/a.tsx", uses: [] });
    run(c, { changes: [{ target: { kind: "literal", original: "Hello there", nth: 0, of: 1 }, now: "Hello you" }] });
    expect(c.files["slides/a.tsx"]).toContain("      Hello you\n");
    run(c, { changes: [{ target: { kind: "literal", original: "Hello you", nth: 0, of: 1 }, now: "a < b {c}" }] });
    expect(c.files["slides/a.tsx"]).toContain('{"a < b {c}"}');
  });
});

describe("messages from the page", () => {
  test("only known shapes pass", () => {
    const src = "liebstoeckel-preview";
    const hit = (target: unknown) => readFrameEdit({ source: src, type: "edit-hit", how: "pick", seq: 1, slide: 0, what: { kind: "text", target }, rect: { x: 0, y: 0, w: 5, h: 5 }, vw: 10, vh: 10 }, src);
    expect(hit({ kind: "stamp", file: "../x.mdx", from: 0, to: 1, exact: true, original: "x" })).toBeNull();
    expect(hit({ kind: "literal", original: "x", nth: 0, of: 1 })).toMatchObject({ type: "edit-hit", box: { x: 0, y: 0, w: 0.5, h: 0.5 } });
    expect(readFrameEdit({ source: "other", type: "edit-undo" }, src)).toBeNull();
    // A save never carries a mark: marks are the editor's.
    expect(readFrameEdit({ source: src, type: "edit-text", phase: "save", seq: 1, session: 1, slide: 0, commit: { changes: [{ target: { kind: "literal", original: "x", nth: 0, of: 1 }, now: "y" }], op: { op: "wrap", a: 0, b: 1, with: { kind: "format", format: "bold" } } } }, src)).toBeNull();
    expect(readFrameEdit({ source: src, type: "edit-ready", tones: { accent: "#c8a96a", text: "url(javascript:x)" } }, src)).toEqual({ type: "edit-ready", tones: { accent: "#c8a96a" } });
    expect(readColor("rgb(1 2 3 / 50%)")).toBe("rgb(1 2 3 / 50%)");
  });

  test("the bar says why marks are off", () => {
    expect(barState(false, null)).toMatchObject({ marks: false });
    expect(barState(true, { marks: { bold: true, italic: false, strike: false, underline: false, link: false, tone: null, size: null, highlight: null }, range: false, whole: false })).toMatchObject({ marks: true, range: false, hint: "Select some words first." });
  });
});

describe("list keys while typing: the text and the key as one change", () => {
  const LIST = `import { BulletsSlide } from "@liebstoeckel/components";

export default function S() {
  return <BulletsSlide title="Plan" bullets={["One", "Two", "Same", "Same"]} />;
}
`;
  const at = { file: "slides/list.tsx", uses: [] as string[] };
  const rich = (original: string, nth = 0, of = 1, part?: string): EditTarget => ({ kind: "rich", original, nth, of, ...(part ? { part } : {}) });

  test("a bullet's text says it takes the list keys; its second line too; a title does not", () => {
    const c = ctx({ "slides/list.tsx": LIST.replace(`"Two"`, `{ text: "Two", detail: "More" }`) }, at);
    expect(checkTarget(c, rich("One"))).toEqual({ ok: true, file: "slides/list.tsx", marks: true, list: "item" });
    expect(checkTarget(c, rich("More"))).toEqual({ ok: true, file: "slides/list.tsx", marks: true, list: "detail" });
    expect(checkTarget(c, rich("Plan"))).toEqual({ ok: true, file: "slides/list.tsx", marks: true });
  });

  test("Enter after typing: the typed text and the split are one splice, the new bullet selected", () => {
    const c = ctx({ "slides/list.tsx": LIST }, at);
    const r = run(c, { changes: [{ target: rich("One"), now: "One more" }], list: { key: "split", at: 3 } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.splices.length).toBe(1);
    expect(r.text).toContain(`bullets={["One", " more", "Two", "Same", "Same"]}`);
    expect(r.list).toEqual({ done: true, selection: { path: "bullets.1", text: { from: 0, to: 0, expect: " more" } } });
    // One step back gives the file before the typing.
    expect(applySplices(r.text, r.inverse).ok && (applySplices(r.text, r.inverse) as { text: string }).text).toBe(LIST);
  });

  test("a key the slide refuses still saves the text, with the words; a key the text does not take is refused", () => {
    const c = ctx({ "slides/list.tsx": LIST }, at);
    const r = run(c, { changes: [{ target: rich("One"), now: "One!" }], list: { key: "indent", at: 4 } });
    expect(r.ok && r.text).toContain(`bullets={["One!", "Two"`);
    expect(r.ok && r.list).toEqual({ done: false, words: "The first bullet has no bullet above it to go under." });
    expect(planCommit(ctx({ "slides/list.tsx": LIST }, at), { changes: [{ target: rich("Two"), now: "Two" }], list: { key: "outdent", at: 0 } })).toEqual({ ok: false, refusal: { code: "invalid", words: WORDS.invalid } });
    expect(planCommit(ctx({ "slides/list.tsx": LIST }, at), { changes: [{ target: rich("Plan"), now: "Plan" }], list: { key: "split", at: 2 } }).ok).toBe(false);
    expect(planCommit(ctx({ "slides/list.tsx": LIST }, at), { changes: [{ target: rich("One"), now: "One" }], list: { key: "split", at: 9 } }).ok).toBe(false);
    // Text the slide's code states plainly takes no list keys.
    expect(planCommit(ctx({ "slides/a.mdx": MDX }), { changes: [{ target: stamp(MDX, "Hello deck"), now: "Hello" }], list: { key: "split", at: 2 } }).ok).toBe(false);
  });

  test("an empty bullet is found by its part, never by its text alone; a part breaks a tie of equal texts", () => {
    const c = ctx({ "slides/list.tsx": LIST.replace(`"Two"`, `""`) }, at);
    expect(checkTarget(c, rich("")).ok).toBe(false);
    expect(checkTarget(c, rich("", 0, 1, "bullets.1"))).toEqual({ ok: true, file: "slides/list.tsx", marks: true, list: "item" });
    expect(checkTarget(c, rich("", 0, 1, "bullets.0")).ok).toBe(false);
    const r = run(c, { changes: [{ target: rich("", 0, 1, "bullets.1"), now: "Typed" }] });
    expect(r.ok && r.text).toContain(`bullets={["One", "Typed", "Same", "Same"]}`);
    const t = run(c, { changes: [{ target: rich("Same", 0, 1, "bullets.3"), now: "Last" }] });
    expect(t.ok && t.text).toContain(`"Same", "Last"]`);
  });

  test("the page's commit is read with its key, its caret and its part, nothing else", () => {
    const base = { source: "p", type: "edit-text", phase: "save", seq: 1, session: 1, slide: 0 };
    const target = { kind: "rich", original: "One", nth: 0, of: 1, part: "bullets.0" };
    expect(readFrameEdit({ ...base, commit: { changes: [{ target, now: "One" }], list: { key: "split", at: 2 } } }, "p")).toEqual({ type: "edit-text", phase: "save", seq: 1, session: 1, slide: 0, commit: { changes: [{ target: { kind: "rich", original: "One", nth: 0, of: 1, part: "bullets.0" }, now: "One" }], list: { key: "split", at: 2 } } });
    for (const list of [{ key: "explode", at: 0 }, { key: "split", at: -1 }, { key: "split", at: 1.5 }, "split"]) expect(readFrameEdit({ ...base, commit: { changes: [{ target, now: "One" }], list } }, "p")).toBeNull();
    expect(readFrameEdit({ ...base, commit: { changes: [{ target: { ...target, part: "../x" }, now: "One" }] } }, "p")).toBeNull();
    expect(readFrameEdit({ ...base, commit: { changes: [{ target, now: "One" }], op: { op: "unwrap", mark: "bold" }, list: { key: "split", at: 1 } } }, "p")).toBeNull();
  });
});
