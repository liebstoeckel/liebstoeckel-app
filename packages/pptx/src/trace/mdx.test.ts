// MDX tracing without a browser: the spans the deck's compile gives a slide's Markdown, a
// stamped build's text nodes paired with them, and new words written back into one span
// with Markdown's escaping (emphasis, code, links, JSX, block marks), the marks and the
// structure around it kept; then what an import makes of an MDX slide's edits: a change
// inside a paragraph or a list item patches that span only, a change across a mark or a
// new list item is reported and the source stays byte for byte, and a trace whose spans are
// not the source's is refused.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { capturePage, layoutSignature, relayoutSvg, settled } from "../walk/capture";
import type { Capture } from "../walk/types";
import type { SlidePage, SlideRenderer } from "../source/model";
import { byLines, lineCount, normalize, planPatch, segmentsOf, tracedNodes, traceStats, type Seg } from "./boxes";
import { readTrace, traceXml, TRACE_VERSION, type SlideTrace } from "./format";
import { checkTrace, settleWalked, TraceMismatch, type WalkedSlideIn } from "./import";
import { findSpans, ownStamps, patchSpan, spanSplice, traceableMdx } from "./mdx";
import type { Literal } from "./tsx";
import { parseXml } from "../xml";
import { MANIFEST_NS } from "../ids";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const FILE = "slides/07-dx.mdx";

const SRC = `export const notes = "Say it.";

# Authoring is just React.

This very slide is **MDX**. The chart slides
are **TSX**. Mix them freely.

- Write prose in **Markdown**, drop in any **React** component
- Charts are plain **visx**, \`import\`, render, done
- Two &amp; three, [a link](https://x.test) here

<Note tone="soft">A note's own words</Note>
`;

const node = (text: string, stamp?: string) => ({
  kind: "text" as const,
  el: 0,
  segs: [{ text, box: null }],
  style: { family: "", size: 10, weight: 400, italic: false, color: "", transform: "none", letterSpacing: 0, lineHeight: 0, decoration: "none", align: "left", whiteSpace: "normal", opacity: 1, variation: "normal" },
  ...(stamp !== undefined ? { stamp } : {}),
});

const span = (lits: readonly Literal[], value: string) => lits.find((l) => l.value === value)!;

describe("the spans of an MDX slide", () => {
  test("each text node whose source is its words, in source order; escapes, code and ESM are not spans", async () => {
    const lits = await findSpans(SRC, FILE);
    expect(lits.map((l) => l.value)).toEqual([
      "Authoring is just React.",
      "This very slide is ",
      "MDX",
      ". The chart slides\nare ",
      "TSX",
      ". Mix them freely.",
      "Write prose in ",
      "Markdown",
      ", drop in any ",
      "React",
      " component",
      "Charts are plain ",
      "visx",
      ", ",
      ", render, done",
      "a link",
      " here",
      "A note's own words",
    ]);
    for (const l of lits) expect(SRC.slice(l.start, l.end)).toBe(l.value);
    expect(lits.every((l, n) => l.n === n && l.kind === "mdx-text")).toBe(true);
    // "Two &amp; three" renders other than its source; the code's words are code.
    expect(lits.map((l) => l.value).join("|")).not.toContain("Two");
    expect(lits.map((l) => l.value)).not.toContain("import");
    expect(traceableMdx(FILE)).toBe(true);
    expect(traceableMdx("slides/02-stats.tsx")).toBe(false);
  });

  test("a stamped build's text nodes trace to their spans; an escape, a made-up node, another file's and unstamped words do not", async () => {
    const lits = await findSpans(SRC, FILE);
    const mdx = span(lits, "MDX");
    const title = span(lits, "Authoring is just React.");
    const at = (l: Literal) => `${FILE}|${l.start},${l.end},1`;
    const two = SRC.indexOf("Two");
    const walk = { els: [], inline: [node(title.value), node("MDX"), node("Two & three, "), node("\n"), node("From a prop"), node("Partial"), node("MDX")] } as unknown as Capture;
    const marked = {
      els: [],
      inline: [node(title.value, at(title)), node("MDX", at(mdx)), node("Two & three, ", `${FILE}|${two},${two + 17},0`), node("\n", `${FILE}|-`), node("From a prop"), node("Partial", `slides/part.mdx|${mdx.start},${mdx.end},1`), node("MDX", at(mdx))],
    } as unknown as Capture;
    const own = ownStamps(marked, FILE);
    expect(tracedNodes(walk, own, lits).map((x) => x.why)).toEqual(["literal", "repeated", "escaped", "generated", "no-literal", "no-literal", "repeated"]);
    expect(tracedNodes(walk, own, lits)[0]).toEqual({ lit: title.n, why: "literal" });
    // A TSX slide read from the same stamped build keeps no stamp.
    expect(ownStamps(marked, null).inline.every((x) => x.kind !== "text" || x.stamp === undefined)).toBe(true);
  });

  test("a list's box: each item's words, the marks inside them, their own stretches", async () => {
    const lits = await findSpans(SRC, FILE);
    const words = ["Write prose in ", "Markdown", ", drop in any ", "React", " component"];
    const box = "Write prose in Markdown, drop in any React component\nCharts are plain visx, import, render, done";
    const segs = segmentsOf(box, [...words.map((w) => ({ text: w, lit: span(lits, w).n })), { text: "\n", lit: null }, { text: "Charts are plain ", lit: span(lits, "Charts are plain ").n }, { text: "visx", lit: span(lits, "visx").n }, { text: ", ", lit: 13 }, { text: "import", lit: null }, { text: ", render, done", lit: span(lits, ", render, done").n }])!;
    expect(segs.map(([a, b, l]) => [normalize(box).slice(a, b), l])).toEqual([
      ["Write prose in", span(lits, "Write prose in ").n],
      ["Markdown", span(lits, "Markdown").n],
      [", drop in any", span(lits, ", drop in any ").n],
      ["React", span(lits, "React").n],
      ["component", span(lits, " component").n],
      ["Charts are plain", span(lits, "Charts are plain ").n],
      ["visx", span(lits, "visx").n],
      [",", 13],
      ["import", -1],
      [", render, done", span(lits, ", render, done").n],
    ]);
  });

  test("the share of traced words counts an MDX slide's nodes", async () => {
    const lits = await findSpans(SRC, FILE);
    const t = span(lits, "Authoring is just React.");
    const walk = { els: [{ i: 0, parent: null }], inline: [node(t.value)] } as unknown as Capture;
    const marked = { els: [], inline: [node(t.value, `${FILE}|${t.start},${t.end},1`)] } as unknown as Capture;
    const box = { kind: "text", el: 0, paragraphs: [{ runs: [{ text: t.value }] }] };
    const stats = traceStats([box as never], walk, marked, lits);
    expect(stats).toEqual([{ item: expect.any(String), words: 4, why: "literal" }]);
  });
});

describe("new words into a span", () => {
  test("only the stretch that changed, the span's own line breaks and the marks around it kept", async () => {
    const lits = await findSpans(SRC, FILE);
    const para = span(lits, ". The chart slides\nare ");
    const next = await patchSpan(SRC, FILE, para, ". The chart slides\nare all ");
    expect(next).toBe(SRC.replace("are **TSX**", "are all **TSX**"));
    const item = span(lits, ", drop in any ");
    expect(await patchSpan(SRC, FILE, item, ", drop in a ")).toBe(SRC.replace(", drop in any **React**", ", drop in a **React**"));
    const bold = span(lits, "Markdown");
    expect(await patchSpan(SRC, FILE, bold, "plain Markdown")).toBe(SRC.replace("**Markdown**", "**plain Markdown**"));
    // A word deleted from the middle of a two-line span: the other line stays where it was.
    expect(await patchSpan(SRC, FILE, para, ". The slides are ")).toBe(SRC.replace(". The chart slides\nare", ". The slides\nare"));
  });

  test("characters that would start markup are escaped, and read back as typed", async () => {
    const lits = await findSpans(SRC, FILE);
    const title = span(lits, "Authoring is just React.");
    const cases: Array<[string, string]> = [
      ["Authoring is *just* React.", "Authoring is \\*just\\* React."],
      ["Authoring is __just__ React.", "Authoring is \\_\\_just\\_\\_ React."],
      ["Authoring is `just` React.", "Authoring is \\`just\\` React."],
      ["Authoring is [just](x) React.", "Authoring is \\[just\\](x) React."],
      ["Authoring is <b>just</b> React.", "Authoring is \\<b\\>just\\</b\\> React."],
      ["Authoring is {just} React.", "Authoring is \\{just\\} React."],
      ["Authoring is ~just~ | React.", "Authoring is \\~just\\~ \\| React."],
    ];
    for (const [typed, written] of cases) {
      const next = await patchSpan(SRC, FILE, title, typed);
      expect(next).toBe(SRC.replace("Authoring is just React.", written));
    }
  });

  test("words that would start a block at the start of a line are escaped", async () => {
    const lits = await findSpans(SRC, FILE);
    const first = span(lits, "Write prose in ");
    expect(spanSplice(SRC, first, "# Write prose in ")).toMatchObject({ text: "\\# " });
    expect(await patchSpan(SRC, FILE, first, "# Write prose in ")).toBe(SRC.replace("- Write prose", "- \\# Write prose"));
    expect(await patchSpan(SRC, FILE, first, "1. Write prose in ")).toBe(SRC.replace("- Write prose", "- 1\\. Write prose"));
    expect(await patchSpan(SRC, FILE, first, "> Write prose in ")).toBe(SRC.replace("- Write prose", "- \\> Write prose"));
    // After a line break inside a paragraph, a list marker would start a list.
    const para = span(lits, ". The chart slides\nare ");
    expect(await patchSpan(SRC, FILE, para, ". The chart slides - are ")).toBe(SRC.replace("slides\nare", "slides\n\\- are"));
  });

  test("a patch that would change the Markdown around it is refused", async () => {
    const lits = await findSpans(SRC, FILE);
    // Deleting the words before "1." would leave a line that starts an ordered list.
    const src = "Ten items:\n\n- Step 1. Go\n";
    const sl = await findSpans(src, "a.mdx");
    await expect(patchSpan(src, "a.mdx", span(sl, "Step 1. Go"), "1. Go")).rejects.toThrow(/does not read back/);
    // A span that is not in the source as traced.
    await expect(patchSpan(SRC.replace("Authoring", "Writing"), FILE, span(lits, "Authoring is just React."), "x")).rejects.toThrow(/not in the source/);
    expect(spanSplice(SRC, span(lits, "MDX"), "MDX")).toBeNull();
  });
});

describe("an edit planned on a box of lines", () => {
  test("a word added at the end of a list item stays in that item", () => {
    const lits: Literal[] = [
      { n: 0, kind: "mdx-text", start: 0, end: 5, value: "One a" },
      { n: 1, kind: "mdx-text", start: 10, end: 15, value: "Two b" },
    ];
    const segs: Seg[] = [[0, 5, 0], [6, 11, 1]];
    expect(planPatch("One a\nTwo b", "One a more\nTwo b", segs, lits)).toEqual({ lit: 0, value: "One a more" });
    expect(planPatch("One a\nTwo b", "One a\nmore Two b", segs, lits)).toEqual({ lit: 1, value: "more Two b" });
    expect(byLines(" a \n b  c ")).toBe("a\nb c");
    expect(byLines(" a \n b  c ").length).toBe(normalize(" a \n b  c ").length);
    expect(lineCount("a\nb")).toBe(2);
    expect(lineCount("")).toBe(0);
  });
});

describe("the trace of an MDX slide in the manifest", () => {
  test("its spans go in and come out as they were", async () => {
    const lits = await findSpans(SRC, FILE);
    const t: SlideTrace = { version: TRACE_VERSION, tracer: "mdx-spans", lits, items: [] };
    const el = parseXml(`<lst:deck xmlns:lst="${MANIFEST_NS}">${traceXml(t)}</lst:deck>`).children[0] as never;
    expect(readTrace(el)).toEqual(t);
  });
});

// ---- the import ----

const H = (c: string) => c.repeat(32);
const PARA = "This very slide is MDX. The chart slides are TSX. Mix them freely.";
const LIST = "Write prose in Markdown, drop in any React component\nCharts are plain visx, import, render, done";

/** A walked MDX slide as an import sees it: a paragraph box and a list box, with an edit. */
async function slideIn(edit: { para?: string; list?: string } = {}, over: Partial<WalkedSlideIn> = {}): Promise<WalkedSlideIn> {
  const lits = await findSpans(SRC, FILE);
  const n = (v: string) => span(lits, v).n;
  const paraSegs = segmentsOf(PARA, ["This very slide is ", "MDX", ". The chart slides\nare ", "TSX", ". Mix them freely."].map((w) => ({ text: w, lit: n(w) })))!;
  const listSegs = segmentsOf(LIST, [
    ...["Write prose in ", "Markdown", ", drop in any ", "React", " component", "Charts are plain ", "visx"].map((w) => ({ text: w, lit: n(w) })),
    { text: ", ", lit: lits.find((l) => l.value === ", " && l.start > span(lits, "visx").start)!.n },
    { text: "import", lit: null },
    { text: ", render, done", lit: n(", render, done") },
  ])!;
  const trace: SlideTrace = {
    version: TRACE_VERSION,
    tracer: "mdx-spans",
    lits,
    items: [
      { id: "walk.t1", geom: H("1"), look: H("2"), text: PARA, segs: paraSegs },
      { id: "walk.t2", geom: H("3"), look: H("4"), text: LIST, segs: listSegs },
    ],
  };
  const now = new Map([
    ["walk.t1", { geom: H("1"), look: H("2"), text: edit.para ?? PARA }],
    ["walk.t2", { geom: H("3"), look: H("4"), text: edit.list ?? LIST }],
  ]);
  return { n: 7, id: "s7", index: 6, deckFile: FILE, deckText: SRC, carried: { file: FILE, sha256: sha256(SRC), text: SRC }, trace, now, ...over };
}

/** A renderer that shows, as the slide's text nodes, the words of the page it is handed. */
function showing(): SlideRenderer & { pages: string[] } {
  const pages: string[] = [];
  const page = (html: string): SlidePage => ({
    async evaluate(fn) {
      if (fn === (capturePage as unknown)) return { els: [], inline: html.split("\n").map((l) => node(l)), origin: { x: 0, y: 0 }, k: 1 } as never;
      if (fn === (settled as unknown)) return true as never;
      if (fn === (layoutSignature as unknown)) return "still" as never;
      if (fn === (relayoutSvg as unknown)) return 0 as never;
      return true as never;
    },
    screenshot: async () => new Uint8Array(),
    wait: async () => {},
    advance: async () => {},
  });
  return {
    pages,
    render: async () => new Map(),
    count: async () => 0,
    async visit(indices, fn, o = {}) {
      pages.push(o.html ?? "");
      for (const i of indices) await fn(i, page(o.html ?? ""));
    },
  };
}

/** The build stood in for: the page is the patched file's spans, one per line. */
const build = async (_dir: string, overrides: ReadonlyMap<string, string>) => {
  const text = [...overrides.values()][0]!;
  return (await findSpans(text, FILE)).map((l) => l.value.replace(/\s+/g, " ")).join("\n");
};

describe("the import of a walked MDX slide", () => {
  test("an edit inside a paragraph patches that span only, once the slide shows it", async () => {
    const out = await settleWalked([await slideIn({ para: PARA.replace("Mix them freely.", "Mix them as you like.") })], { dir: "/deck", renderer: showing(), build });
    expect(out.write.get(FILE)).toBe(SRC.replace("Mix them freely.", "Mix them as you like."));
    expect(out.findings).toEqual([{ slide: 7, item: "walk.t1", kind: "text-patched", source: { file: FILE, line: 6 }, next: expect.any(String) }]);
  });

  test("an edit inside a list item patches that item's span only", async () => {
    const out = await settleWalked([await slideIn({ list: LIST.replace("drop in any", "drop in a") })], { dir: "/deck", renderer: showing(), build });
    expect(out.write.get(FILE)).toBe(SRC.replace("drop in any **React**", "drop in a **React**"));
    expect(out.findings).toEqual([{ slide: 7, item: "walk.t2", kind: "text-patched", source: { file: FILE, line: 8 }, next: expect.any(String) }]);
    // A word added at the end of an item stays in it.
    const end = await settleWalked([await slideIn({ list: LIST.replace("React component", "React component today") })], { dir: "/deck", renderer: showing(), build });
    expect(end.write.get(FILE)).toBe(SRC.replace("**React** component", "**React** component today"));
  });

  test("an edit across an emphasis boundary is reported, the MDX byte for byte", async () => {
    const out = await settleWalked([await slideIn({ para: PARA.replace("is MDX. The chart", "is plain text, the chart") })], { dir: "/deck", renderer: showing(), build });
    expect(out.write.size).toBe(0);
    expect(out.patched.size).toBe(0);
    expect(out.findings).toEqual([{ slide: 7, item: "walk.t1", kind: "text-across-literals", source: { file: FILE, line: 5 }, next: expect.stringContaining("crosses a mark") }]);
  });

  test("a new list item is reported, the MDX byte for byte", async () => {
    const out = await settleWalked([await slideIn({ list: `${LIST}\nA new item` })], { dir: "/deck", renderer: showing(), build });
    expect(out.write.size).toBe(0);
    expect(out.findings).toEqual([{ slide: 7, item: "walk.t2", kind: "text-reverted", check: "structure", source: { file: FILE, line: 8 }, next: expect.stringContaining("structure") }]);
  });

  test("words from outside the Markdown (inline code) are reported as computed", async () => {
    const out = await settleWalked([await slideIn({ list: LIST.replace("import", "export") })], { dir: "/deck", renderer: showing(), build });
    expect(out.write.size).toBe(0);
    expect(out.findings[0]).toMatchObject({ item: "walk.t2", kind: "text-computed" });
  });

  test("without Chromium the edit is reported, never taken", async () => {
    const out = await settleWalked([await slideIn({ para: PARA.replace("freely", "at will") })], { dir: "/deck", renderer: null, build });
    expect(out.write.size).toBe(0);
    expect(out.findings[0]).toMatchObject({ kind: "text-reverted", check: "patch_unverified" });
  });

  test("words that would change the Markdown around them are reverted (read-back)", async () => {
    const src = "Ten items:\n\n- Step 1. Go\n";
    const lits = await findSpans(src, FILE);
    const it = span(lits, "Step 1. Go");
    const s = await slideIn({}, { deckText: src, carried: { file: FILE, sha256: sha256(src), text: src } });
    s.trace = { ...s.trace, lits, items: [{ id: "walk.t1", geom: H("1"), look: H("2"), text: "Step 1. Go", segs: [[0, 10, it.n]] }] };
    s.now = new Map([["walk.t1", { geom: H("1"), look: H("2"), text: "1. Go" }]]);
    const out = await settleWalked([s], { dir: "/deck", renderer: showing(), build });
    expect(out.write.size).toBe(0);
    expect(out.findings[0]).toMatchObject({ kind: "text-reverted", check: "read-back" });
  });

  test("a trace whose spans are not the source's is refused before anything is planned", async () => {
    const s = await slideIn({ para: PARA.replace("freely", "at will") });
    s.trace = { ...s.trace, lits: s.trace.lits.map((l, i) => (i === 0 ? { ...l, end: l.end + 3 } : l)) };
    await expect(checkTrace("/deck", s)).rejects.toMatchObject({ reason: "literals" });
    await expect(settleWalked([s], { dir: "/deck", renderer: showing(), build })).rejects.toBeInstanceOf(TraceMismatch);
    // A TSX trace on an MDX file does not match either.
    const t = await slideIn();
    t.trace = { ...t.trace, tracer: "tsx-literals" };
    await expect(checkTrace("/deck", t)).rejects.toMatchObject({ reason: "literals" });
  });
});
