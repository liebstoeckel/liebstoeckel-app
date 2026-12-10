// The walk's pure parts, from captured slides (fixtures/, captures of visx-showcase written by
// the bench's walk/dump-fixtures.ts) and small hand-made captures: no browser.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bleedOf, borderOf, parseColor, parseGradient, radiusPx, translatesOnly } from "./css";
import { runsOf, wordsOf, type InlinePiece } from "./text";
import { bounds, parsePath, primitive, transform } from "./svg";
import { flatten, lineBoxes, planSlide, wordsFrame } from "./plan";
import { textFrame, typeface, walkItems } from "./drawingml";
import type { CapEl, CapTextStyle, Capture, WalkNode, WalkText } from "./types";
import { brandModel } from "../source/brand";
import { nocturne } from "@liebstoeckel/theme";

const fixture = async (name: string): Promise<Capture> => Bun.file(join(import.meta.dir, "fixtures", `${name}.json`)).json();
const texts = (nodes: readonly WalkNode[]) => flatten(nodes).filter((n): n is WalkText => n.kind === "text");
const words = (t: WalkText) => t.paragraphs.map((p) => wordsOf(p.runs)).join("\n\n");

describe("css values", () => {
  test("colours in the forms the browser computes", () => {
    expect(parseColor("rgb(243, 241, 234)")).toEqual({ hex: "F3F1EA", alpha: 1 });
    expect(parseColor("rgba(17, 20, 27, 0.4)")).toEqual({ hex: "11141B", alpha: 0.4 });
    expect(parseColor("transparent")).toEqual({ hex: "000000", alpha: 0 });
    expect(parseColor("#abc")).toEqual({ hex: "AABBCC", alpha: 1 });
    expect(parseColor("color(srgb 1 0 0 / 0.5)")).toEqual({ hex: "FF0000", alpha: 0.5 });
    // oklab white and black, and an oklch with its alpha.
    expect(parseColor("oklab(1 0 0)")?.hex).toBe("FFFFFF");
    expect(parseColor("oklch(0 0 0 / 0.25)")).toEqual({ hex: "000000", alpha: 0.25 });
    expect(parseColor("lab(50 10 10)")).toBeNull();
  });

  test("gradients as the format's: a linear angle from CSS's, a radial centre", () => {
    const g = parseGradient("linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))");
    expect(g).toEqual({ kind: "linear", angle: 90, stops: [{ pos: 0, color: "FF0000", alpha: 1 }, { pos: 1, color: "0000FF", alpha: 1 }] });
    expect((parseGradient("linear-gradient(90deg, rgb(255, 0, 0) 0%, rgba(0, 0, 0, 0) 100%)") as { angle: number }).angle).toBe(0);
    expect((parseGradient("linear-gradient(to right, rgb(255, 0, 0), rgb(0, 255, 0) 30%, rgb(0, 0, 255))") as { stops: Array<{ pos: number }> }).stops.map((s) => s.pos)).toEqual([0, 0.3, 1]);
    expect(parseGradient("radial-gradient(circle at 20% 30%, rgb(1, 2, 3), rgba(0, 0, 0, 0))")).toMatchObject({ kind: "radial", cx: 0.2, cy: 0.3 });
    // Two layers, a repeating gradient or a picture are beyond one fill.
    expect(parseGradient("linear-gradient(red, blue), linear-gradient(red, blue)")).toBeNull();
    expect(parseGradient("repeating-linear-gradient(rgb(1, 1, 1), rgb(2, 2, 2) 10%)")).toBeNull();
    expect(parseGradient('url("x.png")')).toBeNull();
  });

  test("radii, borders, bleeds and transforms", () => {
    expect(radiusPx("16px", 100, 50)).toBe(16);
    expect(radiusPx("50%", 100, 40)).toBe(20);
    expect(radiusPx("8px 4px", 100, 50)).toBeNull();
    const solid = (w: number, color = "rgb(34, 39, 52)") => ({ w, style: "solid", color });
    expect(borderOf([solid(1), solid(1), solid(1), solid(1)])).toEqual({ w: 1, color: { hex: "222734", alpha: 1 } });
    expect(borderOf([solid(0), solid(0), solid(1), solid(0)])).toBe("sides");
    expect(borderOf([{ w: 1, style: "dashed", color: "rgb(0, 0, 0)" }, solid(0), solid(0), solid(0)])).toBeNull();
    expect(borderOf([solid(0), solid(0), solid(0), solid(0)])).toBe("none");
    expect(bleedOf("rgba(0, 0, 0, 0.5) 0px 20px 40px -10px", "none")).toBe(60);
    expect(bleedOf("none", "blur(4px)")).toBe(6);
    expect(translatesOnly("matrix(1, 0, 0, 1, 12, -4)")).toBe(true);
    expect(translatesOnly("matrix(0.97, 0, 0, 0.97, 0, 0)")).toBe(false);
  });
});

const style = (over: Partial<CapTextStyle> = {}): CapTextStyle => ({ family: "Inter", size: 24, weight: 400, italic: false, color: "rgb(0, 0, 0)", transform: "none", letterSpacing: 0, lineHeight: 32, decoration: "none", align: "start", whiteSpace: "normal", opacity: 1, variation: "normal", ...over });
const line = (y: number, x = 0, w = 100) => ({ x, y, w, h: 28 });

describe("text from a captured layout", () => {
  test("a wrap becomes a line break, whitespace collapses, styles make runs", () => {
    const pieces: InlinePiece[] = [
      { kind: "text", segs: [{ text: "\n  Data, in ", box: line(0) }, { text: "motion ", box: line(40) }], style: style() },
      { kind: "text", segs: [{ text: "here", box: line(40, 110) }], style: style({ weight: 700, color: "rgb(255, 0, 0)" }) },
      { kind: "br" },
      { kind: "text", segs: [{ text: "  last  line\n", box: line(80) }], style: style() },
    ];
    const runs = runsOf(pieces);
    expect(runs.map((r) => r.text)).toEqual(["Data, in\nmotion ", "here\n", "last line"]);
    expect(runs[1]).toMatchObject({ bold: true, color: "#FF0000" });
  });

  test("capitals stay the words as written, marked caps; opacity reaches the alpha", () => {
    const runs = runsOf([{ kind: "text", segs: [{ text: "By the numbers", box: line(0) }], style: style({ transform: "uppercase", opacity: 0.5, color: "rgba(0, 0, 0, 0.5)" }) }]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ text: "By the numbers", caps: true, alpha: 0.25 });
  });

  test("preformatted text keeps its spaces and newlines", () => {
    const runs = runsOf([{ kind: "text", segs: [{ text: "  a  b\nc", box: line(0) }], style: style({ whiteSpace: "pre" }) }]);
    expect(runs.map((r) => r.text)).toEqual(["  a  b\nc"]);
  });

  test("a hard newline breaks the line once: Shiki's line spans with newline text between them", () => {
    const pre = style({ whiteSpace: "pre", family: "JetBrains Mono" });
    const pieces: InlinePiece[] = [
      { kind: "text", segs: [{ text: "const a", box: line(0) }], style: pre },
      { kind: "text", segs: [{ text: "\n", box: null }], style: pre },
      { kind: "text", segs: [{ text: "const b", box: line(32) }], style: pre },
      { kind: "text", segs: [{ text: "\n", box: null }], style: pre },
      { kind: "text", segs: [{ text: "const c", box: line(64) }], style: pre },
    ];
    expect(wordsOf(runsOf(pieces))).toBe("const a\nconst b\nconst c");
  });

  test("a single text node with a newline, and blank lines, break once per newline", () => {
    for (const ws of ["pre", "pre-wrap", "break-spaces", "pre-line"]) {
      const one = runsOf([{ kind: "text", segs: [{ text: "a\n", box: line(0) }, { text: "b", box: line(32) }], style: style({ whiteSpace: ws }) }]);
      expect(wordsOf(one)).toBe("a\nb");
      const blank = runsOf([{ kind: "text", segs: [{ text: "a\n\n", box: line(0) }, { text: "b", box: line(64) }], style: style({ whiteSpace: ws }) }]);
      expect(wordsOf(blank)).toBe("a\n\nb");
    }
  });

  test("a pre-wrap line that wraps after a hard break still breaks where it wrapped", () => {
    const runs = runsOf([{ kind: "text", segs: [{ text: "a\n", box: line(0) }, { text: "bbbb ", box: line(32) }, { text: "cccc", box: line(64) }], style: style({ whiteSpace: "pre-wrap" }) }]);
    expect(wordsOf(runs)).toBe("a\nbbbb \ncccc");
  });

  test("a <br> and a soft wrap each break once, as before", () => {
    const br = runsOf([{ kind: "text", segs: [{ text: "a", box: line(0) }], style: style() }, { kind: "br" }, { kind: "text", segs: [{ text: "b", box: line(32) }], style: style() }]);
    expect(wordsOf(br)).toBe("a\nb");
    const wrap = runsOf([{ kind: "text", segs: [{ text: "one ", box: line(0) }, { text: "two", box: line(32) }], style: style() }]);
    expect(wordsOf(wrap)).toBe("one\ntwo");
  });

  test("a block's frame runs from the first line box to the last", () => {
    const lines = lineBoxes([{ kind: "text", segs: [{ text: "one ", box: { x: 10, y: 4, w: 50, h: 24 } }, { text: "two", box: { x: 10, y: 36, w: 80, h: 24 } }], style: style() }]);
    expect(lines).toHaveLength(2);
    // Line height 32 around 24 px glyph boxes: 4 px of leading above the first and below the last.
    expect(wordsFrame(lines, 32)).toEqual({ x: 10, y: 0, w: 80, h: 64 });
  });
});

describe("svg primitives", () => {
  test("paths with relative, short and arc commands become moves, lines and cubics", () => {
    const p = parsePath("M10 10 h20 v5 q 5 5 10 0 a5 5 0 0 1 10 0 Z")!;
    expect(p.map((c) => c.op)).toEqual(["M", "L", "L", "C", "C", "C", "Z"]);
    expect(p[2]).toEqual({ op: "L", p: [30, 15] });
    const last = p[5] as { p: number[] };
    expect(last.p.slice(4).map((v) => Math.round(v * 1000) / 1000)).toEqual([50, 15]);
    expect(parsePath("M 0 0 X 3")).toBeNull();
  });

  test("a transformed circle's bounds", () => {
    const c = transform(primitive("circle", { cx: "10", cy: "10", r: "5" })!, [2, 0, 0, 2, 100, 50]);
    const b = bounds(c);
    expect([b.x, b.y, b.w, b.h].map((v) => Math.round(v))).toEqual([110, 60, 20, 20]);
    expect(primitive("rect", { x: "0", y: "0", width: "0", height: "4" })).toBeNull();
  });
});

describe("the plan of real slides", () => {
  test("an MDX slide: a heading, a paragraph with its marks, and its list as one box with bullets", async () => {
    const nodes = planSlide(await fixture("visx-showcase-07"));
    const t = texts(nodes);
    expect(t.map((x) => x.paragraphs.length)).toEqual([1, 1, 4]);
    expect(words(t[0]!)).toBe("Authoring is just React.");
    expect(t[1]!.paragraphs[0]!.runs.filter((r) => r.bold).map((r) => r.text)).toEqual(["MDX", "TSX"]);
    const list = t[2]!;
    expect(list.paragraphs.every((p) => p.bullet?.char === "▹")).toBe(true);
    expect(list.paragraphs[1]!.runs.find((r) => r.text === "import")?.family).toMatch(/JetBrains Mono/);
    // The inline code pills are shapes behind the list.
    expect(nodes.filter((n) => n.kind === "shape").length).toBe(2);
    expect(flatten(nodes).some((n) => n.kind === "picture")).toBe(false);
  });

  test("a stats slide: each card a group of its box, its words and its chart as a picture", async () => {
    const nodes = planSlide(await fixture("visx-showcase-02"));
    const groups = nodes.filter((n) => n.kind === "group");
    expect(groups).toHaveLength(3);
    for (const g of groups) {
      if (g.kind !== "group") continue;
      expect(g.children.map((k) => k.kind)).toEqual(["shape", "text", "text", "picture"]);
      const [card, , , chart] = g.children;
      expect(card).toMatchObject({ kind: "shape", geom: { kind: "roundRect" }, weight: 1 });
      expect(chart).toMatchObject({ kind: "picture", scope: "tree", why: "chart" });
    }
    expect(texts(nodes).map(words)).toEqual(["By the numbers \u00B7 Q2", "A strong quarter, at a glance.", "Monthly active", "248K", "Avg. session", "6.4 min", "Retention", "92%"]);
    expect(texts(nodes)[0]!.paragraphs[0]!.runs[0]!.caps).toBe(true);
  });

  test("a donut slide: the chart one picture, the legend's words and swatches native", async () => {
    const nodes = planSlide(await fixture("visx-showcase-05"));
    const pics = flatten(nodes).filter((n) => n.kind === "picture");
    expect(pics.map((p) => p.kind === "picture" && p.why)).toEqual(["chart"]);
    expect(texts(nodes).map(words)).toContain("Returning");
    expect(texts(nodes).map(words)).toContain("46%");
  });

  test("a card with a shadow is a picture of its own box; its words stay text", async () => {
    const nodes = planSlide(await fixture("visx-showcase-08"));
    const card = nodes.find((n) => n.kind === "group");
    expect(card?.kind === "group" && card.children[0]).toMatchObject({ kind: "picture", scope: "own", why: "shadow" });
    expect(texts(nodes).map(words)).toContain("main.tsx");
    expect(texts(nodes).find((t) => words(t).includes("Make your"))?.paragraphs[0]!.runs.map((r) => r.text)).toEqual(["Make your\ndata ", "move", "."]);
  });

  test("the same capture plans the same nodes", async () => {
    const cap = await fixture("visx-showcase-02");
    expect(JSON.stringify(planSlide(cap))).toBe(JSON.stringify(planSlide(structuredClone(cap))));
  });
});

describe("a minimal capture", () => {
  const el = (over: Partial<CapEl>): CapEl => ({
    i: 0, parent: null, tag: "div", cls: "", box: { x: 0, y: 0, w: 1280, h: 720 }, content: { x: 0, y: 0, w: 1280, h: 720 }, rects: [], display: "block", position: "static", zIndex: "auto", visible: true, opacity: 1,
    bg: "rgba(0, 0, 0, 0)", bgImage: "none", bgClip: "border-box", border: [0, 1, 2, 3].map(() => ({ w: 0, style: "none", color: "rgb(0, 0, 0)" })) as CapEl["border"], radius: ["0px", "0px", "0px", "0px"],
    shadow: "none", filter: "none", backdrop: "none", blend: "normal", mask: "none", clip: "none", transform: "none", overflow: "visible visible", textShadow: "none", listStyle: "none", markerColor: "", before: "none", after: "none", ...over,
  });

  test("a filter, a canvas or an image make pictures; a circle of a full radius an ellipse", () => {
    const cap: Capture = {
      els: [
        el({}),
        el({ i: 1, parent: 0, box: { x: 10, y: 10, w: 100, h: 100 }, content: { x: 10, y: 10, w: 100, h: 100 }, filter: "blur(2px)", bg: "rgb(255, 0, 0)" }),
        el({ i: 2, parent: 0, tag: "canvas", replaced: true, box: { x: 200, y: 10, w: 50, h: 50 } }),
        el({ i: 3, parent: 0, box: { x: 300, y: 10, w: 40, h: 40 }, bg: "rgb(0, 0, 255)", radius: ["9999px", "9999px", "9999px", "9999px"] }),
      ],
      inline: [],
    };
    const nodes = planSlide(cap);
    expect(nodes.map((n) => (n.kind === "picture" ? `${n.why}:${n.scope}` : n.kind === "shape" ? n.geom.kind : n.kind))).toEqual(["filter:tree", "replaced:canvas:tree", "ellipse"]);
    // The filter's picture takes in what the blur draws beyond the box, on whole pixels.
    expect(nodes[0]!.frame).toEqual({ x: 7, y: 7, w: 106, h: 106 });
  });
});

describe("the items written", () => {
  const brand = brandModel(nocturne);

  test("a theme face by its slot, others by name", () => {
    expect(typeface(brand.fonts.heading, brand)).toBe("+mj-lt");
    expect(typeface(brand.fonts.body, brand)).toBe("+mn-lt");
    expect(typeface("Comic Sans", brand)).toBe("Comic Sans");
  });

  test("one item per top-level node, named for the slide; groups hold their members", async () => {
    const nodes = planSlide(await fixture("visx-showcase-02"));
    for (const p of flatten(nodes)) if (p.kind === "picture") p.png = new Uint8Array([137, 80, 78, 71]);
    const items = walkItems(nodes, "02-stats", brand);
    expect(items.map((i) => i.id)).toEqual(nodes.map((n, k) => `walk.${{ text: "t", shape: "s", picture: "p", group: "g" }[n.kind]}${k + 1}`));
    const g = items.find((i) => i.id.startsWith("walk.g"))!;
    expect(g.part.xml).toStartWith("<p:grpSp ");
    expect(g.part.xml).toContain(`name="lst:02-stats/${g.id}.s1"`);
    expect(g.part.xml).toContain('<a:bodyPr wrap="none"');
    expect(g.part.rels).toHaveLength(1);
    // The brand's text tone is the theme's text colour, not a literal one.
    const title = items[2]!;
    expect(title.part.xml).toContain('<a:schemeClr val="tx1"/>');
    expect(title.part.xml).toContain('typeface="+mj-lt"');
    // The same nodes write the same XML.
    expect(walkItems(nodes, "02-stats", brand).map((i) => i.part.xml)).toEqual(items.map((i) => i.part.xml));
  });

  test("a wrapped line keeps its break; the box is wider on the side its lines grow to", () => {
    const t: WalkText = { kind: "text", el: 1, frame: { x: 100, y: 50, w: 200, h: 64 }, paragraphs: [{ runs: [{ text: "one\ntwo", family: "Inter", size: 24, bold: false, italic: false, caps: false, color: "#000000", alpha: 1, spacing: 0, underline: false, strike: false }] }], align: "ctr", lineHeight: 32, size: 24, family: "Inter" };
    expect(textFrame(t)).toEqual({ x: 97, y: 50, w: 206, h: 64 });
    const [item] = walkItems([t], "s", brand);
    expect(item!.part.xml).toContain("<a:t>one</a:t></a:r><a:br>");
    expect(item!.part.xml).toContain('algn="ctr"');
    expect(item!.part.xml).toContain('<a:spcPts val="2400"/>');
  });
});
