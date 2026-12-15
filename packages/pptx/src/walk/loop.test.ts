// The loop's pure parts: the region choice on diffs (hand-made, and captured from real slides
// in a full loop over the corpus), the rules' features, derivation and application, the
// native share, the self-check's drawing, its comparison and the loop itself on a measure
// handed in. No browser.
import { BRAND } from "../fixtures/model";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writePng } from "../import/png";
import { checkSlide, compare, nativeShare, pictureArea, resize, rgba, type CheckPage, type Measured } from "./check";
import { echoHtml } from "./echo";
import { pictureReason, walkReport } from "./export";
import { planSlide } from "./plan";
import { askFor, CELL, cellCounts, chooseStep, H, MIN_CELL, nativeDiff, nodeAt, placed, regions, replaceWithPicture, W } from "./region";
import { deriveRules, features, familyKey, ruledPictures, RULES, rulesJson, sizeBucket, type NodeOutcome, type Rules } from "./rules";
import type { Box, Capture, WalkGroup, WalkNode, WalkPicture, WalkShape, WalkText } from "./types";
import { isPictureReason } from "../report";

/** A mask as the captured diffs hold it: one bit per pixel, deflated, base64. */
function packMask(mask: Uint8Array): string {
  const bits = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) if (mask[i]) bits[i >> 3]! |= 1 << (i & 7);
  return Buffer.from(Bun.deflateSync(bits)).toString("base64");
}

function unpackMask(text: string): Uint8Array {
  const bits = Bun.inflateSync(Buffer.from(text, "base64"));
  const out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = (bits[i >> 3]! >> (i & 7)) & 1;
  return out;
}

const text = (el: number, frame: Box, words = "Some words here", over: Partial<WalkText> = {}): WalkText => ({
  kind: "text",
  el,
  frame,
  paragraphs: [{ runs: [{ text: words, family: "Hanken Grotesk Variable", size: 24, bold: false, italic: false, caps: false, color: "#FFFFFF", alpha: 1, spacing: 0, underline: false, strike: false }] }],
  align: "l",
  lineHeight: 32,
  size: 24,
  family: "Hanken Grotesk Variable",
  ...over,
});
const shape = (el: number, frame: Box, over: Partial<WalkShape> = {}): WalkShape => ({ kind: "shape", el, frame, geom: { kind: "rect" }, fill: { kind: "solid", color: "222734", alpha: 1 }, stroke: { kind: "none" }, weight: 0, ...over });
const picture = (el: number, frame: Box): WalkPicture => ({ kind: "picture", el, frame, scope: "tree", why: "chart" });
const group = (el: number, children: WalkNode[]): WalkGroup => {
  const x = Math.min(...children.map((c) => c.frame.x));
  const y = Math.min(...children.map((c) => c.frame.y));
  return { kind: "group", el, frame: { x, y, w: Math.max(...children.map((c) => c.frame.x + c.frame.w)) - x, h: Math.max(...children.map((c) => c.frame.y + c.frame.h)) - y }, children };
};

/** A mask with the boxes' pixels set (every `every`th pixel, to stay sparse like a real diff). */
function maskOf(boxes: Box[], every = 1): Uint8Array {
  const m = new Uint8Array(W * H);
  for (const b of boxes) for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if ((x + y) % every === 0) m[y * W + x] = 1;
  return m;
}

describe("regions of a diff", () => {
  test("touching cells form one region; specks below the minimum do not count; the worst first", () => {
    const m = maskOf([
      { x: 100, y: 100, w: 40, h: 20 }, // 800 px over 3x2 cells
      { x: 600, y: 400, w: 64, h: 32 }, // 2048 px: the worst
    ]);
    m[700 * W + 1000] = 1; // a speck: one pixel in a cell
    const rs = regions(cellCounts(m));
    expect(rs.map((r) => r.sum)).toEqual([2048, 800]);
    expect(rs[0]!.box).toEqual({ x: 592, y: 400, w: 80, h: 32 });
    expect(rs[1]!.cells.length).toBe(6);
    expect(cellCounts(m)[Math.floor(700 / CELL) * (W / CELL) + Math.floor(1000 / CELL)]).toBeLessThan(MIN_CELL);
  });

  test("pixels a picture draws in front are left out; a native node in front of a picture keeps them", () => {
    const pic = picture(5, { x: 0, y: 0, w: 400, h: 400 });
    const over = text(6, { x: 50, y: 50, w: 100, h: 40 });
    const m = maskOf([{ x: 0, y: 0, w: 400, h: 400 }]);
    const native = nativeDiff(m, [pic, over]);
    // Only the text box's frame (with its slack and 2 px) is left.
    const kept = native.reduce((n, v) => n + v, 0);
    expect(kept).toBeGreaterThan(100 * 40);
    expect(kept).toBeLessThan(120 * 50);
    expect(nativeDiff(m, [over, pic]).reduce((n, v) => n + v, 0)).toBe(0);
  });
});

describe("the step", () => {
  test("the smallest node holding half the worst region: the words, not the card around them", () => {
    const card = group(10, [shape(10, { x: 80, y: 80, w: 500, h: 300 }), text(11, { x: 120, y: 120, w: 300, h: 40 }, "A card title")]);
    const nodes: WalkNode[] = [text(2, { x: 80, y: 500, w: 400, h: 40 }), card];
    const step = chooseStep(nodes, maskOf([{ x: 125, y: 125, w: 280, h: 30 }], 3));
    expect(step).toMatchObject({ path: [1, 1], kind: "text", el: 11 });
  });

  test("a difference the words do not explain (the card's fill) turns the card's shape", () => {
    const card = group(10, [shape(10, { x: 80, y: 80, w: 500, h: 300 }), text(11, { x: 120, y: 120, w: 300, h: 40 })]);
    const step = chooseStep([card], maskOf([{ x: 90, y: 200, w: 480, h: 160 }], 2));
    expect(step).toMatchObject({ path: [0, 0], kind: "shape" });
  });

  test("no node holds half: the one holding most; ties to the smaller frame, then the first drawn", () => {
    const a = text(1, { x: 100, y: 100, w: 200, h: 40 });
    const b = text(2, { x: 100, y: 150, w: 200, h: 40 });
    const c = text(3, { x: 100, y: 200, w: 200, h: 40 });
    // One region over all three lines, a bit more in the middle one.
    const m = maskOf([{ x: 110, y: 110, w: 180, h: 20 }, { x: 110, y: 158, w: 180, h: 24 }, { x: 110, y: 210, w: 180, h: 20 }]);
    expect(chooseStep([a, b, c], m)).toMatchObject({ path: [1] });
    expect(chooseStep([a, b, c], maskOf([{ x: 110, y: 110, w: 180, h: 20 }, { x: 110, y: 210, w: 180, h: 20 }]))).toMatchObject({ path: [0] });
  });

  test("a region no native node touches (the backdrop) is passed over; none left is the floor", () => {
    const t = text(1, { x: 100, y: 100, w: 200, h: 40 });
    const backdrop = { x: 900, y: 500, w: 300, h: 200 };
    expect(chooseStep([t], maskOf([backdrop, { x: 110, y: 110, w: 50, h: 20 }]))).toMatchObject({ path: [0] });
    expect(chooseStep([t], maskOf([backdrop]))).toBeNull();
    expect(chooseStep([picture(1, { x: 0, y: 0, w: 1280, h: 720 })], maskOf([backdrop]))).toBeNull();
  });

  test("the same diff and nodes give the same step", () => {
    const nodes: WalkNode[] = [text(1, { x: 100, y: 100, w: 200, h: 40 }), shape(2, { x: 400, y: 100, w: 200, h: 200 })];
    const m = maskOf([{ x: 100, y: 100, w: 600, h: 200 }], 5);
    expect(JSON.stringify(chooseStep(nodes, m))).toBe(JSON.stringify(chooseStep(nodes, m)));
  });
});

describe("turning a node into a picture", () => {
  test("a shape's siblings drawn by the same element go with it", () => {
    const sides = [shape(4, { x: 0, y: 0, w: 100, h: 2 }), text(9, { x: 10, y: 10, w: 50, h: 20 }), shape(4, { x: 0, y: 98, w: 100, h: 2 })];
    const nodes: WalkNode[] = [group(4, sides)];
    const pic = picture(4, { x: 0, y: 0, w: 100, h: 100 });
    const r = replaceWithPicture(nodes, [0, 2], pic);
    expect((r.nodes[0] as WalkGroup).children.map((c) => c.kind)).toEqual(["text", "picture"]);
    expect(r.replaced).toHaveLength(2);
    expect(nodeAt(r.nodes, [0, 1])).toBe(pic);
  });

  test("what the browser draws: words alone, an SVG element with what is below it, a box's own fill, a group whole", () => {
    const t = text(3, { x: 100, y: 100, w: 200, h: 40 });
    expect(askFor(t, { flow: () => [4, 5] })).toMatchObject({ el: 3, scope: "text", flow: [4, 5] });
    const s = shape(8, { x: 10, y: 10, w: 20, h: 20 }, { stroke: { kind: "solid", color: "FFFFFF", alpha: 1 }, weight: 4 });
    expect(askFor(s, { inSvg: () => true })).toMatchObject({ el: 8, scope: "tree", frame: { x: 7, y: 7, w: 26, h: 26 } });
    expect(askFor(s, { inSvg: () => false, sameEl: [{ x: 10, y: 60, w: 20, h: 2 }] })).toMatchObject({ scope: "own", frame: { x: 7, y: 7, w: 26, h: 56 } });
    expect(askFor(group(2, [t]))).toMatchObject({ el: 2, scope: "tree" });
  });
});

describe("rules", () => {
  test("a node's features: kind, font, size, marks, a shape's geometry and paint", () => {
    expect(familyKey('"Fraunces Variable"')).toBe("Fraunces");
    expect([sizeBucket(12), sizeBucket(16), sizeBucket(40), sizeBucket(120)]).toEqual(["lt16", "16-31", "32-63", "64+"]);
    const t = text(1, { x: 0, y: 0, w: 10, h: 10 });
    t.paragraphs[0]!.runs[0]!.caps = true;
    t.paragraphs[0]!.runs[0]!.spacing = 2;
    expect(features(t)).toEqual(["text", "text/caps", "text/font:Hanken Grotesk", "text/size:16-31", "text/spacing"]);
    expect(features(shape(1, { x: 0, y: 0, w: 1, h: 1 }, { geom: { kind: "roundRect", radius: 4 }, fill: { kind: "linear", angle: 90, stops: [{ pos: 0, color: "000000", alpha: 0.5 }, { pos: 1, color: "000000", alpha: 1 }] } }))).toEqual(["shape", "shape/geom:roundRect", "shape/fill:linear", "shape/translucent"]);
    expect(features(group(1, [t]))).toEqual(["group"]);
    expect(features(picture(1, { x: 0, y: 0, w: 1, h: 1 }))).toEqual([]);
  });

  const outcomes: NodeOutcome[] = [
    { features: ["text", "text/font:Fraunces"], outcome: "picture" },
    { features: ["text", "text/font:Fraunces"], outcome: "picture" },
    { features: ["text", "text/font:Fraunces"], outcome: "native" },
    { features: ["text", "text/font:Hanken Grotesk"], outcome: "native" },
    { features: ["text", "text/font:Hanken Grotesk"], outcome: "picture" },
    { features: ["text", "text/font:Hanken Grotesk"], outcome: "native" },
    { features: ["shape", "shape/geom:rect"], outcome: "floor" },
    { features: ["shape", "shape/geom:rect"], outcome: "absorbed" },
    { features: ["group"], outcome: "picture" },
  ];
  const corpus = { decks: ["b", "a"], slides: 3, threshold: 0.015 };

  test("a feature goes to a picture when the loop turned more than half its nodes, and at least two", () => {
    const r = deriveRules(outcomes, corpus);
    expect(r.rules.map((x) => `${x.feature}:${x.rule}`)).toEqual(["group:native", "shape:native", "shape/geom:rect:native", "text:native", "text/font:Fraunces:picture", "text/font:Hanken Grotesk:native"]);
    expect(r.rules.find((x) => x.feature === "shape")).toMatchObject({ native: 0, picture: 0, absorbed: 1, floor: 1 });
    expect(r.corpus.decks).toEqual(["a", "b"]);
  });

  test("the same outcomes give the same bytes, in any order", () => {
    expect(rulesJson(deriveRules([...outcomes].reverse(), { ...corpus, decks: ["a", "b"] }))).toBe(rulesJson(deriveRules(outcomes, corpus)));
  });

  test("applied: a group by its rule whole, its children not asked; leaves by any feature", () => {
    const rules: Rules = { corpus, rules: [{ feature: "group", rule: "picture", native: 0, picture: 3, absorbed: 0, floor: 0 }, { feature: "text/font:Fraunces", rule: "picture", native: 0, picture: 2, absorbed: 0, floor: 0 }, { feature: "text", rule: "native", native: 9, picture: 1, absorbed: 0, floor: 0 }] };
    const fr = text(3, { x: 0, y: 0, w: 10, h: 10 }, "Title", { family: "Fraunces Variable" });
    fr.paragraphs[0]!.runs[0]!.family = "Fraunces Variable";
    const nodes: WalkNode[] = [text(1, { x: 0, y: 0, w: 10, h: 10 }), group(2, [fr, text(4, { x: 0, y: 0, w: 1, h: 1 })]), fr];
    expect(ruledPictures(nodes, rules)).toEqual([{ path: [1], feature: "group" }, { path: [2], feature: "text/font:Fraunces" }]);
    expect(ruledPictures(nodes, { corpus, rules: [] })).toEqual([]);
  });
});

describe("native share", () => {
  test("words, shapes and the area no picture covers; the floor keeps none", () => {
    const initial: WalkNode[] = [text(1, { x: 0, y: 0, w: 100, h: 40 }, "one two three"), shape(2, { x: 0, y: 0, w: 10, h: 10 }), text(3, { x: 0, y: 100, w: 10, h: 10 }, "four")];
    const final: WalkNode[] = [initial[0]!, initial[1]!, picture(3, { x: 0, y: 0, w: 640, h: 720 })];
    expect(pictureArea(final)).toBe(0.5);
    expect(nativeShare(initial, final)).toEqual({ words: 3, wordsTotal: 4, shapes: 1, shapesTotal: 1, area: 0.5 });
    expect(nativeShare(initial, null)).toEqual({ words: 0, wordsTotal: 4, shapes: 0, shapesTotal: 1, area: 0 });
  });
});

describe("the self-check's drawing", () => {
  test("words at the file's weights, its frame, escaped; shapes as SVG with their paint; pictures as images", () => {
    const t = text(1, { x: 100, y: 50, w: 200, h: 32 }, "a < b & c");
    t.paragraphs[0]!.runs[0]!.bold = true;
    const html = echoHtml([t, shape(2, { x: 0, y: 0, w: 10, h: 10 }, { geom: { kind: "roundRect", radius: 3 }, fill: { kind: "linear", angle: 90, stops: [{ pos: 0, color: "FF0000", alpha: 1 }, { pos: 1, color: "0000FF", alpha: 0.5 }] } }), { ...picture(3, { x: 5, y: 5, w: 2, h: 2 }), png: new Uint8Array([1, 2, 3]) }]);
    expect(html).toContain("a &lt; b &amp; c");
    expect(html).toContain("font-weight:700");
    expect(html).toContain("left:100px;top:50px;width:206px");
    expect(html).toContain('<linearGradient id="e2f" x1="0.5" y1="0" x2="0.5" y2="1">');
    expect(html).toContain('rx="3"');
    expect(html).toContain("data:image/png;base64,AQID");
  });
});

describe("captured diffs", () => {
  test("a mask packs and unpacks", () => {
    const m = maskOf([{ x: 3, y: 4, w: 50, h: 7 }], 2);
    expect(unpackMask(packMask(m))).toEqual(m);
  });

  const captured = (name: string) => join(import.meta.dir, "fixtures", "diffs", `${name}.json`);
  const load = async (name: string) => (await Bun.file(captured(name)).json()) as { ratio: number; capture: Capture; diff: string };

  // The steps the full loop took on these slides in the corpus run: the display heading, set in
  // Fraunces with an italic word, which DeckCraft draws wider.
  test("the title slide: the heading's words, all of the worst region", async () => {
    const f = await load("visx-showcase-01");
    const nodes = planSlide(f.capture);
    const step = chooseStep(nodes, unpackMask(f.diff))!;
    expect(step).toMatchObject({ path: [3], kind: "text", region: { x: 96, y: 224, w: 512, h: 224 } });
    expect(step.covered).toBe(step.regionPixels);
    expect((nodeAt(nodes, step.path) as WalkText).paragraphs[0]!.runs.map((r) => r.text)).toEqual(["Data,\nin ", "motion", "."]);
  });

  test("the closing slide: the heading, holding most of a region that reaches past it", async () => {
    const f = await load("visx-showcase-08");
    const nodes = planSlide(f.capture);
    const step = chooseStep(nodes, unpackMask(f.diff))!;
    expect(step).toMatchObject({ path: [2], kind: "text", el: 6 });
    expect(step.covered / step.regionPixels).toBeGreaterThan(0.5);
    expect(step.covered).toBeLessThan(step.regionPixels);
    expect(features(nodeAt(nodes, step.path))).toContain("text/italic");
  });
});

describe("the shipped rules", () => {
  test("a rule decided by hand keeps its counts and says why", () => {
    const outcomes: NodeOutcome[] = [
      { features: ["text", "text/italic"], outcome: "picture" },
      { features: ["text", "text/italic"], outcome: "picture" },
    ];
    const r = deriveRules(outcomes, { decks: ["a"], slides: 1, threshold: 0.015 }, [{ feature: "text/italic", rule: "native", why: "checked by hand" }]);
    expect(r.rules.find((x) => x.feature === "text/italic")).toEqual({ feature: "text/italic", rule: "native", native: 0, picture: 2, absorbed: 0, floor: 0, override: "checked by hand" });
    expect(r.rules.find((x) => x.feature === "text")).not.toHaveProperty("override");
  });

  test("rules.json is the bytes rulesJson writes, and text/italic stays native", () => {
    // A Windows checkout may turn the committed file's line ends into CRLF; the bytes compared are LF.
    expect(rulesJson(RULES)).toBe(readFileSync(join(import.meta.dir, "rules.json"), "utf8").replace(/\r\n/g, "\n"));
    const italic = RULES.rules.find((r) => r.feature === "text/italic")!;
    expect(italic.rule).toBe("native");
    expect(italic.override).toContain("PowerPoint");
    for (const r of RULES.rules) expect(isPictureReason(pictureReason(`rule:${r.feature}`))).toBe(true);
  });
});

describe("picture reasons in the report", () => {
  test("charts, the self-check, a rule's feature and a kind the file cannot hold", () => {
    expect(pictureReason("chart")).toBe("chart");
    expect(pictureReason("self-check")).toBe("self-check");
    expect(pictureReason("rule:text/italic")).toBe("rule:text-italic");
    expect(pictureReason("rule:text/font:JetBrains Mono")).toBe("rule:text-font-jetbrains-mono");
    expect(pictureReason("replaced:img")).toBe("rule:replaced-img");
    expect(pictureReason("filter")).toBe("rule:filter");
  });
});

/** A flat 1280x720 RGBA picture of one colour, with `boxes` in another. */
function flat(color: [number, number, number], boxes: Box[] = [], other: [number, number, number] = [255, 0, 255]) {
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...color, 255], i * 4);
  for (const b of boxes) for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) data.set([...other, 255], (y * W + x) * 4);
  return { width: W, height: H, channels: 4, data };
}

describe("the self-check's comparison", () => {
  test("the share of differing pixels and where they are", () => {
    const a = flat([20, 20, 30]);
    const b = flat([20, 20, 30], [{ x: 100, y: 100, w: 64, h: 36 }]);
    const m = compare(a, b);
    expect(m.mask.reduce((n, v) => n + v, 0)).toBeGreaterThan(64 * 36 * 0.9);
    expect(m.ratio).toBeCloseTo(m.mask.reduce((n, v) => n + v, 0) / (W * H), 6);
    expect(compare(a, flat([20, 20, 30])).ratio).toBe(0);
  });

  test("a 2x screenshot read and halved to the slide's size", () => {
    const big = { width: 4, height: 2, channels: 3, data: new Uint8Array([0, 0, 0, 100, 100, 100, 10, 20, 30, 10, 20, 30, 0, 0, 0, 100, 100, 100, 10, 20, 30, 10, 20, 30]) };
    const r = rgba(writePng(big));
    expect(r.channels).toBe(4);
    expect([...resize(r, 2, 1).data]).toEqual([50, 50, 50, 255, 10, 20, 30, 255]);
  });
});

describe("the loop on a measure handed in", () => {
  const page = { draw: async () => new Uint8Array([1]), check: {} as CheckPage };
  // The slide's frame and three block elements in it.
  const cap = { els: [0, 1, 2, 3].map((i) => ({ i, parent: i ? 0 : null, tag: "div", display: "block", opacity: 1 })), inline: [] } as unknown as Capture;

  test("the rules first, then the worst region's node until the slide passes", async () => {
    const title = text(1, { x: 100, y: 100, w: 400, h: 60 }, "A big title");
    title.paragraphs[0]!.runs[0]!.italic = true;
    const body = text(2, { x: 100, y: 300, w: 400, h: 40 }, "Some body words");
    const box = shape(3, { x: 600, y: 100, w: 200, h: 200 });
    const rules: Rules = { corpus: { decks: [], slides: 0, threshold: 0.015 }, rules: [{ feature: "text/italic", rule: "picture", native: 0, picture: 4, absorbed: 0, floor: 0 }] };
    // The body's words differ until they are a picture.
    const measure = async (_i: number, nodes: readonly WalkNode[]): Promise<Measured> => {
      const native = placed(nodes).some((p) => p.node === body);
      const mask = native ? maskOf([{ x: 100, y: 300, w: 400, h: 40 }]) : new Uint8Array(W * H);
      return { ratio: mask.reduce((n, v) => n + v, 0) / (W * H), mask };
    };
    const r = await checkSlide(0, cap, [title, body, box], page, { rules, measure });
    expect(r.log.ruled).toEqual([{ path: "0", kind: "text", feature: "text/italic" }]);
    expect(r.log.steps.map((s) => s.path)).toEqual(["1"]);
    expect(r.log.pass).toBe(true);
    expect(r.nodes!.map((n) => (n.kind === "picture" ? n.why : n.kind))).toEqual(["rule:text/italic", "self-check", "shape"]);
    expect(r.log.share).toEqual({ words: 0, wordsTotal: 6, shapes: 1, shapesTotal: 1, area: r.log.share.area });
    expect(r.log.nodes.map((n) => n.outcome)).toEqual(["picture", "picture", "native"]);
    // The report says the same: no native words, both pictures with their reasons.
    const rep = walkReport(r.nodes!, cap, BRAND, [title, body, box]);
    expect(rep.share.words).toBe(0);
    expect(rep.pictures.map((p) => p.reason)).toEqual(["rule:text-italic", "self-check"]);
  });

  test("a difference nothing native explains is the floor; so is running out of steps", async () => {
    const t = text(1, { x: 100, y: 100, w: 200, h: 40 });
    const backdrop = async (): Promise<Measured> => ({ ratio: 0.2, mask: maskOf([{ x: 900, y: 500, w: 300, h: 200 }]) });
    const r = await checkSlide(0, cap, [t], page, { rules: null, measure: backdrop });
    expect(r.nodes).toBeNull();
    expect(r.log).toMatchObject({ pass: false, floor: "no-region", steps: [] });
    expect(r.log.share).toEqual({ words: 0, wordsTotal: 3, shapes: 0, shapesTotal: 0, area: 0 });
    expect(r.log.nodes.map((n) => n.outcome)).toEqual(["floor"]);
    const always = async (): Promise<Measured> => ({ ratio: 0.2, mask: maskOf([{ x: 100, y: 100, w: 200, h: 40 }]) });
    const s = await checkSlide(0, cap, [t], page, { rules: null, measure: always, maxSteps: 0 });
    expect(s.log.floor).toBe("steps");
  });
});
