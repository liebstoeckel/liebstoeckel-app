// The layouts as slide layouts: for each layout component of the components package, the
// placeholders it gets (named after its parts, typed the way the other application knows
// them, placed and styled where and as the layout draws them on a typical slide), and how a
// slide's props become the values of those placeholders. Slides state only their values and
// what they override (a title's size, which the layouts pick by its length; a part moved by
// hand), never the place a placeholder already has, so a change to a slide layout changes
// every slide that uses it.
//
// The places are fixed per layout, sized for a typical slide. The layouts centre their
// column of parts on the slide, so the parts of that column are anchored at their middle: a
// part with more or fewer lines grows both ways, as in the column. What is left (a long
// title pushing the parts under it down) is stated per slide as the part's shift inside its
// inherited box, measured on the drawn slide when a renderer is at hand; the place itself
// is never restated, since every slide restating every place would flatten the layout into
// copies.

import { LAYOUT_SCHEMA, plainText, stepPx, TEXT_SIZE_PX, toneOf, type PartOverride } from "@liebstoeckel/components/markup";
import { readLiteral, readSlide, scanElementAt, valueOf, type SlideDoc } from "@liebstoeckel/dev-server/edit";
import type { Theme } from "@liebstoeckel/theme";
import type { ChartModel, Color, LayoutModel, LayoutType, Paragraph, PartValue, Picture, PlaceholderModel, Rect, Run, ShapeItem, TextStyle } from "../model";
import { hex6 } from "../colors";
import { EMU_PER_PX, pxToEmu } from "../emu";
import { chartModel } from "./charts";
import { defaultImport, namedChart } from "./layer";
import { deckPicture, placePicture } from "./pictures";
import { paragraphOf, plain, runsOf } from "./text";

const r = (x: number, y: number, w: number, h: number): Rect => ({ x: pxToEmu(x), y: pxToEmu(y), w: pxToEmu(w), h: pxToEmu(h) });

// The type of the layouts' texts (their primitives' classes, in canvas pixels).
const KICKER: TextStyle = { size: 13, font: "mono", caps: true, color: { tone: "accent" }, lineHeight: 1.5, tracking: 0.35 };
const heading = (size: number): TextStyle => ({ size, font: "heading", bold: true, color: { tone: "text" }, lineHeight: 0.98, tracking: -0.02 });
const lede = (size: number): TextStyle => ({ size, font: "body", color: { tone: "muted" }, lineHeight: 1.625 });
/** A point: `gap` above it, its text `indent` px in (the 6 px dot and the gap after it). */
const POINT = (size: number, gap: number, indent: number): TextStyle => ({ size, font: "body", bullet: true, color: { tone: "text" }, lineHeight: 1.375, spaceBefore: gap, indent });
/** A point's detail line, under the point's text. */
const DETAIL = (size: number, indent: number, gap = 4): TextStyle => ({ size, font: "body", bullet: false, color: { tone: "muted" }, lineHeight: 1.375, spaceBefore: gap, indent });
const MONO_SMALL = (tone: "muted" | "accent", tracking = 0.2): TextStyle => ({ size: 14, font: "mono", caps: true, color: { tone }, lineHeight: 1.43, tracking });

/** A heading's size by the length of its words (the layouts' `headingSize`). */
export function headingPx(text: string, scale: "hero" | "large" | "medium"): number {
  const n = text.length;
  if (scale === "hero") return n <= 18 ? 112 : n <= 34 ? 88 : n <= 60 ? 68 : 52;
  if (scale === "large") return n <= 24 ? 72 : n <= 48 ? 56 : 44;
  return n <= 30 ? 52 : n <= 60 ? 42 : 34;
}
export const quotePx = (n: number) => (n <= 60 ? 64 : n <= 140 ? 48 : n <= 240 ? 38 : 30);

const ph = (part: string, type: PlaceholderModel["type"], idx: number, frame: Rect, levels: PlaceholderModel["levels"], prompt?: string): PlaceholderModel => ({ part, type, idx, frame, levels, ...(prompt ? { prompt } : {}) });
/** A part of a centred column: its box is the typical slide's text, anchored at its middle,
 *  so more or fewer lines grow or shrink it both ways, as the column does. */
const mid = (p: PlaceholderModel): PlaceholderModel => ({ ...p, anchor: "ctr" });

// The kicker's words start after its rule (32 px and a 12 px gap).
const KX = 96 + 44;

// A figure's place in a grid of 1 to 4 (the big-figure layout's columns), for the second
// and later figures: the slide layout holds one, the others state their place.
const FIGURE = { value: 160, label: 20, note: 16 };

/** Each layout's slide layout. The places are those the layout gives its parts on a slide
 *  of typical content (the sample deck's, measured in the browser at 1280x720). */
export const LAYOUTS: Record<string, { type: LayoutType; placeholders: PlaceholderModel[] }> = {
  TitleSlide: {
    type: "title",
    placeholders: [
      mid(ph("kicker", "body", 1, r(KX, 224, 1044, 20), [KICKER])),
      mid(ph("title", "ctrTitle", 0, r(96, 263, 1088, 86), [heading(88)], "Title of your talk")),
      mid(ph("subtitle", "subTitle", 2, r(96, 381, 672, 39), [lede(24)], "What it is about, in one line")),
      mid(ph("byline", "body", 3, r(96, 476, 1088, 20), [MONO_SMALL("muted")])),
    ],
  },
  SectionSlide: {
    type: "secHead",
    placeholders: [
      ph("index", "body", 2, r(704, 190, 480, 340), [{ size: 340, font: "heading", bold: true, color: { tone: "text", alpha: 0.08 }, align: "end", lineHeight: 1 }]),
      mid(ph("title", "title", 0, r(96, 293, 1088, 110), [heading(112)], "Section title")),
      mid(ph("subtitle", "body", 1, r(96, 427, 576, 33), [lede(20)], "What this part covers")),
    ],
  },
  BulletsSlide: {
    type: "obj",
    placeholders: [
      mid(ph("kicker", "body", 1, r(KX, 221, 1044, 20), [KICKER])),
      mid(ph("title", "title", 0, r(96, 261, 1088, 55), [heading(56)], "Title")),
      mid(ph("bullets", "body", 2, r(96, 356, 768, 143), [POINT(20, 16, 22), DETAIL(18, 22)], "First point")),
    ],
  },
  TwoColumnSlide: {
    type: "twoObj",
    // The columns stand side by side from one top line, so they keep their tops.
    placeholders: [
      mid(ph("kicker", "body", 1, r(KX, 197, 1044, 20), [KICKER])),
      mid(ph("title", "title", 0, r(96, 237, 1088, 51), [heading(52)], "Title")),
      ph("left.heading", "body", 3, r(96, 361, 520, 20), [MONO_SMALL("accent", 0.25)]),
      ph("left", "body", 4, r(96, 397, 520, 220), [POINT(18, 14, 18), DETAIL(16, 18, 2)]),
      ph("right.heading", "body", 5, r(664, 361, 520, 20), [MONO_SMALL("accent", 0.25)]),
      ph("right", "body", 6, r(664, 397, 520, 220), [POINT(18, 14, 18), DETAIL(16, 18, 2)]),
    ],
  },
  QuoteSlide: {
    type: "cust",
    placeholders: [
      mid(ph("quote", "body", 1, r(96, 321, 896, 110), [{ size: 64, font: "heading", color: { tone: "text" }, lineHeight: 1.15, tracking: -0.01 }], "The quotation")),
      mid(ph("attribution", "body", 2, r(144, 471, 1040, 28), [{ size: 20, font: "body", color: { tone: "text" }, lineHeight: 1.4 }])),
    ],
  },
  BigStatSlide: {
    type: "cust",
    placeholders: [
      mid(ph("kicker", "body", 1, r(KX, 175, 1044, 20), [KICKER])),
      mid(ph("title", "title", 0, r(96, 214, 1088, 51), [heading(52)], "Title")),
      mid(ph("stat.0", "body", 2, r(96, 313, 528, 160), [{ size: FIGURE.value, font: "heading", bold: true, color: { tone: "primary" }, lineHeight: 1, tracking: -0.03 }])),
      mid(ph("stat.0.label", "body", 3, r(96, 489, 528, 28), [{ size: FIGURE.label, font: "body", color: { tone: "text" }, lineHeight: 1.4 }])),
      mid(ph("stat.0.note", "body", 4, r(96, 521, 528, 24), [{ size: FIGURE.note, font: "body", color: { tone: "muted" }, lineHeight: 1.5 }])),
      ph("aside", "chart", 5, r(688, 339, 496, 180), [lede(20)]),
    ],
  },
  ChartSlide: {
    type: "obj",
    placeholders: [
      mid(ph("kicker", "body", 1, r(KX, 219, 315, 20), [KICKER])),
      mid(ph("title", "title", 0, r(96, 259, 359, 153), [heading(52)], "Title")),
      mid(ph("insight", "body", 2, r(96, 436, 359, 65), [lede(20)], "The one thing the chart shows")),
      ph("chart", "chart", 3, r(527, 139, 633, 442), [lede(20)]),
    ],
  },
  ImageSlide: {
    type: "picTx",
    placeholders: [
      ph("kicker", "body", 1, r(KX, 80, 1044, 20), [KICKER]),
      ph("title", "title", 0, r(96, 120, 1088, 54), [heading(52)], "Title"),
      ph("image", "pic", 2, r(96, 206, 1088, 378), [lede(18)]),
      ph("caption", "body", 3, r(96, 600, 1088, 28), [{ size: 18, font: "body", color: { tone: "muted" }, lineHeight: 1.55 }], "A caption for the picture"),
    ],
  },
  ClosingSlide: {
    type: "cust",
    placeholders: [
      mid(ph("title", "title", 0, r(96, 248, 1088, 110), [heading(112)], "Thank you")),
      mid(ph("subtitle", "body", 1, r(96, 390, 672, 39), [lede(24)])),
      mid(ph("contact", "body", 2, r(96, 485, 1088, 20), [MONO_SMALL("accent")])),
    ],
  },
};

const rule = (id: string, x: number, y: number, w: number): ShapeItem => ({ kind: "shape", id, shape: "line", frame: r(x, y, w, 0), fill: null, stroke: { tone: "accent" }, weight: 1, radius: 0 });

/** A theme colour as a model colour: its hex when it is one, else a tone standing in. */
function themeColor(v: string | undefined, fallback: Color, alpha?: number): Color {
  const hex = hex6(v?.replace(/^#/, ""));
  const c: Color = hex ? { rgb: hex } : fallback;
  return alpha === undefined ? c : { ...c, alpha };
}

/** What a layout draws itself, under its parts: a section's rule, a chart's card, the rule
 *  before a quote's author, and a kicker's rule when every slide on the layout has a kicker
 *  (a slide layout draws for all its slides alike). */
export function layoutGraphics(name: string, theme: Theme, slides: ReadonlyArray<{ parts: readonly PartValue[] }>): ShapeItem[] {
  const out: ShapeItem[] = [];
  const kicker = LAYOUTS[name]?.placeholders.find((p) => p.part === "kicker");
  if (kicker && slides.length && slides.every((s) => s.parts.some((p) => p.part === "kicker" && !p.frame))) {
    const y = Math.round(kicker.frame.y / 9525 + kicker.frame.h / 9525 / 2);
    out.push(rule("kicker-rule", 96, y, 32));
  }
  if (name === "SectionSlide") out.push(rule("rule", 96, 260, 96));
  if (name === "TwoColumnSlide") {
    // Each column opens with a hairline in the border colour.
    const colors = theme.colors as Record<string, string | undefined>;
    const stroke = themeColor(colors.border, { tone: "muted" }, colors.border ? undefined : 0.2);
    for (const [id, x] of [["left-rule", 96], ["right-rule", 664]] as const) out.push({ ...rule(id, x, 336, 520), stroke });
  }
  if (name === "ClosingSlide") out.push(rule("rule", 96, 215, 96));
  if (name === "QuoteSlide" && slides.some((s) => s.parts.some((p) => p.part === "attribution"))) out.push(rule("attribution-rule", 96, 485, 32));
  if (name === "ChartSlide") {
    const colors = theme.colors as Record<string, string | undefined>;
    out.push({ kind: "shape", id: "card", shape: "rect", frame: r(503, 115, 681, 490), fill: themeColor(colors.surface, { tone: "muted" }, 0.3), stroke: themeColor(colors.border, { tone: "muted" }, colors.border ? undefined : 0.2), weight: 1, radius: 24 });
  }
  return out;
}

/** The slide layout of a layout, with its own drawing when the deck's theme and slides
 *  are given. */
export function layoutModel(name: string, theme?: Theme, slides: ReadonlyArray<{ parts: readonly PartValue[] }> = []): LayoutModel | null {
  const l = LAYOUTS[name];
  if (!l) return null;
  const graphics = theme ? layoutGraphics(name, theme, slides) : [];
  return { name, type: l.type, placeholders: l.placeholders.map((p) => ({ ...p, levels: p.levels.map((s) => ({ ...s })) as PlaceholderModel["levels"] })), ...(graphics.length ? { graphics } : {}) };
}

/** Where a part is measured on a drawn slide when it is not its own marked element: the
 *  element, and its top on the typical slide when the part follows that element's top. A
 *  columns' heading and points move with their column; a figure is measured from its top
 *  (its label and note are inside its element). A list of points is marked as `list` and is
 *  the part's own box, so it is placed like any part: by its middle, as its placeholder is
 *  anchored, so a list longer than the typical one grows both ways from where it sits. */
const MEASURED_AS: Record<string, Record<string, { el: string; top?: number }>> = {
  BulletsSlide: { bullets: { el: "list" } },
  TwoColumnSlide: { "left.heading": { el: "left", top: 336 }, left: { el: "left", top: 336 }, "right.heading": { el: "right", top: 336 }, right: { el: "right", top: 336 } },
  BigStatSlide: { "stat.0": { el: "stat.0", top: 313 } },
};

/** Each part's shift on this slide from its place on the slide layout, from where the drawn
 *  slide shows it (`measured`, canvas pixels): a part anchored at its middle by its middle,
 *  any other by its top. A part placed by hand keeps its own place; a shift under a pixel is
 *  noise and left out. */
export function partOffsets(layout: string, parts: PartValue[], measured: Readonly<Record<string, { y: number; h: number }>>): void {
  const spec = LAYOUTS[layout];
  if (!spec) return;
  for (const v of parts) {
    const p = spec.placeholders.find((x) => x.part === v.part);
    if (!p || v.frame || p.type === "chart" || p.type === "pic") continue;
    const as = MEASURED_AS[layout]?.[v.part];
    const m = measured[as?.el ?? v.part];
    if (!m) continue;
    const y = p.frame.y / EMU_PER_PX;
    const h = p.frame.h / EMU_PER_PX;
    const shift = as?.top !== undefined ? m.y - as.top : p.anchor === "ctr" ? m.y + m.h / 2 - (y + h / 2) : m.y - y;
    const rounded = Math.round(shift * 2) / 2;
    if (Math.abs(rounded) >= 1) v.offset = rounded;
  }
}

/** Why a slide stays outside the core, in the report's terms. */
export interface SlideProblem {
  part: string;
  kind: string;
  detail: string;
}

/** What a layout slide's props become. */
export interface LayoutSlide {
  layout: string;
  title: string;
  parts: PartValue[];
  problems: SlideProblem[];
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const text = (markup: string): { paragraphs: Paragraph[] } => ({ paragraphs: markup.split("\n").map((l) => paragraphOf(l)) });
const sep = (tone: "accent" = "accent"): Run => ({ text: "  •  ", marks: { tone } });

/** A slide's part overrides as the model's: a moved or sized part's frame, the styles of its
 *  first level. `base` is the part's place on the layout; `size` its size. */
function overrideOf(o: PartOverride | undefined, base: Rect | undefined, size: number): Pick<PartValue, "frame" | "style"> {
  if (!o) return {};
  const out: Pick<PartValue, "frame" | "style"> = {};
  if (base && (o.x !== undefined || o.y !== undefined || o.w !== undefined || o.h !== undefined)) {
    out.frame = { x: base.x + pxToEmu(o.x ?? 0), y: base.y + pxToEmu(o.y ?? 0), w: o.w !== undefined ? pxToEmu(o.w) : base.w, h: o.h !== undefined ? pxToEmu(o.h) : base.h };
  }
  const style: Partial<TextStyle> = {};
  const from = o.size ? TEXT_SIZE_PX[o.size] : size;
  if (o.size || o.step) style.size = o.step ? stepPx(from, o.step) : from;
  const tone = toneOf(o.tone);
  if (tone) style.color = { tone };
  if (o.align) style.align = o.align;
  if (o.bold !== undefined) style.bold = o.bold;
  if (o.italic !== undefined) style.italic = o.italic;
  if (Object.keys(style).length) out.style = style;
  return out;
}

/** A figure as the layout shows it: prefix, the value with its decimals, suffix. */
export function figureText(s: Record<string, unknown>): string {
  const v = s.value;
  const decimals = typeof s.decimals === "number" && Number.isInteger(s.decimals) && s.decimals >= 0 && s.decimals <= 6 ? s.decimals : 0;
  const shown = typeof v === "number" && Number.isFinite(v) ? v.toFixed(decimals) : typeof v === "string" ? v : "";
  return `${str(s.prefix) ?? ""}${shown}${str(s.suffix) ?? ""}`;
}

type Bullet = string | { text?: unknown; detail?: unknown };
function bulletParagraphs(list: unknown): Paragraph[] | null {
  if (!Array.isArray(list)) return null;
  const out: Paragraph[] = [];
  for (const b of list as Bullet[]) {
    if (typeof b === "string") out.push(paragraphOf(b, 0));
    else if (b && typeof b === "object" && typeof b.text === "string") {
      out.push(paragraphOf(b.text, 0));
      if (typeof b.detail === "string" && b.detail) out.push(paragraphOf(b.detail, 1));
    } else return null;
  }
  return out;
}

/** The chart a slot holds: the one element in it, a registry chart with its rows as a
 *  literal (or a constant of the slide's own); null when it is anything else. */
function slotChart(file: string, src: string, doc: SlideDoc, slot: "children" | "aside"): ChartModel | null | "absent" {
  const el = doc.element;
  let from: number;
  let to: number;
  if (slot === "children") {
    if (el.selfClosing) return "absent";
    const open = src.indexOf(">", el.attrs.length ? el.attrs[el.attrs.length - 1]!.to : el.from) + 1;
    const close = src.lastIndexOf(`</${el.name}`, el.to);
    from = open;
    to = close;
  } else {
    const a = el.attrs.find((x) => x.name === "aside");
    if (!a?.value) return "absent";
    from = a.value.from + 1;
    to = a.value.to - 1;
  }
  const inner = src.slice(from, to).trim();
  if (!inner) return "absent";
  const start = from + src.slice(from, to).indexOf("<");
  const chartEl = start >= from ? scanElementAt(src, start) : null;
  // One element and nothing else in the slot.
  if (!chartEl || !chartEl.selfClosing || src.slice(chartEl.to, to).trim() !== "" || src.slice(from, start).trim() !== "") return null;
  const kind = namedChart(file, src, chartEl.name);
  if (!kind) return null;
  const data = chartEl.attrs.find((x) => x.name === "data");
  if (!data?.value || src[data.value.from] !== "{") return null;
  const body = src.slice(data.value.from + 1, data.value.to - 1).trim();
  let rows: unknown = null;
  if (/^[A-Za-z_$][\w$]*$/.test(body)) rows = constValue(src, body);
  else {
    const lit = readLiteral(src, data.value.from + 1, data.value.to - 1);
    rows = lit ? valueOf(lit) : null;
  }
  return rows ? chartModel(kind, rows) : null;
}

/** A module constant's value when it is written as plain JSON (as generated decks write
 *  their rows); null for anything else. */
function constValue(src: string, name: string): unknown {
  const m = new RegExp(`(?:^|\\n)\\s*const\\s+${name.replace(/\$/g, "\\$")}\\s*(?::[^=]+)?=\\s*`).exec(src);
  if (!m) return null;
  const at = m.index + m[0].length;
  const open = src[at];
  if (open !== "[" && open !== "{") return null;
  let depth = 0;
  let inStr: string | null = null;
  for (let i = at; i < src.length && i < at + 2_000_000; i++) {
    const ch = src[i]!;
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(src.slice(at, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** A layout's picture prop (`image={{ src: photo, alt, fit, focus, zoom }}`) as a picture. */
function slidePicture(deckDir: string, file: string, src: string, doc: SlideDoc, frame: Rect): { picture: Picture; alt: string; frame: Rect; crop?: { l: number; t: number; r: number; b: number } } | { problem: SlideProblem } | null {
  const a = doc.element.attrs.find((x) => x.name === "image");
  if (!a?.value) return null;
  const body = src.slice(a.value.from, a.value.to);
  const srcIdent = /\bsrc\s*:\s*([A-Za-z_$][\w$]*)/.exec(body)?.[1];
  const path = srcIdent ? defaultImport(file, src, srcIdent) : null;
  const pic = path ? deckPicture(deckDir, path) : null;
  if (!pic || "unsupported" in pic) return { problem: { part: "image", kind: pic ? `${pic.unsupported}-picture` : "picture", detail: pic ? `an ${pic.unsupported.toUpperCase()} picture, which the file format does not hold` : "a picture that is not one of the deck's own files" } };
  const alt = /\balt\s*:\s*(["'])((?:\\.|(?!\1).)*)\1/.exec(body)?.[2] ?? "";
  const fit = /\bfit\s*:\s*["']contain["']/.test(body) ? "contain" : "cover";
  const focus = /\bfocus\s*:\s*(["'])([^"']*)\1/.exec(body)?.[2];
  const zoom = Number(/\bzoom\s*:\s*([\d.]+)/.exec(body)?.[1] ?? 1);
  const placed = placePicture(pic, frame, fit, focus, Number.isFinite(zoom) ? zoom : 1);
  return { picture: pic, alt, frame: placed.frame, ...(placed.crop ? { crop: placed.crop } : {}) };
}

/** A layout slide's values; null when the file is not a layout slide. Parts the core does
 *  not hold (a slot with something other than a native chart, a value worked out in code)
 *  are listed as problems: the slide is then carried whole. */
export function layoutSlide(deckDir: string, file: string, src: string): LayoutSlide | null {
  const doc = readSlide(file, src);
  if (!doc) return null;
  const layout = doc.layout;
  const spec = LAYOUTS[layout];
  // A picture prop names its import, which the slide reader counts as code; the picture is
  // read here from the file the import names.
  const problems: SlideProblem[] = doc.problems.filter((p) => p.path !== "image" && !p.path.startsWith("image.")).map((p) => ({ part: p.path || "slide", kind: "code", detail: p.why }));
  if (!spec || !Object.hasOwn(LAYOUT_SCHEMA, layout)) return { layout, title: "", parts: [], problems: [{ part: "slide", kind: "layout", detail: `the layout ${layout} has no slide layout yet` }] };
  const overrides = "overrides" in doc.parts ? doc.parts.overrides : {};
  if ("why" in doc.parts) problems.push({ part: "parts", kind: "code", detail: doc.parts.why });
  const node = (path: string) => doc.nodes.find((n) => n.path === path);
  const val = (path: string) => node(path)?.value;
  const holder = (part: string) => spec.placeholders.find((p) => p.part === part);
  const parts: PartValue[] = [];
  const put = (part: string, content: PartValue["content"], extra: Partial<PartValue> = {}) => {
    const p = holder(part);
    if (!p) return;
    const size = extra.style?.size ?? p.levels[0].size;
    const o = overrideOf(overrides[part], p.frame, size);
    const style = { ...(extra.style ?? {}), ...(o.style ?? {}) };
    parts.push({ part, content, ...(o.frame ? { frame: o.frame } : extra.frame ? { frame: extra.frame } : {}), ...(Object.keys(style).length ? { style } : {}) });
  };
  const textPart = (part: string, value: unknown, style?: Partial<TextStyle>) => {
    const s = str(value);
    if (s) put(part, text(s), style ? { style } : {});
  };
  const titleText = plain(val("title") ?? val("quote") ?? "");
  const sized = (scale: "hero" | "large" | "medium", base: number) => {
    const px = headingPx(titleText, scale);
    return px === base ? undefined : { size: px };
  };

  switch (layout) {
    case "TitleSlide": {
      textPart("kicker", val("kicker"));
      textPart("title", val("title"), sized("hero", 88));
      textPart("subtitle", val("subtitle"));
      const byline = str(val("byline"));
      const date = str(val("date"));
      if (byline || date) {
        const runs = [...(byline ? runsOf(byline) : []), ...(byline && date ? [sep()] : []), ...(date ? runsOf(date) : [])];
        put("byline", { paragraphs: [{ level: 0, runs }] });
      }
      const pic = slidePicture(deckDir, file, src, doc, r(0, 0, 1280, 720));
      if (pic) problems.push("problem" in pic ? pic.problem : { part: "image", kind: "title-picture", detail: "a title slide with a picture" });
      break;
    }
    case "SectionSlide": {
      const index = val("index");
      if (typeof index === "number") put("index", text(String(index).padStart(2, "0")));
      textPart("title", val("title"), sized("hero", 112));
      textPart("subtitle", val("subtitle"));
      break;
    }
    case "BulletsSlide": {
      textPart("kicker", val("kicker"));
      const paras = bulletParagraphs(val("bullets"));
      const items = Array.isArray(val("bullets")) ? (val("bullets") as Bullet[]) : [];
      const load = items.reduce<number>((n, b) => n + plain(typeof b === "string" ? b : b.text).length + plain(typeof b === "string" ? "" : b.detail).length, 0);
      const heavy = (load > 520 && items.length >= 4) || items.length > 8;
      const dense = items.length > 4 || items.some((b) => typeof b !== "string" && !!b.detail);
      textPart("title", val("title"), sized(heavy ? "medium" : "large", 56));
      if (paras) put("bullets", { paragraphs: paras }, heavy ? { style: { size: 16 } } : dense ? {} : { style: { size: 24 } });
      else problems.push({ part: "bullets", kind: "code", detail: "the points are worked out in code" });
      break;
    }
    case "TwoColumnSlide": {
      textPart("kicker", val("kicker"));
      textPart("title", val("title"), sized("medium", 52));
      for (const side of ["left", "right"] as const) {
        const col = val(side) as Record<string, unknown> | undefined;
        if (!col || typeof col !== "object") continue;
        textPart(`${side}.heading`, col.heading);
        const paras: Paragraph[] = [];
        if (typeof col.text === "string") paras.push(...col.text.split("\n").map((l) => paragraphOf(l)));
        const b = bulletParagraphs(col.bullets ?? []);
        if (b) paras.push(...b);
        // A column of text alone is set as the layout sets it: larger, looser, muted, no dots.
        const textOnly = typeof col.text === "string" && !b;
        if (paras.length) put(side, { paragraphs: paras }, textOnly ? { style: { size: 20, lineHeight: 1.625, bullet: false, color: { tone: "muted" }, spaceBefore: 0 } } : {});
        if (col.children !== undefined || node(`${side}.children`)?.range) problems.push({ part: side, kind: "custom-component", detail: "a column with elements of its own" });
      }
      break;
    }
    case "QuoteSlide": {
      const q = str(val("quote"));
      if (q) put("quote", text(q), quotePx(plain(q).length) === 64 ? {} : { style: { size: quotePx(plain(q).length) } });
      const by = str(val("attribution"));
      const role = str(val("role"));
      if (by || role) put("attribution", { paragraphs: [{ level: 0, runs: [...(by ? runsOf(by) : []), ...(by && role ? [{ text: "  ", marks: {} }] : []), ...(role ? runsOf(role).map((x) => ({ text: x.text, marks: { tone: "muted" as const, step: -1 as const, ...x.marks } })) : [])] }] });
      break;
    }
    case "BigStatSlide": {
      textPart("kicker", val("kicker"));
      textPart("title", val("title"), sized("medium", 52));
      const stats = Array.isArray(val("stat")) ? (val("stat") as Array<Record<string, unknown>>) : [];
      if (stats.length !== 1) problems.push({ part: "stats", kind: "stats", detail: `${stats.length} figures (the slide layout holds one)` });
      const s = stats[0];
      if (s && typeof s === "object") {
        put("stat.0", text(figureText(s)));
        textPart("stat.0.label", s.label);
        textPart("stat.0.note", s.note);
      }
      const aside = slotChart(file, src, doc, "aside");
      if (aside === null) problems.push({ part: "aside", kind: "custom-component", detail: "an aside that is not one of the registry's native charts" });
      else if (aside !== "absent") put("aside", { chart: { ...aside, axes: false, legend: false } });
      break;
    }
    case "ChartSlide": {
      textPart("kicker", val("kicker"));
      textPart("title", val("title"));
      textPart("insight", val("insight"));
      const chart = slotChart(file, src, doc, "children");
      if (chart === null || chart === "absent") problems.push({ part: "chart", kind: "custom-component", detail: chart === null ? "a chart that is not one of the registry's native charts, or rows worked out in code" : "a chart slide without a chart" });
      else put("chart", { chart });
      if (slotChart(file, src, doc, "aside") !== "absent") problems.push({ part: "aside", kind: "custom-component", detail: "an aside of its own" });
      break;
    }
    case "ImageSlide": {
      textPart("kicker", val("kicker"));
      textPart("title", val("title"), sized("medium", 52));
      textPart("caption", val("caption"));
      const frame = holder("image")!.frame;
      const pic = slidePicture(deckDir, file, src, doc, frame);
      if (pic && "problem" in pic) problems.push(pic.problem);
      else if (pic) put("image", { picture: pic.picture, alt: pic.alt }, pic.frame !== frame ? { frame: pic.frame } : {});
      break;
    }
    case "ClosingSlide": {
      textPart("title", val("title"), sized("hero", 112));
      textPart("subtitle", val("subtitle"));
      const contact = str(val("contact"));
      const url = str(val("url"));
      if (contact || url) put("contact", { paragraphs: [{ level: 0, runs: [...(contact ? runsOf(contact) : []), ...(contact && url ? [sep()] : []), ...(url ? runsOf(url) : [])] }] });
      break;
    }
  }
  // Parts hidden by hand are left off the slide.
  for (const [part, o] of Object.entries(overrides)) {
    if (o?.hidden) {
      const k = parts.findIndex((p) => p.part === part);
      if (k >= 0) parts.splice(k, 1);
    }
  }
  return { layout, title: titleText, parts, problems };
}

export { plainText };
