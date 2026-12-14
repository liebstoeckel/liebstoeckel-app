// One slide of the deck model as deck source: a layout slide (the layout's props, the
// `parts` it overrides, its free layer) or a slide of the free layer alone, its pictures as
// files of the deck, its charts as the registry's own, its notes. The rule of every writer
// of deck source holds here: values from the file are written only as JSON literals, and
// the only code is the slide's own imports and the bindings they make, named by us.
//
// Each value is written so the export reads it back as it was: a title's size is left to
// the layout when the layout picks the same size for those words, a free item states only
// what differs from the look it draws, a picture's cut becomes the focus and zoom that cut
// it the same way. What the deck's closed sets cannot hold (a colour that is no tone of the
// brand, a stroke between two weights) is rounded to the nearest it can and reported.

import { LAYER_LOOKS, serialiseRich, stepPx, TABLE_WEIGHT_PX, tableRowPx, type LayerLook, type PartOverride, type TableWeight, type TextTone } from "@liebstoeckel/components/markup";
import type { BrandModel, CarriedItem, CarriedPart, NumberPlace, ChartItem, ChartModel, Color, Item, Paragraph, PartValue, Picture, PictureItem, Rect, ShapeItem, TableItem, TextItem, TextStyle } from "../model";
import { tableFill } from "../table";
import { EMU_PER_PX } from "../emu";
import { sha256 } from "../ids";
import { CHART_BINDINGS, SPARKLINE_BINDING, type ChartBinding } from "../spec/charts";
import { layerItemLine, layerLiteral, visibleSeparators, type LayerItemSpec } from "../spec/layer";
import { headingPx, LAYOUTS, quotePx } from "../source/layouts";
import { layerItems, LOOK_STYLE, RADIUS_PX, TEXT_PX, WEIGHT_PX, textHeight } from "../source/layer";
import { itemDigest } from "../carried";
import { chartModel } from "../source/charts";
import { pictureSize, placePicture } from "../source/pictures";
import { paragraphsOf, plain } from "../source/text";
import { sizeMarks } from "../read/deck";

/** A slide as the import writes it: our layout (or none) and its parts by our names. */
export interface SlideOut {
  /** The slide's id, its file's stem. */
  id: string;
  layout: string | null;
  /** The parts keep their places and sizes as overrides (a file of ours, or a layout
   *  mapped from another file's). */
  own: boolean;
  /** The layout was mapped from another file's: its empty lines are dropped. */
  foreign?: boolean;
  parts: PartValue[];
  /** The free layer; carried items stand in as a picture or a marked box. */
  items: Item[];
  notes: string;
  hidden: boolean;
  /** The backdrop look it shows, when it is not the deck's first (`backdropProps`). */
  look?: string;
  /** Its own background, which its look draws in place of the look's own (`backdropProps`). */
  ground?: { color: string } | { picture: Picture };
  /** The slide number it shows in a place of its look's (`backdropProps`): the place (the
   *  layout's slide-number place, or its date's, footer's or header's) and the words around
   *  the number. */
  number?: { at: NumberPlace; before: string; after: string };
  /** The transition it sets for itself (`export const transition`), a preset's name, where
   *  it differs from the deck's. */
  transition?: string;
}

/** What the slides of one import share: the brand (for the nearest tone), the pictures
 *  written so far (by digest, so one picture is one file), the deck's files, the registry
 *  charts the slides use, and what draws a carried element. */
export interface WriteEnv {
  brand: BrandModel;
  pictures: Map<string, string>;
  /** Deck-relative path to contents: everything the import writes. */
  files: Map<string, string | Uint8Array>;
  /** Registry items the slides need (`bar-chart`). */
  chartItems: Set<string>;
  /** A picture of a carried element, or null when nothing can draw one. */
  drawCarried?: (slide: string, item: CarriedItem) => Picture | null;
  /** What the deck folder already holds at a deck-relative path (null: nothing), in an
   *  update: a picture never takes a name another slide's picture has on disk. */
  onDisk?: (path: string) => Uint8Array | null;
  /** Where a frame of the file's slide shows on the canvas, when the file's slide is
   *  fitted onto it (a 4:3 file): a carried element keeps its file's frame, for its XML and
   *  its picture, while its stand-in is drawn where the slide shows it. */
  fit?: (r: Rect) => Rect;
}

/** A carried element as the slide holds it now. */
export interface StandInfo {
  id: string;
  why: string;
  item: CarriedItem;
  /** The free layer item standing in, or null when it has no place on the slide. */
  stand: { kind: "image" | "shape"; x: number; y: number; w: number; h: number; picture?: string } | null;
  drawn: boolean;
}

export interface SlideWritten {
  file: string;
  text: string;
  /** Values rounded to what the deck can hold, in words. */
  simplified: string[];
  carried: StandInfo[];
  /** The names of chart series the rows the slide writes do not hold (a bar chart's one
   *  series is "value" in the deck), by the chart's key on the slide (`chart`, `aside`, a
   *  layer item's `layer.<id>`): kept beside the slide for the export. */
  chartNames: Record<string, string[]>;
  /** Items converted from elements kept as they came (see `Sourced`). */
  sourced: Sourced[];
}

/** An element the import converted into free items and keeps as it came: written back
 *  while every item it became is still what the import wrote (each by a digest of its
 *  model, as the export reads it from the slide). A group's members share one. */
export interface Sourced {
  /** The first item's key, `layer.<id>`. */
  id: string;
  part: CarriedPart;
  frame: Rect;
  members: Array<{ id: string; model: string }>;
}

/** EMU as canvas pixels, to four places (a whole EMU comes back from them). */
export const px = (emu: number): number => Math.round((emu / EMU_PER_PX) * 10000) / 10000;

const EXT: Record<Picture["contentType"], string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif" };

/** Marks as they may sit on white space: without bold, italic and strike, whose markers
 *  read back only against words (`** **` is two stars and a space). */
function spaceMarks(marks: Paragraph["runs"][number]["marks"]): Record<string, unknown> {
  const { bold: _b, italic: _i, strike: _s, ...rest } = marks;
  return rest;
}

/** A paragraph's runs as the inline markup. Spaces at the edges of a marked run move out
 *  of its emphasis, so the markup's delimiters sit against words (`**Note:** *this*`,
 *  where `**Note: ***this*` would not read back); a run of white space alone loses its
 *  emphasis (a bold tab is a tab). Its other marks (a tone, a size step, an underline, a
 *  link) stay on the spaces. Characters that would start markup are escaped. */
export function markupOf(p: Paragraph): string {
  const runs: Array<{ text: string; marks: Record<string, unknown> }> = [];
  for (const r of p.runs) {
    const marked = Object.keys(r.marks).length > 0;
    const m = marked ? /^(\s*)([\s\S]*?)(\s*)$/.exec(r.text) : null;
    if (!m) {
      runs.push({ text: r.text, marks: { ...r.marks } });
      continue;
    }
    if (!m[2]) {
      runs.push({ text: r.text, marks: spaceMarks(r.marks) });
      continue;
    }
    if (m[1]) runs.push({ text: m[1], marks: spaceMarks(r.marks) });
    runs.push({ text: m[2], marks: { ...r.marks } });
    if (m[3]) runs.push({ text: m[3], marks: spaceMarks(r.marks) });
  }
  // A line break inside the paragraph is the markup's U+2028, so it stays one (a "\n" is
  // the next paragraph).
  return serialiseRich(runs.map((r) => ({ ...r, text: r.text.replace(/\n/g, LINE_BREAK) })) as Parameters<typeof serialiseRich>[0]);
}

/** U+2028 (LINE SEPARATOR), the markup's line break inside a paragraph. */
const LINE_BREAK = "\u2028";
/** Paragraphs as a text value, one line each. */
export const textOf = (paras: readonly Paragraph[]): string => paras.map(markupOf).join("\n");

/** Points and their detail lines as a layout's bullets. */
export function bulletsOf(paras: readonly Paragraph[], dropEmpty: boolean): Array<string | { text: string; detail?: string }> {
  const out: Array<string | { text: string; detail?: string }> = [];
  // A list whose points all sit one level in (a foreign file's content placeholder often
  // starts there) is a list of points, not one point and its details.
  const top = dropEmpty && paras.length && paras.every((p) => p.level === 1) ? 1 : 0;
  for (const p of paras) {
    const t = markupOf(p);
    if (dropEmpty && !plain(t).trim()) continue;
    const last = out[out.length - 1];
    if (p.level > top && last !== undefined) {
      if (typeof last === "string") out[out.length - 1] = { text: last, detail: t };
      else last.detail = last.detail ? `${last.detail}\n${t}` : t;
    } else out.push(t);
  }
  return out;
}

/** The tone of a colour: its own, or the brand's nearest. */
export function toneNear(c: Color, brand: BrandModel): { tone: TextTone; exact: boolean } {
  if ("tone" in c) return { tone: c.tone, exact: c.alpha === undefined };
  const rgb = (h: string) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const want = rgb(c.rgb);
  let best: TextTone = "text";
  let dist = Infinity;
  for (const [t, hex] of Object.entries(brand.tones) as Array<[TextTone, string]>) {
    const have = rgb(hex);
    const d = have.reduce((s, v, i) => s + (v - want[i]!) ** 2, 0);
    if (d < dist) {
      dist = d;
      best = t;
    }
  }
  return { tone: best, exact: false };
}

const near = <K extends string>(table: Readonly<Record<K, number>>, v: number): K => (Object.entries(table) as Array<[K, number]>).reduce((a, b) => (Math.abs(b[1] - v) < Math.abs(a[1] - v) ? b : a))[0];

/** The step from `base` that draws `size`, the nearest when none does. */
function stepFor(size: number, base: number): { step?: number; exact: boolean } {
  if (Math.round(size) === Math.round(base)) return { exact: true };
  let best = 0;
  for (let st = -4; st <= 8; st++) {
    if (stepPx(base, st) === Math.round(size)) return { step: st, exact: true };
    if (Math.abs(stepPx(base, st) - size) < Math.abs(stepPx(base, best) - size)) best = st;
  }
  return best ? { step: best, exact: false } : { exact: false };
}

/** Slide-local state while writing one slide: its imports and what was rounded. */
class SlideCtx {
  readonly pictures = new Map<string, string>();
  readonly charts = new Map<string, ChartBinding>();
  readonly simplified: string[] = [];
  readonly carried: StandInfo[] = [];
  readonly sourced: Sourced[] = [];
  readonly chartNames: Record<string, string[]> = {};
  constructor(
    readonly slide: SlideOut,
    readonly env: WriteEnv,
  ) {}

  /** The binding of a picture, written to the deck's assets once. */
  picture(p: Picture, hint: string): string {
    const key = sha256(p.data);
    let path = this.env.pictures.get(key);
    if (!path) {
      const base = `assets/${this.slide.id}-${hint.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "picture"}`;
      path = `${base}.${EXT[p.contentType]}`;
      // A name this import writes, or one the deck has for other bytes, is taken; the deck's
      // own copy of these very bytes is used as it is.
      for (let n = 2; ; n++) {
        if (!this.env.files.has(path)) {
          const disk = this.env.onDisk?.(path) ?? null;
          if (!disk) {
            this.env.files.set(path, p.data);
            break;
          }
          if (sha256(disk) === key) break;
        }
        path = `${base}-${n}.${EXT[p.contentType]}`;
      }
      this.env.pictures.set(key, path);
    }
    let binding = this.pictures.get(path);
    if (!binding) {
      binding = `picture${this.pictures.size + 1}`;
      this.pictures.set(path, binding);
    }
    return binding;
  }

  /** The binding of a registry chart's component. */
  chart(kind: ChartModel["kind"]): string {
    const b = kind === "sparkline" ? SPARKLINE_BINDING : CHART_BINDINGS[kind];
    this.charts.set(b.component, b);
    this.env.chartItems.add(b.item);
    return b.component;
  }

  /** Keeps a chart's series names when the rows written for it would read back with others. */
  names(key: string, c: ChartModel, rows: unknown): void {
    const back = chartModel(c.kind, rows)?.series.map((x) => x.name);
    const want = c.series.map((x) => x.name);
    if (back && back.length === want.length && back.some((n, i) => n !== want[i])) this.chartNames[key] = want;
  }

  rounded(what: string): void {
    if (!this.simplified.includes(what)) this.simplified.push(what);
  }

  tone(c: Color | null | undefined): TextTone | undefined {
    if (!c) return undefined;
    const t = toneNear(c, this.env.brand);
    if (!t.exact) this.rounded("rgb" in c ? `a colour (#${c.rgb}) that is no tone of the brand, drawn in its nearest tone (${t.tone})` : "a colour's transparency");
    return t.tone;
  }
}

// ---- charts ----

const numOr = (s: string): number | string => (/^-?\d+(?:\.\d+)?$/.test(s.trim()) ? Number(s) : s);

/** Whether the deck holds a chart as one of its registry charts. */
export function chartFits(c: ChartModel): boolean {
  if (!c.series.length || !c.categories.length) return false;
  if (c.kind === "line") return true;
  if (c.series.length !== 1) return false;
  if (c.kind === "sparkline") return c.series[0]!.values.every((v) => v !== null);
  return true;
}

/** A chart's rows in the registry chart's own schema. */
export function chartRows(c: ChartModel): unknown {
  const s0 = c.series[0]!;
  switch (c.kind) {
    case "bar":
    case "horizontal-bar":
    case "donut":
      return c.categories.map((label, i) => ({ label, value: s0.values[i] ?? null }));
    case "area":
      return c.categories.map((x, i) => ({ x: numOr(x), y: s0.values[i] ?? null }));
    case "line":
      return c.series.map((s) => ({ label: s.name, points: c.categories.flatMap((x, i) => (s.values[i] === null || s.values[i] === undefined ? [] : [{ x: numOr(x), y: s.values[i] }])) }));
    case "sparkline":
      return s0.values;
  }
}

// ---- the free layer ----

const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;

/** Free layer ids for the slide's items: the id after `layer.`, made a short name. */
function layerIds(items: readonly Item[]): string[] {
  const taken = new Set<string>();
  return items.map((it, k) => {
    const raw = it.id.startsWith("layer.") ? it.id.slice(6) : it.id;
    let id = ITEM_ID.test(raw) ? raw : raw.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+/, "").slice(0, 32) || `item-${k + 1}`;
    if (!ITEM_ID.test(id)) id = `item-${k + 1}`;
    const base = id;
    for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 28)}-${n}`;
    taken.add(id);
    return id;
  });
}

const box = (r: Rect) => ({ x: px(r.x), y: px(r.y), w: px(r.w) });

function textItem(it: TextItem, id: string, ctx: SlideCtx): LayerItemSpec {
  const flat = it.paragraphs.some((p) => p.level === 1);
  if (flat) ctx.rounded("a text box's second level, written as plain lines");
  const text = textOf(it.paragraphs);
  const s = it.style;
  type Pick = { look?: LayerLook; base: TextStyle; cost: number };
  const fits: Pick[] = [];
  for (const look of [undefined, ...LAYER_LOOKS] as Array<LayerLook | undefined>) {
    const base: TextStyle = look ? LOOK_STYLE[look] : { size: TEXT_PX, font: "body", color: { tone: "text" } };
    if (base.font !== s.font || !!base.caps !== !!s.caps || (base.bold && !s.bold) || (base.italic && !s.italic)) continue;
    const st = stepFor(s.size, base.size);
    let cost = (look ? 1 : 0) + (st.step ? 1 : 0) + (st.exact ? 0 : 10);
    const tone = s.color && "tone" in s.color ? s.color.tone : null;
    const baseTone = base.color && "tone" in base.color ? base.color.tone : null;
    if (tone !== baseTone) cost++;
    if (s.bold && !base.bold) cost++;
    if (s.italic && !base.italic) cost++;
    fits.push({ ...(look ? { look } : {}), base, cost });
  }
  const pick = fits.sort((a, b) => a.cost - b.cost)[0] ?? { base: { size: TEXT_PX, font: "body", color: { tone: "text" } } as TextStyle, cost: 99 };
  if (!fits.length) ctx.rounded("a text box in a face or case the deck's looks do not draw");
  const out: LayerItemSpec & { kind: "text" } = { id, kind: "text", ...box(it.frame), text };
  if (pick.look) out.look = pick.look;
  const st = stepFor(s.size, pick.base.size);
  if (!st.exact) ctx.rounded(`a text size (${s.size}px) between the deck's steps, drawn at the nearest`);
  if (st.step) out.step = st.step;
  const baseTone = pick.base.color && "tone" in pick.base.color ? pick.base.color.tone : null;
  const tone = ctx.tone(s.color);
  if (tone && tone !== baseTone) out.tone = tone;
  const align = s.align ?? (it.paragraphs.length && it.paragraphs.every((p) => p.align === it.paragraphs[0]!.align) ? it.paragraphs[0]!.align : undefined);
  if (align) out.align = align;
  if (s.bold && !pick.base.bold) out.bold = true;
  if (s.italic && !pick.base.italic) out.italic = true;
  const size = st.step ? stepPx(pick.base.size, st.step) : pick.base.size;
  const h = px(it.frame.h);
  if (h !== textHeight(paragraphsOf(text), size, Math.max(1, out.w))) out.h = h;
  if (it.rotate) out.rotate = it.rotate;
  if (it.behind) out.behind = true;
  return out;
}

/** The fit, focus and zoom that place a picture as the item does. */
function placement(it: { picture: Picture; frame: Rect; crop?: PictureItem["crop"] }, ctx: SlideCtx): { fit?: "contain"; focus?: string; zoom?: number } {
  const size = pictureSize(it.picture);
  if (!size || !size.w || !size.h || !it.frame.w || !it.frame.h) return {};
  const frame = { ...it.frame, w: Math.abs(it.frame.w), h: Math.abs(it.frame.h) };
  if (!it.crop) {
    if (placePicture(it.picture, frame).crop) ctx.rounded("a picture stretched to its frame, shown cut to fill it instead");
    return {};
  }
  const pa = size.w / size.h;
  const fa = frame.w / frame.h;
  const sw0 = pa > fa ? fa / pa : 1;
  const sw = 1 - (it.crop.l + it.crop.r) / 100000;
  const sh = 1 - (it.crop.t + it.crop.b) / 100000;
  const zoom = Math.min(4, Math.max(1, sw0 / Math.max(sw, 1e-6)));
  const fx = 1 - sw > 1e-6 ? it.crop.l / 100000 / (1 - sw) : 0.5;
  const fy = 1 - sh > 1e-6 ? it.crop.t / 100000 / (1 - sh) : 0.5;
  const r = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
  const crop = it.crop;
  const miss = (o: { focus?: string; zoom?: number }) => {
    const back = placePicture(it.picture, frame, "cover", o.focus, o.zoom ?? 1).crop ?? { l: 0, t: 0, r: 0, b: 0 };
    return (["l", "t", "r", "b"] as const).reduce((m, k) => Math.max(m, Math.abs(back[k] - crop[k])), 0);
  };
  // The shortest numbers that cut the picture exactly as the file does.
  let best: { focus?: string; zoom?: number } = {};
  let bestMiss = Infinity;
  for (const d of [0, 1, 2, 4]) {
    const o: { focus?: string; zoom?: number } = {};
    if (r(fx * 100, d) !== 50 || r(fy * 100, d) !== 50) o.focus = `${r(fx * 100, d)}% ${r(fy * 100, d)}%`;
    if (r(zoom, d + 2) !== 1) o.zoom = r(zoom, d + 2);
    const m = miss(o);
    if (m < bestMiss) {
      best = o;
      bestMiss = m;
    }
    if (m === 0) break;
  }
  if (bestMiss > 1) ctx.rounded("a picture's cut, drawn as the nearest focus and zoom");
  return best;
}

function pictureItem(it: PictureItem, id: string, ctx: SlideCtx): LayerItemSpec {
  const binding = ctx.picture(it.picture, id);
  const out: LayerItemSpec & { kind: "image" } = { id, kind: "image", src: { binding }, alt: it.alt, ...box(it.frame), ...placement(it, ctx) };
  // Without a height the picture keeps its own proportions at its width.
  const natural = placePicture(it.picture, { x: 0, y: 0, w: it.frame.w, h: it.frame.w }, "contain").frame;
  const h = Math.round((natural.h / natural.w) * it.frame.w) || it.frame.w;
  if (h !== it.frame.h || !pictureSize(it.picture)) out.h = px(it.frame.h);
  if (it.behind) out.behind = true;
  return out;
}

function shapeItem(it: ShapeItem, id: string, ctx: SlideCtx): LayerItemSpec {
  const out: LayerItemSpec & { kind: "shape" } = { id, kind: "shape", shape: it.shape, ...box(it.frame) };
  const line = it.shape === "line" || it.shape === "arrow";
  const fill = line ? undefined : ctx.tone(it.fill);
  const stroke = ctx.tone(it.stroke);
  if (fill) out.fill = fill;
  if (!stroke) {
    if (line || !fill) out.stroke = "none";
  } else if (line ? stroke !== "accent" : fill || stroke !== "accent") out.stroke = stroke;
  if (stroke) {
    const w = near(WEIGHT_PX, it.weight);
    if (WEIGHT_PX[w] !== Math.round(it.weight)) ctx.rounded(`a line ${it.weight}px wide, drawn ${w}`);
    if (w !== "regular") out.weight = w;
  }
  if (it.shape === "rect" && it.radius) {
    const r = near(RADIUS_PX, it.radius);
    if (RADIUS_PX[r] !== Math.round(it.radius)) ctx.rounded(`a corner radius of ${it.radius}px, drawn ${r}`);
    if (r !== "none") out.radius = r;
  }
  const h = px(it.frame.h);
  if (line ? h !== 0 : h !== out.w) out.h = h;
  if (it.text) shapeText(it.text, out, ctx);
  if (it.rotate && !line) out.rotate = it.rotate;
  if (it.behind) out.behind = true;
  return out;
}

/** The words inside a shape: body text at the nearest step, in a tone, across as given. */
function shapeText(t: NonNullable<ShapeItem["text"]>, out: LayerItemSpec & { kind: "shape" }, ctx: SlideCtx): void {
  if (t.paragraphs.some((p) => p.level === 1)) ctx.rounded("a shape's second level of text, written as plain lines");
  if (t.style.font !== "body" || t.style.caps || t.style.bold || t.style.italic) ctx.rounded("the words in a shape in a face, weight or case of their own, drawn as body text");
  out.text = textOf(t.paragraphs);
  const st = stepFor(t.style.size, TEXT_PX);
  if (!st.exact) ctx.rounded(`a text size (${t.style.size}px) between the deck's steps, drawn at the nearest`);
  if (st.step) out.step = st.step;
  const tone = ctx.tone(t.style.color);
  if (tone && tone !== "text") out.tone = tone;
  const align = t.style.align ?? (t.paragraphs.length && t.paragraphs.every((p) => p.align === t.paragraphs[0]!.align) ? t.paragraphs[0]!.align : undefined) ?? "start";
  if (align !== "center") out.align = align;
}

function chartItem(it: ChartItem, id: string, ctx: SlideCtx): LayerItemSpec {
  const out: LayerItemSpec & { kind: "chart" } = { id, kind: "chart", chart: { binding: ctx.chart(it.chart.kind) }, data: chartRows(it.chart) as Array<Record<string, unknown>>, ...box(it.frame) };
  ctx.names(`layer.${id}`, it.chart, out.data);
  if (it.frame.h !== Math.round(it.frame.w * 0.7) && Math.round(px(it.frame.h)) !== Math.round(out.w * 0.7)) out.h = px(it.frame.h);
  else if (px(it.frame.h) !== Math.round(out.w * 0.7)) out.h = px(it.frame.h);
  if (it.behind) out.behind = true;
  return out;
}

/** A table as the layer writes it: its words as the markup per cell, a cell as an object
 *  where it spans or sets its own fill, colour or side; its shares, fills, lines and type
 *  only where they are not the defaults. */
function tableItem(it: TableItem, id: string, ctx: SlideCtx): LayerItemSpec {
  const t = it.table;
  const w = px(t.cols.reduce((a, b) => a + b, 0));
  const out: LayerItemSpec & { kind: "table" } = { id, kind: "table", x: px(it.frame.x), y: px(it.frame.y), w, rows: [] };
  const key = (c: Color | null | undefined) => (c ? JSON.stringify(c) : "null");
  const fillName = (c: Color | null) => (c ? ctx.tone(c) : "none");
  const textTone = (c: Color | undefined) => (c ? ctx.tone(c) : undefined);
  const st = stepFor(t.style.size, TEXT_PX);
  if (!st.exact) ctx.rounded(`a table's text size (${t.style.size}px) between the deck's steps, drawn at the nearest`);
  if (t.style.lineHeight === undefined || Math.abs(t.style.lineHeight - 1.3) > 0.01) ctx.rounded("a table's line spacing, drawn at the deck's own");
  if (t.rows.some((r) => r.cells.some((c) => c?.paragraphs.some((p) => p.align)))) ctx.rounded("a table cell's lines set to different sides, drawn as the cell's");
  const tableTone = textTone(t.style.color);
  out.rows = t.rows.map((row, r) =>
    row.cells.map((cell) => {
      if (!cell) return null;
      const text = textOf(cell.paragraphs);
      const o: { text: string; span?: number; down?: number; fill?: string; tone?: string; align?: string; valign?: string } = { text };
      if (cell.span && cell.span > 1) o.span = cell.span;
      if (cell.down && cell.down > 1) o.down = cell.down;
      if (key(cell.fill) !== key(tableFill(t, r))) o.fill = fillName(cell.fill);
      const tone = textTone(cell.color);
      if (tone && tone !== tableTone) o.tone = tone;
      if (cell.align) o.align = cell.align;
      if (cell.valign) o.valign = cell.valign;
      return Object.keys(o).length === 1 ? text : o;
    }),
  );
  const pxs = (v: readonly number[]) => v.map(px);
  const equal = (v: readonly number[]) => v.every((x) => Math.abs(x - v[0]!) <= 1);
  if (!equal(t.cols)) out.cols = pxs(t.cols);
  const h = px(t.rows.reduce((a, r) => a + r.h, 0));
  if (!equal(t.rows.map((r) => r.h))) out.heights = pxs(t.rows.map((r) => r.h));
  if (Math.abs(h - t.rows.length * tableRowPx(st.step ?? 0)) > 0.5) out.h = h;
  if (t.header) out.header = true;
  if (t.header && t.fills.head) out.head = fillName(t.fills.head);
  if (t.fills.body) out.fill = fillName(t.fills.body);
  if (t.band && t.fills.band) out.band = fillName(t.fills.band);
  const stroke = t.lines.color ? ctx.tone(t.lines.color) : "none";
  if (stroke !== "muted") out.stroke = stroke;
  if (t.lines.color) {
    const wt = near(TABLE_WEIGHT_PX, t.lines.weight) as TableWeight;
    if (Math.abs(TABLE_WEIGHT_PX[wt] - t.lines.weight) > 0.05) ctx.rounded(`a table's lines ${t.lines.weight}px wide, drawn ${wt}`);
    if (wt !== "hair") out.weight = wt;
  }
  if (tableTone && tableTone !== "text") out.tone = tableTone;
  if (st.step) out.step = st.step;
  if (t.style.align && t.style.align !== "start") out.align = t.style.align;
  if (t.valign && t.valign !== "top") out.valign = t.valign;
  if (it.rotate) out.rotate = it.rotate;
  if (it.behind) out.behind = true;
  return out;
}

const norm = (r: Rect): Rect => ({ x: Math.min(r.x, r.x + r.w), y: Math.min(r.y, r.y + r.h), w: Math.abs(r.w), h: Math.abs(r.h) });

function carriedItem(it: CarriedItem, id: string, ctx: SlideCtx): LayerItemSpec | null {
  const frame = norm(it.frame);
  const pic = it.picture ?? ctx.env.drawCarried?.(ctx.slide.id, it) ?? null;
  const info: StandInfo = { id: `layer.${id}`, why: it.why, item: it, stand: null, drawn: !!pic };
  ctx.carried.push(info);
  if (!frame.w || !frame.h) return null;
  const at = ctx.env.fit ? ctx.env.fit(frame) : frame;
  if (pic) {
    const binding = ctx.picture(pic, id);
    info.stand = { kind: "image", x: px(at.x), y: px(at.y), w: px(at.w), h: px(at.h), picture: sha256(pic.data) };
    return { id, kind: "image", src: { binding }, alt: it.why, x: info.stand.x, y: info.stand.y, w: info.stand.w, h: info.stand.h, ...(placePicture(pic, frame).crop ? { fit: "contain" as const } : {}), ...(it.behind ? { behind: true } : {}) };
  }
  // Nothing draws it: a marked box in its place, its XML still kept.
  info.stand = { kind: "shape", x: px(at.x), y: px(at.y), w: px(at.w), h: px(at.h) };
  return { id, kind: "shape", shape: "rect", stroke: "muted", weight: "thin", x: info.stand.x, y: info.stand.y, w: info.stand.w, h: info.stand.h, ...(it.behind ? { behind: true } : {}) };
}

/** The digest of the model the export reads from an item as written (null for a picture
 *  or a chart, whose models need the deck's files). */
function specModel(spec: LayerItemSpec): string | null {
  if (spec.kind === "image" || spec.kind === "chart") return null;
  const m = layerItems("", [{ value: spec as unknown as Record<string, unknown> }]).items[0];
  return m ? itemDigest(m) : null;
}

function layerSpecs(items: readonly Item[], ctx: SlideCtx): LayerItemSpec[] {
  const ids = layerIds(items);
  const out: LayerItemSpec[] = [];
  items.forEach((it, k) => {
    const id = ids[k]!;
    const before = out.length;
    write(it, id);
    // The step it shows on, whatever it became.
    if (it.reveal && out.length > before) out[before]!.reveal = it.reveal;
  });
  function write(it: Item, id: string): void {
    switch (it.kind) {
      case "text":
        out.push(textItem(it, id, ctx));
        return;
      case "picture":
        out.push(pictureItem(it, id, ctx));
        return;
      case "shape":
        out.push(shapeItem(it, id, ctx));
        return;
      case "chart":
        out.push(chartItem(it, id, ctx));
        return;
      case "table":
        out.push(tableItem(it, id, ctx));
        return;
      case "carried": {
        const s = carriedItem(it, id, ctx);
        if (s) out.push(s);
      }
    }
  }
  // Elements kept as they came, by the items they became.
  const groups = new Map<number, Sourced>();
  items.forEach((it, k) => {
    if (it.kind === "carried" || (!it.source && !it.group)) return;
    const spec = out.find((x) => x.id === ids[k]);
    const model = spec ? specModel(spec) : null;
    if (!spec || !model) return;
    const member = { id: `layer.${spec.id}`, model };
    if (it.group) {
      const g = groups.get(it.group.key);
      if (g) g.members.push(member);
      else {
        const first: Sourced = { id: member.id, part: it.group.part, frame: it.frame, members: [member] };
        groups.set(it.group.key, first);
        ctx.sourced.push(first);
      }
    } else if (it.source) ctx.sourced.push({ id: member.id, part: it.source, frame: it.frame, members: [member] });
  });
  // Behind items first: the layer draws them in list order under the layout's parts.
  return [...out.filter((x) => x.behind), ...out.filter((x) => !x.behind)];
}

// ---- layout slides ----

/** The runs with the first `sep` a run of its own (another application may have merged it
 *  into the words before or after it). */
function sepRuns(runs: Paragraph["runs"], sep: string): Paragraph["runs"] {
  if (runs.some((r) => r.text === sep)) return runs;
  const k = runs.findIndex((r) => r.text.includes(sep));
  if (k < 0) return runs;
  const r = runs[k]!;
  const at = r.text.indexOf(sep);
  const parts = [r.text.slice(0, at), sep, r.text.slice(at + sep.length)].map((text, i) => ({ text, marks: i === 1 ? {} : r.marks })).filter((x) => x.text);
  return [...runs.slice(0, k), ...parts, ...runs.slice(k + 1)];
}

type Value = unknown | { code: string };
const code = (c: string): { code: string } => ({ code: c });
const isCode = (v: unknown): v is { code: string } => !!v && typeof v === "object" && "code" in (v as object) && Object.keys(v as object).length === 1;

/** A layout's props from its parts, our layout's way round. */
function layoutProps(s: SlideOut, ctx: SlideCtx): { props: Array<[string, Value]>; children?: string } {
  const layout = s.layout!;
  const spec = LAYOUTS[layout]!;
  const part = (n: string) => s.parts.find((p) => p.part === n);
  const paras = (n: string) => {
    const c = part(n)?.content;
    return c && "paragraphs" in c ? c.paragraphs : null;
  };
  const md = (n: string) => {
    const p = paras(n);
    return p ? textOf(p) : undefined;
  };
  const props: Array<[string, Value]> = [];
  const put = (name: string, v: Value | undefined) => {
    if (v !== undefined) props.push([name, v]);
  };
  // Split a line of runs at a separator run (a byline and its date, a contact and its URL).
  const split = (n: string, sepText: string): [string | undefined, string | undefined] => {
    const p = paras(n);
    if (!p?.length) return [undefined, undefined];
    const runs = sepRuns(p[0]!.runs, sepText);
    const at = runs.findIndex((r) => r.text === sepText);
    if (at < 0) return [textOf(p), undefined];
    return [markupOf({ level: 0, runs: runs.slice(0, at) }) || undefined, markupOf({ level: 0, runs: runs.slice(at + 1) }) || undefined];
  };
  const titleText = plain(md("title") ?? md("quote") ?? "");
  const auto = new Map<string, number>();
  // The slots (a picture, a chart) whose content the slide holds, so their place can be kept.
  const slotted = new Set<string>();
  let children: string | undefined;

  switch (layout) {
    case "TitleSlide": {
      put("kicker", md("kicker"));
      put("title", md("title"));
      put("subtitle", md("subtitle"));
      const [byline, date] = split("byline", "  •  ");
      put("byline", byline);
      put("date", date);
      auto.set("title", headingPx(titleText, "hero"));
      break;
    }
    case "SectionSlide": {
      const index = md("index");
      if (index !== undefined && /^\d{1,4}$/.test(plain(index).trim())) put("index", Number(plain(index).trim()));
      put("title", md("title"));
      put("subtitle", md("subtitle"));
      auto.set("title", headingPx(titleText, "hero"));
      break;
    }
    case "BulletsSlide": {
      put("kicker", md("kicker"));
      put("title", md("title") ?? "");
      const list = bulletsOf(paras("bullets") ?? [], !!s.foreign);
      put("bullets", list);
      const load = list.reduce<number>((n, b) => n + plain(typeof b === "string" ? b : b.text).length + plain(typeof b === "string" ? "" : b.detail).length, 0);
      const heavy = (load > 520 && list.length >= 4) || list.length > 8;
      const dense = list.length > 4 || list.some((b) => typeof b !== "string" && !!b.detail);
      auto.set("title", headingPx(titleText, heavy ? "medium" : "large"));
      auto.set("bullets", heavy ? 16 : dense ? 20 : 24);
      break;
    }
    case "TwoColumnSlide": {
      put("kicker", md("kicker"));
      put("title", md("title") ?? "");
      for (const side of ["left", "right"] as const) {
        const col: Record<string, unknown> = {};
        const heading = md(`${side}.heading`);
        if (heading !== undefined) col.heading = heading;
        const list = bulletsOf(paras(side) ?? [], !!s.foreign);
        if (list.length) col.bullets = list;
        put(side, col);
      }
      auto.set("title", headingPx(titleText, "medium"));
      break;
    }
    case "QuoteSlide": {
      put("quote", md("quote") ?? "");
      const [by, role] = split("attribution", "  ");
      put("attribution", by);
      if (role !== undefined) {
        const runs = sepRuns(paras("attribution")![0]!.runs, "  ");
        const at = runs.findIndex((r) => r.text === "  ");
        const plainRole = runs.slice(at + 1).map((r) => {
          const { tone, step, ...marks } = r.marks;
          return { text: r.text, marks: { ...marks, ...(tone && tone !== "muted" ? { tone } : {}), ...(step !== undefined && step !== -1 ? { step } : {}) } };
        });
        put("role", markupOf({ level: 0, runs: plainRole }));
      }
      auto.set("quote", quotePx(titleText.length));
      break;
    }
    case "BigStatSlide": {
      put("kicker", md("kicker"));
      put("title", md("title"));
      const value = md("stat.0");
      if (value !== undefined) {
        const shown = plain(value);
        const m = /^(\D*?)(-?\d+(?:\.(\d+))?)(\D*)$/.exec(shown);
        const stat: Record<string, unknown> = m && shown === value ? { value: Number(m[2]), ...(m[1] ? { prefix: m[1] } : {}), ...(m[3] ? { decimals: m[3].length } : {}), ...(m[4] ? { suffix: m[4] } : {}) } : { value };
        stat.label = md("stat.0.label") ?? "";
        const note = md("stat.0.note");
        if (note !== undefined) stat.note = note;
        put("stats", [stat]);
      }
      const aside = part("aside")?.content;
      if (aside && "chart" in aside && chartFits(aside.chart)) {
        const comp = ctx.chart("sparkline");
        const spark: ChartModel = { ...aside.chart, kind: "sparkline" };
        ctx.names("aside", spark, chartRows(spark));
        put("aside", code(`<${comp} data={${JSON.stringify(chartRows(spark))}} width={${SPARKLINE_BINDING.width}} height={${SPARKLINE_BINDING.height}} />`));
        slotted.add("aside");
      } else if (aside) ctx.rounded("a chart beside the figure that the deck's sparkline cannot draw, left out");
      auto.set("title", headingPx(titleText, "medium"));
      break;
    }
    case "ChartSlide": {
      put("kicker", md("kicker"));
      put("title", md("title") ?? "");
      put("insight", md("insight"));
      const c = part("chart")?.content;
      if (c && "chart" in c && chartFits(c.chart)) {
        const comp = ctx.chart(c.chart.kind);
        const b = c.chart.kind === "sparkline" ? SPARKLINE_BINDING : CHART_BINDINGS[c.chart.kind];
        ctx.names("chart", c.chart, chartRows(c.chart));
        children = `<${comp} data={${JSON.stringify(chartRows(c.chart))}} width={${b.width}} height={${b.height}} />`;
        slotted.add("chart");
      }
      break;
    }
    case "ImageSlide": {
      put("kicker", md("kicker"));
      put("title", md("title") ?? "");
      put("caption", md("caption"));
      const v = part("image");
      if (v && "picture" in v.content) {
        const binding = ctx.picture(v.content.picture, "image");
        const holder = spec.placeholders.find((p) => p.part === "image")!.frame;
        // The layout places the picture: `contain` when the file shows all of it in a frame
        // of its proportions inside the layout's, else a cut around a focus.
        const fields: string[] = [`src: ${binding}`, `alt: ${JSON.stringify(v.content.alt)}`];
        if (s.own && v.frame && (v.frame.w !== holder.w || v.frame.h !== holder.h)) fields.push(`fit: "contain"`);
        put("image", code(`{ ${fields.join(", ")} }`));
        slotted.add("image");
      }
      auto.set("title", headingPx(titleText, "medium"));
      break;
    }
    case "ClosingSlide": {
      put("title", md("title") ?? "");
      put("subtitle", md("subtitle"));
      const [contact, url] = split("contact", "  •  ");
      put("contact", contact);
      put("url", url);
      auto.set("title", headingPx(titleText, "hero"));
      break;
    }
  }

  // A file of ours keeps what its slides override; a foreign file's places are its own.
  if (s.own) {
    const parts: Record<string, PartOverride> = {};
    for (const v of s.parts) {
      const base = spec.placeholders.find((p) => p.part === v.part);
      if (!base) continue;
      const o: PartOverride = {};
      // A slot (a picture, a chart) is measured from the layout's place for it; a picture the
      // layout shows whole (`contain`) from where the layout puts it inside that place.
      const slot = base.type === "pic" || base.type === "chart";
      const from = slot && v.frame ? slotPlace(v, base.frame) : base.frame;
      const moved = !!v.frame && (px(v.frame.x) !== px(from.x) || px(v.frame.y) !== px(from.y) || px(v.frame.w) !== px(from.w) || px(v.frame.h) !== px(from.h));
      if (slot && moved && !slotted.has(v.part)) {
        // Nothing of the slide holds the slot's content, so nothing can take its place.
        ctx.rounded(`the place of the ${v.part} the file moved or sized, which the slide has no ${v.part} to keep`);
      } else if (v.frame && (!slot || moved)) {
        const dx = px(v.frame.x - base.frame.x);
        const dy = px(v.frame.y - base.frame.y);
        if (dx) o.x = dx;
        if (dy) o.y = dy;
        if (v.frame.w !== base.frame.w) o.w = px(v.frame.w);
        if (v.frame.h !== base.frame.h) o.h = px(v.frame.h);
      }
      const st = v.style ?? {};
      const size = auto.get(v.part) ?? base.levels[0].size;
      if (st.size !== undefined && st.size !== size) Object.assign(o, sizeMarks(st.size, size));
      if (st.color) {
        const tone = "tone" in st.color ? st.color.tone : ctx.tone(st.color);
        if (tone) o.tone = tone;
      }
      if (st.align) o.align = st.align;
      if (st.bold !== undefined) o.bold = st.bold;
      if (st.italic !== undefined) o.italic = st.italic;
      if (!Object.keys(o).length) continue;
      if (s.foreign && layout === "BulletsSlide" && v.part === "bullets") {
        // The layout places its list as `list` and styles each point's text on its own.
        const { x, y, w, h, ...text } = o;
        const place = Object.fromEntries(Object.entries({ x, y, w, h }).filter(([, n]) => n !== undefined));
        if (Object.keys(place).length) parts.list = place;
        const count = (props.find(([n]) => n === "bullets")?.[1] as unknown[] | undefined)?.length ?? 0;
        if (Object.keys(text).length) for (let i = 0; i < count; i++) parts[`bullets.${i}`] = { ...text };
      } else parts[v.part] = o;
    }
    if (Object.keys(parts).length) put("parts", parts);
  }
  return { props, ...(children ? { children } : {}) };
}

/** Where the layout puts a slot's content in its place: a picture the file shows whole in a
 *  frame of the picture's proportions sits where `contain` puts it, anything else fills the place. */
function slotPlace(v: PartValue, holder: Rect): Rect {
  if (!("picture" in v.content) || !v.frame) return holder;
  if (px(v.frame.w) === px(holder.w) && px(v.frame.h) === px(holder.h)) return holder;
  return placePicture(v.content.picture, holder, "contain").frame;
}

// ---- the slide file ----

const componentName = (id: string) => `Slide${id.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? "").toUpperCase()).replace(/^[^A-Za-z]+/, "").replace(/^./, (c) => c.toUpperCase()) || "Imported"}`;

/** A value as a JSX attribute: a JSON literal, or our own code. */
function attrLine(name: string, v: Value, indent: string): string {
  if (isCode(v)) return `${indent}${name}={${v.code}}\n`;
  return `${indent}${name}={${visibleSeparators(JSON.stringify(v, null, 2)!).split("\n").join(`\n${indent}`)}}\n`;
}

/** One slide as its deck source. */
export function slideSource(s: SlideOut, env: WriteEnv): SlideWritten {
  const ctx = new SlideCtx(s, env);
  const file = `slides/${s.id}.tsx`;
  let element: string;
  let named: string;
  if (s.layout && LAYOUTS[s.layout]) {
    const { props, children } = layoutProps(s, ctx);
    const layer = layerSpecs(s.items, ctx);
    if (layer.length) props.push(["layer", code(layerLiteral(layer, "      "))]);
    named = s.layout;
    const attrs = props.map(([n, v]) => attrLine(n, v, "      ")).join("");
    element = children ? `    <${s.layout}\n${attrs}    >\n      ${children}\n    </${s.layout}>` : `    <${s.layout}\n${attrs}    />`;
  } else {
    named = "Layer";
    element = `    <Layer items={${layerLiteral(layerSpecs(s.items, ctx), "    ")}} />`;
  }
  const asks = [
    ...(s.look ? [`look: ${JSON.stringify(s.look)}`] : []),
    ...(s.ground && "color" in s.ground ? [`ground: ${JSON.stringify(s.ground.color)}`] : []),
    ...(s.ground && "picture" in s.ground ? [`picture: ${ctx.picture(s.ground.picture, "background")}`] : []),
    ...(s.number ? [`number: ${numberAsk(s.number)}`] : []),
  ];
  const imports = [`import { ${named} } from "@liebstoeckel/components";`];
  for (const [path, binding] of ctx.pictures) imports.push(`import ${binding} from "../${path}";`);
  for (const b of ctx.charts.values()) imports.push(`import { ${b.component} } from "${b.module}";`);
  const notes = s.notes ? `export const notes = ${JSON.stringify(s.notes)};\n\n` : "";
  const look = asks.length ? `export const backdropProps = { ${asks.join(", ")} };\n\n` : "";
  const transition = s.transition && /^[\w-]{1,32}$/.test(s.transition) ? `export const transition = ${JSON.stringify(s.transition)};\n\n` : "";
  const text = `${imports.join("\n")}\n\n${notes}${look}${transition}export default function ${componentName(s.id)}() {\n  return (\n${element}\n  );\n}\n`;
  return { file, text, simplified: ctx.simplified, carried: ctx.carried, chartNames: ctx.chartNames, sourced: ctx.sourced };
}

// ---- the backdrop ----

type NumberSpot = NonNullable<NonNullable<BackdropLook["number"]>[NumberPlace]>;

/** A slide's `backdropProps.number`: `true` for its number alone in the slide-number place,
 *  else the place and the words around it. */
function numberAsk(n: NonNullable<SlideOut["number"]>): string {
  if (n.at === "sldNum" && !n.before && !n.after) return "true";
  const f = [...(n.at !== "sldNum" ? [`at: ${JSON.stringify(n.at)}`] : []), ...(n.before ? [`before: ${visibleSeparators(JSON.stringify(n.before))}`] : []), ...(n.after ? [`after: ${visibleSeparators(JSON.stringify(n.after))}`] : [])];
  return `{ ${f.join(", ")} }`;
}

/** A look's slide number as a free layer text item whose text is the slide's number. */
function numberLine(n: NumberSpot, ctx: SlideCtx): string {
  const MARK = "\u0000number";
  const spec = textItem({ kind: "text", id: "number", frame: n.frame, style: n.style, paragraphs: [{ level: 0, runs: [{ text: MARK, marks: {} }] }] }, "number", ctx) as LayerItemSpec & { kind: "text" };
  delete spec.h;
  // One line, placed in its box as the file anchors it.
  const base = spec.look ? LOOK_STYLE[spec.look as LayerLook].size : TEXT_PX;
  const size = spec.step ? stepPx(base, spec.step) : base;
  const line = size * 1.3;
  const h = px(n.frame.h);
  if (n.anchor === "ctr") spec.y = r2(spec.y + (h - line) / 2);
  else if (n.anchor === "b") spec.y = r2(spec.y + h - line);
  return layerItemLine(spec).replace(JSON.stringify(MARK), "number.text");
}

/** One look of an imported deck's backdrop: what a slide layout of the file (with its
 *  master) draws under its slides' content. */
export interface BackdropLook {
  /** The name slides pick it by (`backdropProps`), letters, digits and hyphens. */
  name: string;
  /** The ground, `#rrggbb`, over the whole canvas. */
  ground: string;
  /** A background picture, stretched over the slide's area. */
  picture?: Picture;
  /** The drawing, on the canvas (EMU), in drawing order. */
  items: Item[];
  /** The places the look draws a slide's number in, for the slides that show it: where its
   *  text sits on the canvas (EMU), its style at the canvas's scale, the first slide's
   *  number. */
  number?: Partial<Record<NumberPlace, { frame: Rect; style: TextStyle; anchor?: "ctr" | "b"; start: number }>>;
}

export interface BackdropWritten {
  text: string;
  simplified: string[];
  /** Elements of the drawing nothing could draw, left out of the backdrop. */
  left: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The backdrop component of an imported deck: one look per slide layout of the file that
 *  draws something of its own, the first the one a slide without `backdropProps` shows.
 *  `area`: where the file's slide sits on the canvas (a 4:3 slide is fitted and centred),
 *  in canvas pixels. Values from the file are written as JSON literals only. */
export function backdropSource(looks: readonly BackdropLook[], area: { x: number; y: number; w: number; h: number }, env: WriteEnv): BackdropWritten {
  // The looks' items are on the canvas already: nothing to fit.
  const ctx = new SlideCtx({ id: "backdrop", layout: null, own: false, parts: [], items: [], notes: "", hidden: false }, { ...env, fit: undefined });
  const left: string[] = [];
  const numbered = looks.flatMap((l) => Object.values(l.number ?? {}))[0] ?? null;
  const bodies = looks.map((l, k) => {
    // What only DeckCraft draws comes in as its picture, or stays out: a marked box has no
    // place in a backdrop.
    const items = l.items.flatMap((it): Item[] => {
      if (it.kind !== "carried") return [it];
      const pic = it.picture ?? env.drawCarried?.("backdrop", it) ?? null;
      if (!pic) {
        left.push(it.why);
        return [];
      }
      return [{ ...it, picture: pic }];
    });
    const layer = layerSpecs(items, ctx).map((x) => ({ ...x, behind: undefined }));
    // One item per place, picked by the place the slide names.
    const places = Object.entries(l.number ?? {}) as Array<[NumberPlace, NumberSpot]>;
    const number = places.length ? places.reduceRight((rest: string | null, [at, n]) => (rest === null ? numberLine(n, ctx) : `number.at === ${JSON.stringify(at)} ? ${numberLine(n, ctx)} : ${rest}`), null) : null;
    const pic = l.picture ? ctx.picture(l.picture, `${l.name}-background`) : null;
    const place = `style={{ position: "absolute", left: ${r2(area.x)}, top: ${r2(area.y)}, width: ${r2(area.w)}, height: ${r2(area.h)} }}`;
    const lines = [`    <div style={{ position: "absolute", inset: 0, background: ground ?? ${JSON.stringify(l.ground)} }}>`];
    // A slide's own background takes the place of the look's.
    if (pic) lines.push(`      {ground !== undefined || picture !== undefined ? null : <img src={${pic}} alt="" ${place} />}`);
    lines.push(`      {picture !== undefined ? <img src={picture} alt="" ${place} /> : null}`);
    if (layer.length) lines.push(`      <Layer items={${layerLiteral(layer as LayerItemSpec[], "      ")}} />`);
    // The slide's number, in front of the drawing; marked as a field, so a picture of the
    // backdrop alone (an export's) leaves it out: the file draws its own.
    if (number) lines.push(`      {number === undefined ? null : (\n        <div data-lst-field="slide-number" style={{ position: "absolute", inset: 0 }}>\n          <Layer items={[${number}]} />\n        </div>\n      )}`);
    lines.push("    </div>");
    return `function Look${k + 1}({ ground, picture${number ? ", number" : ""} }: Own) {\n  return (\n${lines.join("\n")}\n  );\n}\n`;
  });
  const imports = [`import { Layer } from "@liebstoeckel/components";`];
  for (const [path, binding] of ctx.pictures) imports.push(`import ${binding} from "../${path}";`);
  for (const b of ctx.charts.values()) imports.push(`import { ${b.component} } from "${b.module}";`);
  const map = looks.map((l, k) => `  ${JSON.stringify(l.name)}: Look${k + 1},`).join("\n");
  const text =
    `${imports.join("\n")}\n\n` +
    `// The imported presentation's masters and slide layouts: the ground and the drawing each\n` +
    `// layout shows under its slides, drawn once for every slide that uses it. A slide shows the\n` +
    `// first look unless it names another: export const backdropProps = { look: "<name>" }.\n\n` +
    `// A slide with a background of its own hands it over as well: { ground: "#rrggbb" } or\n` +
    `// { picture }, drawn under the look's drawing in place of the look's background.\n` +
    (numbered ? `// A slide that shows its layout's slide number says so: { number: true }, or with the place\n// and the words around it: { number: { at: "dt", before: "Page " } }.\n` : "") +
    `type Own = { ground?: string; picture?: string${numbered ? "; number?: { at: string; text: string }" : ""} };\n\n` +
    `${bodies.join("\n")}\n` +
    `const LOOKS: Record<string, typeof Look1> = {\n${map}\n};\n\n` +
    (numbered
      ? `type NumberAsk = true | { at?: string; before?: string; after?: string };\n\n` +
        `export default function Backdrop({ look, ground, picture, number, slide }: Omit<Own, "number"> & { look?: string; number?: NumberAsk; still?: boolean; slide?: number }) {\n` +
        `  const Look = (look !== undefined && LOOKS[look]) || Look1;\n` +
        `  const n = number === true ? {} : number;\n` +
        `  const shown = n && slide !== undefined ? { at: n.at ?? "sldNum", text: \`\${n.before ?? ""}\${slide + ${numbered.start}}\${n.after ?? ""}\` } : undefined;\n` +
        `  return <Look ground={ground} picture={picture} number={shown} />;\n`
      : `export default function Backdrop({ look, ground, picture }: Own & { look?: string; still?: boolean; slide?: number }) {\n` +
        `  const Look = (look !== undefined && LOOKS[look]) || Look1;\n` +
        `  return <Look ground={ground} picture={picture} />;\n`) +
    `}\n`;
  return { text, simplified: ctx.simplified, left };
}
