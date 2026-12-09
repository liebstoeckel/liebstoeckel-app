// The free layer by hand: text boxes, pictures, shapes and charts placed by numbers on a slide's
// canvas, as a literal list of items. A layout slide holds it in its `layer` prop, an MDX
// slide in one top-level `<Layer items={[...]} />` block. An item is named `layer.<id>`
// and changed with the ops every part takes: `insert` (a new item with a fresh short id;
// the prop or the block is written with the first one), `remove` (the prop or the block
// goes with the last one), `move` (its place in the list: later is in front), `order` (a
// step in the one order the person sees: the items behind the layout's content, the
// content, the items in front; across the content it flips `behind`), `set` (its
// numbers and its settings from the closed sets of the components' item schema), and
// `text`/`mark` on a text box's words (the layouts' inline markup). Every item is written
// on a line of its own, so a drag changes one line. A picture's `src` is the binding of a
// default import of one of the deck's own pictures, the one place an identifier is read;
// a picture brought by a paste or an insert is named by its deck path, checked as a
// layout picture's is, and imported. A chart's `chart` is the binding of a named import of
// one of the deck's registry charts, brought by its registry item and imported the same
// way (model/layer-chart.ts). Items keep at least 8 px of themselves on the canvas. Pure
// and browser-safe.

import { LAYER_ITEM_FIELDS, LAYER_LOOKS, LAYOUT_SCHEMA, TEXT_SHAPES, TEXT_TONES, plainText, revealOf, rotateOf, stepOf, tableOf, tableRowPx, tableRowsOut, type LayerShapeKind } from "@liebstoeckel/components/markup";
import { attrOf, scanElementAt, type JsxElement } from "../jsx-scan";
import { literalText, quoteString, readLiteral, type Lit } from "../literal-value";
import { layoutElement, MAX_RICH } from "../rich";
import { focusText, freeBinding, IMAGE_SPEC, imageImports, imageSlug } from "../image";
import { specFor } from "../components";
import { mdxBlocks } from "../blocks";
import type { Splice } from "../splice";
import { componentIsOurs } from "./read-mdx";
import { entrySplices, insertSplices, quoteNear, removeSplices } from "./ops";
import { applyRich, changeOf, richWords, type MarkOp, type RichChange, type TextOp } from "./text";
import { finish, OP_WORDS, refuse, type OpPlanned } from "./result";
import { CHART_SIZE, CHART_WORDS, chartBinding, chartOfBinding, cleanChartRows, freeChart } from "./layer-chart";
import { COMPONENT_WORDS, deref, fieldOf, sameShape, type CatalogEntry, type ComponentEdit, type Inspected } from "../components";
import { chartRowsEdit } from "./layer-chart";

export const CANVAS = { w: 1280, h: 720 } as const;
/** How much of an item stays on the canvas, at least. */
export const KEEP = 8;
/** The most items a slide's layer takes by hand. */
export const LAYER_MAX = 40;
const LIMIT = 2560;
const MIN_SIZE = 8;

/** A layer item's path: `layer.<id>`. */
export const LAYER_PATH = /^layer\.([A-Za-z0-9][A-Za-z0-9-]{0,31})$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const FOCUS = /^[\w\s.%-]{1,40}$/;
/** A picture's zoom as written: a number from 1 to 4, two decimals; null for anything else. */
const zoomValue = (v: unknown): number | null => {
  const { min, max } = LAYER_ITEM_FIELDS.image.zoom;
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 100) / 100 : null;
};

export const LAYER_WORDS = {
  notHere: "Text boxes, pictures and shapes go on slides made from a layout and on MDX slides. This slide is built in code: ask the assistant.",
  code: "The text boxes and shapes of this slide are worked out in code, so they cannot be changed by hand. Ask the assistant.",
  twice: "Two items on this slide have the same name, or the slide has two lists of them. Ask the assistant to tidy it up.",
  theirs: "This slide has a Layer of its own, not the one text boxes and shapes go on. Ask the assistant.",
  full: `A slide takes at most ${LAYER_MAX} text boxes, pictures and shapes by hand.`,
  gone: "This item is not on the slide any more. Select it again.",
  picture: "That picture is not one of the deck's own files, so it cannot go on the slide.",
  value: "That setting does not fit this item.",
  zoom: "A zoom goes from 1 (the picture just fills its frame) to 4.",
  text: "Only a text box takes words.",
} as const;

export type LayerKind = "text" | "image" | "shape" | "chart" | "table";
export type ShapeKind = LayerShapeKind;

/** One item as the file writes it. */
export interface LayerEntry {
  id: string;
  kind: LayerKind;
  /** Its place in the list (0 is at the back). */
  index: number;
  lit: Extract<Lit, { kind: "object" }>;
  /** Its fields as plain data (a picture's `src` left out: see `src`). */
  value: Record<string, unknown>;
  /** A picture's source: the import it names (its binding and the deck path), or a
   *  string the file states. */
  src?: { ident: string; path: string | null } | { text: string };
  /** A chart's component: the binding it names and the registry chart its import is
   *  (null: no import of one of the free charts). */
  chart?: { ident: string; item: string | null };
}

/** A slide's layer as its file writes it. */
export interface LayerDoc {
  file: string;
  form: "layout" | "mdx";
  /** The layout element, or the `<Layer>` element (null: an MDX slide without one). */
  el: JsxElement | null;
  /** The list (null: none yet). */
  list: Extract<Lit, { kind: "array" }> | null;
  /** Where the prop or the block is, to take it out with its last item. */
  whole: { from: number; to: number } | null;
  items: LayerEntry[];
}

/** Read a slide's layer: null when the slide takes none (a slide built in code), a
 *  reason in words when it cannot be changed by hand. */
export function readLayer(file: string, src: string): LayerDoc | { why: string } | null {
  if (file.endsWith(".mdx")) return readMdxLayer(file, src);
  const found = layoutElement(file, src);
  if (!found || !Object.hasOwn(LAYOUT_SCHEMA, found.layout)) return null;
  const el = found.el;
  if (el.attrs.some((a) => a.name === null)) return { why: LAYER_WORDS.code };
  const named = el.attrs.filter((a) => a.name === "layer");
  if (named.length > 1) return { why: LAYER_WORDS.twice };
  const a = named[0];
  if (!a) return { file, form: "layout", el, list: null, whole: null, items: [] };
  return readList(file, src, "layout", el, a);
}

function readMdxLayer(file: string, src: string): LayerDoc | { why: string } {
  const blocks = mdxBlocks(src);
  const layers: Array<{ el: JsxElement; from: number; to: number }> = [];
  for (const b of blocks) {
    if (b.kind !== "jsx") continue;
    const el = scanElementAt(src, b.from);
    if (el && el.name === "Layer" && el.to === b.to) layers.push({ el, from: b.from, to: b.to });
  }
  // A `<Layer` anywhere else (inside another element, in prose) is not one the editor writes to.
  const mentions = (src.match(/<Layer\b/g) ?? []).length;
  if (mentions !== layers.length) return { why: layers.length ? LAYER_WORDS.twice : LAYER_WORDS.theirs };
  if (layers.length === 0) return { file, form: "mdx", el: null, list: null, whole: null, items: [] };
  if (!componentIsOurs(src, "Layer")) return { why: LAYER_WORDS.theirs };
  if (layers.length > 1) return { why: LAYER_WORDS.twice };
  const { el } = layers[0]!;
  if (el.attrs.some((a) => a.name === null) || el.attrs.filter((a) => a.name === "items").length !== 1 || !el.selfClosing) return { why: LAYER_WORDS.code };
  const doc = readList(file, src, "mdx", el, attrOf(el, "items")!);
  if ("why" in doc) return doc;
  return { ...doc, whole: { from: layers[0]!.from, to: layers[0]!.to } };
}

function readList(file: string, src: string, form: "layout" | "mdx", el: JsxElement, a: JsxElement["attrs"][number]): LayerDoc | { why: string } {
  if (!a.value || src[a.value.from] !== "{") return { why: LAYER_WORDS.code };
  const lit = readLiteral(src, a.value.from + 1, a.value.to - 1, { idents: true });
  if (!lit || lit.kind !== "array" || lit.items.length > 200) return { why: LAYER_WORDS.code };
  const images = imageImports(file, src);
  const items: LayerEntry[] = [];
  const seen = new Set<string>();
  for (const [index, item] of lit.items.entries()) {
    if (item.kind !== "object") return { why: LAYER_WORDS.code };
    const value: Record<string, unknown> = {};
    let srcOf: LayerEntry["src"];
    let chartOf: LayerEntry["chart"];
    for (const e of item.entries) {
      if (Object.hasOwn(value, e.key) || (e.key === "src" && srcOf) || (e.key === "chart" && chartOf)) return { why: LAYER_WORDS.twice };
      if (e.value.kind === "ident" && e.key === "chart") {
        // A chart's component: the binding of its registry file's import.
        chartOf = { ident: e.value.name, item: chartOfBinding(file, src, e.value.name)?.name ?? null };
        continue;
      }
      if (e.value.kind === "ident") {
        // A name only where a picture's file is: the binding of its import.
        if (e.key !== "src") return { why: LAYER_WORDS.code };
        srcOf = { ident: e.value.name, path: images.find((i) => i.local === (e.value as { name: string }).name)?.path ?? null };
        continue;
      }
      if (e.key === "src" && e.value.kind === "string") {
        srcOf = { text: e.value.value };
        continue;
      }
      if (hasIdent(e.value)) return { why: LAYER_WORDS.code };
      value[e.key] = plain(e.value);
    }
    const id = value.id;
    const kind = value.kind;
    if (typeof id !== "string" || !ID.test(id) || (kind !== "text" && kind !== "image" && kind !== "shape" && kind !== "chart" && kind !== "table")) {
      // Not an item the editor can name: it stays as it is, but nothing else is changed
      // around it by hand either (its place in the order would be guessed).
      return { why: LAYER_WORDS.code };
    }
    if (seen.has(id)) return { why: LAYER_WORDS.twice };
    seen.add(id);
    items.push({ id, kind, index, lit: item, value, ...(srcOf ? { src: srcOf } : {}), ...(chartOf ? { chart: chartOf } : {}) });
  }
  return { file, form, el, list: lit, whole: { from: a.from, to: a.to }, items };
}

const hasIdent = (l: Lit): boolean => l.kind === "ident" || (l.kind === "array" && l.items.some(hasIdent)) || (l.kind === "object" && l.entries.some((e) => hasIdent(e.value)));
function plain(l: Lit): unknown {
  switch (l.kind) {
    case "string":
    case "number":
    case "boolean":
      return l.value;
    case "null":
      return null;
    case "array":
      return l.items.map(plain);
    case "object":
      return Object.fromEntries(l.entries.map((e) => [e.key, plain(e.value)]));
    default:
      return undefined;
  }
}

/** The item a path names. */
export function layerItem(doc: LayerDoc, path: string): LayerEntry | null {
  const m = typeof path === "string" ? LAYER_PATH.exec(path) : null;
  return m ? (doc.items.find((i) => i.id === m[1]) ?? null) : null;
}

// ---- values from outside: the closed sets ----

const TONES: readonly string[] = TEXT_TONES;
const enumOf = (v: unknown, values: readonly string[]): string | null => (typeof v === "string" && values.includes(v) ? v : null);
const whole = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.max(-LIMIT, Math.min(LIMIT, Math.round(v))) : null);

/** A deck picture's path as an op or a paste names it: a picture file inside the deck,
 *  as a layout picture's file is checked. */
export function deckPicture(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300 || !IMAGE_SPEC.test(v) || v.includes("..") || v.startsWith("/") || /[\\\s:?#]/.test(v) || v.startsWith("./")) return null;
  return v;
}

/** The shapes hand editing draws and changes; the others (block arrows, braces) only the
 *  code or the assistant changes. */
const HAND_SHAPES: readonly string[] = ["rect", "ellipse", "line", "arrow"];

/** Whether hand editing leaves an item alone: a table, turned, words inside a shape, or a
 *  shape it does not draw (an imported file brings these; the assistant keeps them). */
export function notByHand(v: Record<string, unknown>): boolean {
  if (v.kind === "table") return true;
  if (rotateOf(v.rotate) !== null) return true;
  if (v.kind !== "shape") return false;
  return (typeof v.text === "string" && v.text !== "") || !HAND_SHAPES.includes(String(v.shape));
}

/** The fields of a new item, read from whatever brought it (a menu, a paste, a
 *  duplicate) through the item schema's closed sets: null when it is no item. A
 *  picture's `src` is a deck path here (`path`), imported when it is written. */
export type NewItem = { kind: LayerKind; fields: Record<string, unknown>; path?: string; chart?: CatalogEntry };

export function cleanLayerItem(v: unknown): NewItem | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const kind = o.kind;
  if (kind !== "text" && kind !== "image" && kind !== "shape" && kind !== "chart" && kind !== "table") return null;
  const f: Record<string, unknown> = {};
  const x = whole(o.x) ?? 0;
  const y = whole(o.y) ?? 0;
  const w = whole(o.w);
  const h = whole(o.h);
  if (kind === "shape") {
    const shape = enumOf(o.shape, LAYER_ITEM_FIELDS.shape.shape.values);
    if (!shape) return null;
    f.shape = shape;
  }
  f.x = x;
  f.y = y;
  const line = f.shape === "line" || f.shape === "arrow";
  f.w = line ? (w ?? 200) : Math.max(MIN_SIZE, w ?? (kind === "text" ? 400 : kind === "image" ? 320 : kind === "chart" ? CHART_SIZE.w : kind === "table" ? 640 : 200));
  if (h !== null && kind !== "text") f.h = line ? h : Math.max(MIN_SIZE, h);
  const rotate = line ? null : rotateOf(o.rotate);
  if (rotate !== null) f.rotate = rotate;
  const reveal = revealOf(o.reveal);
  if (reveal !== null) f.reveal = reveal;
  if (kind === "table") {
    // Its cells through the table's own limits (rows, columns, words per cell, spans that
    // stay inside it); its shares only where it states them.
    const t = tableOf(o.rows, o.cols, o.heights);
    if (!t) return null;
    f.rows = tableRowsOut(t);
    if (Array.isArray(o.cols)) f.cols = t.cols;
    if (Array.isArray(o.heights)) f.heights = t.heights;
    if (o.header === true) f.header = true;
    for (const k of ["head", "fill", "band", "stroke"] as const) {
      const v = enumOf(o[k], LAYER_ITEM_FIELDS.table[k].values);
      if (v) f[k] = v;
    }
    const weight = enumOf(o.weight, LAYER_ITEM_FIELDS.table.weight.values);
    if (weight) f.weight = weight;
    const tone = enumOf(o.tone, TONES);
    if (tone) f.tone = tone;
    const step = stepOf(o.step);
    if (step) f.step = step;
    const align = enumOf(o.align, LAYER_ITEM_FIELDS.table.align.values);
    if (align) f.align = align;
    const valign = enumOf(o.valign, LAYER_ITEM_FIELDS.table.valign.values);
    if (valign) f.valign = valign;
    if (o.behind === true) f.behind = true;
    return { kind, fields: f };
  }
  if (kind === "chart") {
    // A registry chart by its item's name, its rows as that chart's row schema takes them.
    const chart = freeChart(o.chart);
    if (!chart) return null;
    if (f.h === undefined) f.h = CHART_SIZE.h;
    const data = cleanChartRows(chart, o.data);
    if (!data) return null;
    f.data = data;
    if (o.behind === true) f.behind = true;
    return { kind, fields: f, chart };
  }
  if (kind === "text") {
    if (typeof o.text !== "string" || o.text.length > MAX_RICH) return null;
    f.text = o.text.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g, "");
    const look = enumOf(o.look, LAYER_LOOKS);
    if (look) f.look = look;
    const tone = enumOf(o.tone, TONES);
    if (tone) f.tone = tone;
    const step = stepOf(o.step);
    if (step) f.step = step;
    const align = enumOf(o.align, LAYER_ITEM_FIELDS.text.align.values);
    if (align) f.align = align;
    if (o.bold === true) f.bold = true;
    if (o.italic === true) f.italic = true;
    if (o.behind === true) f.behind = true;
    return { kind, fields: f };
  }
  if (kind === "image") {
    const path = deckPicture(o.src);
    if (!path) return null;
    f.alt = typeof o.alt === "string" ? o.alt.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    const fit = enumOf(o.fit, LAYER_ITEM_FIELDS.image.fit.values);
    if (fit) f.fit = fit;
    if (typeof o.focus === "string" && FOCUS.test(o.focus)) f.focus = o.focus;
    const zoom = zoomValue(o.zoom);
    if (zoom !== null && zoom > 1) f.zoom = zoom;
    if (o.behind === true) f.behind = true;
    return { kind, fields: f, path };
  }
  for (const k of ["fill", "stroke"] as const) {
    const t = enumOf(o[k], LAYER_ITEM_FIELDS.shape[k].values);
    if (t && !(k === "fill" && line)) f[k] = t;
  }
  const weight = enumOf(o.weight, LAYER_ITEM_FIELDS.shape.weight.values);
  if (weight) f.weight = weight;
  const radius = enumOf(o.radius, LAYER_ITEM_FIELDS.shape.radius.values);
  if (radius && f.shape === "rect") f.radius = radius;
  // Words inside a rectangle, an ellipse or a block arrow, with their tone, size and side.
  if (typeof o.text === "string" && o.text && o.text.length <= MAX_RICH && TEXT_SHAPES.includes(f.shape as LayerShapeKind)) {
    f.text = o.text.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g, "");
    const tone = enumOf(o.tone, TONES);
    if (tone) f.tone = tone;
    const step = stepOf(o.step);
    if (step) f.step = step;
    const align = enumOf(o.align, LAYER_ITEM_FIELDS.shape.align.values);
    if (align) f.align = align;
  }
  if (o.behind === true) f.behind = true;
  return { kind, fields: f };
}

/** An item as data a copy keeps: its fields, a picture by its deck path; null when
 *  it cannot be copied (a picture that is no import of the deck's). */
export function itemValue(e: LayerEntry): Record<string, unknown> | null {
  const out: Record<string, unknown> = { ...e.value };
  delete out.id;
  if (e.kind === "image") {
    const path = e.src && "ident" in e.src ? e.src.path : null;
    if (!path) return null;
    out.src = path;
  }
  if (e.kind === "chart") {
    // A chart by its registry item, so a paste in another slide or deck imports it.
    if (!e.chart?.item) return null;
    out.chart = e.chart.item;
  }
  return out;
}

// ---- keeping items on the canvas ----

/** The numbers moved so that at least KEEP px of the item stay on the canvas (a text's
 *  height is taken as one line where the file does not give it). */
export function keepOnCanvas(kind: LayerKind, shape: string | undefined, g: { x: number; y: number; w: number; h?: number }): { x: number; y: number } {
  const line = shape === "line" || shape === "arrow";
  const h = g.h ?? (line ? 0 : kind === "text" ? 32 : kind === "chart" ? CHART_SIZE.h : kind === "table" ? tableRowPx(0) : g.w);
  // A line by its extent from its smaller to its larger end.
  const left = line ? Math.min(0, g.w) : 0;
  const right = line ? Math.max(0, g.w) : g.w;
  const top = line ? Math.min(0, h) : 0;
  const bottom = line ? Math.max(0, h) : h;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const x = clamp(g.x, KEEP - right, CANVAS.w - KEEP - left);
  const y = clamp(g.y, KEEP - bottom, CANVAS.h - KEEP - top);
  return { x: Math.round(x), y: Math.round(y) };
}

// ---- writing ----

const KEY_ORDER = ["id", "kind", "chart", "look", "shape", "x", "y", "w", "h", "rotate", "text", "src", "alt", "fit", "focus", "zoom", "rows", "cols", "heights", "header", "head", "tone", "step", "align", "bold", "italic", "fill", "band", "stroke", "weight", "radius", "data", "behind", "reveal"];

/** An item's literal text on one line: its fields in the schema's order, a picture's
 *  source and a chart's component as the name of its import. */
function itemText(id: string, n: NewItem, srcName: string | null, quote: '"' | "'"): string | null {
  const fields: Record<string, unknown> = { id, kind: n.kind, ...n.fields };
  const parts: string[] = [];
  for (const k of KEY_ORDER) {
    if (k === "src" || k === "chart") {
      if ((k === "src" && n.kind === "image") || (k === "chart" && n.kind === "chart")) {
        if (!srcName) return null;
        parts.push(`${k}: ${srcName}`);
      }
      continue;
    }
    if (!Object.hasOwn(fields, k)) continue;
    const t = literalText(fields[k], quote);
    if (t === null) return null;
    parts.push(`${k}: ${t}`);
  }
  return `{ ${parts.join(", ")} }`;
}

const PREFIX: Record<string, string> = { text: "t", image: "p", chart: "c", table: "g", rect: "s", ellipse: "s", line: "l", arrow: "a" };

/** A short name for a new item, free on the slide: `t1`, `p2`, `s1`, `a1`. */
export function freshId(doc: LayerDoc, n: NewItem, taken: ReadonlySet<string> = new Set()): string {
  const p = PREFIX[n.kind === "shape" ? String(n.fields.shape) : n.kind] ?? "i";
  const used = new Set([...doc.items.map((i) => i.id), ...taken]);
  for (let k = 1; ; k++) if (!used.has(`${p}${k}`)) return `${p}${k}`;
}

const lineStart = (src: string, at: number) => src.lastIndexOf("\n", at - 1) + 1;
const indentAt = (src: string, at: number) => /^[ \t]*/.exec(src.slice(lineStart(src, at), at))![0];

/** The name a slide file shows a picture under, and the import to write when it has
 *  none yet. */
function pictureBinding(file: string, src: string, path: string): { name: string; splice: Splice | null } | null {
  const has = imageImports(file, src).find((i) => i.path === path);
  if (has) return { name: has.local, splice: null };
  const base = path.slice(path.lastIndexOf("/") + 1);
  const name = freeBinding(src, imageSlug(base), file);
  if (!name) return null;
  return { name, splice: importAtTop(src, name, specFor(file, path)) };
}

/** A default import at the top of a file, after the imports it has. */
function importAtTop(src: string, name: string, spec: string): Splice {
  const re = /^[ \t]*import\s[^;]*?(?:from\s*)?["'][^"'\n]+["'][ \t]*;?[ \t]*(?:\r?\n|$)/gm;
  let at = 0;
  for (const m of src.matchAll(re)) {
    const before = src.slice(at, m.index);
    if (before.trim() && !/^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*$/.test(before)) break;
    at = m.index! + m[0].length;
  }
  const semi = /import[^\n]*;\s*$/m.test(src) || !/^\s*import\s/m.test(src);
  const line = `import ${name} from ${JSON.stringify(spec)}${semi ? ";" : ""}\n`;
  const needsBreak = at > 0 && src[at - 1] !== "\n";
  const blank = at === 0 && src.length > 0 && !/^\s*import\s/.test(src) ? "\n" : "";
  return { from: at, to: at, expect: "", insert: (needsBreak ? "\n" : "") + line + blank };
}

/** Splices that put new items in at `index`, writing the prop or the block when the
 *  slide has none yet; and their ids. */
function insertItems(doc: LayerDoc, src: string, index: number, news: NewItem[], ids: string[]): Splice[] | { why: string } {
  const quote = quoteNear(doc.list);
  const out: Splice[] = [];
  const texts: string[] = [];
  let names = src;
  for (const [k, n] of news.entries()) {
    let name: string | null = null;
    if (n.kind === "image" || n.kind === "chart") {
      const b = n.kind === "image" ? pictureBinding(doc.file, names, n.path!) : chartBinding(doc.file, names, n.chart!);
      if (!b) return { why: n.kind === "image" ? LAYER_WORDS.picture : CHART_WORDS.import };
      name = b.name;
      if (b.splice && !out.some((s) => s.insert === b.splice!.insert)) {
        out.push(b.splice);
        // The next picture's free name is found with this one taken.
        names = `${b.splice.insert}${names}`;
      }
    }
    const t = itemText(ids[k]!, n, name, quote);
    if (t === null) return { why: LAYER_WORDS.value };
    texts.push(t);
  }
  if (doc.list) {
    if (doc.list.items.length === 0 || !src.slice(doc.list.from, doc.list.to).includes("\n")) {
      // An empty or one-line list: written again, one item per line.
      const ind = indentAt(src, doc.list.from);
      const existing = doc.list.items.map((it) => src.slice(it.from, it.to));
      existing.splice(index, 0, ...texts);
      const body = `[\n${existing.map((t) => `${ind}  ${t},\n`).join("")}${ind}]`;
      out.push({ from: doc.list.from, to: doc.list.to, expect: src.slice(doc.list.from, doc.list.to), insert: body });
      return out;
    }
    // Several items at one place: one text, joined as the list joins its items.
    const joined = texts.join(`,\n${indentAt(src, doc.list.items[0]!.from)}`);
    out.push(...insertSplices(src, doc.list, index, joined));
    return out;
  }
  if (doc.form === "layout") {
    const el = doc.el!;
    const last = el.attrs[el.attrs.length - 1];
    const multiline = last ? src.slice(el.nameTo, last.to).includes("\n") : false;
    const ind = multiline ? indentAt(src, last!.from) : indentAt(src, el.from);
    const at = last ? last.to : el.nameTo;
    const body = `layer={[\n${texts.map((t) => `${ind}  ${t},\n`).join("")}${ind}]}`;
    out.push({ from: at, to: at, expect: "", insert: `${multiline ? `\n${ind}` : " "}${body}` });
    return out;
  }
  // An MDX slide: one block at the end of the file.
  const trimmed = src.replace(/\s+$/, "");
  const body = `<Layer items={[\n${texts.map((t) => `  ${t},\n`).join("")}]} />\n`;
  out.push({ from: trimmed.length, to: src.length, expect: src.slice(trimmed.length), insert: `${trimmed.length ? "\n\n" : ""}${body}` });
  return out;
}

/** Splices that take the item at `index` out; the prop or the block with the last one. */
function removeItem(doc: LayerDoc, src: string, index: number): Splice[] {
  const list = doc.list!;
  if (list.items.length > 1) return removeSplices(src, list, index);
  const whole = doc.whole!;
  if (doc.form === "layout") {
    // The prop, with the space before it (its own line, when it had one).
    let from = whole.from;
    while (from > doc.el!.nameTo && /\s/.test(src[from - 1]!)) from--;
    return [{ from, to: whole.to, expect: src.slice(from, whole.to), insert: "" }];
  }
  // The block, with the blank lines before it (after it, at the top of the file).
  let from = whole.from;
  while (from > 0 && /\s/.test(src[from - 1]!)) from--;
  let to = whole.to;
  if (from === 0) while (to < src.length && /\s/.test(src[to]!)) to++;
  else if (src.slice(whole.to).trim() === "") to = src.length;
  const keepNewline = from > 0 && to === src.length ? "\n" : "";
  return [{ from, to, expect: src.slice(from, to), insert: keepNewline }];
}

// ---- the ops ----

/** A change to an item's numbers and settings: a field's new value, null to take it out. */
export type LayerPatch = Record<string, unknown>;

/** Whether an op names the layer: its list or one of its items. */
export function isLayerOp(op: { op?: unknown; list?: unknown; path?: unknown; to?: unknown }): boolean {
  if (op.op === "insert") return op.list === "layer";
  return typeof op.path === "string" && (op.path === "layer" || LAYER_PATH.test(op.path) || /^layer\.[A-Za-z0-9][A-Za-z0-9-]{0,31}\.[a-z]{1,10}$/.test(op.path));
}

type LayerOp =
  | { op: "insert"; list: "layer"; index?: number; value: unknown; id?: string }
  | { op: "remove"; path: string }
  | { op: "move"; path: string; to: { list: string; index: number } }
  | { op: "order"; path: string; to: LayerOrder }
  | { op: "set"; path: string; value: unknown }
  | TextOp
  | MarkOp;

/** Plan an op on a slide's layer. */
export function planLayerOp(file: string, src: string, op: LayerOp): OpPlanned {
  const doc = readLayer(file, src);
  if (!doc) return refuse("not-layout", LAYER_WORDS.notHere);
  if ("why" in doc) return refuse("code", doc.why);
  if (op.op === "insert") {
    const n = cleanLayerItem(op.value);
    if (!n) return refuse("invalid", OP_WORDS.kind);
    if (doc.items.length >= LAYER_MAX) return refuse("bounds", LAYER_WORDS.full);
    const index = op.index === undefined ? doc.items.length : op.index;
    if (!Number.isInteger(index) || index < 0 || index > doc.items.length) return refuse("invalid", OP_WORDS.invalid);
    const kept = keepOnCanvas(n.kind, n.fields.shape as string | undefined, n.fields as { x: number; y: number; w: number; h?: number });
    n.fields.x = kept.x;
    n.fields.y = kept.y;
    const id = typeof op.id === "string" && ID.test(op.id) && !doc.items.some((i) => i.id === op.id) ? op.id : freshId(doc, n);
    const s = insertItems(doc, src, index, [n], [id]);
    if (!Array.isArray(s)) return refuse("invalid", s.why);
    const path = `layer.${id}`;
    // A new text box with its words ready to type over.
    const text = n.kind === "text" && typeof n.fields.text === "string" ? { from: 0, to: n.fields.text.length, expect: n.fields.text } : undefined;
    return finish(src, s, { path, ...(text && op.value && (op.value as { text?: unknown }).text === LAYER_NEW_TEXT ? { text } : {}) });
  }
  const item = "path" in op ? layerItem(doc, op.path.replace(/\.[a-z]{1,10}$/, (m) => (LAYER_PATH.test(op.path) ? m : ""))) : null;
  if (!item) return refuse("unknown", LAYER_WORDS.gone);
  const path = `layer.${item.id}`;
  if (op.op === "remove") {
    // What is selected afterwards: the item that was in front of it, else the one behind.
    const left = doc.items.filter((i) => i !== item);
    const next = left[Math.min(item.index, left.length - 1)];
    return finish(src, removeItem(doc, src, item.index), next ? { path: `layer.${next.id}` } : null);
  }
  if (op.op === "move") {
    const to = op.to;
    if (!to || to.list !== "layer" || !Number.isInteger(to.index) || to.index < 0 || to.index > doc.items.length - 1) return refuse("invalid", OP_WORDS.invalid);
    if (to.index === item.index) return { ok: true, splices: [], selection: { path } };
    const list = doc.list!;
    const texts = list.items.map((x) => src.slice(x.from, x.to));
    const order = texts.slice();
    const [moved] = order.splice(item.index, 1);
    order.splice(to.index, 0, moved!);
    const splices: Splice[] = [];
    for (let k = 0; k < texts.length; k++) if (order[k] !== texts[k]) splices.push({ from: list.items[k]!.from, to: list.items[k]!.to, expect: texts[k]!, insert: order[k]! });
    return finish(src, splices, { path });
  }
  if (op.op === "order") return planOrder(src, doc, item, op.to);
  if (op.op === "set") return planSet(src, doc, item, op.value);
  return planText(src, item, op);
}

// ---- the one order: behind the content, the content, in front ----

/** A step in the order the person sees: one place forward or backward (across the
 *  layout's content too), or all the way to the front or the back. */
export type LayerOrder = "forward" | "backward" | "front" | "back";

export const ORDER_LAYER_WORDS = {
  front: "It is in front of everything on the slide already.",
  back: "It is at the back already, behind the layout's own text and pictures.",
  mdx: "On an MDX slide text boxes, pictures and shapes stay in front of the slide's text.",
  cover: "The slide's picture fills the whole slide behind its text, so something behind the text would not show. Put the picture beside the text first.",
} as const;

/** The items as the person sees them, back to front: those behind first, then those in
 *  front, each group in list order. */
export function seenOrder(doc: LayerDoc): { behind: LayerEntry[]; front: LayerEntry[] } {
  return { behind: doc.items.filter((i) => i.value.behind === true), front: doc.items.filter((i) => i.value.behind !== true) };
}

/** Why no item of this slide can go behind the layout's content (null: they can): an MDX
 *  slide's prose is no element to go under, and a title slide's picture filling the
 *  slide would cover it. */
export function behindWhy(doc: LayerDoc, src: string): string | null {
  if (doc.form !== "layout" || !doc.el) return ORDER_LAYER_WORDS.mdx;
  const image = attrOf(doc.el, "image");
  if (image?.value && /\bplacement\s*:\s*["']background["']/.test(src.slice(image.value.from, image.value.to))) return ORDER_LAYER_WORDS.cover;
  return null;
}

/** Where an item goes in the order: the new list (back to front, those behind first) and
 *  which are behind; null when it does not move, a reason when it cannot. */
function reorder(doc: LayerDoc, src: string, item: LayerEntry, to: LayerOrder): { list: LayerEntry[]; behind: Set<LayerEntry> } | null | { why: string } {
  const { behind, front } = seenOrder(doc);
  const canBehind = behindWhy(doc, src);
  // The seen list with the content as one step between the groups.
  const CONTENT = null;
  const seen: Array<LayerEntry | null> = [...behind, CONTENT, ...front];
  const at = seen.indexOf(item);
  const next = seen.slice();
  next.splice(at, 1);
  let place: number;
  if (to === "forward") place = at + 1;
  else if (to === "backward") place = at - 1;
  else if (to === "front") place = next.length;
  else place = 0;
  const lowest = canBehind ? next.indexOf(CONTENT) + 1 : 0;
  if (place < lowest) {
    if (at <= lowest) return { why: canBehind && at === lowest && behind.length === 0 ? canBehind : ORDER_LAYER_WORDS.back };
    place = lowest;
  }
  if (place > next.length) return { why: ORDER_LAYER_WORDS.front };
  if (to === "front" && at === seen.length - 1) return { why: ORDER_LAYER_WORDS.front };
  next.splice(place, 0, item);
  const c = next.indexOf(CONTENT);
  const list = next.filter((e): e is LayerEntry => e !== CONTENT);
  const back = new Set(next.slice(0, c) as LayerEntry[]);
  const same = list.every((e, k) => e === doc.items[k]) && list.every((e) => back.has(e) === (e.value.behind === true));
  return same ? null : { list, behind: back };
}

/** Plan a step in the order: the list written back to front (those behind first), the
 *  item's `behind` set or taken off where it crosses the layout's content. One change,
 *  one item's line; the other items' lines move only where their place changes. */
function planOrder(src: string, doc: LayerDoc, item: LayerEntry, to: LayerOrder): OpPlanned {
  const path = `layer.${item.id}`;
  if (to !== "forward" && to !== "backward" && to !== "front" && to !== "back") return refuse("invalid", OP_WORDS.invalid);
  const r = reorder(doc, src, item, to);
  if (r === null) return refuse("bounds", to === "forward" || to === "front" ? ORDER_LAYER_WORDS.front : ORDER_LAYER_WORDS.back);
  if ("why" in r) return refuse("bounds", r.why);
  const list = doc.list!;
  const texts = list.items.map((x) => src.slice(x.from, x.to));
  const textOf = (e: LayerEntry): string => {
    const own = texts[e.index]!;
    const want = r.behind.has(e);
    if (want === (e.value.behind === true)) return own;
    // The item's own literal with `behind` written or taken out.
    const base = list.items[e.index]!.from;
    const edits = patchSplices(src, e, { behind: want ? true : null }).sort((a, b) => b.from - a.from);
    let out = own;
    for (const sp of edits) out = out.slice(0, sp.from - base) + sp.insert + out.slice(sp.to - base);
    return out;
  };
  const order = r.list.map(textOf);
  const splices: Splice[] = [];
  for (let k = 0; k < texts.length; k++) if (order[k] !== texts[k]) splices.push({ from: list.items[k]!.from, to: list.items[k]!.to, expect: texts[k]!, insert: order[k]! });
  return finish(src, splices, { path });
}

/** The words a new text box starts with, all selected so typing replaces them. */
export const LAYER_NEW_TEXT = "Text";

function planSet(src: string, doc: LayerDoc, item: LayerEntry, raw: unknown): OpPlanned {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return refuse("invalid", OP_WORDS.invalid);
  const patch = raw as LayerPatch;
  const keys = Object.keys(patch);
  if (keys.length === 0 || keys.length > 12) return refuse("invalid", OP_WORDS.invalid);
  const shape = typeof item.value.shape === "string" ? item.value.shape : undefined;
  const line = shape === "line" || shape === "arrow";
  const allowed = new Set<string>(["x", "y", "w", "h", ...Object.keys(LAYER_ITEM_FIELDS[item.kind])]);
  allowed.delete("text");
  allowed.delete("src");
  allowed.delete("shape");
  if (item.kind === "text") allowed.delete("h");
  if (line) allowed.delete("fill");
  if (shape !== "rect") allowed.delete("radius");
  const next: Record<string, unknown> = {};
  // A chart's own: its rows checked against its registry item, another chart of the same
  // rows (its import written), each as the splices of its own.
  const own: Splice[] = [];
  const chart = item.kind === "chart" ? freeChart(item.chart?.item) : null;
  for (const k of keys) {
    if (!allowed.has(k)) return refuse("invalid", LAYER_WORDS.value);
    const v = patch[k];
    if (k === "data" || k === "chart") {
      if (!chart) return refuse("code", CHART_WORDS.unknown);
      if (k === "data") {
        const rows = cleanChartRows(chart, v);
        if (!rows) return refuse("invalid", CHART_WORDS.data);
        next.data = rows;
        continue;
      }
      const to = freeChart(v);
      if (!to || !sameShape(chart, [to]).length) return refuse("invalid", CHART_WORDS.unknown);
      if (to.name === chart.name) continue;
      const b = chartBinding(doc.file, src, to);
      const e = item.lit.entries.find((x) => x.key === "chart");
      if (!b || !e) return refuse("invalid", CHART_WORDS.import);
      if (b.splice) own.push(b.splice);
      own.push({ from: e.value.from, to: e.value.to, expect: src.slice(e.value.from, e.value.to), insert: b.name });
      continue;
    }
    if (v === null) {
      if (k === "x" || k === "y" || k === "w") return refuse("invalid", LAYER_WORDS.value);
      next[k] = null;
      continue;
    }
    let c: unknown;
    if (k === "x" || k === "y") c = whole(v);
    else if (k === "w" || k === "h") {
      const n = whole(v);
      c = n === null ? null : line ? n : Math.max(MIN_SIZE, n);
    } else if (k === "tone") c = enumOf(v, TONES);
    else if (k === "look") c = enumOf(v, LAYER_LOOKS);
    else if (k === "step") c = stepOf(v);
    else if (k === "align" || k === "fit" || k === "weight" || k === "radius" || k === "fill" || k === "stroke") {
      const set = k === "align" ? LAYER_ITEM_FIELDS.text.align : k === "fit" ? LAYER_ITEM_FIELDS.image.fit : LAYER_ITEM_FIELDS.shape[k];
      c = enumOf(v, set.values);
    } else if (k === "bold" || k === "italic") c = typeof v === "boolean" ? v : null;
    else if (k === "alt") c = typeof v === "string" && v.length <= 600 ? v.replace(/\s+/g, " ").trim().slice(0, 300) : null;
    else if (k === "focus") {
      const p = v as { x?: unknown; y?: unknown };
      c = typeof v === "string" && FOCUS.test(v) ? v : p && typeof p === "object" && typeof p.x === "number" && typeof p.y === "number" ? focusText(p.x, p.y) : null;
    } else if (k === "zoom") {
      // From 1 to 4; 1 is the picture as it fills its frame, written as no zoom.
      const z = zoomValue(v);
      if (z === null) return refuse("invalid", LAYER_WORDS.zoom);
      next[k] = z > 1 ? z : null;
      continue;
    }
    if (c === null || c === undefined) return refuse("invalid", LAYER_WORDS.value);
    // A mark that is off is not written, nor a size of no steps.
    next[k] = ((k === "bold" || k === "italic") && c === false) || (k === "step" && c === 0) ? null : c;
  }
  // The numbers afterwards, kept on the canvas.
  const geo = { x: num(next.x, item.value.x, 0), y: num(next.y, item.value.y, 0), w: num(next.w, item.value.w, item.kind === "text" ? 400 : item.kind === "image" ? 320 : item.kind === "chart" ? CHART_SIZE.w : 200) };
  const h = next.h === null ? undefined : next.h !== undefined ? (next.h as number) : typeof item.value.h === "number" ? item.value.h : undefined;
  if ("x" in next || "y" in next || "w" in next || "h" in next) {
    const kept = keepOnCanvas(item.kind, shape, { ...geo, ...(h !== undefined ? { h } : {}) });
    if ("x" in next || kept.x !== geo.x) next.x = kept.x;
    if ("y" in next || kept.y !== geo.y) next.y = kept.y;
  }
  return finish(src, [...own, ...patchSplices(src, item, next)], { path: `layer.${item.id}` });
}

const num = (v: unknown, was: unknown, d: number): number => (typeof v === "number" ? v : typeof was === "number" && Number.isFinite(was) ? was : d);

/** Splices that write a patch into an item's object literal, each value where it is
 *  written, new ones in the schema's order where it can, a null taking one out. */
function patchSplices(src: string, item: LayerEntry, next: Record<string, unknown>): Splice[] {
  const out: Splice[] = [];
  const quote = quoteNear(item.lit);
  const obj = item.lit;
  const gone: number[] = [];
  const adds: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(next)) {
    const i = obj.entries.findIndex((e) => e.key === k);
    const e = obj.entries[i];
    if (v === null) {
      if (e) gone.push(i);
      continue;
    }
    const t = literalText(v, quote);
    if (t === null) continue;
    if (e) {
      if (src.slice(e.value.from, e.value.to) !== t) out.push({ from: e.value.from, to: e.value.to, expect: src.slice(e.value.from, e.value.to), insert: t });
    } else adds.push([k, t]);
  }
  for (const i of gone) {
    const e = obj.entries[i]!;
    const next = obj.entries[i + 1];
    const prev = obj.entries[i - 1];
    if (next) out.push({ from: e.keyFrom, to: next.keyFrom, expect: src.slice(e.keyFrom, next.keyFrom), insert: "" });
    else if (prev) out.push({ from: prev.value.to, to: e.value.to, expect: src.slice(prev.value.to, e.value.to), insert: "" });
  }
  if (adds.length) {
    // After the last entry, in the object's own style.
    const rest = adds.slice(1).map(([k, t]) => `, ${k}: ${t}`).join("");
    out.push(...entrySplices(src, obj, adds[0]![0], `${adds[0]![1]}${rest}`));
  }
  return out;
}

function planText(src: string, item: LayerEntry, op: TextOp | MarkOp): OpPlanned {
  if (item.kind !== "text") return refuse("invalid", LAYER_WORDS.text);
  const e = item.lit.entries.find((x) => x.key === "text");
  if (!e || e.value.kind !== "string") return refuse("code", LAYER_WORDS.code);
  const value = e.value.value;
  let change: RichChange | null = null;
  if (op.op === "text" && "markup" in op) change = { op: "splice", a: op.from, b: op.to, markup: op.markup };
  else if (op.op === "text") {
    if (typeof op.value !== "string") return refuse("invalid", OP_WORDS.invalid);
    if (op.was !== undefined && (typeof op.was !== "string" || plainText(value).replace(/\u00a0/g, " ") !== op.was.replace(/\u00a0/g, " "))) return refuse("stale", "This text changed while you typed. What you typed is kept on the slide; click it again to save it.");
    change = { op: "text", now: op.value };
  } else {
    change = changeOf(op);
  }
  if (!change) return refuse("invalid", OP_WORDS.invalid);
  const r = applyRich(value, change);
  if (!r.ok) return refuse("invalid", richWords(r.why, change));
  if (r.value === value) return { ok: true, splices: [], selection: { path: `layer.${item.id}` } };
  const q = e.value.quote === "'" ? "'" : '"';
  return finish(src, [{ from: e.value.from, to: e.value.to, expect: src.slice(e.value.from, e.value.to), insert: quoteString(r.value, q) }], { path: `layer.${item.id}` });
}

/** Put items (from a paste or a duplicate) on a slide's layer, each with a fresh id,
 *  in front of everything (items that were behind the layout's content: in front of
 *  the items behind it), at the place they were copied from (16 px down and right of
 *  an item of the same kind already there); selected afterwards: the last one. */
export function planLayerPaste(file: string, src: string, values: readonly unknown[]): OpPlanned & { ids?: string[] } {
  const doc = readLayer(file, src);
  if (!doc) return refuse("not-layout", LAYER_WORDS.notHere);
  if ("why" in doc) return refuse("code", doc.why);
  const news = values.map(cleanLayerItem);
  if (news.length === 0 || news.some((n) => !n)) return refuse("invalid", OP_WORDS.kind);
  if (doc.items.length + news.length > LAYER_MAX) return refuse("bounds", LAYER_WORDS.full);
  const ids: string[] = [];
  const taken = new Set<string>();
  const placed: Array<{ kind: string; x: number; y: number }> = doc.items.map((i) => ({ kind: i.kind, x: Number(i.value.x), y: Number(i.value.y) }));
  // Several at once move together: where any of them would land on an item of its kind
  // (pasted on the slide they were copied from), all go 16 px down and to the right, so
  // they keep their arrangement beside the originals.
  if (news.length > 1) {
    const all = news as NewItem[];
    const hit = (k: number) => all.some((n) => placed.some((p) => p.kind === n.kind && p.x === (n.fields.x as number) + k * 16 && p.y === (n.fields.y as number) + k * 16));
    let k = 0;
    while (k < 20 && hit(k)) k++;
    for (const n of all) {
      n.fields.x = (n.fields.x as number) + k * 16;
      n.fields.y = (n.fields.y as number) + k * 16;
    }
  }
  for (const n of news as NewItem[]) {
    // Pasted where the same kind of item already sits (on the slide it was copied
    // from): 16 px down and to the right, so the copy shows beside the original.
    for (let k = 0; k < 20 && placed.some((p) => p.kind === n.kind && p.x === n.fields.x && p.y === n.fields.y); k++) {
      n.fields.x = (n.fields.x as number) + 16;
      n.fields.y = (n.fields.y as number) + 16;
    }
    const kept = keepOnCanvas(n.kind, n.fields.shape as string | undefined, n.fields as { x: number; y: number; w: number; h?: number });
    n.fields.x = kept.x;
    n.fields.y = kept.y;
    placed.push({ kind: n.kind, x: n.fields.x as number, y: n.fields.y as number });
    const id = freshId(doc, n, taken);
    taken.add(id);
    ids.push(id);
  }
  // Items that were behind the layout's content go with the items behind (all of them
  // behind: after those; a mix goes at the end of the list, where each is read by its own `behind`).
  const allBehind = (news as NewItem[]).every((n) => n.fields.behind === true);
  const at = allBehind ? seenOrder(doc).behind.length : doc.items.length;
  const s = insertItems(doc, src, at, news as NewItem[], ids);
  if (!Array.isArray(s)) return refuse("invalid", s.why);
  const planned = finish(src, s, { path: `layer.${ids[ids.length - 1]}` });
  return planned.ok ? { ...planned, ids } : planned;
}


/** What is left in a text box once typing in it ends: `blank`, no words at all;
 *  `start`, only the word a new one starts with (nothing was typed in it); null, words of
 *  its own, or no such text box. The editor takes a box left so out again. */
export function textBoxLeft(file: string, src: string, path: string): "blank" | "start" | null {
  const doc = readLayer(file, src);
  const it = doc && !("why" in doc) ? layerItem(doc, path) : undefined;
  if (!it || it.kind !== "text") return null;
  const text = typeof it.value.text === "string" ? it.value.text : "";
  if (plainText(text).replace(/[\s\u00a0]+/g, "") === "") return "blank";
  return text === LAYER_NEW_TEXT ? "start" : null;
}

// ---- what the editor shows for a selected item ----

/** How the page draws the handles of a selected item: a text box takes its width only
 *  (its height follows its words), a picture keeps its proportions from a corner, a box
 *  shape takes corners and sides, a line or an arrow has a handle at each end. */
export type LayerHandles = "text" | "picture" | "box" | "line";

/** A selected item as the bars show it. */
export interface LayerView {
  id: string;
  kind: LayerKind;
  shape: ShapeKind | null;
  /** Its place in the list (0 is at the back) and how many items the slide has. */
  index: number;
  count: number;
  /** It is drawn behind the layout's content. */
  behind?: boolean;
  /** Why each step in the order cannot be taken (null: it can), from the file; left
   *  out, the steps go by `index` and `count`. */
  order?: Record<LayerOrder, string | null>;
  handles: LayerHandles;
  /** Its settings as the file states them (null: as the renderer draws it by default). */
  tone: string | null;
  /** A text box's size in steps from its own (0: none). */
  step: number;
  /** The type of the layout's text a text box takes (null: body text). */
  look: string | null;
  /** The layout's part it was taken from, to be put back (left out: none). */
  freed?: { part: string; noun: string } | null;
  align: string | null;
  bold: boolean;
  italic: boolean;
  fill: string | null;
  stroke: string | null;
  weight: string | null;
  radius: string | null;
  /** A chart's registry item (`bar-chart`; null: its import is no free chart's). */
  chart?: string | null;
}

const NOUNS: Record<string, string> = { text: "the text box", image: "the picture", chart: "the chart", table: "the table", rect: "the rectangle", ellipse: "the ellipse", line: "the line", arrow: "the arrow", "right-arrow": "the block arrow", "left-arrow": "the block arrow", "left-brace": "the brace", "right-brace": "the brace" };

/** An item's name in words: "the text box", "the arrow". */
export function layerNoun(kind: LayerKind, shape: string | null): string {
  return NOUNS[kind === "shape" ? (shape ?? "") : kind] ?? "the shape";
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The view of the item at `path`, or null when the slide has no such item. */
export function layerView(doc: LayerDoc, path: string, src = ""): LayerView | null {
  const it = layerItem(doc, path);
  if (!it) return null;
  const shape = it.kind === "shape" && typeof it.value.shape === "string" && (LAYER_ITEM_FIELDS.shape.shape.values as readonly string[]).includes(it.value.shape) ? (it.value.shape as ShapeKind) : null;
  const handles: LayerHandles = it.kind === "text" ? "text" : it.kind === "image" ? "picture" : shape === "line" || shape === "arrow" ? "line" : "box";
  return {
    id: it.id,
    kind: it.kind,
    shape,
    index: it.index,
    count: doc.items.length,
    behind: it.value.behind === true,
    order: orderWhys(doc, src, it),
    handles,
    tone: str(it.value.tone),
    step: stepOf(it.value.step) ?? 0,
    look: str(it.value.look),
    align: str(it.value.align),
    bold: it.value.bold === true,
    italic: it.value.italic === true,
    fill: str(it.value.fill),
    stroke: str(it.value.stroke),
    weight: str(it.value.weight),
    radius: str(it.value.radius),
    ...(it.kind === "chart" ? { chart: it.chart?.item ?? null } : {}),
  };
}

/** Why each step in the order cannot be taken for an item (null: it can). */
function orderWhys(doc: LayerDoc, src: string, item: LayerEntry): Record<LayerOrder, string | null> {
  const out = {} as Record<LayerOrder, string | null>;
  for (const to of ["forward", "backward", "front", "back"] as const) {
    const r = reorder(doc, src, item, to);
    out[to] = r === null ? (to === "forward" || to === "front" ? ORDER_LAYER_WORDS.front : ORDER_LAYER_WORDS.back) : "why" in r ? r.why : null;
  }
  return out;
}

// ---- a chart on the layer in the chart inspector ----

/** The charts placed freely on a slide, as the chart inspector shows them: each one's
 *  rows as its data table (its place and size are the item's own numbers). Charts whose
 *  import is no registry chart's are left out: their data is code. */
export function freeChartViews(file: string, src: string): Inspected[] {
  const doc = readLayer(file, src);
  if (!doc || "why" in doc) return [];
  const out: Inspected[] = [];
  for (const it of doc.items) {
    const c = it.kind === "chart" ? freeChart(it.chart?.item) : null;
    if (!c) continue;
    const root = c.propsSchema!;
    const dp = c.dataProp!;
    const schema = deref(root.properties[dp]!, root);
    const { field, columns } = fieldOf(schema, root);
    out.push({
      ref: { file, from: it.lit.from, tag: `layer.${it.id}`, layer: it.id },
      item: c,
      title: root.title ?? c.name,
      props: [{ name: dp, schema, required: true, field, state: "literal", value: it.value.data, why: field === "nested" ? COMPONENT_WORDS.nested : null, ...(columns ? { columns } : {}) }],
      line: src.slice(0, it.lit.from).split("\n").length,
    });
  }
  return out;
}

/** The ops a change in the chart inspector makes to a chart on the layer (`id`), on the
 *  file as it is now: its rows set again, or another chart of the same rows; or why not. */
export function freeChartOps(file: string, src: string, id: string, e: ComponentEdit): { ops: Array<{ op: "set"; path: string; value: Record<string, unknown> }>; chart?: string } | { why: string } {
  const doc = readLayer(file, src);
  if (!doc || "why" in doc) return { why: doc ? doc.why : LAYER_WORDS.notHere };
  const it = layerItem(doc, `layer.${id}`);
  const c = it && it.kind === "chart" ? freeChart(it.chart?.item) : null;
  if (!it || !c) return { why: COMPONENT_WORDS.stale };
  const path = `layer.${id}`;
  if (e.kind === "switch") return { ops: [{ op: "set", path, value: { chart: e.to.name } }], chart: e.to.name };
  if (e.kind === "set") return { why: COMPONENT_WORDS.invalid };
  const rows = Array.isArray(it.value.data) ? it.value.data : [];
  const r = chartRowsEdit(c, rows, e);
  if ("why" in r) return r;
  return { ops: [{ op: "set", path, value: { data: r.rows } }] };
}
