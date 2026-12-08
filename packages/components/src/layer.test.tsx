import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chartRows, Layer, layerSrc, type LayerChartRow, type LayerItem } from "./layer";
import { mdxComponents } from "./mdx";
import { LAYER_ITEM_FIELDS, revealOf, revealRanks, tableOf, TEXT_TONES } from "./markup";
import { StepsContext, type StepsApi } from "./steps";
import { BulletsSlide } from "./layouts";

const render = (items: unknown) => renderToStaticMarkup(createElement(Layer, { items: items as LayerItem[] }));
const marks = (on: boolean) => {
  (globalThis as { __lstEditMarks?: unknown }).__lstEditMarks = on ? true : undefined;
};
afterEach(() => marks(false));

const TEXT: LayerItem = { id: "t1", kind: "text", x: 880, y: 96, w: 300, text: "**New** since May", tone: "accent", align: "center", italic: true };
const IMAGE: LayerItem = { id: "p1", kind: "image", x: 1100, y: 600, w: 120, h: 80, src: "/assets/logo.webp", alt: "Our logo", fit: "contain", focus: "50% 30%" };
const RECT: LayerItem = { id: "s1", kind: "shape", shape: "rect", x: 860, y: 80, w: 340, h: 80, radius: "soft" };
const ARROW: LayerItem = { id: "a1", kind: "shape", shape: "arrow", x: 860, y: 200, w: -120, h: 90, weight: "bold" };

describe("Layer", () => {
  test("nothing to draw renders nothing", () => {
    for (const v of [undefined, null, [], "x", 5, { kind: "text" }]) expect(render(v)).toBe("");
  });

  test("covers the canvas, passes clicks through, and draws each item at its place", () => {
    const html = render([TEXT, IMAGE, RECT, ARROW]);
    expect(html).toContain('<div data-lst-layer="front" style="position:absolute;inset:0;pointer-events:none">');
    expect(html).toContain('style="position:absolute;left:880px;top:96px;width:300px;pointer-events:auto;opacity:0"');
    expect(html).toContain('<strong class="font-semibold text-accent">New</strong> since May');
    expect(html).toContain("color:var(--brand-accent)");
    expect(html).toContain("text-align:center");
    expect(html).toContain("font-style:italic");
    expect(html).toContain('style="position:absolute;left:1100px;top:600px;width:120px;pointer-events:auto;height:80px;opacity:0"');
    expect(html).toMatch(/<img src="\/assets\/logo\.webp" alt="Our logo" style="display:block;width:100%;height:100%;object-fit:contain;object-position:50% 30%"/);
    // A rectangle without a fill is outlined in the accent, its stroke inside the box.
    expect(html).toContain('<rect x="2" y="2" width="336" height="76" rx="12" fill="none" stroke="var(--brand-accent)" stroke-width="4"></rect>');
    // The arrow runs from (860, 200) left and down to (740, 290), its head at the end.
    expect(html).toContain("<line");
    expect(html).toContain("<polygon");
    expect(html).toContain('stroke-width="8"');
  });

  test("a later item is in front: items keep their order", () => {
    const html = render([RECT, TEXT, IMAGE]);
    expect(html.indexOf("<rect")).toBeLessThan(html.indexOf("since May"));
    expect(html.indexOf("since May")).toBeLessThan(html.indexOf("<img"));
  });

  test("an arrow's ends: from its point by its width and height, the head on the end", () => {
    const html = render([{ id: "a", kind: "shape", shape: "arrow", x: 100, y: 100, w: 200, h: 0, weight: "regular" }]);
    // Head 18 px, padding 22 px: the SVG spans the line plus room on every side.
    expect(html).toContain('width="244" height="44"');
    expect(html).toContain("left:78px;top:78px");
    expect(html).toMatch(/<line x1="22" y1="22" x2="[\d.]+" y2="22"/);
    expect(html).toContain('points="222,22 ');
    // A line has no head.
    expect(render([{ id: "l", kind: "shape", shape: "line", x: 0, y: 0, w: 0, h: 300 }])).not.toContain("<polygon");
  });

  test("defaults: a shape as high as it is wide, a filled shape without an outline, a level line", () => {
    expect(render([{ id: "e", kind: "shape", shape: "ellipse", x: 0, y: 0, w: 100 }])).toContain('<ellipse cx="50" cy="50" rx="48" ry="48" fill="none" stroke="var(--brand-accent)"');
    expect(render([{ id: "r", kind: "shape", shape: "rect", x: 0, y: 0, w: 100, h: 40, fill: "primary" }])).toContain('<rect x="0" y="0" width="100" height="40" rx="0" fill="var(--brand-primary)" stroke="none"></rect>');
    expect(render([{ id: "r", kind: "shape", shape: "rect", x: 0, y: 0, w: 100, h: 40, radius: "round" }])).toContain('rx="20"');
    const text = render([{ id: "t", kind: "text", x: 10, y: 20, text: "Plain" }]);
    expect(text).toContain("width:400px");
    expect(text).toContain("font-size:24px;line-height:1.3;color:var(--brand-text)");
  });

  test("numbers are clamped, sizes have a floor, and odd numbers fall back", () => {
    const html = render([
      { id: "a", kind: "text", x: 1e9, y: -1e9, w: -50, text: "far" },
      { id: "b", kind: "shape", shape: "rect", x: Number.NaN, y: "10", w: Infinity, h: 3 },
    ]);
    expect(html).toContain("left:2560px;top:-2560px;width:8px");
    expect(html).toContain("left:0;top:0;width:200px");
    expect(html).toContain('height="8"');
  });

  test("unknown kinds and fields are ignored; values outside the closed sets do nothing", () => {
    const plain = render([{ id: "t", kind: "text", x: 0, y: 0, w: 100, text: "Hi" }]);
    const odd = render([
      { id: "t", kind: "text", x: 0, y: 0, w: 100, text: "Hi", tone: "red; background:url(x)", align: "left", bold: "yes", style: { color: "red" }, className: "evil", onClick: "alert(1)", href: "javascript:alert(1)" },
      { id: "v", kind: "video", src: "/a.mp4", x: 0, y: 0, w: 100 },
      { id: "s", kind: "shape", shape: "star", x: 0, y: 0, w: 100 },
    ]);
    expect(odd).toBe(plain);
    const shape = render([{ id: "s", kind: "shape", shape: "rect", x: 0, y: 0, w: 100, h: 100, fill: "url(#x)", stroke: "#f00", weight: "huge", radius: "pill", rotate: "45deg", opacity: 0.2 }]);
    expect(shape).toBe(render([{ id: "s", kind: "shape", shape: "rect", x: 0, y: 0, w: 100, h: 100 }]));
  });

  test("a shape holds words, turns about its middle, and the new presets draw", () => {
    const html = render([
      { id: "r", kind: "shape", shape: "rect", x: 0, y: 0, w: 200, h: 100, fill: "accent", text: "In **here**", tone: "muted", align: "start" },
      { id: "a", kind: "shape", shape: "right-arrow", x: 0, y: 200, w: 200, h: 100, fill: "primary", rotate: 405 },
      { id: "b", kind: "shape", shape: "left-brace", x: 300, y: 0, w: 40, h: 200, stroke: "text" },
      { id: "c", kind: "shape", shape: "right-brace", x: 400, y: 0, w: 40, h: 200, stroke: "text" },
      { id: "l", kind: "shape", shape: "line", x: 0, y: 400, w: 200, rotate: 30, text: "no words on a line" },
    ]);
    expect(html).toContain("In <strong class=\"font-semibold text-accent\">here</strong>");
    expect(html).toContain("text-align:start");
    expect(html).toContain("var(--brand-muted)");
    // 405 is 45 once round.
    expect(html).toContain("rotate(45deg)");
    expect(html).not.toContain("rotate(30deg)");
    expect(html).not.toContain("no words on a line");
    expect(html).toContain("M0 25 L150 25 L150 0 L200 50 L150 100 L150 75 L0 75 Z");
    expect(html).toContain("scale(-1 1)");
  });

  test("a hostile item is harmless", () => {
    const html = render([
      { id: "x", kind: "text", x: 0, y: 0, w: 300, text: "[click](javascript:alert(1)) [y]{tone=red} <script>alert(1)</script>" },
      { id: "y", kind: "text", x: 0, y: 0, w: 300, text: { toString: () => "boom" } },
      { id: "z", kind: "image", x: 0, y: 0, w: 300, src: "javascript:alert(1)", alt: "x" },
      { id: "n", kind: "text", x: { valueOf: () => 5 }, y: [1], w: { nested: { deep: true } }, text: "nested" },
      JSON.parse('{"__proto__": {"kind": "text", "text": "proto"}, "x": 0, "y": 0}'),
    ]);
    expect(html).not.toContain("<a");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("boom");
    expect(html).not.toContain("href");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("proto");
    expect(html).toContain("left:0;top:0;width:400px");
  });

  test("a picture's source is an import's URL, never an outside address or a script", () => {
    for (const ok of ["/@fs/deck/assets/logo.webp", "./logo.png", "../assets/a.webp", "assets/a.webp", "logo.svg", "blob:https://x/1", "data:image/png;base64,AAAA", "data:image/svg+xml,%3Csvg%3E", 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>']) expect(layerSrc(ok), ok).toBe(ok);
    for (const bad of ["https://tracker.example/p.gif", "http://x/a.png", "//evil.example/a.png", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", " javascript:alert(1)", "data:text/html,<b>", "/\\evil.example/a.png", "vbscript:x", " /a.png", "a b.png", "data:image/png,\tx", "file:///etc/passwd", "", 5, null]) expect(layerSrc(bad), String(bad)).toBeNull();
    expect(render([{ id: "p", kind: "image", x: 0, y: 0, w: 100, src: "https://tracker.example/p.gif", alt: "" }])).toBe("");
  });

  test("a picture without a height keeps its proportions; a picture's alt is text", () => {
    const html = render([{ id: "p", kind: "image", x: 0, y: 0, w: 200, src: "/a.webp", alt: 5 }]);
    expect(html).toContain("width:100%;height:auto;");
    expect(html).toContain('alt=""');
  });

  test("markers only while an editor's preview asks for them, and only with a usable id", () => {
    const items = [TEXT, IMAGE, RECT, ARROW, { ...TEXT, id: "has.dot" }, { ...TEXT, id: undefined }];
    const off = render(items);
    expect(off).not.toContain("data-lst-part");
    marks(true);
    const on = render(items);
    for (const p of ["layer.t1", "layer.p1", "layer.s1", "layer.a1"]) expect(on).toContain(`data-lst-part="${p}"`);
    expect(on.match(/data-lst-part=/g)?.length).toBe(4);
    marks(false);
    // In the preview a text box is marked as text to type in, and a line gets a wider unseen stroke to pick it by.
    expect(on.match(/data-lst-rich=""/g)?.length).toBe(1);
    expect(on.replace(/ data-lst-part="[^"]*"/g, "").replace(/ data-lst-rich=""/g, "").replace(/<line [^>]*stroke="transparent"[^>]*><\/line>/g, "")).toBe(off);
  });

  test("in the MDX map, so an MDX slide writes it without an import", () => {
    expect(mdxComponents.Layer).toBe(Layer);
  });
});

describe("the item schema", () => {
  test("names the sets the renderer draws from", () => {
    expect([...LAYER_ITEM_FIELDS.shape.weight.values]).toEqual(["thin", "regular", "bold"]);
    expect([...LAYER_ITEM_FIELDS.shape.radius.values]).toEqual(["none", "soft", "round"]);
    expect([...LAYER_ITEM_FIELDS.shape.fill.values]).toEqual([...TEXT_TONES, "none"]);
  });
});

describe("Layer: a text box in a layout's look", () => {
  // The rendered class list of the element that holds a part's own words, and of a text box.
  const classOf = (html: string, marker: string) => {
    const at = html.indexOf(marker);
    expect(at).toBeGreaterThan(-1);
    const open = html.lastIndexOf("<", at);
    return /class="([^"]*)"/.exec(html.slice(open, html.indexOf(">", at)))?.[1] ?? "";
  };

  test("a look draws the type of the layout's text of that name: its classes, a step and a tone from there", async () => {
    const { TitleSlide } = await import("./layouts");
    const title = "Quarterly review";
    const html = renderToStaticMarkup(createElement(TitleSlide, { title, layer: [{ id: "title", kind: "text", look: "title", x: 96, y: 200, w: 900, text: title }] as LayerItem[] }));
    // The slide's own heading and the text box share the classes of the heading's type.
    expect(html).toContain('class="font-heading text-[112px] break-words font-semibold leading-[0.98] tracking-[-0.02em] text-text" style="white-space:pre-line;overflow-wrap:anywhere"');
    const stepped = renderToStaticMarkup(createElement(TitleSlide, { title, layer: [{ id: "title", kind: "text", look: "title", x: 96, y: 200, w: 900, text: title, step: -2, tone: "accent" }] as LayerItem[] }));
    expect(stepped).toContain("font-size:88px");
    expect(stepped).toContain("color:var(--brand-accent)");
  });

  test("without a look a text box is body text, as before; an unknown look is no look", () => {
    const html = render([{ id: "t", kind: "text", x: 0, y: 0, w: 300, text: "Hi", look: "banner" }]);
    expect(html).toContain('class="font-body" style="white-space:pre-line;overflow-wrap:anywhere;font-size:24px;line-height:1.3;color:var(--brand-text)"');
  });

  test("on a slide that gives no look (an MDX slide) a look takes the type layouts give it most", () => {
    const html = render([{ id: "k", kind: "text", x: 0, y: 0, w: 300, text: "Intro", look: "kicker" }]);
    expect(html).toContain('class="font-mono text-[13px] uppercase tracking-[0.35em] text-accent"');
  });

  test("every layout gives the look of each text it has that can be placed freely, in the classes the text has", async () => {
    const layouts = (await import("./layouts")) as unknown as Record<string, import("react").FunctionComponent<Record<string, unknown>>>;
    const { LAYOUT_SCHEMA, LAYER_LOOKS } = await import("./markup");
    const sample: Record<string, unknown> = { stats: [{ value: 3, label: "Wins" }], bullets: ["One"], left: { heading: "A", bullets: ["x"] }, right: { heading: "B", bullets: ["y"] }, image: { src: "/a.webp", alt: "" }, children: "chart" };
    marks(true);
    let checked = 0;
    for (const [name, schema] of Object.entries(LAYOUT_SCHEMA)) {
      for (const [prop, f] of Object.entries(schema.props)) {
        if (f.kind !== "text" || !f.part || !(LAYER_LOOKS as readonly string[]).includes(f.part)) continue;
        const words = `Words of ${prop}`;
        const props: Record<string, unknown> = { ...sample, [prop]: words, ...(prop !== "title" && schema.props.title ? { title: "A heading" } : {}), ...(name === "QuoteSlide" && prop !== "quote" ? { quote: "Q" } : {}) };
        props.layer = [{ id: "free", kind: "text", look: f.part, x: 0, y: 0, w: 300, text: "In the box" }];
        const html = renderToStaticMarkup(createElement(layouts[name]!, props));
        // The words' element (the part's own, or the span inside it that holds them).
        const partAt = html.indexOf(`data-lst-part="${f.part}"`);
        const own = classOf(html, `data-lst-part="${f.part}"`);
        const inner = own.includes("font-") ? own : classOf(html.slice(partAt), "data-lst-rich");
        const box = classOf(html, "In the box").split(/\s+/);
        const type = (c: string) => /^(font-|text-|leading-|tracking-|uppercase)/.test(c);
        expect({ name, prop, classes: box.filter(type).sort() }).toEqual({ name, prop, classes: inner.split(/\s+/).filter(type).sort() });
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(15);
  });

  test("a title slide's picture hidden (or placed freely) takes its column with it", async () => {
    const { TitleSlide } = await import("./layouts");
    const image = { src: "/a.webp", alt: "A" };
    const shown = renderToStaticMarkup(createElement(TitleSlide, { title: "T", image }));
    expect(shown).toContain('class="w-[42%] shrink-0"');
    expect(shown).not.toContain("hidden");
    const away = renderToStaticMarkup(createElement(TitleSlide, { title: "T", image, parts: { image: { hidden: true } } }));
    expect(away).toMatch(/class="w-\[42%\] shrink-0" hidden=""/);
    marks(true);
    expect(renderToStaticMarkup(createElement(TitleSlide, { title: "T", image, parts: { image: { hidden: true } } }))).toContain('data-lst-hides="image"');
  });

  describe("a chart item", () => {
    /** A stand-in registry chart: its rows as text, at the size it is given. */
    function Bars({ data, width, height }: { data: LayerChartRow[]; width: number; height: number }) {
      return createElement("svg", { width, height, "data-rows": JSON.stringify(data) });
    }

    test("draws the deck's chart at the item's place and size, with its rows", () => {
      const html = render([{ id: "c1", kind: "chart", chart: Bars, x: 660, y: 240, w: 540, h: 380, data: [{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }] }]);
      expect(html).toContain('style="position:absolute;left:660px;top:240px;width:540px;pointer-events:auto;height:380px;opacity:0"');
      expect(html).toContain('<svg width="540" height="380" data-rows="[{&quot;label&quot;:&quot;Q1&quot;,&quot;value&quot;:12},{&quot;label&quot;:&quot;Q2&quot;,&quot;value&quot;:18}]"></svg>');
      // Without a height it takes seven tenths of its width.
      expect(render([{ id: "c2", kind: "chart", chart: Bars, x: 0, y: 0, w: 500, data: [] }])).toContain('height="350"');
    });

    test("a chart that is no component is left out: a name, a key, a string", () => {
      for (const chart of ["bars", "BarChart", 12, null, {}, [Bars]]) expect(render([{ id: "c", kind: "chart", chart, x: 0, y: 0, w: 400, h: 300, data: [{ label: "A", value: 1 }] }])).toBe("");
      // The items around it still draw.
      expect(render([{ id: "c", kind: "chart", chart: "bars", x: 0, y: 0, w: 400, data: [] }, TEXT])).toContain("since May");
    });

    test("hostile data is harmless: only plain rows of short strings, numbers and booleans reach the chart", () => {
      const rows = chartRows([
        { label: "<script>alert(1)</script>", value: 3 },
        { label: "x".repeat(500), value: Infinity, ok: true },
        { ["__proto__"]: { polluted: true }, constructor: "c", value: 2 },
        { label: { toString: "no" }, fn: () => 1, value: Number.NaN },
        ["an", "array"],
        "a string",
        null,
        { "bad key": 1, value: 1e30 },
      ]);
      expect(rows).toEqual([{ label: "<script>alert(1)</script>", value: 3 }, { label: "x".repeat(200), ok: true }, { value: 2 }, { value: 1e15 }]);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(chartRows(Array.from({ length: 300 }, (_, i) => ({ value: i }))).length).toBe(100);
      // One level of rows under a field (a line's points), never deeper.
      expect(chartRows([{ label: "A", points: [{ x: 0, y: 1, deep: [{ z: 1 }] }, "no", { x: 1, y: 2 }] }])).toEqual([{ label: "A", points: [{ x: 0, y: 1 }, { x: 1, y: 2 }] }]);
      for (const v of [undefined, null, "x", 5, { length: 3 }]) expect(chartRows(v)).toEqual([]);
      // The markup the chart writes is escaped as any text is.
      const html = render([{ id: "c1", kind: "chart", chart: Bars, x: 0, y: 0, w: 400, h: 300, data: [{ label: "<b>hi</b>", value: 1 }] }]);
      expect(html).not.toContain("<b>");
    });

    test("its field schema: the component's binding and rows", () => {
      expect(LAYER_ITEM_FIELDS.chart.chart.kind).toBe("chart");
      expect(LAYER_ITEM_FIELDS.chart.data).toEqual({ kind: "rows", max: 100 });
    });
  });
});

describe("Layer: a table", () => {
  test("draws its rows at its place: the header bold and filled, bands, lines, column shares", () => {
    const html = render([
      { id: "tb", kind: "table", x: 80, y: 400, w: 600, h: 160, header: true, head: "accent", band: "accent-soft", stroke: "text", weight: "thin", cols: [2, 1], rows: [["Plan", "Seats"], ["Free", "1"], ["Pro", { text: "**5**", align: "end", tone: "accent" }], ["Team", "20"]] },
    ]);
    expect(html).toContain('style="position:absolute;left:80px;top:400px;width:600px;pointer-events:auto;opacity:0"');
    expect(html).toContain('<col style="width:400px"/><col style="width:200px"/>');
    expect(html).toContain('<tr style="height:40px">');
    // The header: bold, in the head tone; the first and third body rows banded.
    expect(html).toMatch(/background:var\(--brand-accent\);text-align:start;white-space:pre-line;overflow-wrap:anywhere;font-weight:700">Plan</);
    expect((html.match(/background:var\(--brand-accent-soft/g) ?? []).length).toBe(4);
    expect(html).toContain("border:2px solid var(--brand-text)");
    expect(html).toContain('text-align:end;white-space:pre-line;overflow-wrap:anywhere;color:var(--brand-accent)"><strong');
  });

  test("merges: a cell spans columns and rows; covered places are null; spans stop at the edge", () => {
    const t = tableOf([[{ text: "A", span: 2 }, null, "C"], [{ text: "D", down: 5 }, "E", { text: "F", span: 9 }], ["x", "G", "H"]])!;
    expect(t.rows[0]).toEqual([{ text: "A", span: 2, down: 1 }, null, { text: "C", span: 1, down: 1 }]);
    // D runs down to the last row; F stops at the edge; the place under D is covered.
    expect(t.rows[1]![0]).toEqual({ text: "D", span: 1, down: 2 });
    expect(t.rows[1]![2]).toEqual({ text: "F", span: 1, down: 1 });
    expect(t.rows[2]![0]).toBeNull();
    expect(t.cols).toEqual([1, 1, 1]);
    const html = render([{ id: "m", kind: "table", x: 0, y: 0, w: 300, rows: [[{ text: "A", span: 2 }, null], ["B", "C"]] }]);
    expect(html).toContain('colSpan="2"');
    // A short row is filled out, and an uncovered null is an empty cell.
    expect(tableOf([["a", "b"], [null]])!.rows[1]).toEqual([{ text: "", span: 1, down: 1 }, { text: "", span: 1, down: 1 }]);
  });

  test("hostile or odd values are harmless: limits, closed sets, no markup through", () => {
    expect(render([{ id: "t", kind: "table", x: 0, y: 0, w: 100, rows: [] }])).toBe("");
    expect(render([{ id: "t", kind: "table", x: 0, y: 0, w: 100, rows: "x" }])).toBe("");
    const t = tableOf(Array.from({ length: 50 }, () => Array.from({ length: 40 }, () => "x".repeat(5000))), [-1, "2", 3], [Infinity])!;
    expect(t.rows.length).toBe(30);
    expect(t.rows[0]!.length).toBe(12);
    expect(t.rows[0]![0]!.text.length).toBe(2000);
    expect(t.cols.slice(0, 3)).toEqual([1, 1, 3]);
    expect(t.heights[0]).toBe(1);
    const html = render([{ id: "t", kind: "table", x: 0, y: 0, w: 100, stroke: "url(#x)", fill: "red", weight: "huge", rows: [["<script>x</script>", { text: "a", fill: "#f00", tone: "gold" }]] }]);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("url(#x)");
    expect(html).not.toContain("#f00");
    // The defaults: a hair line in the muted tone, no fill.
    expect(html).toContain("border:1.3333333333333333px solid var(--brand-muted)");
  });

  test("its field schema", () => {
    expect(LAYER_ITEM_FIELDS.table.rows).toEqual({ kind: "cells", rows: 30, cols: 12 });
    expect([...LAYER_ITEM_FIELDS.table.weight.values]).toEqual(["hair", "thin", "regular"]);
  });
});

describe("reveals", () => {
  // A slide at `step` whose reveal slots start at the first: what the engine provides.
  const at = (step: number, node: ReturnType<typeof createElement>) => {
    const api: StepsApi = { step, register: () => {}, unregister: () => {}, startOf: () => 1 };
    return renderToStaticMarkup(createElement(StepsContext.Provider, { value: api }, node));
  };
  const items: LayerItem[] = [
    { id: "a", kind: "text", x: 0, y: 0, w: 100, text: "First", reveal: 2 },
    { id: "b", kind: "shape", shape: "arrow", x: 0, y: 100, w: 100, reveal: 2 },
    { id: "c", kind: "text", x: 0, y: 200, w: 100, text: "Second", reveal: 7 },
    { id: "d", kind: "text", x: 0, y: 300, w: 100, text: "Always" },
  ];
  const hidden = (html: string) => (html.match(/<div [^>]*aria-hidden="true" style="[^"]*pointer-events:none/g) ?? []).length;

  test("a reveal is a whole number from 1 to 20; the numbers count by their order", () => {
    expect([1, 20, 0, 21, 2.5, "3", null].map(revealOf)).toEqual([1, 20, null, null, null, null, null]);
    expect([...revealRanks([7, 2, undefined, 2, null, 9])]).toEqual([[2, 1], [7, 2], [9, 3]]);
  });

  test("items show one reveal number per step, those of one number together", () => {
    expect(hidden(at(0, createElement(Layer, { items })))).toBe(3);
    expect(hidden(at(1, createElement(Layer, { items })))).toBe(1);
    expect(hidden(at(2, createElement(Layer, { items })))).toBe(0);
  });

  test("outside a deck's steps (a still, a thumbnail) every item shows", () => {
    expect(hidden(render(items))).toBe(0);
  });

  test("a layout's layer reveals too; a layer without reveals draws as before", () => {
    const slide = (layer: LayerItem[]) => createElement(BulletsSlide, { title: "T", bullets: ["One"], layer });
    expect(hidden(at(0, slide(items)))).toBe(3);
    expect(at(0, slide([items[3]!]))).toBe(renderToStaticMarkup(slide([items[3]!])));
  });

  test("a reveal that is not a whole number from 1 to 20 is left out", () => {
    for (const reveal of [0, 21, 1.5, "1", -1]) expect(hidden(at(0, createElement(Layer, { items: [{ id: "x", kind: "text", x: 0, y: 0, w: 100, text: "X", reveal } as unknown as LayerItem] })))).toBe(0);
  });

  test("the field is in the layer's closed sets", () => {
    expect(LAYER_ITEM_FIELDS.common.reveal).toEqual({ kind: "reveal", min: 1, max: 20 });
  });
});
