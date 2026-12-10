// A walked slide's structure: which text box is its title (by the markup's headings, never by
// look), and which colours are written as the brand's tones.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BRAND, sampleModel } from "../fixtures/model";
import { readPptx } from "../read";
import { writePptx } from "../write/deck";
import { openZip } from "../zip";
import { drawnSlide } from "./export";
import { walkItems } from "./drawingml";
import { flatten, planSlide } from "./plan";
import { deltaE, describeTitle, headingRank, matchTone, titleElement, titleOf, TONE_TOLERANCE, walkColors, wordsUnder } from "./structure";
import type { CapEl, Capture, CapTextStyle, WalkNode, WalkText } from "./types";

const fixture = async (name: string): Promise<Capture> => Bun.file(join(import.meta.dir, "fixtures", `${name}.json`)).json();

const el = (over: Partial<CapEl>): CapEl => ({
  i: 0, parent: null, tag: "div", cls: "", box: { x: 0, y: 0, w: 1280, h: 720 }, content: { x: 0, y: 0, w: 1280, h: 720 }, rects: [], display: "block", position: "static", zIndex: "auto", visible: true, opacity: 1,
  bg: "rgba(0, 0, 0, 0)", bgImage: "none", bgClip: "border-box", border: [0, 1, 2, 3].map(() => ({ w: 0, style: "none", color: "rgb(0, 0, 0)" })) as CapEl["border"], radius: ["0px", "0px", "0px", "0px"],
  shadow: "none", filter: "none", backdrop: "none", blend: "normal", mask: "none", clip: "none", transform: "none", overflow: "visible visible", textShadow: "none", listStyle: "none", markerColor: "", before: "none", after: "none", ...over,
});
const style = (over: Partial<CapTextStyle> = {}): CapTextStyle => ({ family: "Inter", size: 24, weight: 400, italic: false, color: "rgb(233, 230, 215)", transform: "none", letterSpacing: 0, lineHeight: 32, decoration: "none", align: "start", whiteSpace: "normal", opacity: 1, variation: "normal", ...over });
const at = (x: number, y: number, w: number, h: number) => ({ box: { x, y, w, h }, content: { x, y, w, h } });
const words = (i: number, text: string, y: number, over: Partial<CapTextStyle> = {}) => ({ kind: "text" as const, el: i, segs: [{ text, box: { x: 100, y: y + 2, w: 300, h: 28 } }], style: style(over) });

/** A slide: a frame, then one block per entry (with words), in document order. */
function slide(blocks: Array<{ over: Partial<CapEl>; text?: string; parent?: number }>): Capture {
  const els: CapEl[] = [el({})];
  const inline: Capture["inline"] = [];
  blocks.forEach((b, k) => {
    const i = k + 1;
    els.push(el({ i, parent: b.parent ?? 0, ...b.over }));
    if (b.text) inline.push(words(i, b.text, els[i]!.box.y));
  });
  return { els, inline };
}

const topTexts = (nodes: readonly WalkNode[]) => nodes.filter((n): n is WalkText => n.kind === "text");

describe("the title, by the markup's headings", () => {
  test("rank: h1, a level-1 heading or a part marked title first; then h2 or a level-2 heading", () => {
    expect(headingRank({ tag: "h1" })).toBe(1);
    expect(headingRank({ tag: "div", role: "heading", level: 1 })).toBe(1);
    expect(headingRank({ tag: "p", part: "title" })).toBe(1);
    expect(headingRank({ tag: "h2" })).toBe(2);
    expect(headingRank({ tag: "div", role: "heading", level: 2 })).toBe(2);
    expect(headingRank({ tag: "div", role: "heading", level: 3 })).toBe(0);
    expect(headingRank({ tag: "h3" })).toBe(0);
    // Look never makes a title: a big bold div is not one.
    expect(headingRank({ tag: "div" })).toBe(0);
  });

  test("an h1 wins over an earlier h2; neither counts below the slide's middle", () => {
    const cap = slide([
      { over: { tag: "h2", ...at(100, 40, 600, 40) }, text: "Kicker heading" },
      { over: { tag: "h1", ...at(100, 120, 900, 70) }, text: "The real title" },
      { over: { tag: "p", ...at(100, 300, 900, 40) }, text: "Body words" },
    ]);
    expect(titleElement(cap)).toBe(2);
    const t = titleOf(planSlide(cap), cap);
    expect(t.code).toBe("placeholder");
    if (t.code !== "placeholder") return;
    expect(t.item).toBe("walk.t2");
    expect(topTexts(t.nodes).filter((n) => n.title).map((n) => n.el)).toEqual([2]);

    const low = slide([{ over: { tag: "h1", ...at(100, 400, 900, 70) }, text: "Low" }, { over: { tag: "h2", ...at(100, 500, 900, 40) }, text: "Lower" }]);
    expect(titleElement(low)).toBeNull();
    expect(titleOf(planSlide(low), low).code).toBe("no-title");
  });

  test("an h2 when there is no h1; a role or a part counts as its tag would", () => {
    const h2 = slide([{ over: { tag: "p", ...at(100, 40, 600, 40) }, text: "Intro" }, { over: { tag: "h2", ...at(100, 120, 900, 70) }, text: "Second level" }]);
    expect(titleElement(h2)).toBe(2);
    const role = slide([{ over: { tag: "h2", ...at(100, 40, 600, 40) }, text: "An h2" }, { over: { tag: "div", role: "heading", level: 1, ...at(100, 120, 900, 70) }, text: "By role" }]);
    expect(titleElement(role)).toBe(2);
    const part = slide([{ over: { tag: "div", part: "title", ...at(100, 120, 900, 70) }, text: "By part" }]);
    expect(titleElement(part)).toBe(1);
    // A heading without words is passed over.
    const empty = slide([{ over: { tag: "h1", ...at(100, 40, 600, 40) } }, { over: { tag: "h2", ...at(100, 120, 900, 70) }, text: "Words" }]);
    expect(titleElement(empty)).toBe(2);
  });

  test("a slide with no heading has no title, however large its words", () => {
    const cap = slide([{ over: { tag: "div", ...at(100, 40, 1000, 120) }, text: "Huge words" }]);
    cap.inline[0] = { ...(cap.inline[0] as Extract<Capture["inline"][number], { kind: "text" }>), style: style({ size: 96, weight: 800 }) };
    expect(titleOf(planSlide(cap), cap).code).toBe("no-title");
  });

  test("a title drawn in a picture: no placeholder, the picture's alternative text holds its words", () => {
    const cap = slide([{ over: { tag: "h1", ...at(100, 40, 900, 70), filter: "blur(1px)" }, text: "Blurred   title" }]);
    const nodes = planSlide(cap);
    const t = titleOf(nodes, cap);
    expect(t.code).toBe("title-pictured");
    if (t.code !== "title-pictured") return;
    expect(t.words).toBe("Blurred title");
    const described = describeTitle(t.nodes, t.picture, t.words);
    expect(described[0]).toMatchObject({ kind: "picture", alt: "Blurred title" });
    const xml = walkItems(described.map((n) => (n.kind === "picture" ? { ...n, png: new Uint8Array([137, 80, 78, 71]) } : n)), "s", BRAND)[0]!.part.xml;
    expect(xml).toContain('descr="Blurred title"');
    expect(xml).not.toContain("<p:ph");
  });

  test("a title the self-check drew as a picture of its words is pictured too", () => {
    const cap = slide([{ over: { tag: "h1", ...at(100, 40, 900, 70) }, text: "Checked title" }, { over: { tag: "p", ...at(100, 300, 900, 40) }, text: "Body" }]);
    const nodes: WalkNode[] = planSlide(cap).map((n) => (n.kind === "text" && n.el === 1 ? { kind: "picture", el: 1, frame: n.frame, scope: "own", why: "self-check" } : n));
    const t = titleOf(nodes, cap);
    expect(t.code).toBe("title-pictured");
    if (t.code === "title-pictured") expect(t.words).toBe("Checked title");
  });

  test("a title inside a card comes out of its group, right after it; not when something drawn later lies over it", () => {
    // A card with a fill, its heading and a line of words below the heading.
    const cap = slide([
      { over: { tag: "section", ...at(80, 40, 1100, 300), bg: "rgb(26, 32, 20)" } },
      { over: { tag: "h1", ...at(100, 60, 900, 70) }, text: "Card title", parent: 1 },
      { over: { tag: "p", ...at(100, 200, 900, 40) }, text: "Below it", parent: 1 },
    ]);
    const nodes = planSlide(cap);
    expect(nodes.map((n) => n.kind)).toEqual(["group"]);
    const t = titleOf(nodes, cap);
    expect(t.code).toBe("placeholder");
    if (t.code !== "placeholder") return;
    expect(t.nodes.map((n) => n.kind)).toEqual(["group", "text"]);
    expect(t.item).toBe("walk.t2");
    expect((t.nodes[0] as Extract<WalkNode, { kind: "group" }>).children.map((n) => n.kind)).toEqual(["shape", "text"]);

    // A badge drawn after the heading, over it: the heading stays in the card.
    const over = slide([
      { over: { tag: "section", ...at(80, 40, 1100, 300), bg: "rgb(26, 32, 20)" } },
      { over: { tag: "h1", ...at(100, 60, 900, 70) }, text: "Card title", parent: 1 },
      { over: { tag: "span", display: "block", ...at(200, 70, 60, 30), bg: "rgb(201, 162, 75)" }, parent: 1 },
    ]);
    expect(titleOf(planSlide(over), over).code).toBe("no-title");
  });

  test("on a captured slide: its h2 is the title, the third item, written as the title placeholder", async () => {
    const cap = await fixture("visx-showcase-02");
    const t = titleOf(planSlide(cap), cap);
    expect(t.code).toBe("placeholder");
    if (t.code !== "placeholder") return;
    expect(t.item).toBe("walk.t3");
    expect(wordsUnder(cap, t.title.el)).toBe("A strong quarter, at a glance.");
    for (const n of flatten(t.nodes)) if (n.kind === "picture") n.png = new Uint8Array([137, 80, 78, 71]);
    const items = walkItems(t.nodes, "02-stats", BRAND);
    const title = items.find((i) => i.id === "walk.t3")!.part.xml;
    expect(title).toContain('<p:nvPr><p:ph type="title"/></p:nvPr>');
    expect(title).not.toContain('txBox="1"');
    expect(items.filter((i) => i.part.xml.includes("<p:ph")).length).toBe(1);
  });
});

describe("brand tones", () => {
  test("the distance: none for the same colour, about 100 from black to white", () => {
    expect(deltaE("C9A24B", "C9A24B")).toBe(0);
    expect(Math.round(deltaE("000000", "FFFFFF"))).toBe(100);
  });

  test("a tone or a colour within the tolerance is the tone's slot; farther, literal", () => {
    expect(matchTone("C9A24B", BRAND)).toEqual({ kind: "slot", slot: "accent1", hex: "C9A24B" });
    // One step off in each channel (a colour the browser rounded): still primary.
    expect(deltaE("CAA34C", "C9A24B")).toBeLessThan(TONE_TOLERANCE);
    expect(matchTone("#caa34c", BRAND)).toEqual({ kind: "slot", slot: "accent1", hex: "C9A24B" });
    expect(matchTone("E9E6D7", BRAND)).toMatchObject({ kind: "slot", slot: "tx1" });
    expect(matchTone("9DA28C", BRAND)).toMatchObject({ kind: "slot", slot: "tx2" });
    expect(matchTone("10140E", BRAND)).toMatchObject({ kind: "slot", slot: "bg1" });
    expect(matchTone("1A2014", BRAND)).toMatchObject({ kind: "slot", slot: "bg2" });
    // A chart colour the scheme holds.
    expect(matchTone(BRAND.tones["viz-4"], BRAND)).toMatchObject({ kind: "slot", slot: "accent5" });
    // A tint without a slot is the tone, by its own colour.
    expect(matchTone(BRAND.tones["primary-soft"], BRAND)).toEqual({ kind: "tone", tone: "primary-soft", hex: BRAND.tones["primary-soft"] });
    expect(matchTone("FF00FF", BRAND)).toEqual({ kind: "literal", hex: "FF00FF" });
  });

  test("written: slotted tones as scheme colours (with their opacity), others as themselves", () => {
    const cap = slide([{ over: { tag: "div", ...at(100, 100, 400, 200), bg: "rgba(202, 163, 76, 0.5)" } }, { over: { tag: "p", ...at(100, 400, 400, 40) }, text: "Words" }]);
    cap.inline[0] = { ...(cap.inline[0] as Extract<Capture["inline"][number], { kind: "text" }>), style: style({ color: "rgb(255, 0, 255)" }) };
    const nodes = planSlide(cap);
    const xml = walkItems(nodes, "s", BRAND).map((i) => i.part.xml).join("");
    expect(xml).toContain('<a:schemeClr val="accent1"><a:alpha val="50000"/></a:schemeClr>');
    expect(xml).toContain('<a:srgbClr val="FF00FF"/>');
    expect(walkColors(nodes, BRAND)).toEqual({ theme: 1, literal: ["#FF00FF"] });
  });
});

describe("the title-only layout", () => {
  test("a walked slide with a title sits on it; the reader takes the title back as the slide's own item", () => {
    const cap = slide([{ over: { tag: "h1", ...at(100, 40, 900, 70) }, text: "A drawn title" }, { over: { tag: "p", ...at(100, 300, 900, 40) }, text: "Body" }]);
    const t = titleOf(planSlide(cap), cap);
    if (t.code !== "placeholder") throw new Error(t.code);
    const deck = sampleModel();
    const carried = deck.slides.find((s) => s.carried)!;
    const drawn = drawnSlide(carried, t.nodes, deck.brand);
    expect(drawn.carried?.titled).toBe(true);
    deck.slides = deck.slides.map((s) => (s === carried ? drawn : s));
    const { bytes } = writePptx(deck);
    const zip = openZip(bytes);
    const text = (n: string) => new TextDecoder().decode(zip.read(n));
    const layouts = zip.names.filter((n) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(n));
    const titleOnly = layouts.filter((n) => text(n).includes('<p:cSld name="Title Only">'));
    expect(titleOnly.length).toBe(1);
    expect(text(titleOnly[0]!)).toContain('type="titleOnly"');
    expect(text(titleOnly[0]!)).toContain('<p:ph type="title"/>');
    const k = deck.slides.indexOf(drawn) + 1;
    expect(text(`ppt/slides/_rels/slide${k}.xml.rels`)).toContain(titleOnly[0]!.split("/").pop()!);
    expect(text(`ppt/slides/slide${k}.xml`)).toContain('<p:ph type="title"/>');

    const back = readPptx(bytes).deck;
    // Not one of the deck's layouts; the drawn slide's title is its own item, by its id.
    expect(back.layouts.map((l) => l.name)).not.toContain("Title Only");
    const again = back.slides.find((s) => s.id === drawn.id)!;
    expect(again.layout).toBeNull();
    expect(again.carried?.titled).toBe(true);
    expect(again.parts).toEqual([]);
    expect(again.items.map((i) => i.id)).toEqual(drawn.items.map((i) => i.id));
  });

  test("without a walked title there is no title-only layout; a whole-slide picture may carry the title's words", () => {
    const deck = sampleModel();
    const carried = deck.slides.find((s) => s.carried)!;
    carried.carried!.alt = "The slide's title";
    const { bytes } = writePptx(deck);
    const zip = openZip(bytes);
    const text = (n: string) => new TextDecoder().decode(zip.read(n));
    expect(zip.names.some((n) => n.startsWith("ppt/slideLayouts/") && text(n).includes("Title Only"))).toBe(false);
    const k = deck.slides.indexOf(carried) + 1;
    expect(text(`ppt/slides/slide${k}.xml`)).toContain('descr="The slide&apos;s title"');
  });
});
