import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BigStatSlide, ImageSlide, BulletsSlide, ChartSlide, ClosingSlide, QuoteSlide, SectionSlide, TitleSlide, TwoColumnSlide } from "./index";
import { RichText } from "./edit";
import { Layer } from "../layer";
import { LAYOUT_SCHEMA, layoutLists, parseRich, plainText, serialiseRich } from "../markup";

const LONG = "The readout focuses on flour ordering, operating concerns, adoption barriers and the cost of switching suppliers mid season";

/** Layouts as the assistant writes them, without markup or parts. */
const CASES: Array<[string, ComponentType<never>, Record<string, unknown>]> = [
  ["title, full", TitleSlide as ComponentType<never>, { kicker: "Q3 review", title: "Revenue grew where we already win", subtitle: "Same-day delivery carried the quarter", byline: "Finance team", date: "October 2026" }],
  ["title, short", TitleSlide as ComponentType<never>, { title: "Hello" }],
  ["title, long", TitleSlide as ComponentType<never>, { title: "A very long generated title that keeps going well past sixty characters to test the ramp" }],
  ["section, index", SectionSlide as ComponentType<never>, { index: 2, title: "What we heard", subtitle: "Eighteen interviews" }],
  ["section, plain", SectionSlide as ComponentType<never>, { title: "Next" }],
  ["bullets, plain", BulletsSlide as ComponentType<never>, { kicker: "Research", title: "Eighteen owners shared their current practices", bullets: ["We interviewed 18 small bakery owners", "The readout focuses on flour ordering", "Findings are directional"] }],
  ["bullets, details", BulletsSlide as ComponentType<never>, { title: "The plan", bullets: [{ text: "Two more depots", detail: "Leipzig and Graz" }, "Same-day delivery in Vienna"] }],
  ["bullets, many", BulletsSlide as ComponentType<never>, { title: "Agenda", bullets: ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"] }],
  ["bullets, heavy", BulletsSlide as ComponentType<never>, { title: "Barriers we heard about in the interviews", bullets: [LONG, LONG, LONG, LONG, LONG] }],
  ["two columns", TwoColumnSlide as ComponentType<never>, { kicker: "Compare", title: "Today against tomorrow", left: { heading: "Today", text: "Phone orders", bullets: ["Slow", { text: "Error prone", detail: "One in ten wrong" }] }, right: { heading: "Tomorrow", bullets: ["An app"] } }],
  ["quote, short", QuoteSlide as ComponentType<never>, { quote: "Flour is our biggest worry." }],
  ["quote, long", QuoteSlide as ComponentType<never>, { quote: LONG + ". " + LONG, attribution: "Anna Berger", role: "Owner, Backstube" }],
  ["quote, role only", QuoteSlide as ComponentType<never>, { quote: "Yes.", role: "Every owner" }],
  ["stat, solo", BigStatSlide as ComponentType<never>, { kicker: "Reach", title: "One number", stats: [{ value: 14, label: "of 18 order by phone", note: "2026 interviews" }], aside: createElement("svg", { width: 200, height: 60 }) }],
  ["stat, two", BigStatSlide as ComponentType<never>, { stats: [{ value: "24/7", label: "Support" }, { value: 3.5, decimals: 1, suffix: "%", label: "Churn" }] }],
  ["stat, heavy", BigStatSlide as ComponentType<never>, { title: "Three figures", stats: [{ value: 1, label: LONG }, { value: 2, label: "Two" }, { value: 3, label: "Three", note: "A note" }] }],
  ["stat, four", BigStatSlide as ComponentType<never>, { title: "Four figures", stats: [1, 2, 3, 4].map((v) => ({ value: v, label: `Label ${v}` })) }],
  ["chart", ChartSlide as ComponentType<never>, { kicker: "Behaviour", title: "Phone remains the default", insight: "14 of 18 owners order by phone.", aside: createElement("p", null, "Legend"), children: createElement("svg", { width: 620, height: 420 }) }],
  ["closing, full", ClosingSlide as ComponentType<never>, { title: "Thank you", subtitle: "Questions welcome", contact: "anna@example.com", url: "example.com" }],
  ["closing, plain", ClosingSlide as ComponentType<never>, { title: "Thanks" }],
  ["title, image beside", TitleSlide as ComponentType<never>, { kicker: "Open day", title: "Fresh from the oven", image: { src: "/assets/counter.webp", alt: "Loaves on the counter" } }],
  ["title, image behind", TitleSlide as ComponentType<never>, { title: "Fresh from the oven", subtitle: "Saturday", image: { src: "/assets/counter.webp", alt: "", placement: "background", focus: "50% 30%" } }],
  ["image, full", ImageSlide as ComponentType<never>, { kicker: "The team", title: "Six bakers, one oven", caption: "Saturday morning, 5 am", image: { src: "/assets/team.webp", alt: "The team in front of the oven", fit: "contain" } }],
  ["image, plain", ImageSlide as ComponentType<never>, { image: { src: "/assets/team.webp", alt: "The team" } }],
];

const render = (C: ComponentType<never>, props: Record<string, unknown>) => renderToStaticMarkup(createElement(C, props as never));
const marks = (on: boolean) => {
  (globalThis as { __lstEditMarks?: unknown }).__lstEditMarks = on ? true : undefined;
};
afterEach(() => marks(false));

describe("layouts without markup and parts", () => {
  // The snapshot was taken from the layouts before they took markup and parts.
  for (const [name, C, props] of CASES) {
    test(`${name} renders as before`, () => {
      expect(render(C, props)).toMatchSnapshot();
    });
  }
});

describe("edit markers", () => {
  test("only while an editor's preview asks for them, and nothing else changes", () => {
    for (const [, C, props] of CASES) {
      const off = render(C, props);
      expect(off).not.toContain("data-lst-");
      marks(true);
      const on = render(C, props);
      marks(false);
      expect(on.replace(/ data-lst-(part|rich|figure|size)="[^"]*"/g, "")).toBe(off);
    }
  });
  test("parts and texts are named", () => {
    marks(true);
    const html = render(BulletsSlide as ComponentType<never>, { kicker: "K", title: "T", bullets: [{ text: "A", detail: "a" }, "B"] });
    for (const p of ["kicker", "title", "list", "bullets.0", "bullets.0.detail", "bullets.1"]) expect(html).toContain(`data-lst-part="${p}"`);
    // The kicker's text sits in a span of its own, apart from its rule.
    expect(html).toContain('<span class="h-px w-8 bg-accent"></span><span data-lst-rich="">K</span>');
    expect(html.match(/data-lst-rich=""/g)?.length).toBe(5);
  });
  test("a two-column slide's bullets are parts inside their column, styled and placed by their own override", () => {
    marks(true);
    const props = { title: "T", left: { heading: "Today", bullets: ["A", { text: "B", detail: "b" }] }, right: { heading: "Tomorrow", bullets: ["C"] } };
    const html = render(TwoColumnSlide as ComponentType<never>, props);
    for (const p of ["left", "right", "left.bullets.0", "left.bullets.1", "left.bullets.1.detail", "right.bullets.0"]) expect(html).toContain(`data-lst-part="${p}"`);
    // The column's heading belongs to the column, not to a bullet.
    expect(html).toMatch(/data-lst-part="left"[^>]*><h3[^>]*data-lst-rich="">Today<\/h3>/);
    const styled = render(TwoColumnSlide as ComponentType<never>, { ...props, parts: { "right.bullets.0": { x: 24, y: -8, w: 300, tone: "accent", bold: true }, "left.bullets.1": { hidden: true } } });
    expect(styled).toMatch(/<li[^>]*data-lst-part="right\.bullets\.0"[^>]*style="translate:24px -8px;width:300px;/);
    expect(styled).toMatch(/style="color:var\(--brand-accent\);font-weight:700"[^>]*data-lst-rich="">C</);
    expect(styled).toMatch(/<li[^>]*data-lst-part="left\.bullets\.1" hidden="" data-lst-hidden=""/);
    marks(false);
    // Without an editor, no markers, and a slide without parts renders as it did.
    expect(render(TwoColumnSlide as ComponentType<never>, { ...props, parts: { "right.bullets.0": { x: 24 } } })).toContain("translate:24px 0px");
  });
  test("a big-number figure's count is marked, so a click on it selects the figure", () => {
    marks(true);
    const html = render(BigStatSlide as ComponentType<never>, { stats: [{ value: 40, suffix: "%", label: "more" }] });
    expect(html).toMatch(/data-lst-part="stat\.0"[^>]*><div class="[^"]*text-primary" data-lst-figure=""><span class="tabular-nums">/);
  });
});

describe("the free layer", () => {
  const layer = [
    { id: "t1", kind: "text", x: 900, y: 40, w: 300, text: "Callout" },
    { id: "s1", kind: "shape", shape: "rect", x: 880, y: 30, w: 340, h: 60 },
  ];
  test("every layout renders its layer beside its content, which stays as it was", () => {
    const own = renderToStaticMarkup(createElement(Layer, { items: layer as never }));
    for (const [name, C, props] of CASES) {
      const before = render(C, props);
      expect(render(C, { ...props, layer }), name).toBe(before + own);
    }
    expect(new Set(CASES.map(([, C]) => C)).size).toBe(Object.keys(LAYOUT_SCHEMA).length);
  });
  test("an empty or broken layer changes nothing", () => {
    for (const [name, C, props] of CASES) {
      const before = render(C, props);
      for (const v of [[], undefined, "x", { 0: layer[0] }]) expect(render(C, { ...props, layer: v }), name).toBe(before);
    }
  });
  test("an editor's preview names each item as a part of the layer", () => {
    marks(true);
    const html = render(BulletsSlide as ComponentType<never>, { title: "T", bullets: ["A"], layer });
    expect(html).toContain('data-lst-part="layer.t1"');
    expect(html).toContain('data-lst-part="layer.s1"');
  });
});

describe("one stacking order", () => {
  const behind = { id: "b1", kind: "shape", shape: "rect", x: 80, y: 200, w: 400, h: 200, fill: "surface", behind: true };
  const front = { id: "t1", kind: "text", x: 900, y: 40, w: 300, text: "Callout" };
  const CONTENT = '<div data-lst-content="" style="position:relative;z-index:0;display:flex;flex-direction:column;justify-content:center;width:100%;height:100%">';
  test("every layout draws an item behind under its content: the group behind, the content in a stacking context of its own, the group in front", () => {
    const own = (items: unknown[], group: string) => renderToStaticMarkup(createElement(Layer, { items: items as never })).replace('data-lst-layer="front"', `data-lst-layer="${group}"`);
    // React hoists a picture's preload link to the front.
    const link = (h: string) => /^(<link [^>]*\/>)*/.exec(h)![0];
    const bare = (h: string) => h.slice(link(h).length);
    for (const [name, C, props] of CASES) {
      const before = render(C, props);
      const both = render(C, { ...props, layer: [behind, front] });
      expect(link(both), name).toBe(link(before));
      expect(bare(both), name).toBe(own([behind], "behind") + CONTENT + bare(before) + "</div>" + own([front], "front"));
      // Only items behind: no group in front.
      expect(bare(render(C, { ...props, layer: [behind] })), name).toBe(own([behind], "behind") + CONTENT + bare(before) + "</div>");
    }
  });
  test("a list that does not put the items behind first is read as if it did", () => {
    const a = render(BulletsSlide as ComponentType<never>, { title: "T", bullets: ["A"], layer: [front, behind] });
    const b = render(BulletsSlide as ComponentType<never>, { title: "T", bullets: ["A"], layer: [behind, front] });
    expect(a).toBe(b);
  });
  test("behind takes only true", () => {
    for (const v of ["true", 1, "yes"]) {
      const html = render(BulletsSlide as ComponentType<never>, { title: "T", bullets: ["A"], layer: [{ ...behind, behind: v }] });
      expect(html).not.toContain("data-lst-content");
      expect(html).toContain('data-lst-layer="front"');
    }
  });
  test("an MDX slide's Layer draws its items behind at the back of the layer", () => {
    const html = renderToStaticMarkup(createElement(Layer, { items: [front, behind] as never }));
    expect(html.indexOf("left:80px")).toBeLessThan(html.indexOf("left:900px"));
    expect(html).not.toContain('data-lst-layer="behind"');
  });
  test("a moved part's z orders it among the layout's parts, inside the content's stacking context", () => {
    const html = render(ChartSlide as ComponentType<never>, { title: "T", parts: { chart: { x: -300, z: -1 } }, children: createElement("svg", { width: 620, height: 420 }) });
    expect(html.startsWith(CONTENT)).toBe(true);
    expect(html).toContain("translate:-300px 0px;position:relative;z-index:-1");
    const front = render(ChartSlide as ComponentType<never>, { title: "T", parts: { chart: { x: -300, z: 1 } }, children: createElement("svg", { width: 620, height: 420 }) });
    expect(front).toContain("position:relative;z-index:1");
    // Anything else is no order.
    for (const z of [2, 0, "1", -2, true]) {
      const odd = render(ChartSlide as ComponentType<never>, { title: "T", parts: { chart: { x: -300, z } }, children: createElement("svg", { width: 620, height: 420 }) });
      expect(odd).not.toContain("z-index");
      expect(odd).not.toContain("data-lst-content");
    }
  });
  test("a part kept in its space is laid out but not drawn, in every layout; hidden takes it away", () => {
    marks(true);
    for (const [name, C, props] of CASES) {
      const plain = render(C, props);
      const parts = [...plain.matchAll(/data-lst-part="([a-z]+)"/g)].map((m) => m[1]!).filter((n) => ["kicker", "title", "subtitle", "insight", "caption", "quote", "image"].includes(n));
      for (const part of parts) {
        const kept = render(C, { ...props, parts: { [part]: { hidden: "keep-space" } } });
        const tag = new RegExp(`<[a-z0-9]+ [^>]*data-lst-part="${part}"[^>]*>`).exec(kept)![0];
        expect(tag, `${name} ${part}`).toContain('data-lst-kept=""');
        expect(tag, `${name} ${part}`).toContain('aria-hidden="true"');
        expect(tag, `${name} ${part}`).toMatch(/style="[^"]*visibility:hidden/);
        expect(tag, `${name} ${part}`).not.toContain(' hidden=""');
        expect(kept).not.toContain("data-lst-hides");
      }
    }
    marks(false);
    // A built deck carries no marker on it, and the words stay out of screen readers.
    const built = render(BigStatSlide as ComponentType<never>, { title: "T", stats: [{ value: 1, label: "L" }], parts: { title: { hidden: "keep-space" } } });
    expect(built).toMatch(/<h2[^>]*aria-hidden="true"[^>]*style="[^"]*visibility:hidden/);
    expect(built).not.toContain("data-lst-");
    // A title slide's picture column goes with a hidden picture, and stays with one kept in its space.
    const img = { src: "/assets/team.webp", alt: "" };
    marks(true);
    expect(render(TitleSlide as ComponentType<never>, { title: "T", image: img, parts: { image: { hidden: true } } })).toContain('data-lst-hides="image"');
    expect(render(TitleSlide as ComponentType<never>, { title: "T", image: img, parts: { image: { hidden: "keep-space" } } })).not.toContain("data-lst-hides");
  });
  test("other hidden values do nothing", () => {
    const plain = render(TitleSlide as ComponentType<never>, { title: "T" });
    for (const v of ["kept", "true", 1, false]) expect(render(TitleSlide as ComponentType<never>, { title: "T", parts: { title: { hidden: v } } })).toBe(plain);
  });
});

describe("markup in text props", () => {
  test("renders as elements; bold looks as in MDX", () => {
    const html = render(TitleSlide as ComponentType<never>, { title: "Grow **fast** with [Vienna]{tone=accent size=lg} and [docs](https://example.com)" });
    expect(html).toContain('<strong class="font-semibold text-accent">fast</strong>');
    expect(html).toContain('<span data-text-tone="accent" data-text-size="lg" style="color:var(--brand-accent);font-size:32px;line-height:1.2">Vienna</span>');
    expect(html).toContain('<a href="https://example.com" class="text-accent underline decoration-accent underline-offset-4">docs</a>');
  });
  test("every text prop of every layout takes it", () => {
    const b = "**x**";
    const htmls = [
      render(TitleSlide as ComponentType<never>, { kicker: b, title: b, subtitle: b, byline: b, date: b }),
      render(SectionSlide as ComponentType<never>, { title: b, subtitle: b }),
      render(BulletsSlide as ComponentType<never>, { kicker: b, title: b, bullets: [b, { text: b, detail: b }] }),
      render(TwoColumnSlide as ComponentType<never>, { kicker: b, title: b, left: { heading: b, text: b, bullets: [b, { text: b, detail: b }] }, right: {} }),
      render(QuoteSlide as ComponentType<never>, { quote: b, attribution: b, role: b }),
      render(BigStatSlide as ComponentType<never>, { kicker: b, title: b, stats: [{ value: 1, label: b, note: b }] }),
      render(ChartSlide as ComponentType<never>, { kicker: b, title: b, insight: b, children: null }),
      render(ClosingSlide as ComponentType<never>, { title: b, subtitle: b, contact: b, url: b }),
    ];
    expect(htmls.map((h) => h.split("<strong").length - 1)).toEqual([5, 2, 5, 7, 3, 4, 3, 4]);
    for (const h of htmls) expect(h).not.toContain("**");
  });
  test("underline and highlight; bold given a tone shows the tone, not the accent", () => {
    const html = render(TitleSlide as ComponentType<never>, { title: "[under]{u} [marked]{hl=accent} [**own**]{tone=muted} **plain**" });
    expect(html).toContain('<u class="underline-offset-4">under</u>');
    expect(html).toContain('<span data-text-highlight="accent" style="background-color:var(--brand-accent-soft, color-mix(in oklch, var(--brand-accent) 28%, var(--brand-bg)));border-radius:0.2em;padding:0 0.12em;box-decoration-break:clone;-webkit-box-decoration-break:clone">marked</span>');
    expect(html).toContain('<span data-text-tone="muted" style="color:var(--brand-muted)"><strong class="font-semibold">own</strong></span>');
    expect(html).toContain('<strong class="font-semibold text-accent">plain</strong>');
  });
  test("the wider tones: tints, shades and chart colours, each with a fallback", () => {
    const html = render(TitleSlide as ComponentType<never>, { title: "[a]{tone=accent2-soft} [b]{tone=primary-deep} [c]{tone=viz-3}" });
    expect(html).toContain("color:var(--brand-accent2-soft, var(--brand-accent-soft, color-mix(in oklch, var(--brand-accent) 28%, var(--brand-bg))))");
    expect(html).toContain("color:var(--brand-primary-deep, color-mix(in oklch, var(--brand-primary) 60%, var(--brand-text)))");
    expect(html).toContain("color:var(--brand-viz-3, var(--brand-accent))");
  });
  test("unsafe links and unknown tones show as text", () => {
    const html = render(TitleSlide as ComponentType<never>, { title: "[x](javascript:alert(1)) [y]{tone=red} [z](data:text/html,hi)" });
    expect(html).not.toContain("<a");
    expect(html).toContain("[x](javascript:alert(1))");
    expect(html).toContain("[y]{tone=red}");
    // A highlight takes only a brand colour that has a tint; an inherited key is no tone.
    const odd = render(TitleSlide as ComponentType<never>, { title: "[p]{hl=text} [q]{tone=constructor} [r]{hl=accent-soft} [s]{u u}" });
    expect(odd).not.toContain("data-text");
    expect(odd).toContain("[p]{hl=text}");
    expect(odd).toContain("[q]{tone=constructor}");
  });
  test("auto-sizing measures the text as it shows", () => {
    // Nine characters show; the markup around them would push the title down the ramp.
    const marked = render(TitleSlide as ComponentType<never>, { title: "[Grow fast](https://example.com/a/very/long/path/that/is/not/shown)" });
    expect(marked).toContain("text-[112px]");
    const quote = render(QuoteSlide as ComponentType<never>, { quote: `**${"a".repeat(55)}**` });
    expect(quote).toContain("text-[64px]");
    const many = Array.from({ length: 4 }, () => `[${"a".repeat(100)}](https://example.com/${"b".repeat(200)})`);
    expect(render(BulletsSlide as ComponentType<never>, { title: "T", bullets: many })).not.toContain("grid-cols-2");
  });
});

describe("parts", () => {
  test("an override goes on the part: its place on the part, its text styles on its text", () => {
    const html = render(BulletsSlide as ComponentType<never>, {
      title: "T",
      bullets: ["A", "B"],
      parts: { title: { x: 40, y: -16, w: 600, tone: "accent", size: "xl", align: "center", bold: true, italic: true }, "bullets.1": { x: 8, tone: "primary" } },
    });
    expect(html).toContain("translate:40px -16px;width:600px;max-width:600px;color:var(--brand-accent);font-size:44px;line-height:1.15;text-align:center;justify-content:center;font-weight:700;font-style:italic");
    // The bullet moves as an item and its text takes the colour.
    expect(html).toMatch(/<li class="flex min-w-0 gap-4" style="translate:8px 0px[^"]*">/);
    expect(html).toContain('<p class="font-body text-2xl break-words leading-snug text-text" style="color:var(--brand-primary)">B</p>');
  });
  test("a figure's text styles go on its number; hidden takes a part off the slide", () => {
    const html = render(BigStatSlide as ComponentType<never>, { title: "T", stats: [{ value: 1, label: "L" }], parts: { "stat.0": { tone: "accent" }, title: { hidden: true } } });
    expect(html).toMatch(/text-primary" style="color:var\(--brand-accent\)"/);
    expect(html).toMatch(/<h2[^>]* hidden=""/);
    // Built decks carry no editor marker on it.
    expect(html).not.toContain("data-lst-hidden");
  });
  test("for an editor a hidden part is marked, so the editor can show it while editing", () => {
    marks(true);
    const html = render(BigStatSlide as ComponentType<never>, { title: "T", stats: [{ value: 1, label: "L" }], parts: { title: { hidden: true } } });
    expect(html).toMatch(/<h2[^>]*data-lst-part="title"[^>]*data-lst-hidden=""[^>]* hidden=""|<h2[^>]* hidden=""[^>]*data-lst-hidden=""/);
    const shown = render(BigStatSlide as ComponentType<never>, { title: "T", stats: [{ value: 1, label: "L" }] });
    expect(shown).not.toContain("data-lst-hidden");
  });
  test("a height set by hand holds where the layout would stretch or shrink the part", () => {
    const img = { src: "/assets/team.webp", alt: "" };
    // The picture is flex-1 in a column on ImageSlide: max holds it at h, and it shrinks
    // to the room the heading and the caption leave it, so the caption stays on the slide.
    const image = render(ImageSlide as ComponentType<never>, { title: "T", image: img, parts: { image: { w: 640, h: 300 } } });
    expect(image).toMatch(/<img[^>]*style="[^"]*width:640px;height:300px;[^"]*min-height:0;max-height:300px"/);
    const title = render(TitleSlide as ComponentType<never>, { title: "T", image: img, parts: { image: { h: 280 } } });
    expect(title).toMatch(/<img[^>]*style="[^"]*height:280px;[^"]*min-height:280px;max-height:280px"/);
    const chart = render(ChartSlide as ComponentType<never>, { title: "T", parts: { chart: { h: 360 } }, children: createElement("svg", { width: 620, height: 420 }) });
    expect(chart).toMatch(/class="flex flex-1 items-center[^"]*" style="height:360px;min-height:360px;max-height:360px;/);
  });
  test("a width set by hand holds where the layout lets the part grow with the row", () => {
    // ChartSlide's frame is flex-1 beside the heading column: a narrower w narrows it.
    const chart = render(ChartSlide as ComponentType<never>, { title: "T", parts: { chart: { w: 420 } }, children: createElement("svg", { width: 620, height: 420 }) });
    expect(chart).toMatch(/class="flex flex-1 items-center[^"]*" style="width:420px;max-width:420px/);
  });
  test("a chart frame sized by hand fits its chart to it; an unsized one draws it as before", () => {
    const svg = createElement("svg", { width: 620, height: 420 });
    // Sized: the chart sits in the fitting box (it scales down once the page has measured it).
    for (const parts of [{ chart: { w: 496 } }, { chart: { h: 300 } }]) {
      const html = render(ChartSlide as ComponentType<never>, { title: "T", parts, children: svg });
      expect(html).toMatch(/<div style="flex:none"><div style="display:flex;align-items:center;justify-content:center;width:max-content"><svg width="620" height="420"><\/svg><\/div><\/div><\/div>/);
    }
    // Moved only, or not touched: the chart is the frame's own child, as it always was.
    for (const parts of [undefined, { chart: { x: 40 } }, { title: { w: 300 } }]) {
      const html = render(ChartSlide as ComponentType<never>, { title: "T", parts, children: svg });
      expect(html).toContain('backdrop-blur-sm"');
      expect(html).not.toContain("max-content");
    }
  });
  test("values outside the closed sets and inherited keys do nothing", () => {
    const plain = render(TitleSlide as ComponentType<never>, { title: "T" });
    const parts = JSON.parse('{"__proto__": {"x": 5}, "constructor": {"x": 5}}');
    expect(render(TitleSlide as ComponentType<never>, { title: "T", parts })).toBe(plain);
    const odd = render(TitleSlide as ComponentType<never>, { title: "T", parts: { title: { tone: "red; background:url(x)", size: "huge", align: "left", x: Number.NaN, w: "100", bold: "yes" } } });
    expect(odd).toBe(plain);
    const far = render(TitleSlide as ComponentType<never>, { title: "T", parts: { title: { x: 1e9, w: -5 } } });
    expect(far).toContain("translate:2560px 0px;width:8px");
  });
  test("every layout's named parts are named in its schema", () => {
    marks(true);
    const names = (h: string) => [...h.matchAll(/data-lst-part="([^"]+)"/g)].map((m) => m[1]!.replace(/\.\d+/, ""));
    const seen: Record<string, Set<string>> = {};
    const all: Array<[string, string]> = [];
    for (const [, C, props] of CASES) for (const n of names(render(C, props))) all.push([(C as { name: string }).name, n]);
    for (const [layout, n] of all) (seen[layout] ??= new Set()).add(n);
    for (const [layout, set] of Object.entries(seen)) {
      // The schema's names: a prop's part (a list by the part around it), each list's
      // items and their pieces (without the index).
      const props = Object.values(LAYOUT_SCHEMA[layout]!.props);
      const named = [...props.flatMap((f) => (f.kind === "list" ? (f.container ? [f.container] : []) : f.part ? [f.part] : [])), ...layoutLists(layout).flatMap((l) => [l.part, ...l.pieces.map((p) => `${l.part}.${p}`)])];
      for (const n of set) expect(named).toContain(n);
    }
    expect(Object.keys(seen).sort()).toEqual(Object.keys(LAYOUT_SCHEMA).sort());
  });
});

describe("the markup", () => {
  test("plain strings are left as they are", () => {
    for (const s of ["Revenue grew 12%", "5 * 3 * 2", "a* b", "C++ and C#", "~/path", "[draft]", "x * y*", "**", "50% [estimate]", "a ~ b", "f(x)", "{braces}"]) expect(plainText(s)).toBe(s);
  });
  test("marks parse and write back", () => {
    for (const s of ["Grow **fast**", "*really* new", "~~old~~ new", "[docs](https://example.com)", "[Vienna]{tone=accent}", "[big]{tone=primary size=xl}", "**bold *and italic***", "[**x**](mailto:a@b.c)", "a \\*literal\\* star", "[under]{u}", "[marked]{hl=primary}", "[all]{tone=accent-deep size=lg u hl=accent2}", "[a]{u} and [**b**]{tone=viz-5 hl=accent}"]) {
      expect(serialiseRich(parseRich(s))).toBe(s);
    }
    expect(plainText("Grow **fast**")).toBe("Grow fast");
    // The attributes in any order read the same, and write back in one order.
    expect(serialiseRich(parseRich("[x]{hl=accent u tone=muted}"))).toBe("[x]{tone=muted u hl=accent}");
    expect(parseRich("[x]{u}")).toEqual([{ text: "x", marks: { underline: true } }]);
    expect(plainText("a \\*literal\\* \\[x\\]")).toBe("a *literal* [x]");
  });
  test("written text keeps markup characters as text", () => {
    const s = serialiseRich([{ text: "5 * [x] ~~ \\", marks: {} }]);
    expect(plainText(s)).toBe("5 * [x] ~~ \\");
  });
  test("marked words ending in a literal star read back as written", () => {
    // Titles of an imported file: a footnote star at the end of bold italic words.
    for (const runs of [
      [{ text: "What They Service**", marks: { bold: true, italic: true } }],
      [{ text: "Copied From Bill Burr)*", marks: { bold: true, italic: true } }],
      [{ text: "ends in a star*", marks: { italic: true } }],
      [{ text: "two**", marks: { bold: true } }],
      [{ text: "a \\ and a *", marks: { italic: true } }],
    ]) {
      expect(parseRich(serialiseRich(runs))).toEqual(runs);
    }
  });
  test("deep nesting stops being read as markup instead of recursing without end", () => {
    const deep = "**".repeat(2000) + "x" + "**".repeat(2000);
    expect(() => parseRich(deep)).not.toThrow();
  });
  test("a line separator (U+2028) is a line break inside the paragraph, marked or not", () => {
    expect(renderToStaticMarkup(createElement(RichText, { text: "one\u2028two" }))).toBe("one<br/>two");
    expect(renderToStaticMarkup(createElement(RichText, { text: "**one\u2028two**" }))).toContain("one<br/>two</strong>");
  });

  test("RichText of a plain string is the string itself", () => {
    expect(renderToStaticMarkup(createElement(RichText, { text: "plain" }))).toBe("plain");
  });
  test("the markup module stays free of React, so an editor can use it alone", () => {
    const src = readFileSync(join(import.meta.dir, "..", "markup.ts"), "utf8");
    const imports = [...src.matchAll(/^import\s.*$/gm)].map((m) => m[0]);
    expect(imports).toEqual(['import { LAYOUT_SCHEMA } from "./layout-schema";']);
    // The generated schema it reads is data, importing only a type.
    const schema = readFileSync(join(import.meta.dir, "..", "layout-schema.ts"), "utf8");
    expect([...schema.matchAll(/^import\s.*$/gm)].map((m) => m[0])).toEqual(['import type { LayoutSchema } from "./markup";']);
  });
});

describe("sizes in steps", () => {
  const sizeOf = (html: string, part: string): number | null => {
    const m = new RegExp(`<[^>]*data-lst-part="${part.replace(/\./g, "\\.")}"[^>]*>`).exec(html);
    const own = m ? /font-size:(\d+)px/.exec(m[0]) : null;
    return own ? Number(own[1]) : null;
  };
  test("a title's step goes from the size the layout gives it, auto-size included", () => {
    for (const [title, base] of [["Hello", 112], ["Revenue grew where we already win", 88], ["A very long generated title that keeps going well past sixty characters", 52]] as const) {
      for (const step of [-4, -1, 1, 3, 8]) {
        const html = render(TitleSlide as ComponentType<never>, { title, parts: { title: { step } } });
        expect(html).toContain(`font-size:${Math.round(base * 1.125 ** step)}px`);
      }
    }
    // 52 px, three steps up: 74 px.
    expect(render(TitleSlide as ComponentType<never>, { title: "A very long generated title that keeps going well past sixty characters", parts: { title: { step: 3 } } })).toContain("font-size:74px");
  });
  test("a bullet's step goes from its size in that list (24, 20 or 16 px)", () => {
    expect(render(BulletsSlide as ComponentType<never>, { title: "T", bullets: ["One", "Two"], parts: { "bullets.0": { step: 2 } } })).toContain(`font-size:${Math.round(24 * 1.125 ** 2)}px`);
    expect(render(BulletsSlide as ComponentType<never>, { title: "T", bullets: ["1", "2", "3", "4", "5"], parts: { "bullets.0": { step: -1 } } })).toContain(`font-size:${Math.round(20 * 1.125 ** -1)}px`);
  });
  test("with a fixed size, the step goes from that size; without a step the fixed size renders as before", () => {
    expect(render(TitleSlide as ComponentType<never>, { title: "Hello", parts: { title: { size: "lg", step: 1 } } })).toContain("font-size:36px;line-height:1.15");
    expect(render(TitleSlide as ComponentType<never>, { title: "Hello", parts: { title: { size: "lg" } } })).toContain("font-size:32px;line-height:1.15");
  });
  test("a step outside -4 to 8, a fraction or a string does nothing", () => {
    const plain = render(TitleSlide as ComponentType<never>, { title: "Hello" });
    for (const step of [9, -5, 1.5, "2", 0, Number.NaN]) expect(render(TitleSlide as ComponentType<never>, { title: "Hello", parts: { title: { step } } })).toBe(plain);
  });
  test("every text part of every layout steps from the size its own class gives it", () => {
    // The size each layout names for a part has to be the size its class sets: a step on
    // each part renders 1.125 times that class's size, wherever the class says it.
    const PX: Record<string, number> = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, "2xl": 24 };
    marks(true);
    for (const [name, C, props] of CASES) {
      const plain = render(C, props);
      const names = [...plain.matchAll(/data-lst-part="([^"]+)" data-lst-size="(\d+)"/g)].map((m) => [m[1]!, Number(m[2])] as const);
      for (const [part, base] of names) {
        const html = render(C, { ...props, parts: { [part]: { step: 1 } } });
        const found = new RegExp(`<[^>]*data-lst-part="${part.replace(/\./g, "\\.")}"[^>]*>`).exec(plain)!;
        // The element the class sits on: the part's own, or its text inside (a bullet's
        // line, a figure's number), the first such element after it.
        const sizeIn = (tag: string) => {
          const cls = /class="([^"]*)"/.exec(tag)?.[1] ?? "";
          return /text-\[(\d+)px\]/.exec(cls)?.[1] ?? PX[/(?:^|\s)text-(xs|sm|base|lg|xl|2xl)(?:\s|$)/.exec(cls)?.[1] ?? ""];
        };
        const inner = /<[^>]*data-lst-(?:rich|figure)="[^"]*"[^>]*>/.exec(plain.slice(found.index + found[0].length))?.[0] ?? "";
        const own = sizeIn(found[0]) ?? sizeIn(inner);
        expect(own).toBeDefined();
        expect(`${name} ${part}: ${base}`).toBe(`${name} ${part}: ${Number(own)}`);
        expect(html).toContain(`font-size:${Math.round(base * 1.125)}px`);
        expect(sizeOf(html, part) ?? Math.round(base * 1.125)).toBe(Math.round(base * 1.125));
      }
    }
    marks(false);
  });
  test("markup: [words]{step=2} renders the words two steps up from the text around them, and writes back as it was", () => {
    const html = renderToStaticMarkup(createElement(RichText, { text: "Grew [fast]{step=2 tone=accent} and [small]{step=-1}" }));
    expect(html).toContain('data-text-step="2"');
    expect(html).toContain(`font-size:round(nearest, calc(1em * ${1.125 ** 2}), 1px)`);
    expect(html).toContain('data-text-step="-1"');
    expect(serialiseRich(parseRich("Grew [fast]{tone=accent step=2} and [small]{step=-1}"))).toBe("Grew [fast]{tone=accent step=2} and [small]{step=-1}");
    // Out of range, a fraction, step=0 and twice: the brackets are text.
    for (const bad of ["[x]{step=9}", "[x]{step=-5}", "[x]{step=1.5}", "[x]{step=0}", "[x]{step=1 step=2}", "[x]{step=+1}"]) expect(plainText(bad)).toBe(bad);
  });
  test("Text with a size and a step: the step goes from the fixed size", () => {
    expect(renderToStaticMarkup(createElement(RichText, { text: "[x]{size=lg step=1}" }))).toContain("font-size:36px");
  });
  test("a text box's step goes from its 24 px", () => {
    const html = renderToStaticMarkup(createElement(Layer, { items: [{ id: "t1", kind: "text", x: 0, y: 0, w: 300, text: "Note", step: 2 }] }));
    expect(html).toContain(`font-size:${Math.round(24 * 1.125 ** 2)}px`);
    expect(renderToStaticMarkup(createElement(Layer, { items: [{ id: "t1", kind: "text", x: 0, y: 0, w: 300, text: "Note", step: 12 as never }] }))).toContain("font-size:24px");
  });
});
