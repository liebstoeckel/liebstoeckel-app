import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import { FREE_WORDS, freeWhy, freedOf } from "./free";
import { readLayer } from "./layer";
import { planOp, planOps, type Op } from "./ops";
import { readSlide } from "./read";
import { planMany } from "./many";
import { applySplices as apply2 } from "../splice";

const TSX = "slides/02-plan.tsx";

const TITLE = `import { TitleSlide } from "@liebstoeckel/components";
import hero from "../assets/hero.webp";

export default function S() {
  return (
    <TitleSlide
      kicker="Q3"
      title="Quarterly **review**"
      subtitle="Where we are"
      byline="Ana"
      image={{ src: hero, alt: "The team", focus: "50% 30%" }}
      parts={{ title: { x: 40, tone: "accent" } }}
    />
  );
}
`;

const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";

export default function S() {
  return <BulletsSlide title="Plan" bullets={["One", "Two"]} />;
}
`;

const BOX = { x: 136.4, y: 220.2, w: 801.3, h: 112, own: 112 };

function run(src: string, ops: Op | Op[]): { text: string; selection: unknown } {
  const p = Array.isArray(ops) ? planOps(TSX, src, ops) : planOp(TSX, src, ops);
  if (!p.ok) throw new Error(p.words);
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("splices do not fit");
  // One change: its inverse gives the file back byte for byte (one Undo).
  const back = applySplices(r.text, r.inverse);
  expect(back.ok && back.text).toBe(src);
  return { text: r.text, selection: p.selection };
}
const refusal = (src: string, op: Op) => {
  const p = planOp(TSX, src, op);
  return p.ok ? null : p.words;
};
const overrides = (src: string) => {
  const d = readSlide(TSX, src)!;
  return "why" in d.parts ? null : d.parts.overrides;
};
const items = (src: string) => {
  const d = readLayer(TSX, src);
  if (!d || "why" in d) throw new Error("no layer");
  return d.items.map((i): Record<string, unknown> => ({ id: i.id, ...i.value, ...(i.src && "ident" in i.src ? { src: i.src.ident } : {}) }));
};

describe("placing a layout's part freely", () => {
  test("a heading becomes a text box at its place, in its look, with its words and look by hand; the heading is hidden; one change", () => {
    const { text, selection } = run(TITLE, { op: "free", path: "title", box: BOX });
    expect(items(text)).toEqual([{ id: "title", kind: "text", look: "title", x: 136, y: 220, w: 803, text: "Quarterly **review**", tone: "accent" }]);
    // Its place by hand is let go (the item has the place now), its look kept for the way back.
    // Hidden in its space: laid out but not drawn, so nothing else on the slide moves.
    expect(overrides(text)!.title).toEqual({ tone: "accent", hidden: "keep-space" });
    expect(text).toContain('parts={{ title: { tone: "accent", hidden: "keep-space" } }}');
    expect(text).toContain('layer={[\n        { id: "title", kind: "text", look: "title", x: 136, y: 220, w: 803, text: "Quarterly **review**", tone: "accent" },\n      ]}');
    expect(selection).toEqual({ path: "layer.title" });
    expect(freedOf(TSX, text, "layer.title")).toEqual({ part: "title", noun: "the heading" });
  });

  test("a kicker goes where its words are (after its rule)", () => {
    const { text } = run(TITLE, { op: "free", path: "kicker", box: { x: 96, y: 150, w: 120, h: 20, words: { x: 140, y: 152, w: 30.2, h: 16 } } });
    expect(items(text)).toEqual([{ id: "kicker", kind: "text", look: "kicker", x: 140, y: 152, w: 32, text: "Q3" }]);
  });

  test("a fixed size by hand becomes steps from the size the layout gives the words", () => {
    const src = TITLE.replace('parts={{ title: { x: 40, tone: "accent" } }}', 'parts={{ subtitle: { size: "2xl" } }}');
    const { text } = run(src, { op: "free", path: "subtitle", box: { x: 96, y: 400, w: 672, h: 40, own: 24 } });
    // 60 px from 24 px: eight steps (60.8 px).
    expect(items(text)[0]).toMatchObject({ id: "subtitle", look: "subtitle", step: 8 });
  });

  test("the picture becomes a picture item with its import, description, fit and focus", () => {
    const { text } = run(TITLE, { op: "free", path: "image", box: { x: 700, y: 60, w: 480, h: 600 } });
    expect(items(text)).toEqual([{ id: "image", kind: "image", src: "hero", alt: "The team", fit: "cover", focus: "50% 30%", x: 700, y: 60, w: 480, h: 600 }]);
    // No second import of the same file.
    expect(text.match(/import hero/g)).toHaveLength(1);
    expect(overrides(text)!.image).toEqual({ hidden: "keep-space" });
  });

  test("what stays in the layout, in words", () => {
    expect(refusal(BULLETS, { op: "free", path: "bullets.1", box: BOX })).toBe(FREE_WORDS.list);
    expect(refusal(BULLETS, { op: "free", path: "list", box: BOX })).toBe(FREE_WORDS.holder);
    expect(refusal(TITLE, { op: "free", path: "byline", box: BOX })).toBe(FREE_WORDS.joint);
    expect(freeWhy(TSX, BULLETS, "title")).toBeNull();
    // A text worked out in code.
    expect(refusal(BULLETS.replace('title="Plan"', "title={name}"), { op: "free", path: "title", box: BOX })).toBe(FREE_WORDS.code);
    // A picture from an outside address.
    expect(refusal(TITLE.replace("src: hero", 'src: "https://example.com/a.png"'), { op: "free", path: "image", box: BOX })).toBe(FREE_WORDS.picture);
    // Hidden by hand, or an item of that name already there.
    expect(refusal(TITLE.replace('{ x: 40, tone: "accent" }', "{ hidden: true }"), { op: "free", path: "title", box: BOX })).toBe(FREE_WORDS.hidden);
    const taken = run(BULLETS, { op: "insert", list: "layer", value: { kind: "text", x: 0, y: 0, w: 100, text: "x" }, id: "title" } as Op).text;
    expect(refusal(taken, { op: "free", path: "title", box: BOX })).toBe(FREE_WORDS.taken);
    // A box the page could not have shown.
    expect(refusal(BULLETS, { op: "free", path: "title", box: { x: Number.NaN, y: 0, w: 10, h: 10 } })).toBe(FREE_WORDS.unseen);
  });

  test("words typed or marked in the text box go to the hidden heading too", () => {
    const free = run(BULLETS, { op: "free", path: "title", box: BOX }).text;
    const typed = run(free, { op: "text", path: "layer.title", value: "Plan for May", was: "Plan" });
    expect(typed.text).toContain('title="Plan for May"');
    expect(items(typed.text)[0]).toMatchObject({ text: "Plan for May" });
    expect(typed.selection).toEqual({ path: "layer.title" });
    const bold = run(typed.text, { op: "mark", path: "layer.title", from: 9, to: 12, mark: "bold", value: true });
    expect(bold.text).toContain('title="Plan for **May**"');
    expect(items(bold.text)[0]).toMatchObject({ text: "Plan for **May**" });
    // Once the two differ (someone wrote one of them), only the text box changes.
    const apart = bold.text.replace('title="Plan for **May**"', 'title="Other"');
    const only = run(apart, { op: "text", path: "layer.title", value: "Plan", was: "Plan for May" });
    expect(only.text).toContain('title="Other"');
  });

  test("putting back takes the text box away, keeps its words, and shows the heading at its place", () => {
    const free = run(TITLE, { op: "free", path: "title", box: BOX }).text;
    const moved = run(free, { op: "set", path: "layer.title", value: { x: 400, tone: "muted" } }).text;
    const { text, selection } = run(moved, { op: "unfree", path: "layer.title" });
    expect(readLayer(TSX, text)).toMatchObject({ items: [] });
    expect(text).not.toContain("layer=");
    expect(overrides(text)!.title).toEqual({ tone: "accent" });
    expect(selection).toEqual({ path: "title" });
    // Words that differ (the assistant wrote the hidden prop): the text box's go back.
    const apart = free.replace('title="Quarterly **review**"', 'title="Old"');
    const back = run(apart, { op: "unfree", path: "layer.title" }).text;
    expect(back).toContain('title="Quarterly **review**"');
  });

  test("a picture put back; an item that was never a part is not offered", () => {
    const free = run(TITLE, { op: "free", path: "image", box: { x: 700, y: 60, w: 480, h: 600 } }).text;
    const back = run(free, { op: "unfree", path: "layer.image" }).text;
    expect(back).toBe(TITLE);
    const plain = run(BULLETS, { op: "insert", list: "layer", value: { kind: "text", x: 0, y: 0, w: 100, text: "x" } } as Op).text;
    expect(refusal(plain, { op: "unfree", path: "layer.t1" })).toBe(FREE_WORDS.notFreed);
    expect(freedOf(TSX, plain, "layer.t1")).toBeNull();
    // The part shown again by hand: the item is a text box like any other.
    const free2 = run(BULLETS, { op: "free", path: "title", box: BOX }).text;
    const shown = run(free2, { op: "override", path: "title", patch: { kind: "hide", hidden: false } }).text;
    expect(freedOf(TSX, shown, "layer.title")).toBeNull();
  });

  test("a pair written before with hidden: true is the same pair: put back, words typed, Delete", () => {
    const free = run(TITLE, { op: "free", path: "title", box: BOX }).text;
    const old = free.replace('hidden: "keep-space"', "hidden: true");
    expect(freedOf(TSX, old, "layer.title")).toEqual({ part: "title", noun: "the heading" });
    expect(overrides(run(old, { op: "unfree", path: "layer.title" }).text)!.title).toEqual({ tone: "accent" });
    const typed = run(old, { op: "text", path: "layer.title", value: "Quarterly review now" } as Op).text;
    expect(typed).toContain('title="Quarterly **review now**"');
    // Delete on the item: the space closes up (hidden: true) in the same change; an old pair stays as it was.
    const del = (src: string) => run(src, [{ op: "remove", path: "layer.title" }, { op: "override", path: "title", patch: { kind: "hide", hidden: true } }]).text;
    expect(overrides(del(free))!.title).toEqual({ tone: "accent", hidden: true });
    expect(del(free)).not.toContain("layer=");
    expect(overrides(del(old))!.title).toEqual({ tone: "accent", hidden: true });
  });

  test("Delete on several parts with a text box placed freely closes its space too", () => {
    const free = run(TITLE, { op: "free", path: "title", box: BOX }).text;
    const p = planMany(TSX, free, ["layer.title", "subtitle"], { kind: "delete" });
    if (!p.ok) throw new Error(p.words);
    const r = apply2(free, p.splices);
    if (!r.ok) throw new Error("splices");
    expect(overrides(r.text)!.title).toEqual({ tone: "accent", hidden: true });
    expect(r.text).not.toContain("layer=");
  });

  test("a part hidden either way cannot be placed freely; the order of a moved part does not go with it", () => {
    for (const h of ["true", '"keep-space"']) expect(freeWhy(TSX, TITLE.replace("{ x: 40, tone", `{ hidden: ${h}, x: 40, tone`), "title")).toBe(FREE_WORDS.hidden);
    const ordered = TITLE.replace("{ x: 40, tone", "{ x: 40, z: -1, tone");
    expect(overrides(run(ordered, { op: "free", path: "title", box: BOX }).text)!.title).toEqual({ tone: "accent", hidden: "keep-space" });
  });

  test("free and put back: every text a layout can place freely, round trip", () => {
    const back = run(run(TITLE, { op: "free", path: "subtitle", box: BOX }).text, { op: "unfree", path: "layer.subtitle" }).text;
    expect(back).toBe(TITLE);
  });
});
