import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import { CLIP_MIME, CLIP_WORDS, clipCharts, clipFormats, copyClip, copyManyClip, decodeEntities, htmlLines, plainLines, readClip, readClipJson, wordsClip, type Clip } from "./clipboard";
import { planDuplicate, planPaste, planPasteTyping } from "./paste";
import { readSlide } from "./read";

const imp = (layout: string) => `import { ${layout} } from "@liebstoeckel/components";\n\n`;
const FILE = "slides/s.tsx";

const BULLETS = `${imp("BulletsSlide")}export default function S() {
  return (
    <BulletsSlide
      title="Plan"
      bullets={[
        "One [fast]{tone=accent}",
        { text: "Two", detail: "More" },
        "Three",
      ]}
      parts={{ "bullets.1": { x: 10 }, "bullets.1.detail": { tone: "accent" }, title: { size: "lg" } }}
    />
  );
}
`;

const OTHER = `${imp("BulletsSlide")}export default () => <BulletsSlide title='Other' bullets={['Alpha', 'Beta']} />;\n`;

const STATS = `${imp("BigStatSlide")}export default () => (
  <BigStatSlide title="Numbers" stats={[{ value: 40, label: "Teams" }, { value: 2, suffix: "x", label: "Faster" }]} />
);
`;

/** Apply a plan; its inverse gives the file back, and the result reads without problems. */
function apply(src: string, p: ReturnType<typeof planPaste>): string {
  if (!p.ok) throw new Error(p.words);
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("splices do not fit");
  const back = applySplices(r.text, r.inverse);
  expect(back.ok && back.text).toBe(src);
  expect(readSlide(FILE, r.text)?.problems).toEqual([]);
  return r.text;
}

const roundTrip = (clip: Clip) => readClip({ json: clipFormats(clip).json });

describe("copy", () => {
  test("a bullet: its value with its marks, and its own overrides by piece", () => {
    expect(copyClip(FILE, BULLETS, "bullets.0")).toEqual({ kind: "item", noun: "bullet", value: "One [fast]{tone=accent}" });
    expect(copyClip(FILE, BULLETS, "bullets.1")).toEqual({ kind: "item", noun: "bullet", value: { text: "Two", detail: "More" }, parts: { "": { x: 10 }, detail: { tone: "accent" } } });
  });
  test("a title and a figure", () => {
    expect(copyClip(FILE, BULLETS, "title")).toEqual({ kind: "text", lines: ["Plan"] });
    expect(copyClip(FILE, STATS, "stat.1")).toEqual({ kind: "item", noun: "figure", value: { value: 2, suffix: "x", label: "Faster" } });
  });
  test("the part around a list, a slide that is not a layout: why not, in words", () => {
    expect(copyClip(FILE, BULLETS, "list")).toHaveProperty("why");
    expect(copyClip("slides/a.mdx", "# Hi\n", "block.0")).toHaveProperty("why");
  });
  test("the formats: our JSON and plain text", () => {
    const f = clipFormats({ kind: "item", noun: "bullet", value: { text: "Two **bold**", detail: "More" } });
    expect(f.plain).toBe("Two bold\nMore");
    expect(JSON.parse(f.json)).toEqual({ liebstoeckel: 1, kind: "item", noun: "bullet", value: { text: "Two **bold**", detail: "More" } });
    expect(clipFormats({ kind: "item", noun: "figure", value: { value: 2, suffix: "x", label: "Faster" } }).plain).toBe("2x Faster");
    expect(CLIP_MIME).toBe("application/x-liebstoeckel-edit+json");
  });
});

describe("reading the JSON form", () => {
  test("each kind survives a round trip", () => {
    const item: Clip = { kind: "item", noun: "bullet", value: { text: "Two", detail: "More" }, parts: { "": { x: 10 }, detail: { tone: "accent" } } };
    expect(roundTrip(item)).toEqual(item);
    expect(roundTrip({ kind: "text", lines: ["**Bold** words", "two"] })).toEqual({ kind: "text", lines: ["**Bold** words", "two"] });
    expect(roundTrip({ kind: "slide", token: "copied-slide-one" })).toEqual({ kind: "slide", token: "copied-slide-one" });
  });
  test("unknown kinds, wrong shapes and other versions are not ours: read as text", () => {
    expect(readClipJson({ liebstoeckel: 1, kind: "code", value: "x" })).toBeNull();
    expect(readClipJson({ liebstoeckel: 2, kind: "text", lines: ["a"] })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "text", lines: "a" })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "slide", token: "../../etc" })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "item", value: () => 1 })).toBeNull();
    expect(readClip({ json: "{not json", plain: "fallback" })).toEqual({ kind: "text", lines: ["fallback"] });
  });
  test("code-like strings stay text: re-read as markup, escaped when written", () => {
    const c = readClip({ json: JSON.stringify({ liebstoeckel: 1, kind: "text", lines: ['"} /> <script>alert(1)</script>{`${x}`}'] }) });
    expect(c).toEqual({ kind: "text", lines: ['"} /> <script>alert(1)</script>{`${x}`}'] });
    const p = planPaste(FILE, BULLETS, "title", c!);
    const out = apply(BULLETS, p);
    // Written inside the string, escaped, never as JSX or code.
    expect(readSlide(FILE, out)!.nodes.find((n) => n.path === "title")!.value).toBe('"} /> <script>alert(1)</script>{`${x}`}');
  });
  test("keys that are not plain, deep or huge values are refused", () => {
    expect(readClipJson({ liebstoeckel: 1, kind: "item", value: JSON.parse('{"__proto__": {"x": 1}}') })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "item", value: { "a-b": 1 } })).toBeNull();
    let deep: unknown = "x";
    for (let i = 0; i < 8; i++) deep = { a: deep };
    expect(readClipJson({ liebstoeckel: 1, kind: "item", value: deep })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "text", lines: ["x".repeat(5000)] })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "text", lines: Array(60).fill("a") })).toBeNull();
    expect(readClip({ json: "x".repeat(70 * 1024) })).toBeNull();
  });
  test("overrides go through the override checks: clamped, closed sets, unknown keys dropped", () => {
    const c = readClipJson({ liebstoeckel: 1, kind: "item", noun: "bullet", value: "A", parts: { "": { x: 99999, tone: "red", bold: true, onclick: "x" }, "bad key": { x: 1 }, detail: { size: "lg" } } });
    expect(c).toEqual({ kind: "item", noun: "bullet", value: "A", parts: { "": { x: 1280, bold: true }, detail: { size: "lg" } } });
  });
});

describe("HTML through the allowlist", () => {
  test("a web page: bold and a link kept, colours, fonts and classes dropped", () => {
    const html = `<html><body><!--StartFragment--><span style="color: rgb(255, 0, 0); font-family: Comic Sans MS; font-size: 40px;">Read <b>the plan</b> on <a href="https://example.com/plan" class="x" style="color:red">our site</a> today.</span><!--EndFragment--></body></html>`;
    expect(htmlLines(html)).toEqual(["Read **the plan** on [our site](https://example.com/plan) today."]);
  });
  test("Google Docs: the outer bold that is not bold, spans with weights and styles", () => {
    const html = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><p dir="ltr" style="line-height:1.38;margin-top:0pt;"><span style="font-size:11pt;font-family:Arial;color:#000000;font-weight:700;vertical-align:baseline;">Bold</span><span style="font-size:11pt;font-family:Arial;color:#000000;font-weight:400;"> and </span><span style="font-size:11pt;font-style:italic;font-weight:400;">italic</span></p><p dir="ltr"><span style="text-decoration:line-through;font-weight:400;">gone</span><span style="font-weight:400;"> line two</span></p></b>`;
    expect(htmlLines(html)).toEqual(["**Bold** and *italic*", "~~gone~~ line two"]);
  });
  test("Word: conditional comments, the Office namespace and mso styles", () => {
    const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style><!-- p.MsoNormal {margin:0} --></style><!--[if gte mso 9]><xml><o:OfficeDocumentSettings></o:OfficeDocumentSettings></xml><![endif]--></head><body lang=EN-US style='tab-interval:36.0pt'><!--StartFragment--><p class=MsoNormal><b><span style='font-family:"Calibri",sans-serif;mso-bidi-font-weight:normal'>Strong</span></b><span style='mso-spacerun:yes'>&nbsp; </span><i>slanted</i><o:p></o:p></p><p class=MsoNormal><span style='color:#C00000'>Red&amp;more</span></p><!--EndFragment--></body></html>`;
    expect(htmlLines(html)).toEqual(["**Strong** *slanted*", "Red&more"]);
  });
  test("scripts, styles, images and hostile links are dropped; entities decoded before the link rule", () => {
    const html = `<p>A<script>alert(1)</script><style>p{}</style><img src=x onerror=alert(1)> <a href="java&#x09;script:alert(1)">click</a> <a href="&#106;avascript:alert(1)">two</a> <a href="mailto:a@b.c">mail</a></p>`;
    expect(htmlLines(html)).toEqual(["A click two [mail](mailto:a@b.c)"]);
    expect(decodeEntities("&lt;&#65;&#x42;&amp;&bogus;")).toBe("<AB&&bogus;");
  });
  test("line breaks from blocks, list items and <br>; blank lines dropped; markup characters escaped", () => {
    expect(htmlLines("<ul><li>One</li><li>Two *not italic*</li></ul><div><br></div>Three<br>Four")).toEqual(["One", "Two \\*not italic\\*", "Three", "Four"]);
  });
  test("readClip prefers our JSON, then HTML, then plain text", () => {
    const json = clipFormats({ kind: "text", lines: ["ours"] }).json;
    expect(readClip({ json, html: "<b>html</b>", plain: "plain" })).toEqual({ kind: "text", lines: ["ours"] });
    expect(readClip({ html: "<b>html</b>", plain: "plain" })).toEqual({ kind: "text", lines: ["**html**"] });
    expect(readClip({ html: "<p> </p>", plain: "plain" })).toEqual({ kind: "text", lines: ["plain"] });
    expect(readClip({})).toBeNull();
  });
  test("plain text: one line each, tabs and control characters gone, markup escaped", () => {
    expect(plainLines("First\r\n\r\nSecond\twith tab\nThird [x](https://a.b)\n")).toEqual(["First", "Second with tab", "Third \\[x\\](https://a.b)"]);
  });
});

describe("paste", () => {
  test("a bullet with a coloured word onto another slide's bullet: after it, words and colour kept, in its quotes", () => {
    const clip = roundTrip(copyClip(FILE, BULLETS, "bullets.0") as Clip)!;
    const p = planPaste(FILE, OTHER, "bullets.0", clip);
    expect(p.ok && p.selection).toEqual({ path: "bullets.1" });
    expect(apply(OTHER, p)).toContain(`bullets={['Alpha', 'One [fast]{tone=accent}', 'Beta']}`);
  });
  test("a bullet with overrides: its own overrides come along under its new number", () => {
    const clip = copyClip(FILE, BULLETS, "bullets.1") as Clip;
    const out = apply(OTHER, planPaste(FILE, OTHER, "bullets.1", clip));
    expect(out).toContain(`{ text: 'Two', detail: 'More' }]`);
    expect(out).toContain(`parts={{ "bullets.2": { x: 10 }, "bullets.2.detail": { tone: "accent" } }}`);
  });
  test("with the list selected the item goes at the end", () => {
    const p = planPaste(FILE, OTHER, "list", { kind: "item", noun: "bullet", value: "Gamma" });
    expect(apply(OTHER, p)).toContain(`['Alpha', 'Beta', 'Gamma']`);
  });
  test("three lines onto a bullet: three bullets after it, one change", () => {
    const p = planPaste(FILE, OTHER, "bullets.0", readClip({ plain: "one\ntwo\nthree\n" })!);
    expect(p.ok && p.selection).toEqual({ path: "bullets.3" });
    expect(apply(OTHER, p)).toContain(`['Alpha', 'one', 'two', 'three', 'Beta']`);
  });
  test("onto a title: its text replaced, several lines joined with spaces and said", () => {
    const p = planPaste(FILE, BULLETS, "title", { kind: "text", lines: ["**New**", "plan"] });
    expect(p.ok && p.words).toBe("The heading takes one line, so the two lines were joined with spaces.");
    expect(apply(BULLETS, p)).toContain(`title="**New** plan"`);
    const q = planPaste(FILE, BULLETS, "title", { kind: "item", noun: "bullet", value: { text: "From a bullet", detail: "x" } });
    expect(q.ok && q.words).toBe("The heading is replaced. Undo brings it back.");
    expect(apply(BULLETS, q)).toContain(`title="From a bullet"`);
  });
  test("a figure among the figures; a bullet or words there refused in words", () => {
    const clip = copyClip(FILE, STATS, "stat.0") as Clip;
    expect(apply(STATS, planPaste(FILE, STATS, "stat.1", clip))).toContain(`{ value: 40, label: "Teams" }]`);
    const bullet = planPaste(FILE, STATS, "stat.0", { kind: "item", noun: "bullet", value: "x" });
    expect(!bullet.ok && bullet.words).toBe("A bullet does not go among the figures. Paste it into a list of bullets.");
    const words = planPaste(FILE, STATS, "stat.0", { kind: "text", lines: ["x"] });
    expect(!words.ok && words.words).toContain("Words paste into a bullet or a text");
    const fig = planPaste(FILE, OTHER, "bullets.0", clip);
    expect(!fig.ok && fig.words).toBe("A figure does not go into a list of bullets. Paste it among the figures of a big-number slide.");
  });
  test("a list at its maximum refuses, saying how many still fit", () => {
    const full = `${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={[${Array.from({ length: 11 }, (_, i) => `"b${i}"`).join(", ")}]} />;\n`;
    const p = planPaste(FILE, full, "bullets.0", { kind: "text", lines: ["a", "b", "c"] });
    expect(p.ok).toBe(false);
    expect(!p.ok && p.code).toBe("bounds");
    expect(!p.ok && p.words).toBe("This list takes at most twelve bullets. Only one more bullet fits, and this pastes three.");
    const stats = planPaste(FILE, `${imp("BigStatSlide")}export default () => <BigStatSlide title="x" stats={[{ value: 1, label: "a" }, { value: 1, label: "a" }, { value: 1, label: "a" }, { value: 1, label: "a" }]} />;\n`, "stat.0", { kind: "item", noun: "figure", value: { value: 1, label: "b" } });
    expect(!stats.ok && stats.words).toBe("A big-number slide shows at most four figures. It is full.");
  });
  test("a slide on the clipboard, a slide that is not a layout: words", () => {
    expect(planPaste(FILE, OTHER, "bullets.0", { kind: "slide", token: "abcdefgh" })).toMatchObject({ ok: false, words: "A slide pastes in the slide list: select a slide there and paste." });
    expect(planPaste("slides/a.mdx", "# Hi\n", "block.0", { kind: "text", lines: ["x"] })).toMatchObject({ ok: false, code: "not-layout" });
  });
});

describe("duplicate", () => {
  test("a bullet with its overrides, right after it; the copy selected", () => {
    const p = planDuplicate(FILE, BULLETS, "bullets.1");
    expect(p.ok && p.selection).toEqual({ path: "bullets.2" });
    const out = apply(BULLETS, p);
    expect(out).toContain(`{ text: "Two", detail: "More" },\n        { text: "Two", detail: "More" },\n        "Three",`);
    expect(out).toContain(`"bullets.1": { x: 10 }, "bullets.1.detail": { tone: "accent" }, title: { size: "lg" }, "bullets.2": { x: 10 }, "bullets.2.detail": { tone: "accent" }`);
  });
  test("its second line selected duplicates the bullet; a title refuses", () => {
    expect(planDuplicate(FILE, BULLETS, "bullets.1.detail").ok).toBe(true);
    expect(planDuplicate(FILE, BULLETS, "title")).toMatchObject({ ok: false, words: "Only bullets and figures can be duplicated. Select one first." });
  });
});

describe("paste while typing", () => {
  test("at the caret with its marks; the caret after it", () => {
    const p = planPasteTyping(FILE, OTHER, "bullets.0", 5, 5, ["**bold** [x](https://a.b)"]);
    expect(p.ok && p.selection).toEqual({ path: "bullets.0", text: { from: 11, to: 11, expect: "Alphabold x" } });
    expect(apply(OTHER, p)).toContain(`'Alpha**bold** [x](https://a.b)'`);
  });
  test("over selected words", () => {
    expect(apply(OTHER, planPasteTyping(FILE, OTHER, "bullets.1", 0, 4, ["Zeta"]))).toContain(`['Alpha', 'Zeta']`);
  });
  test("several lines in a bullet: bullets of their own after it; a blank bullet is replaced", () => {
    const p = planPasteTyping(FILE, OTHER, "bullets.0", 5, 5, ["one", "two", "three"]);
    expect(p.ok && p.selection).toEqual({ path: "bullets.3", text: { from: 5, to: 5, expect: "three" } });
    expect(apply(OTHER, p)).toContain(`['Alpha', 'one', 'two', 'three', 'Beta']`);
    const blank = `${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={["", "b"]} />;\n`;
    expect(apply(blank, planPasteTyping(FILE, blank, "bullets.0", 0, 0, ["one", "two", "three"]))).toContain(`bullets={["one", "two", "three", "b"]}`);
  });
  test("several lines in a title: joined, with the words", () => {
    const p = planPasteTyping(FILE, BULLETS, "title", 4, 4, ["a", "b"]);
    expect(p.ok && p.words).toBe("The heading takes one line, so the two lines were joined with spaces.");
    expect(apply(BULLETS, p)).toContain(`title="Plana b"`);
  });
});

describe("layer items", () => {
  const LAYERED = `${imp("QuoteSlide")}export default function S() {
  return (
    <QuoteSlide
      quote="Less"
      layer={[
        { id: "t1", kind: "text", x: 120, y: 130, w: 160, text: "**Hi** there", tone: "accent", align: "center" },
      ]}
    />
  );
}
`;
  const OTHER = `${imp("QuoteSlide")}export default function S() {\n  return <QuoteSlide quote="More" />;\n}\n`;

  test("a layer item round-trips through the clipboard to another slide: same place, same look", () => {
    const clip = copyClip(FILE, LAYERED, "layer.t1") as Clip;
    expect(clip).toEqual({ kind: "item", noun: "layer", value: { kind: "text", x: 120, y: 130, w: 160, text: "**Hi** there", tone: "accent", align: "center" } });
    const f = clipFormats(clip);
    expect(f.plain).toBe("Hi there");
    const back = readClip({ json: f.json, plain: f.plain })!;
    expect(back).toEqual(clip);
    const p = planPaste(FILE, OTHER, "", back);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(OTHER, p.splices);
    expect(r.ok && r.text).toContain(`{ id: "t1", kind: "text", x: 120, y: 130, w: 160, text: "**Hi** there", tone: "accent", align: "center" },`);
  });

  test("duplicated on its own slide: beside the original, with a new name", () => {
    const p = planDuplicate(FILE, LAYERED, "layer.t1");
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(LAYERED, p.splices);
    expect(r.ok && r.text).toContain(`{ id: "t2", kind: "text", x: 136, y: 146, w: 160,`);
  });

  test("a hostile layer item is refused", () => {
    for (const value of [
      { kind: "image", src: "../../etc/passwd.png", x: 0, y: 0, w: 10 },
      { kind: "image", src: "https://tracker.example/p.png", x: 0, y: 0, w: 10 },
      { kind: "shape", shape: "rect", x: 0, y: 0, w: 10, fill: "url(javascript:alert(1))" },
      { kind: "embed", x: 0, y: 0 },
    ]) {
      const clip = readClipJson({ liebstoeckel: 1, kind: "item", noun: "layer", value });
      if (!clip) continue;
      const p = planPaste(FILE, OTHER, "", clip);
      // The fill outside the tones is dropped, never written; the rest are refused.
      if (p.ok) {
        const r = applySplices(OTHER, p.splices);
        expect(r.ok && r.text).not.toContain("javascript");
      } else expect(p.ok).toBe(false);
    }
    expect(readClipJson({ liebstoeckel: 1, kind: "item", noun: "layer", value: { kind: "text", text: "x", constructor: { prototype: 1 }, __proto__: 1 } })).not.toBeNull();
  });
});

describe("words copied while typing", () => {
  const SRC = "Open [**two**]{tone=accent step=1} [depots](https://x.org) *soon*";
  test("the clip of the selected words keeps their marks, colour, size and link, and round trips", () => {
    const clip = wordsClip(SRC, 5, 15)!;
    expect(clip).toEqual({ kind: "text", lines: ["[**two**]{tone=accent step=1} [depots](https://x.org)"] });
    expect(roundTrip(clip)).toEqual(clip);
    expect(clipFormats(clip).plain).toBe("two depots");
    // Read back as the lines a paste while typing puts in, marks and all.
    expect(readClip({ json: clipFormats(clip).json, plain: "two depots" })).toEqual(clip);
  });
  test("a range inside a run, at the edges, or none", () => {
    expect(wordsClip(SRC, 6, 7)).toEqual({ kind: "text", lines: ["[**w**]{tone=accent step=1}"] });
    expect(wordsClip(SRC, 16, 20)).toEqual({ kind: "text", lines: ["*soon*"] });
    expect(wordsClip(SRC, 3, 3)).toBeNull();
    expect(wordsClip(SRC, 4, 3)).toBeNull();
    expect(wordsClip(SRC, 0, 99)).toBeNull();
    expect(wordsClip(SRC, -1, 2)).toBeNull();
    expect(wordsClip(SRC, 0.5, 2)).toBeNull();
  });
  test("characters that would start markup stay text", () => {
    expect(wordsClip("a \\*b\\* c", 2, 5)).toEqual({ kind: "text", lines: ["\\*b\\*"] });
  });
});

describe("a clipboard that kept only the plain text", () => {
  const bullet: Clip = { kind: "item", noun: "bullet", value: "Open [two]{tone=accent}" };
  const box: Clip = { kind: "item", noun: "layer", value: { kind: "text", w: 300, text: "Opening in *May*" } };
  test("the plain text of this tab's last copy is that copy", () => {
    expect(readClip({ plain: "Open two" }, { clip: bullet })).toEqual(bullet);
    expect(readClip({ plain: "Opening in May\r\n" }, { clip: box })).toEqual(box);
    // A slide: its title is what went beside its token.
    expect(readClip({ plain: "Plan" }, { clip: { kind: "slide", token: "abcdefgh-1234" }, plain: "Plan" })).toEqual({ kind: "slide", token: "abcdefgh-1234" });
  });
  test("other words are read as text; our own form on the clipboard still comes first", () => {
    expect(readClip({ plain: "Open three" }, { clip: bullet })).toEqual({ kind: "text", lines: ["Open three"] });
    expect(readClip({ plain: "" }, { clip: { kind: "item", noun: "layer", value: { kind: "shape", shape: "rect", w: 10, h: 10 } } })).toBeNull();
    const other: Clip = { kind: "text", lines: ["Other"] };
    expect(readClip({ json: clipFormats(other).json, plain: "Open two" }, { clip: bullet })).toEqual(other);
  });
});

describe("several items in one clip", () => {
  const LAYERED = `${imp("QuoteSlide")}export default function S() {
  return (
    <QuoteSlide
      quote="Less"
      layer={[
        { id: "s1", kind: "shape", shape: "rect", x: 100, y: 400, w: 200, h: 100, fill: "accent" },
        { id: "t1", kind: "text", x: 120, y: 420, w: 160, text: "**Hi** there" },
        { id: "s2", kind: "shape", shape: "ellipse", x: 400, y: 400, w: 80, h: 80 },
      ]}
    />
  );
}
`;
  const BARE = `${imp("QuoteSlide")}export default function S() {\n  return <QuoteSlide quote="More" />;\n}\n`;

  test("text boxes and shapes: in their order, back to front, each at its own place", () => {
    const clip = copyManyClip(FILE, LAYERED, ["layer.s2", "layer.t1", "layer.s1"]) as Clip;
    expect(clip.kind).toBe("items");
    const items = clip as Extract<Clip, { kind: "items" }>;
    expect(items.noun).toBe("layer");
    expect(items.values.map((v) => (v as { x: number }).x)).toEqual([100, 120, 400]);
    expect(clipFormats(clip).plain).toBe("Hi there");
    expect(readClip({ json: clipFormats(clip).json, plain: "Hi there" })).toEqual(clip);
  });

  test("pasted on another slide: the same arrangement, all of them selected", () => {
    const clip = copyManyClip(FILE, LAYERED, ["layer.s1", "layer.t1", "layer.s2"]) as Clip;
    const p = planPaste(FILE, BARE, "", clip);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(BARE, p.splices);
    const text = r.ok ? r.text : "";
    expect(text).toContain(`kind: "shape", shape: "rect", x: 100, y: 400, w: 200, h: 100`);
    expect(text).toContain(`kind: "text", x: 120, y: 420, w: 160`);
    expect(text).toContain(`shape: "ellipse", x: 400, y: 400`);
    expect(p.many).toHaveLength(3);
    expect(p.words).toBe("Three pasted.");
  });

  test("pasted on their own slide: all move by the same step, so they keep their places to each other", () => {
    const clip = copyManyClip(FILE, LAYERED, ["layer.s1", "layer.t1"]) as Clip;
    const p = planPaste(FILE, LAYERED, "", clip);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(LAYERED, p.splices);
    const text = r.ok ? r.text : "";
    expect(text).toContain(`shape: "rect", x: 116, y: 416,`);
    expect(text).toContain(`kind: "text", x: 136, y: 436,`);
  });

  test("bullets of one list: in the list's order with their own overrides; pasted after the selected bullet", () => {
    const clip = copyManyClip(FILE, BULLETS, ["bullets.2", "bullets.1"]) as Extract<Clip, { kind: "items" }>;
    expect(clip).toEqual({ kind: "items", noun: "bullet", values: [{ text: "Two", detail: "More" }, "Three"], parts: [{ "": { x: 10 }, detail: { tone: "accent" } }, null] });
    const p = planPaste(FILE, OTHER, "bullets.0", readClip({ json: clipFormats(clip).json })!);
    const text = apply(OTHER, p);
    expect(text).toContain(`bullets={['Alpha', { text: 'Two', detail: 'More' }, 'Three', 'Beta']}`);
    expect(p.ok && p.many).toEqual(["bullets.1", "bullets.2"]);
  });

  test("parts that do not go together say why", () => {
    for (const paths of [["bullets.0", "title"], ["bullets.0", "layer.t1"], ["title", "kicker"]]) expect((copyManyClip(FILE, BULLETS, paths) as { why: string }).why).toBe(CLIP_WORDS.many);
    // One part alone is copied as a part is.
    expect(copyManyClip(FILE, BULLETS, ["bullets.2"])).toEqual(copyClip(FILE, BULLETS, "bullets.2"));
  });

  test("caps: at most 16 items, one budget across all their values, every value plain data", () => {
    const value = { kind: "text", x: 1, y: 1, w: 100, text: "x" };
    expect(readClipJson({ liebstoeckel: 1, kind: "items", noun: "layer", values: Array.from({ length: 16 }, () => value) })).not.toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "items", noun: "layer", values: Array.from({ length: 17 }, () => value) })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "items", noun: "layer", values: [] })).toBeNull();
    // Each value alone is small, together they are more than one clip holds.
    const big = { kind: "text", x: 1, y: 1, w: 100, text: "x", list: Array.from({ length: 45 }, (_, i) => i), more: Array.from({ length: 45 }, (_, i) => i) };
    expect(readClipJson({ liebstoeckel: 1, kind: "item", noun: "layer", value: big })).not.toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "items", noun: "layer", values: Array.from({ length: 16 }, () => big) })).toBeNull();
    // Code, functions and odd keys are refused; overrides must line up with the values.
    expect(readClipJson({ liebstoeckel: 1, kind: "items", noun: "layer", values: [value, { "a-b": 1 }] })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "items", noun: "bullet", values: ["a", "b"], parts: [null] })).toBeNull();
    expect(readClipJson({ liebstoeckel: 1, kind: "items", noun: "bullet", values: ["a", "b"], parts: [{ "": { x: 99999, evil: 1 } }, null] })).toEqual({ kind: "items", noun: "bullet", values: ["a", "b"], parts: [{ "": { x: 1280 } }, null] });
  });

  test("hostile items in a clip of several: the paste is refused as a whole", () => {
    const clip = readClipJson({ liebstoeckel: 1, kind: "items", noun: "layer", values: [{ kind: "text", x: 1, y: 1, w: 100, text: "ok" }, { kind: "image", src: "../../etc/passwd.png", x: 0, y: 0, w: 10 }] });
    const p = clip ? planPaste(FILE, BARE, "", clip) : { ok: false };
    expect(p.ok).toBe(false);
  });
});

describe("a chart on the layer, copied and pasted", () => {
  const WITH_CHART = BULLETS.replace(
    'import { BulletsSlide } from "@liebstoeckel/components";\n',
    'import { BulletsSlide } from "@liebstoeckel/components";\nimport { BarChart } from "../charts/BarChart";\n',
  ).replace("      parts=", '      layer={[\n        { id: "c1", kind: "chart", chart: BarChart, x: 660, y: 200, w: 520, h: 380, data: [{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }] },\n      ]}\n      parts=');

  test("the clip carries its kind, its registry chart and its rows, and reads back", () => {
    const clip = copyClip(FILE, WITH_CHART, "layer.c1");
    expect(clip).toEqual({ kind: "item", noun: "layer", value: { kind: "chart", chart: "bar-chart", x: 660, y: 200, w: 520, h: 380, data: [{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }] } });
    if ("why" in clip) throw new Error(clip.why);
    const f = clipFormats(clip);
    // A spreadsheet takes its rows.
    expect(f.plain).toBe("Q1\t12\nQ2\t18");
    expect(readClip({ json: f.json, plain: f.plain })).toEqual(clip);
    expect(clipCharts(clip)).toEqual(["bar-chart"]);
    // A chart of 100 rows still fits a clip.
    const big = { ...clip, value: { ...(clip as { value: object }).value, data: Array.from({ length: 100 }, (_, i) => ({ label: `R${i}`, value: i })) } };
    expect(readClip({ json: clipFormats(big as Clip).json })).toEqual(big as Clip);
  });

  test("pasted on another slide: the chart and its rows arrive with the chart's import", () => {
    const clip = copyClip(FILE, WITH_CHART, "layer.c1");
    if ("why" in clip) throw new Error(clip.why);
    const out = apply(OTHER, planPaste(FILE, OTHER, "", clip));
    expect(out).toContain('import { BarChart } from "../charts/BarChart";');
    expect(out).toContain('{ id: "c1", kind: "chart", chart: BarChart, x: 660, y: 200, w: 520, h: 380, data: [{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }] }');
  });

  test("a clip from outside naming a chart that is no free chart, or rows that do not fit, pastes nothing", () => {
    for (const value of [
      { kind: "chart", chart: "../../etc/passwd", x: 0, y: 0, w: 400, h: 300, data: [{ label: "A", value: 1 }] },
      { kind: "chart", chart: "bar-chart", x: 0, y: 0, w: 400, h: 300, data: [{ label: "A", value: "<script>" }] },
    ]) {
      const p = planPaste(FILE, OTHER, "", { kind: "item", noun: "layer", value });
      expect(p.ok).toBe(false);
    }
  });

  test("duplicate: a copy beside it, the import written once", () => {
    const out = apply(WITH_CHART, planDuplicate(FILE, WITH_CHART, "layer.c1"));
    expect(out.match(/import \{ BarChart \}/g)?.length).toBe(1);
    expect(out).toContain('{ id: "c2", kind: "chart", chart: BarChart, x: 676, y: 216');
  });
});
