import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import { planDrag } from "../page-ops";
import { readLayoutChange } from "../messages";
import { cleanLayerItem, deckPicture, keepOnCanvas, LAYER_WORDS, layerView, ORDER_LAYER_WORDS, planLayerPaste, readLayer, type LayerOrder } from "./layer";
import { planOp, planOps, type Op } from "./ops";

const TSX = "slides/s.tsx";
const MDX = "slides/m.mdx";

const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";

export default function S() {
  return (
    <BulletsSlide
      title="Plan"
      bullets={["One", "Two"]}
    />
  );
}
`;

const ONE_LINE = `import { QuoteSlide } from "@liebstoeckel/components";

export default function S() {
  return <QuoteSlide quote="Less is more" />;
}
`;

const PROSE = `# Notes

Some words.
`;

/** Apply a planned change; its inverse gives the file back byte for byte. */
function run(file: string, src: string, ops: Op | Op[]): { text: string; selection: unknown } {
  const p = Array.isArray(ops) ? planOps(file, src, ops) : planOp(file, src, ops);
  if (!p.ok) throw new Error(p.words);
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("splices do not fit");
  const back = applySplices(r.text, r.inverse);
  expect(back.ok && back.text).toBe(src);
  const doc = readLayer(file, r.text);
  expect(doc && "why" in doc ? doc.why : null).toBeNull();
  return { text: r.text, selection: p.selection };
}
const refusal = (file: string, src: string, op: Op) => {
  const p = planOp(file, src, op);
  return p.ok ? null : p.words;
};
const items = (file: string, src: string) => {
  const d = readLayer(file, src);
  if (!d || "why" in d) throw new Error("no layer");
  return d.items;
};

const TEXT = { kind: "text", x: 480, y: 320, w: 320, text: "Text" };
const RECT = { kind: "shape", shape: "rect", x: 100, y: 100, w: 200, h: 120 };

describe("insert", () => {
  test("into a layout slide without the prop: the prop is written, one item per line", () => {
    const { text, selection } = run(TSX, BULLETS, { op: "insert", list: "layer", value: TEXT });
    expect(text).toContain(`      bullets={["One", "Two"]}\n      layer={[\n        { id: "t1", kind: "text", x: 480, y: 320, w: 320, text: "Text" },\n      ]}\n    />`);
    expect(selection).toEqual({ path: "layer.t1", text: { from: 0, to: 4, expect: "Text" } });
  });

  test("into a one-line layout element", () => {
    const { text } = run(TSX, ONE_LINE, { op: "insert", list: "layer", value: RECT });
    expect(text).toContain(`<QuoteSlide quote="Less is more" layer={[\n    { id: "s1", kind: "shape", shape: "rect", x: 100, y: 100, w: 200, h: 120 },\n  ]} />`);
  });

  test("into an MDX slide without the block: one Layer block at the end", () => {
    const { text } = run(MDX, PROSE, { op: "insert", list: "layer", value: TEXT });
    expect(text).toBe(`# Notes\n\nSome words.\n\n<Layer items={[\n  { id: "t1", kind: "text", x: 480, y: 320, w: 320, text: "Text" },\n]} />\n`);
    expect(items(MDX, text).map((i) => i.id)).toEqual(["t1"]);
  });

  test("ids are unique and short, by kind", () => {
    let src = BULLETS;
    for (const v of [TEXT, TEXT, RECT, { kind: "shape", shape: "arrow", x: 10, y: 10, w: -50, h: 40 }]) src = run(TSX, src, { op: "insert", list: "layer", value: v }).text;
    expect(items(TSX, src).map((i) => i.id)).toEqual(["t1", "t2", "s1", "a1"]);
    // Each new item on a line of its own.
    expect(src.split("\n").filter((l) => l.includes("kind:")).length).toBe(4);
  });

  test("a picture is imported and named by its binding", () => {
    const { text } = run(TSX, BULLETS, { op: "insert", list: "layer", value: { kind: "image", src: "assets/team-photo.webp", alt: "The team", x: 900, y: 80, w: 240 } });
    expect(text).toContain(`import teamPhoto from "../assets/team-photo.webp";`);
    expect(text).toContain(`{ id: "p1", kind: "image", x: 900, y: 80, w: 240, src: teamPhoto, alt: "The team" }`);
    const [p] = items(TSX, text);
    expect(p!.src).toEqual({ ident: "teamPhoto", path: "assets/team-photo.webp" });
  });

  test("a picture from outside the deck is refused", () => {
    for (const src of ["../../secret.png", "/abs/x.png", "assets/x.svg", "https://example.com/x.png", "assets/x png.png", "./assets/x.png", "data:image/png;base64,AAAA"]) {
      expect(deckPicture(src)).toBeNull();
      expect(refusal(TSX, BULLETS, { op: "insert", list: "layer", value: { kind: "image", src, x: 0, y: 0, w: 100 } })).not.toBeNull();
    }
  });

  test("values outside the closed sets never reach the file", () => {
    expect(cleanLayerItem({ kind: "script", x: 1 })).toBeNull();
    expect(cleanLayerItem({ kind: "shape", shape: "star", x: 1, y: 1, w: 10 })).toBeNull();
    const c = cleanLayerItem({ kind: "shape", shape: "rect", x: Number.NaN, y: Infinity, w: 1e9, fill: "#ff0000", stroke: "accent", onclick: "x()" })!;
    expect(c.fields).toEqual({ shape: "rect", x: 0, y: 0, w: 2560, stroke: "accent" });
    const t = cleanLayerItem({ kind: "text", text: "a\u0000b c", tone: "red", align: "middle", bold: "yes" })!;
    expect(t.fields).toEqual({ x: 0, y: 0, w: 400, text: "abc" });
  });

  test("an item placed off the canvas is brought back to keep 8 px on it", () => {
    const { text } = run(TSX, BULLETS, { op: "insert", list: "layer", value: { ...RECT, x: 5000, y: -900 } });
    expect(text).toContain(`x: 1272, y: -112`);
    expect(keepOnCanvas("shape", "arrow", { x: -500, y: 100, w: 100, h: 0 })).toEqual({ x: -92, y: 100 });
    expect(keepOnCanvas("shape", "arrow", { x: 1400, y: 100, w: -300, h: 0 })).toEqual({ x: 1400, y: 100 });
    expect(keepOnCanvas("shape", "arrow", { x: 1700, y: 100, w: -300, h: 0 })).toEqual({ x: 1572, y: 100 });
  });
});

const WITH = (layer: string) => BULLETS.replace(`      bullets={["One", "Two"]}\n`, `      bullets={["One", "Two"]}\n      layer={[\n${layer}      ]}\n`);
const L3 = WITH(`        { id: "s1", kind: "shape", shape: "rect", x: 100, y: 100, w: 200, h: 120 },\n        { id: "t1", kind: "text", x: 120, y: 130, w: 160, text: "**Hi** there" },\n        { id: "a1", kind: "shape", shape: "arrow", x: 400, y: 300, w: 120, h: -40 },\n`);

describe("move, remove, set", () => {
  test("order: to the front and to the back, one line each", () => {
    const front = run(TSX, L3, { op: "move", path: "layer.s1", to: { list: "layer", index: 2 } }).text;
    expect(items(TSX, front).map((i) => i.id)).toEqual(["t1", "a1", "s1"]);
    const back = run(TSX, L3, { op: "move", path: "layer.a1", to: { list: "layer", index: 0 } }).text;
    expect(items(TSX, back).map((i) => i.id)).toEqual(["a1", "s1", "t1"]);
  });

  test("one order across three groups: behind the content, the content, in front", () => {
    const order = (src: string, id: string, to: LayerOrder) => run(TSX, src, { op: "order", path: `layer.${id}`, to }).text;
    const seen = (src: string) => items(TSX, src).map((i) => `${i.id}${i.value.behind === true ? "<" : ""}`);
    const changed = (a: string, b: string) => {
      const la = a.split("\n");
      const lb = b.split("\n");
      return la.map((l, k) => (l === lb[k] ? null : k)).filter((k) => k !== null);
    };
    // Send backward from the front-most group's first item: it goes behind the content, one field on its own line.
    const s1b = order(L3, "s1", "backward");
    expect(seen(s1b)).toEqual(["s1<", "t1", "a1"]);
    expect(changed(L3, s1b)).toHaveLength(1);
    expect(s1b).toContain('{ id: "s1", kind: "shape", shape: "rect", x: 100, y: 100, w: 200, h: 120, behind: true },');
    // Bring forward from the last item behind: back in front, the same line again.
    expect(order(s1b, "s1", "forward")).toBe(L3);
    // To back from the front: behind and first.
    const a1 = order(L3, "a1", "back");
    expect(seen(a1)).toEqual(["a1<", "s1", "t1"]);
    // Within the group behind; then to the front from behind.
    const two = order(a1, "s1", "backward");
    expect(seen(two)).toEqual(["a1<", "s1<", "t1"]);
    expect(seen(order(two, "s1", "backward"))).toEqual(["s1<", "a1<", "t1"]);
    expect(seen(order(two, "a1", "front"))).toEqual(["s1<", "t1", "a1"]);
    // The ends say so.
    const why = (src: string, id: string, to: LayerOrder) => refusal(TSX, src, { op: "order", path: `layer.${id}`, to } as Op);
    expect(why(two, "a1", "back")).toBe(ORDER_LAYER_WORDS.back);
    expect(why(two, "a1", "backward")).toBe(ORDER_LAYER_WORDS.back);
    expect(why(L3, "a1", "forward")).toBe(ORDER_LAYER_WORDS.front);
    expect(why(L3, "a1", "front")).toBe(ORDER_LAYER_WORDS.front);
    // The view says what each step does now.
    const doc = readLayer(TSX, two);
    if (!doc || "why" in doc) throw new Error("no layer");
    expect(layerView(doc, "layer.a1", two)!.order).toEqual({ forward: null, backward: ORDER_LAYER_WORDS.back, front: null, back: ORDER_LAYER_WORDS.back });
    expect(layerView(doc, "layer.t1", two)!.order).toEqual({ forward: ORDER_LAYER_WORDS.front, backward: null, front: ORDER_LAYER_WORDS.front, back: null });
    expect(layerView(doc, "layer.s1", two)!.behind).toBe(true);
  });

  test("a list that does not put the items behind first is read as the person sees it, and written so when an item moves", () => {
    const odd = WITH(`        { id: "t1", kind: "text", x: 120, y: 130, w: 160, text: "Hi" },
        { id: "s1", kind: "shape", shape: "rect", x: 100, y: 100, w: 200, h: 120, behind: true },
`);
    const text = run(TSX, odd, { op: "order", path: "layer.t1", to: "backward" } as Op).text;
    expect(items(TSX, text).map((i) => `${i.id}${i.value.behind === true ? "<" : ""}`)).toEqual(["s1<", "t1<"]);
  });

  test("nothing goes behind on an MDX slide, nor under a picture that fills a title slide", () => {
    const mdx = `${PROSE}\n<Layer items={[\n  { id: "t1", kind: "text", x: 0, y: 0, w: 100, text: "a" },\n]} />\n`;
    expect(refusal(MDX, mdx, { op: "order", path: "layer.t1", to: "back" } as Op)).toBe(ORDER_LAYER_WORDS.mdx);
    expect(refusal(MDX, mdx, { op: "order", path: "layer.t1", to: "backward" } as Op)).toBe(ORDER_LAYER_WORDS.mdx);
    const cover = `import { TitleSlide } from "@liebstoeckel/components";\nimport p from "../assets/p.webp";\n\nexport default function S() {\n  return (\n    <TitleSlide\n      title="Hi"\n      image={{ src: p, alt: "", placement: "background" }}\n      layer={[\n        { id: "s1", kind: "shape", shape: "rect", x: 0, y: 0, w: 100, h: 100 },\n      ]}\n    />\n  );\n}\n`;
    expect(refusal(TSX, cover, { op: "order", path: "layer.s1", to: "back" } as Op)).toBe(ORDER_LAYER_WORDS.cover);
    expect(refusal(TSX, cover.replace("background", "beside"), { op: "order", path: "layer.s1", to: "back" } as Op)).toBeNull();
  });

  test("a pasted item keeps behind and goes with the items behind", () => {
    const back = run(TSX, L3, { op: "order", path: "layer.s1", to: "back" } as Op).text;
    const p = planLayerPaste(TSX, back, [{ kind: "shape", shape: "rect", x: 500, y: 100, w: 200, h: 120, behind: true }]);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(back, p.splices);
    if (!r.ok) throw new Error("splices");
    expect(items(TSX, r.text).map((i) => `${i.id}${i.value.behind === true ? "<" : ""}`)).toEqual(["s1<", "s2<", "t1", "a1"]);
  });

  test("remove an item; the last one takes the prop with it", () => {
    let src = run(TSX, L3, { op: "remove", path: "layer.t1" }).text;
    expect(items(TSX, src).map((i) => i.id)).toEqual(["s1", "a1"]);
    src = run(TSX, src, { op: "remove", path: "layer.s1" }).text;
    src = run(TSX, src, { op: "remove", path: "layer.a1" }).text;
    expect(src).toBe(BULLETS);
  });

  test("the last item of an MDX slide takes the block with it", () => {
    const one = run(MDX, PROSE, { op: "insert", list: "layer", value: TEXT }).text;
    expect(run(MDX, one, { op: "remove", path: "layer.t1" }).text).toBe(PROSE);
  });

  test("set writes the item's own numbers and settings, one line", () => {
    const { text } = run(TSX, L3, { op: "set", path: "layer.s1", value: { x: 640, fill: "accent", stroke: "text", radius: "soft" } });
    const changed = text.split("\n").filter((l, i) => l !== L3.split("\n")[i]);
    expect(changed).toEqual([`        { id: "s1", kind: "shape", shape: "rect", x: 640, y: 100, w: 200, h: 120, fill: "accent", stroke: "text", radius: "soft" },`]);
    const off = run(TSX, text, { op: "set", path: "layer.s1", value: { fill: null } }).text;
    expect(off).not.toContain(`fill: "accent"`);
  });

  test("set refuses values outside the closed sets and fields an item does not take", () => {
    const words = [
      refusal(TSX, L3, { op: "set", path: "layer.s1", value: { fill: "#f00" } }),
      refusal(TSX, L3, { op: "set", path: "layer.s1", value: { weight: "heavy" } }),
      refusal(TSX, L3, { op: "set", path: "layer.s1", value: { onclick: "x" } }),
      refusal(TSX, L3, { op: "set", path: "layer.t1", value: { h: 100 } }),
      refusal(TSX, L3, { op: "set", path: "layer.a1", value: { fill: "accent" } }),
      refusal(TSX, L3, { op: "set", path: "layer.t1", value: { tone: "red" } }),
      refusal(TSX, L3, { op: "set", path: "layer.s1", value: { x: "1" } }),
    ];
    expect(words.every((w) => w === LAYER_WORDS.value)).toBe(true);
    expect(refusal(TSX, L3, { op: "set", path: "layer.zz", value: { x: 1 } })).toBe(LAYER_WORDS.gone);
  });

  test("a text box's words and marks", () => {
    const typed = run(TSX, L3, { op: "text", path: "layer.t1", value: "Hi there all", was: "Hi there" }).text;
    expect(typed).toContain(`text: "**Hi** there all"`);
    const coloured = run(TSX, typed, { op: "mark", path: "layer.t1", from: 3, to: 8, mark: "tone", value: "accent" }).text;
    expect(coloured).toContain(`text: "**Hi** [there]{tone=accent} all"`);
    expect(refusal(TSX, L3, { op: "text", path: "layer.s1", value: "x" })).toBe(LAYER_WORDS.text);
  });
});

describe("reading", () => {
  test("two items with one name, or two Layer blocks, are refused", () => {
    const twice = WITH(`        { id: "t1", kind: "text", x: 1, y: 1, w: 100, text: "a" },\n        { id: "t1", kind: "text", x: 1, y: 1, w: 100, text: "b" },\n`);
    expect(readLayer(TSX, twice)).toEqual({ why: LAYER_WORDS.twice });
    const two = `${PROSE}\n<Layer items={[]} />\n\n<Layer items={[]} />\n`;
    expect(readLayer(MDX, two)).toEqual({ why: LAYER_WORDS.twice });
  });

  test("a Layer inside another element, or one the file defines, is not ours", () => {
    expect(readLayer(MDX, `${PROSE}\n<div>\n  <Layer items={[]} />\n</div>\n`)).toEqual({ why: LAYER_WORDS.theirs });
    expect(readLayer(MDX, `import { Layer } from "./mine";\n\n${PROSE}\n<Layer items={[]} />\n`)).toEqual({ why: LAYER_WORDS.theirs });
  });

  test("a list written as code, or a name anywhere but a picture's src, is code", () => {
    expect(readLayer(TSX, WITH(`        ...extra,\n`))).toEqual({ why: LAYER_WORDS.code });
    expect(readLayer(TSX, WITH(`        { id: "t1", kind: "text", x: left, y: 1, w: 100, text: "a" },\n`))).toEqual({ why: LAYER_WORDS.code });
  });

  test("a slide built in code takes no layer", () => {
    expect(readLayer(TSX, `export default function S() {\n  return <div>Hi</div>;\n}\n`)).toBeNull();
    expect(refusal(TSX, `export default function S() {\n  return <div>Hi</div>;\n}\n`, { op: "insert", list: "layer", value: TEXT })).toBe(LAYER_WORDS.notHere);
  });
});

describe("drag", () => {
  const ctx = (src: string) => ({ slide: { index: 0, file: TSX, uses: [] }, read: (f: string) => (f === TSX ? src : null) });
  const drag = (src: string, part: string, change: Record<string, unknown>) => {
    const c = readLayoutChange(change);
    if (!c) throw new Error("change refused");
    const p = planDrag(ctx(src) as never, { kind: "part", part }, c);
    if (!p.ok) throw new Error(p.refusal.words);
    const r = applySplices(src, p.splices);
    if (!r.ok) throw new Error("no fit");
    return r.text;
  };

  test("a move writes x and y on the item's own line, never a parts entry", () => {
    const text = drag(L3, "layer.t1", { dx: 400, dy: -20 });
    expect(text).toContain(`{ id: "t1", kind: "text", x: 520, y: 110, w: 160, text: "**Hi** there" }`);
    expect(text).not.toContain("parts");
    expect(text.split("\n").filter((l, i) => l !== L3.split("\n")[i]).length).toBe(1);
  });

  test("a resize writes the width (a text box's height follows its words)", () => {
    expect(drag(L3, "layer.t1", { dx: 0, dy: 0, w: 240, h: 90 })).toContain(`x: 120, y: 130, w: 240, text:`);
    expect(drag(L3, "layer.s1", { dx: -20, dy: 0, w: 220, h: 140 })).toContain(`x: 80, y: 100, w: 220, h: 140 }`);
  });

  test("a line's end moves alone", () => {
    expect(drag(L3, "layer.a1", { dx: 30, dy: 40, end: "end" })).toContain(`x: 400, y: 300, w: 150, h: 0 }`);
    expect(drag(L3, "layer.a1", { dx: -100, dy: 10, end: "start" })).toContain(`x: 300, y: 310, w: 220, h: -50 }`);
  });

  test("drag numbers for a layer item are clamped: far off the canvas it keeps 8 px", () => {
    expect(drag(L3, "layer.s1", { dx: 2000, dy: 2000 })).toContain(`x: 1272, y: 712`);
    expect(readLayoutChange({ dx: 9999, dy: 0 })).toBeNull();
    expect(readLayoutChange({ dx: 1, dy: 0, end: "middle" })).toBeNull();
    expect(readLayoutChange({ dx: 1, dy: 0, w: 10, end: "end" })).toBeNull();
  });
});

describe("paste", () => {
  test("items pasted on another slide keep their place and look, with fresh ids", () => {
    const p = planLayerPaste(TSX, BULLETS, [{ kind: "text", x: 120, y: 130, w: 160, text: "**Hi** there", tone: "accent", id: "t9" }]);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(BULLETS, p.splices);
    expect(r.ok && r.text).toContain(`{ id: "t1", kind: "text", x: 120, y: 130, w: 160, text: "**Hi** there", tone: "accent" },`);
    expect(p.selection).toEqual({ path: "layer.t1" });
  });

  test("where the original still sits (the same slide): 16 px down and right", () => {
    const p = planLayerPaste(TSX, L3, [RECT]);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(L3, p.splices);
    expect(r.ok && r.text).toContain(`{ id: "s2", kind: "shape", shape: "rect", x: 116, y: 116, w: 200, h: 120 },`);
  });

  test("a hostile item is refused", () => {
    for (const v of [{ kind: "html", x: 1 }, { kind: "image", src: "javascript:alert(1)", x: 1, y: 1, w: 10 }, null, "text"]) expect(planLayerPaste(TSX, L3, [v]).ok).toBe(false);
  });
});

describe("a picture of the layer takes the picture tools", () => {
  const PIC = `import { BulletsSlide } from "@liebstoeckel/components";\nimport team from "../assets/team.webp";\n\nexport default function S() {\n  return <BulletsSlide title="Plan" bullets={["One"]} layer={[\n    { id: "p1", kind: "image", x: 900, y: 80, w: 240, h: 160, src: team, alt: "" },\n  ]} />;\n}\n`;
  test("fit, focus and a description, on the item's own line", async () => {
    const { planPictureChange, pictureAt } = await import("../index");
    const fit = planPictureChange(TSX, PIC, { kind: "part", part: "layer.p1" }, { kind: "fit", fit: "contain" });
    if (!fit.ok) throw new Error(fit.words);
    const r = applySplices(PIC, fit.splices);
    expect(r.ok && r.text).toContain(`{ id: "p1", kind: "image", x: 900, y: 80, w: 240, h: 160, src: team, alt: "", fit: "contain" },`);
    const alt = planPictureChange(TSX, PIC, { kind: "part", part: "layer.p1" }, { kind: "alt", alt: "The team in May" });
    expect(alt.ok && applySplices(PIC, alt.splices).ok).toBe(true);
    const ctx = { slide: { index: 0, file: TSX, uses: [] }, read: () => PIC };
    const at = pictureAt(ctx as never, { kind: "part", part: "layer.p1" });
    expect(at.ok && at.state).toMatchObject({ path: "assets/team.webp", alt: "", fit: "cover", form: "layout" });
  });

  test("a copy keeps the picture by its deck path, and the paste imports it on another slide", () => {
    const doc = readLayer(TSX, PIC);
    if (!doc || "why" in doc) throw new Error("no layer");
    const p = planLayerPaste(TSX, BULLETS, [{ kind: "image", src: "assets/team.webp", alt: "", x: 900, y: 80, w: 240, h: 160 }]);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(BULLETS, p.splices);
    expect(r.ok && r.text).toContain(`import team from "../assets/team.webp";`);
    expect(r.ok && r.text).toContain(`{ id: "p1", kind: "image", x: 900, y: 80, w: 240, h: 160, src: team, alt: "" },`);
  });
});
