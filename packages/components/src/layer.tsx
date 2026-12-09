import { Component, createContext, useContext, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { motion } from "motion/react";
import { LAYER_ITEM_FIELDS, LAYER_LOOKS, partZ, revealOf, revealRanks, rotateOf, stepOf, stepPx, TABLE_INSET, TABLE_VALIGNS, TABLE_WEIGHT_PX, tableOf, tableRowPx, TEXT_SHAPES, type LayerLook, type LayerShapeKind, type PartAlign, type Parts, type TableCellValue, type TableVAlign, type TableWeight, type TextStep } from "./markup";
import type { TextTone } from "./text";
import { classPx, editMarks, num, RichText, richMark, TONE_VAR } from "./layouts/edit";
import { PlacedImage, zoomOf } from "./layouts/image-place";
import { CAPTION_LOOK, headingLook, KICKER_LOOK, layoutEase, ledeLook, quoteLook } from "./layouts/primitives";
import { useRevealSlots } from "./steps";

// The free layer: text boxes, pictures, shapes, charts and tables placed on the slide's canvas by
// numbers, in front of the layout's own content or (`behind`) under it. A literal list, so an editor or an
// agent reads and writes one line per item. Whatever a deck wrote is read through
// closed sets here: an unknown kind or field is ignored, a number is clamped, a
// colour is a brand tone looked up in a table, and a picture's source is an import's
// URL. A chart is the deck's own registry chart, by the name its import gives it, and its
// rows are plain strings, numbers and booleans. Nothing an item holds reaches a style or
// a link unchecked.

interface LayerItemBase {
  /** A short name unique on the slide (`t1`, `logo`): letters, digits and hyphens. */
  id: string;
  /** Left edge, in canvas pixels from the slide's left (the slide is 1280x720). A
   *  line or an arrow starts here. */
  x: number;
  /** Top edge, in canvas pixels from the slide's top. A line or an arrow starts here. */
  y: number;
  /** Width in canvas pixels. A line or an arrow ends at `x + w`, so it may be negative. */
  w: number;
  /** Height in canvas pixels. A text's height follows its text; a picture without it keeps
   *  its proportions; a rectangle or an ellipse without it is as high as it is wide; a
   *  line or an arrow ends at `y + h` (without it, it is level). */
  h?: number;
  /** Drawn under the layout's content (above the slide's background) instead of in front
   *  of it. Items behind come first in the list; among them, too, a later one is in front.
   *  On an MDX slide the layer cannot reach under the slide's text: such an item is drawn
   *  at the back of the layer. */
  behind?: boolean;
  /** Turned about its middle, in degrees clockwise from -180 to 180. A line or an arrow
   *  takes none: its ends say where it points. */
  rotate?: number;
  /** Hidden until the slide's steps reach it, a whole number from 1 to 20: the items with
   *  the smallest number show on the first press of next, those with the next number on
   *  the second, and so on; items of one number show together. They fade in. Without it,
   *  the item shows with the slide. The slide's own `<Step>`s count on after them. */
  reveal?: number;
}

/** A text box: the layouts' inline markup (`**bold**`, `[words]{tone=accent}`), 24 px
 *  body text unless the markup sizes it, in a brand tone. */
export interface LayerText extends LayerItemBase {
  kind: "text";
  text: string;
  /** The type of one of the layout's texts (`title`, `kicker`, `subtitle`, `insight`,
   *  `caption`, `quote`): a text taken out of the layout to be placed freely keeps the
   *  face, size, weight, spacing and colour it had there, and `step` and `tone` count
   *  from that. Without it, 24 px body text. */
  look?: LayerLook;
  tone?: TextTone;
  /** A size in steps from the text box's own size: a whole number from -4 to 8, each
   *  step 1.125 times the one below. */
  step?: TextStep;
  align?: PartAlign;
  bold?: boolean;
  italic?: boolean;
}

/** A picture, by the URL an import of the file gives, with `Image`'s fit, focus and zoom. */
export interface LayerImage extends LayerItemBase {
  kind: "image";
  src: string;
  /** What the picture shows, read out by screen readers. `""` marks it decorative. */
  alt: string;
  fit?: "cover" | "contain";
  /** The point a crop keeps, as CSS `object-position`: `"50% 30%"`. */
  focus?: string;
  /** How far the picture is enlarged in its frame around `focus`, from 1 to 4 (with `fit: "cover"`). */
  zoom?: number;
}

export type { LayerShapeKind };

/** A shape drawn in brand tones: a rectangle, an ellipse, a line or an arrow (its head
 *  at the end, `x + w`, `y + h`), a block arrow pointing right or left, or a curly brace
 *  opening right (`left-brace`, `{`) or left (`right-brace`, `}`). */
export interface LayerShape extends LayerItemBase {
  kind: "shape";
  shape: LayerShapeKind;
  /** A brand tone or `"none"`. Default: none. */
  fill?: TextTone | "none";
  /** A brand tone or `"none"`. Default: `accent` without a fill, none with one. */
  stroke?: TextTone | "none";
  /** `thin` 2 px, `regular` 4 px (default), `bold` 8 px. */
  weight?: "thin" | "regular" | "bold";
  /** A rectangle's corners: `none` (default), `soft` 12 px, `round` 32 px. */
  radius?: "none" | "soft" | "round";
  /** Words inside a rectangle, an ellipse or a block arrow (the inline markup), centred in
   *  it: 24 px body text unless `step` sizes it, in `tone` (default `text`). */
  text?: string;
  tone?: TextTone;
  step?: TextStep;
  /** How the words sit across the shape. Default: centred. */
  align?: PartAlign;
}

/** A plain value of a chart's row: a string, a number, a boolean. */
export type LayerChartCell = string | number | boolean;

/** One row of a chart's data: plain strings, numbers and booleans by field name
 *  (`{ label: "Q1", value: 12 }`), or one level of such rows under a field (a line's
 *  `points`), in the row schema of the registry chart that draws it. */
export type LayerChartRow = Record<string, LayerChartCell | Array<Record<string, LayerChartCell>>>;

/** A chart the deck vendored from the registry, drawn at the item's size. Any component
 *  that takes `data`, `width` and `height` fits (each chart types its own rows). */
export type LayerChartComponent = ComponentType<{ data?: never; width?: number; height?: number }>;

/** How the layer calls a chart: its checked rows, at the item's size. */
type DrawnChart = ComponentType<{ data: LayerChartRow[]; width: number; height: number }>;

/** A registry chart of the deck placed freely: the component by the name its import gives
 *  it (`import { BarChart } from "../charts/BarChart"`, then `chart: BarChart`), its rows,
 *  drawn `w` by `h` canvas pixels. */
export interface LayerChart extends LayerItemBase {
  kind: "chart";
  chart: LayerChartComponent;
  /** The chart's rows, in its own row schema: at most 100, each a plain object of
   *  strings, numbers and booleans. */
  data: LayerChartRow[];
}

/** A table's cell: its words (the inline markup), or an object that spans columns
 *  (`span`) and rows (`down`) and sets its own fill, tone or alignment (`align` across,
 *  `valign` from top to bottom); `null` where a spanning cell covers the place. */
export type LayerTableCell = string | { text: string; span?: number; down?: number; fill?: TextTone | "none"; tone?: TextTone; align?: PartAlign; valign?: TableVAlign } | null;

/** A table in brand tones: rows of cells (the first the header with `header`), drawn `w`
 *  wide, its rows at least their share of `h` high (a row grows to its words). */
export interface LayerTable extends LayerItemBase {
  kind: "table";
  /** At most 30 rows of at most 12 cells. */
  rows: LayerTableCell[][];
  /** The columns' widths as shares of `w` (`[2, 1, 1]`). Default: equal. */
  cols?: number[];
  /** The rows' heights as shares of `h`. Default: equal. */
  heights?: number[];
  /** The first row is the header: its words bold, its cells filled with `head`. */
  header?: boolean;
  /** The header row's fill, the body's, and every second body row's (from the first): a
   *  brand tone or `"none"`. Default: none. */
  head?: TextTone | "none";
  fill?: TextTone | "none";
  band?: TextTone | "none";
  /** The lines between and around the cells: a brand tone or `"none"`. Default: `muted`. */
  stroke?: TextTone | "none";
  /** `hair` one point (default), `thin` 2 px, `regular` 4 px. */
  weight?: TableWeight;
  /** The words: body text in `tone` (default `text`), `step` sizes from 24 px, `align`
   *  across each cell (default start), `valign` from its top to its bottom (default top). */
  tone?: TextTone;
  step?: TextStep;
  align?: PartAlign;
  valign?: TableVAlign;
}

/** One item of a slide's free layer. */
export type LayerItem = LayerText | LayerImage | LayerShape | LayerChart | LayerTable;

/** A table's cell as the layer draws it. */
type DrawnCell = TableCellValue;

// ---- reading an item ----

const MIN_SIZE = 8;
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const FOCUS = /^[\w\s.%-]{1,40}$/;
// The closed sets editors read and write too (the schema's own).
const ALIGNS = new Set<string>(LAYER_ITEM_FIELDS.text.align.values);
const SHAPES = new Set<string>(LAYER_ITEM_FIELDS.shape.shape.values);
const WEIGHT_PX = { thin: 2, regular: 4, bold: 8 } as const;
const RADIUS_PX = { none: 0, soft: 12, round: 32 } as const;
const TEXT_PX = 24;
const LOOKS = new Set<string>(LAYER_LOOKS);
const ROWS_MAX = LAYER_ITEM_FIELDS.chart.data.max;
const ROW_KEY = /^[A-Za-z_$][\w$]{0,40}$/;
const NOT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CELL_MAX = 200;

/** The type of each look a layout gives its own texts, as class lists (a layout passes
 *  the ones it draws, at the sizes it draws them). */
export type LayerLooks = Partial<Record<LayerLook, string>>;

/** A look where the slide gives none (an MDX slide, a layout without that text): in the
 *  type the layouts give it most. */
const LOOK_FALLBACK: Readonly<Record<LayerLook, string>> = {
  kicker: KICKER_LOOK,
  title: headingLook("text-[56px]"),
  subtitle: ledeLook("text-2xl"),
  insight: ledeLook("text-xl"),
  caption: CAPTION_LOOK,
  quote: quoteLook("text-[48px]"),
};

/** A picture's source an import gives: a path on the deck's own server, a picture
 *  inlined as a data URL, or a blob. Never an outside address (a built deck works
 *  offline and tells no other server who is watching) and never a script. */
export function layerSrc(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > 20_000_000) return null;
  // Browsers drop tabs and newlines from a URL, and leading spaces, and read a
  // backslash as a slash: such a string is refused rather than read the way a browser
  // might. An inlined SVG holds spaces and markup after its prefix, which is fine.
  if (/[\x00-\x1f\x7f]/.test(v)) return null;
  if (/^data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]/i.test(v)) return v;
  if (/^blob:/i.test(v)) return v;
  if (/[\s\\]/.test(v) || v.startsWith("//")) return null;
  if (v.startsWith("/") || v.startsWith("./") || v.startsWith("../")) return v;
  // A relative path: no scheme before its first slash.
  return /^[^:/?#]+(?:[/?#]|$)/.test(v) ? v : null;
}

const tone = (v: unknown): TextTone | null => (typeof v === "string" && Object.hasOwn(TONE_VAR, v) ? (v as TextTone) : null);
const pick = <K extends string>(v: unknown, table: Readonly<Record<K, unknown>>): K | null => (typeof v === "string" && Object.hasOwn(table, v) ? (v as K) : null);
const size = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.max(MIN_SIZE, n);
};

/** A component React can draw: a function, or what `memo` and `forwardRef` return. */
const isComponent = (v: unknown): v is LayerChartComponent =>
  typeof v === "function" || (!!v && typeof v === "object" && typeof (v as { $$typeof?: unknown }).$$typeof === "symbol");

const cell = (x: unknown): LayerChartCell | undefined => {
  if (typeof x === "string") return x.slice(0, CELL_MAX);
  if (typeof x === "number" && Number.isFinite(x)) return Math.max(-1e15, Math.min(1e15, x));
  if (typeof x === "boolean") return x;
  return undefined;
};

/** A row's plain fields (and, with `nested`, one level of rows under a field). */
function chartRow(r: unknown, nested: boolean, budget: { n: number }): LayerChartRow | null {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const row: LayerChartRow = {};
  let n = 0;
  for (const [k, x] of Object.entries(r as Record<string, unknown>)) {
    if (n >= 12 || budget.n <= 0 || !ROW_KEY.test(k) || NOT_KEYS.has(k)) continue;
    const c = cell(x);
    if (c !== undefined) {
      row[k] = c;
      budget.n--;
    } else if (nested && Array.isArray(x)) {
      const inner = x.slice(0, ROWS_MAX).map((y) => chartRow(y, false, budget)).filter((y): y is Record<string, LayerChartCell> => y !== null);
      row[k] = inner;
    } else continue;
    n++;
  }
  return n > 0 ? row : null;
}

/** A chart's rows as plain data: up to 100 plain objects, each with fields of short
 *  strings, finite numbers and booleans under plain names, or one level of such rows
 *  under a field (a line's points); at most 4000 values in all. Anything else is left out. */
export function chartRows(v: unknown): LayerChartRow[] {
  if (!Array.isArray(v)) return [];
  const budget = { n: 4000 };
  const out: LayerChartRow[] = [];
  for (const r of v.slice(0, ROWS_MAX)) {
    const row = chartRow(r, true, budget);
    if (row) out.push(row);
  }
  return out;
}

/** The items a layer draws, read from whatever a deck wrote: anything else is left out. */
function readItems(raw: unknown): Array<{ item: LayerItem; marker: string | null }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ item: LayerItem; marker: string | null }> = [];
  for (const r of raw) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    const o = r as Record<string, unknown>;
    const x = num(o.x) ?? 0;
    const y = num(o.y) ?? 0;
    const id = typeof o.id === "string" && ID.test(o.id) ? o.id : "";
    const marker = id ? `layer.${id}` : null;
    const behind = o.behind === true;
    const rotate = rotateOf(o.rotate);
    const reveal = revealOf(o.reveal);
    const len = out.length;
    if (o.kind === "text") {
      if (typeof o.text !== "string") continue;
      const item: LayerText = { kind: "text", id, x, y, w: size(o.w) ?? 400, text: o.text };
      const t = tone(o.tone);
      if (t) item.tone = t;
      const st = stepOf(o.step);
      if (st) item.step = st;
      if (typeof o.align === "string" && ALIGNS.has(o.align)) item.align = o.align as PartAlign;
      if (o.bold === true) item.bold = true;
      if (o.italic === true) item.italic = true;
      if (typeof o.look === "string" && LOOKS.has(o.look)) item.look = o.look as LayerLook;
      out.push({ item, marker });
    } else if (o.kind === "image") {
      const src = layerSrc(o.src);
      if (!src) continue;
      const item: LayerImage = { kind: "image", id, x, y, w: size(o.w) ?? 320, src, alt: typeof o.alt === "string" ? o.alt : "" };
      const h = size(o.h);
      if (h !== null) item.h = h;
      if (o.fit === "contain" || o.fit === "cover") item.fit = o.fit;
      if (typeof o.focus === "string" && FOCUS.test(o.focus)) item.focus = o.focus;
      const zoom = zoomOf(o.zoom);
      if (zoom > 1) item.zoom = zoom;
      out.push({ item, marker });
    } else if (o.kind === "shape") {
      if (typeof o.shape !== "string" || !SHAPES.has(o.shape)) continue;
      const shape = o.shape as LayerShapeKind;
      const line = shape === "line" || shape === "arrow";
      // A line runs from (x, y) to (x + w, y + h): either may be negative or zero.
      const w = line ? (num(o.w) ?? 200) : (size(o.w) ?? 200);
      const item: LayerShape = { kind: "shape", id, x, y, w, shape };
      const h = line ? num(o.h) : size(o.h);
      if (h !== null) item.h = h;
      const fill = o.fill === "none" ? "none" : tone(o.fill);
      if (fill && !line) item.fill = fill;
      const stroke = o.stroke === "none" ? "none" : tone(o.stroke);
      if (stroke) item.stroke = stroke;
      const weight = pick(o.weight, WEIGHT_PX);
      if (weight) item.weight = weight;
      const radius = pick(o.radius, RADIUS_PX);
      if (radius && shape === "rect") item.radius = radius;
      if (typeof o.text === "string" && o.text && TEXT_SHAPES.includes(shape)) {
        item.text = o.text;
        const t = tone(o.tone);
        if (t) item.tone = t;
        const st = stepOf(o.step);
        if (st) item.step = st;
        if (typeof o.align === "string" && ALIGNS.has(o.align)) item.align = o.align as PartAlign;
      }
      out.push({ item, marker });
    } else if (o.kind === "table") {
      const t = tableOf(o.rows, o.cols, o.heights);
      if (!t) continue;
      const w = size(o.w) ?? 640;
      const st = stepOf(o.step);
      const item: LayerTable = { kind: "table", id, x, y, w, rows: t.rows as LayerTableCell[][], cols: t.cols, heights: t.heights };
      item.h = size(o.h) ?? t.rows.length * tableRowPx(st ?? 0);
      if (st) item.step = st;
      if (o.header === true) item.header = true;
      for (const k of ["head", "fill", "band", "stroke"] as const) {
        const v = o[k] === "none" ? "none" : tone(o[k]);
        if (v) item[k] = v;
      }
      const weight = pick(o.weight, TABLE_WEIGHT_PX);
      if (weight) item.weight = weight;
      const t2 = tone(o.tone);
      if (t2) item.tone = t2;
      if (typeof o.align === "string" && ALIGNS.has(o.align)) item.align = o.align as PartAlign;
      if (typeof o.valign === "string" && (TABLE_VALIGNS as readonly string[]).includes(o.valign)) item.valign = o.valign as TableVAlign;
      out.push({ item, marker });
    } else if (o.kind === "chart") {
      // A chart is the deck's own component (its import), never a name looked up here.
      if (!isComponent(o.chart)) continue;
      const w = size(o.w) ?? 560;
      const item: LayerChart = { kind: "chart", id, x, y, w, h: size(o.h) ?? Math.round(w * 0.7), chart: o.chart, data: chartRows(o.data) };
      out.push({ item, marker });
    }
    if (behind && out.length > len) out[len]!.item.behind = true;
    const it = out[len]?.item;
    if (rotate !== null && it && !(it.kind === "shape" && (it.shape === "line" || it.shape === "arrow"))) it.rotate = rotate;
    if (reveal !== null && it) it.reveal = reveal;
  }
  return out;
}

/** The items as the person sees them, back to front: those behind first, then those in
 *  front, each group in list order (a list that does not put the items behind first is
 *  read so too). */
function splitItems<T extends { item: LayerItem }>(read: readonly T[]): { behind: T[]; front: T[] } {
  return { behind: read.filter((r) => r.item.behind), front: read.filter((r) => !r.item.behind) };
}

// ---- revealing items ----

/** How far the slide's steps have revealed its layer: the item reveals shown so far, and
 *  each reveal number's place among the layer's. Absent: nothing is hidden. */
const RevealShown = createContext<{ shown: number; rank: ReadonlyMap<number, number> } | null>(null);

/** Whether an item shows at the slide's current step. */
function useShown(item: LayerItem): boolean {
  const r = useContext(RevealShown);
  if (!r || item.reveal === undefined) return true;
  return (r.rank.get(item.reveal) ?? 0) <= r.shown;
}

/** The layer's items with reveals claim one step of the slide per distinct reveal number;
 *  a layer without any renders as it always has. */
function Reveals({ items, children }: { items: ReadonlyArray<{ item: LayerItem }>; children: ReactNode }) {
  const rank = revealRanks(items.map((r) => r.item.reveal));
  const shown = useRevealSlots(rank.size);
  return <RevealShown.Provider value={{ shown, rank }}>{children}</RevealShown.Provider>;
}

const hasReveals = (items: ReadonlyArray<{ item: LayerItem }>): boolean => items.some((r) => r.item.reveal !== undefined);

/** An item's box: it fades in with the slide, or with its reveal; while hidden, it takes
 *  no pointer and screen readers skip it. */
function ItemBox({ item, place, style, children }: { item: LayerItem; place: Record<string, string | undefined>; style: CSSProperties; children: ReactNode }) {
  const shown = useShown(item);
  return (
    <motion.div {...place} aria-hidden={shown ? undefined : true} initial={{ opacity: 0 }} animate={{ opacity: shown ? 1 : 0 }} transition={{ duration: item.reveal !== undefined ? 0.35 : 0.5, ease: layoutEase }} style={shown ? style : { ...style, pointerEvents: "none" }}>
      {children}
    </motion.div>
  );
}

// ---- drawing an item ----

const color = (t: TextTone | "none" | undefined): string => (t && t !== "none" ? TONE_VAR[t] : "none");

function TextItem({ item, editable, looks }: { item: LayerText; editable: boolean; looks?: LayerLooks }) {
  // A look's classes set the face, size, spacing and colour; a step and a tone go from them.
  const look = item.look ? (looks?.[item.look] ?? LOOK_FALLBACK[item.look]) : null;
  const base = look ? (classPx(look) ?? TEXT_PX) : TEXT_PX;
  const style: CSSProperties = { whiteSpace: "pre-line", overflowWrap: "anywhere" };
  if (!look) {
    style.fontSize = item.step ? stepPx(TEXT_PX, item.step) : TEXT_PX;
    style.lineHeight = 1.3;
    style.color = TONE_VAR[item.tone ?? "text"];
  } else {
    if (item.step) style.fontSize = stepPx(base, item.step);
    if (item.tone) style.color = TONE_VAR[item.tone];
  }
  if (item.align) style.textAlign = item.align;
  if (item.bold) style.fontWeight = 700;
  if (item.italic) style.fontStyle = "italic";
  return (
    <div className={look ?? "font-body"} style={style} {...richMark(editable)}>
      <RichText text={item.text} />
    </div>
  );
}

/** A block arrow's outline and the box its words sit in, as the format's preset with its
 *  default proportions draws them: the shaft half the height, the head as long as half the
 *  shorter side. `left` points it the other way. */
function blockArrow(w: number, h: number, left: boolean): { d: string; text: { x: number; y: number; w: number; h: number } } {
  const ss = Math.min(w, h);
  const head = Math.min(ss / 2, w);
  const y1 = h / 4;
  const y2 = (h * 3) / 4;
  // Where the shaft's edge meets the head's slope, the words' box ends.
  const inner = h > 0 ? head - (y1 * head) / (h / 2) : 0;
  if (!left) {
    const x1 = w - head;
    return { d: `M0 ${y1} L${x1} ${y1} L${x1} 0 L${w} ${h / 2} L${x1} ${h} L${x1} ${y2} L0 ${y2} Z`, text: { x: 0, y: y1, w: x1 + inner, h: y2 - y1 } };
  }
  return { d: `M0 ${h / 2} L${head} 0 L${head} ${y1} L${w} ${y1} L${w} ${y2} L${head} ${y2} L${head} ${h} Z`, text: { x: head - inner, y: y1, w: w - head + inner, h: y2 - y1 } };
}

/** An opening curly brace (`{`) in its box, as the format's preset with its default
 *  proportions draws it: its curls a twelfth of the shorter side, its point in the middle. */
function brace(w: number, h: number): string {
  const r = Math.min(Math.min(w, h) * 0.08333, h / 4);
  const m = h / 2;
  const hw = w / 2;
  return `M${w} 0 A${hw} ${r} 0 0 0 ${hw} ${r} L${hw} ${m - r} A${hw} ${r} 0 0 1 0 ${m} A${hw} ${r} 0 0 1 ${hw} ${m + r} L${hw} ${h - r} A${hw} ${r} 0 0 0 ${w} ${h}`;
}

/** The words inside a shape: centred in the part of it that holds words, inset as the
 *  format insets a shape's text (0.1 in at the sides, 0.05 in above and below). */
function ShapeText({ item, box }: { item: LayerShape; box: { x: number; y: number; w: number; h: number } }) {
  const style: CSSProperties = {
    position: "absolute",
    left: box.x,
    top: box.y,
    width: Math.max(0, box.w),
    height: Math.max(0, box.h),
    padding: "4.8px 9.6px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    textAlign: item.align ?? "center",
    whiteSpace: "pre-line",
    overflowWrap: "anywhere",
    fontSize: item.step ? stepPx(TEXT_PX, item.step) : TEXT_PX,
    lineHeight: 1.3,
    color: TONE_VAR[item.tone ?? "text"],
  };
  return (
    <div className="font-body" style={style}>
      <div>
        <RichText text={item.text ?? ""} />
      </div>
    </div>
  );
}

function ShapeItem({ item }: { item: LayerShape }) {
  const sw = WEIGHT_PX[item.weight ?? "regular"];
  const fill = item.fill ?? "none";
  const stroke = color(item.stroke ?? (fill === "none" ? "accent" : "none"));
  if (item.shape === "line" || item.shape === "arrow") return null;
  const w = item.w;
  const h = item.h ?? item.w;
  const inset = stroke === "none" ? 0 : sw / 2;
  const common = { fill: color(fill), stroke, strokeWidth: stroke === "none" ? undefined : sw };
  let body: ReactNode;
  let words = { x: 0, y: 0, w, h };
  if (item.shape === "ellipse") {
    body = <ellipse cx={w / 2} cy={h / 2} rx={Math.max(0, w / 2 - inset)} ry={Math.max(0, h / 2 - inset)} {...common} />;
    // The rectangle inside the ellipse, as the format places an ellipse's words.
    const k = 1 - Math.SQRT1_2;
    words = { x: (w * k) / 2, y: (h * k) / 2, w: w - w * k, h: h - h * k };
  } else if (item.shape === "right-arrow" || item.shape === "left-arrow") {
    const a = blockArrow(w, h, item.shape === "left-arrow");
    body = <path d={a.d} strokeLinejoin="miter" {...common} />;
    words = a.text;
  } else if (item.shape === "left-brace" || item.shape === "right-brace") {
    const d = brace(w, h);
    // A closing brace is the opening one turned over.
    body = (
      <g transform={item.shape === "right-brace" ? `translate(${w} 0) scale(-1 1)` : undefined}>
        {fill !== "none" && <path d={`${d} Z`} fill={color(fill)} stroke="none" />}
        <path d={d} fill="none" stroke={stroke} strokeWidth={stroke === "none" ? undefined : sw} />
      </g>
    );
  } else {
    const r = Math.min(RADIUS_PX[item.radius ?? "none"], w / 2, h / 2);
    body = <rect x={inset} y={inset} width={Math.max(0, w - 2 * inset)} height={Math.max(0, h - 2 * inset)} rx={r} {...common} />;
    // A rounded rectangle's words keep clear of its corners.
    const c = r * (1 - Math.SQRT1_2);
    words = { x: c, y: c, w: w - 2 * c, h: h - 2 * c };
  }
  const svg = (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: "block", overflow: "visible" }} aria-hidden="true">
      {body}
    </svg>
  );
  if (!item.text) return svg;
  return (
    <div style={{ position: "relative", width: w, height: h }}>
      {svg}
      <ShapeText item={item} box={words} />
    </div>
  );
}

/** A line or an arrow, in an SVG around both its ends (with room for the head). */
function LineItem({ item, place }: { item: LayerShape; place: Record<string, string | undefined> }) {
  const sw = WEIGHT_PX[item.weight ?? "regular"];
  const stroke = color(item.stroke ?? "accent");
  const dx = item.w;
  const dy = item.h ?? 0;
  const head = item.shape === "arrow" ? Math.max(12, sw * 3 + 6) : 0;
  const pad = head + sw;
  const left = Math.min(0, dx) - pad;
  const top = Math.min(0, dy) - pad;
  const W = Math.abs(dx) + 2 * pad;
  const H = Math.abs(dy) + 2 * pad;
  const sx = -left;
  const sy = -top;
  const ex = dx - left;
  const ey = dy - top;
  const len = Math.hypot(dx, dy);
  let line = { x2: ex, y2: ey };
  let tip: string | null = null;
  if (head && len > 0) {
    const ux = dx / len;
    const uy = dy / len;
    const back = Math.min(head, len);
    const bx = ex - ux * back;
    const by = ey - uy * back;
    const half = back * 0.55;
    tip = `${ex},${ey} ${bx - uy * half},${by + ux * half} ${bx + uy * half},${by - ux * half}`;
    line = { x2: ex - ux * back * 0.6, y2: ey - uy * back * 0.6 };
  }
  return (
    // The place on a plain element (an SVG's position updates late under motion), the
    // drawing inside it.
    <ItemBox item={item} place={place} style={{ position: "absolute", left: item.x + left, top: item.y + top, width: W, height: H, pointerEvents: "none" }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
        {stroke !== "none" && <line x1={sx} y1={sy} {...line} stroke={stroke} strokeWidth={sw} strokeLinecap="round" style={{ pointerEvents: "stroke" }} />}
        {/* In an editor's preview a wider, unseen stroke makes a thin line easy to pick. */}
        {place["data-lst-part"] && <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" strokeWidth={Math.max(16, sw)} strokeLinecap="round" style={{ pointerEvents: "stroke" }} />}
        {stroke !== "none" && tip && <polygon points={tip} fill={stroke} strokeLinejoin="round" style={{ pointerEvents: "fill" }} />}
      </svg>
    </ItemBox>
  );
}

/** A chart that throws while it draws (rows it does not expect) leaves its place empty
 *  instead of taking the slide down with it. */
class ChartGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

function ChartItem({ item }: { item: LayerChart }) {
  const Chart = item.chart as unknown as DrawnChart;
  const h = item.h ?? Math.round(item.w * 0.7);
  return (
    <ChartGuard>
      <Chart data={item.data} width={item.w} height={h} />
    </ChartGuard>
  );
}

/** Shares scaled to a length. */
const scaled = (shares: readonly number[], length: number): number[] => {
  const sum = shares.reduce((a, b) => a + b, 0) || 1;
  return shares.map((v) => (v / sum) * length);
};

/** A cell's fill: its own, else the header's, a band's or the body's. */
export function tableCellFill(item: Pick<LayerTable, "header" | "head" | "fill" | "band">, cell: Pick<DrawnCell, "fill">, row: number): TextTone | "none" {
  if (cell.fill) return cell.fill;
  if (item.header && row === 0) return item.head ?? "none";
  const body = row - (item.header ? 1 : 0);
  if (body % 2 === 0 && item.band && item.band !== "none") return item.band;
  return item.fill ?? "none";
}

function TableItem({ item }: { item: LayerTable }) {
  const px = item.step ? stepPx(TEXT_PX, item.step) : TEXT_PX;
  const stroke = item.stroke ?? "muted";
  const sw = stroke === "none" ? 0 : TABLE_WEIGHT_PX[item.weight ?? "hair"];
  const rows = item.rows as Array<Array<DrawnCell | null>>;
  const cols = scaled(item.cols ?? rows[0]!.map(() => 1), item.w);
  const heights = scaled(item.heights ?? rows.map(() => 1), item.h ?? rows.length * tableRowPx(item.step ?? 0));
  const border = sw ? `${sw}px solid ${color(stroke)}` : "none";
  return (
    // Bold keeps its cell's colour (the theme draws bold in the accent elsewhere), as a
    // table's file states every word's colour.
    <table className="font-body" data-text-tone={item.tone ?? "text"} style={{ width: item.w, tableLayout: "fixed", borderCollapse: "collapse", borderSpacing: 0, fontSize: px, lineHeight: 1.3, color: TONE_VAR[item.tone ?? "text"] }}>
      <colgroup>
        {cols.map((c, i) => (
          <col key={i} style={{ width: c }} />
        ))}
      </colgroup>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r} style={{ height: heights[r] }}>
            {row.map((cell, c) => {
              if (!cell) return null;
              const fill = tableCellFill(item, cell, r);
              const style: CSSProperties = {
                // The insets count from the cell's edge, where its line runs through the
                // middle (as the format draws a table): the half of a line inside the cell is
                // taken from the inset, so lines never make a row taller.
                padding: `${Math.max(0, TABLE_INSET.y - sw / 2)}px ${Math.max(0, TABLE_INSET.x - sw / 2)}px`,
                verticalAlign: cell.valign ?? item.valign ?? "top",
                border,
                background: fill === "none" ? undefined : TONE_VAR[fill],
                textAlign: cell.align ?? item.align ?? "start",
                whiteSpace: "pre-line",
                overflowWrap: "anywhere",
              };
              if (cell.tone) style.color = TONE_VAR[cell.tone];
              if (item.header && r === 0) style.fontWeight = 700;
              return (
                <td key={c} colSpan={cell.span > 1 ? cell.span : undefined} rowSpan={cell.down > 1 ? cell.down : undefined} style={style}>
                  <RichText text={cell.text} />
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ItemBody({ item, editable, looks }: { item: LayerItem; editable: boolean; looks?: LayerLooks }): ReactNode {
  const body = <ItemDrawing item={item} editable={editable} looks={looks} />;
  // Turned about its middle: the box keeps its place, its drawing turns inside it.
  if (item.rotate) return <div style={{ transform: `rotate(${item.rotate}deg)`, transformOrigin: "50% 50%", height: "100%" }}>{body}</div>;
  return body;
}

function ItemDrawing({ item, editable, looks }: { item: LayerItem; editable: boolean; looks?: LayerLooks }): ReactNode {
  if (item.kind === "text") return <TextItem item={item} editable={editable} looks={looks} />;
  if (item.kind === "chart") return <ChartItem item={item} />;
  if (item.kind === "table") return <TableItem item={item} />;
  // Without a height a picture keeps its own proportions at its width.
  if (item.kind === "image") return <PlacedImage image={item} style={item.h === undefined ? { height: "auto" } : undefined} />;
  return <ShapeItem item={item} />;
}

/**
 * A slide's free layer: text boxes, pictures, shapes, charts and tables at places of their own on the
 * 1280x720 canvas, in list order (a later item is in front), in front of the slide's
 * content, or under it with `behind: true` (those come first in the list). Every layout
 * takes the list as its `layer` prop; an MDX slide writes
 * `<Layer items={[...]} />` (no import), at the top level of the slide so it covers the
 * whole canvas. Items fade in with the slide, or (`reveal`) step by step after it. On an MDX slide the layer cannot reach
 * under the slide's text: items behind are drawn at the back of the layer.
 *
 * ```tsx
 * layer={[
 *   { id: "panel", kind: "shape", shape: "rect", x: 80, y: 220, w: 520, h: 360, fill: "surface", radius: "soft", behind: true },
 *   { id: "t1", kind: "text", x: 880, y: 96, w: 300, text: "**New** since May", tone: "accent" },
 *   { id: "s1", kind: "shape", shape: "rect", x: 860, y: 80, w: 340, h: 80, radius: "soft" },
 *   { id: "a1", kind: "shape", shape: "arrow", x: 860, y: 200, w: -120, h: 90 },
 *   { id: "p1", kind: "image", src: logo, alt: "Our logo", x: 1100, y: 600, w: 120, fit: "contain" },
 *   { id: "c1", kind: "chart", chart: BarChart, x: 660, y: 240, w: 540, h: 380, data: [{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }] },
 *   { id: "tb", kind: "table", x: 80, y: 420, w: 520, header: true, head: "accent-soft", rows: [["Plan", "Seats"], ["Free", "1"], ["Pro", "**5**"]] },
 * ]}
 * ```
 */
export function Layer({ items }: { items?: readonly LayerItem[] | null }) {
  const read = readItems(items);
  const { behind, front } = splitItems(read);
  const drawn = <DrawLayer read={[...behind, ...front]} group="front" />;
  return hasReveals(read) ? <Reveals items={read}>{drawn}</Reveals> : drawn;
}

/** One group of the layer as a layout draws it, with the looks of its own texts. */
function DrawLayer({ read, looks, group }: { read: ReadonlyArray<{ item: LayerItem; marker: string | null }>; looks?: LayerLooks; group: "behind" | "front" }) {
  if (read.length === 0) return null;
  const marks = editMarks();
  const seen = new Set<string>();
  return (
    <div data-lst-layer={group} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      {read.map(({ item, marker }, i) => {
        // Keyed by the item's id, so its element follows it when the order changes.
        // A repeated id (the editor never writes one) falls back to the place.
        const key = item.id && !seen.has(item.id) ? `id:${item.id}` : `at:${i}`;
        seen.add(item.id);
        const place: Record<string, string | undefined> = marks && marker ? { "data-lst-part": marker } : {};
        if (item.kind === "shape" && (item.shape === "line" || item.shape === "arrow")) return <LineItem key={key} item={item} place={place} />;
        const style: CSSProperties = { position: "absolute", left: item.x, top: item.y, width: item.w, pointerEvents: "auto" };
        if ((item.kind === "image" || item.kind === "chart") && item.h !== undefined) style.height = item.h;
        return (
          <ItemBox key={key} item={item} place={place} style={style}>
            <ItemBody item={item} editable={!!place["data-lst-part"]} looks={looks} />
          </ItemBox>
        );
      })}
    </div>
  );
}

/** Whether some part of the layout has an order of its own among the layout's parts. */
function partsOrdered(parts: Parts | undefined): boolean {
  if (!parts || typeof parts !== "object") return false;
  return Object.values(parts as Record<string, unknown>).some((o) => !!o && typeof o === "object" && partZ((o as { z?: unknown }).z) !== null);
}

/** The box a layout's content sits in when the slide has a stacking order beyond "the
 *  layer in front": the same flex column as the slide frame, made a stacking context of
 *  its own (`z-index: 0`, which is no backdrop root, so a frame's blur still sees the
 *  background), so items behind it stay above the slide's background and under all of
 *  the content's text, and a part's `z` orders only among the layout's parts. */
const CONTENT_BOX: CSSProperties = { position: "relative", zIndex: 0, display: "flex", flexDirection: "column", justifyContent: "center", width: "100%", height: "100%" };

/** A layout's content with its free layer beside it: the layout's root unchanged when
 *  there is no layer, so a slide without one renders exactly as before. The layer is a
 *  sibling of the layout's root, inside the slide frame, so it covers the whole canvas.
 *  When an item is behind or a part has an order (`parts`' `z`), the content goes in a
 *  box of its own between the items behind and the items in front. */
export function withLayer(layer: readonly LayerItem[] | null | undefined, content: ReactNode, looks?: LayerLooks, parts?: Parts): ReactNode {
  const read = readItems(layer);
  const drawn = drawWithLayer(read, content, looks, parts);
  return hasReveals(read) ? <Reveals items={read}>{drawn}</Reveals> : drawn;
}

function drawWithLayer(read: ReadonlyArray<{ item: LayerItem; marker: string | null }>, content: ReactNode, looks?: LayerLooks, parts?: Parts): ReactNode {
  const { behind, front } = splitItems(read);
  if (behind.length === 0 && !partsOrdered(parts)) {
    if (front.length === 0) return content;
    return (
      <>
        {content}
        <DrawLayer read={front} looks={looks} group="front" />
      </>
    );
  }
  return (
    <>
      <DrawLayer read={behind} looks={looks} group="behind" />
      <div data-lst-content="" style={CONTENT_BOX}>
        {content}
      </div>
      <DrawLayer read={front} looks={looks} group="front" />
    </>
  );
}
