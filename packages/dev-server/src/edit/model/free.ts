// A layout's own text or picture placed freely, and put back. Placing freely takes a
// part out of the layout's flow (the gap it left closes) and puts it on the slide's
// free layer at the place it showed, in the look it had there: a text box with the
// part's words and the look of the layout's text of that name, or a picture with the
// part's file, description, fit and focus. The part itself stays in the file, hidden
// through `parts` in its space (`hidden: "keep-space"`: laid out, not drawn, so nothing
// else on the slide moves; a pair written before as `hidden: true` keeps closing up and
// is read the same), and the item carries its name as its id (`title` and `layer.title`):
// that pair is how a part placed freely is known, with no field of its own. While the
// pair stands, words typed or marked in the text box are written to the hidden part
// too, so the slide's title stays what it shows. Putting back takes the item away and
// shows the part at its place in the layout again, with the item's words and the
// part's own look there. Lists and their items, columns, charts and texts drawn
// together with another one stay in the layout. Pure and browser-safe.

import { LAYER_LOOKS, LAYOUT_SCHEMA, LAYOUT_PARTS, TEXT_SIZE_PX, partHidden, plainText, stepOf, type PartOverride } from "@liebstoeckel/components/markup";
import { locatePicture, stateOf } from "../image";
import { partName, partNoun } from "../parts";
import { readSlide, nodeAt } from "./read";
import { LAYER_MAX, LAYER_WORDS, keepOnCanvas, layerItem, readLayer, type LayerDoc, type LayerEntry } from "./layer";
import { refuse, type OpPlanned } from "./result";

/** Where the part shows on the canvas, in canvas pixels, as the page reported it: its
 *  box, the box of its words where they sit inside it (a kicker after its rule), and
 *  the size the layout gives its words. */
export interface FreeBox {
  x: number;
  y: number;
  w: number;
  h: number;
  words?: { x: number; y: number; w: number; h: number };
  own?: number;
}

/** Take a layout's part out of the layout and place it freely, where it shows now. */
export type FreeOp = { op: "free"; path: string; box: FreeBox };
/** Put a part placed freely back into the layout (`path`: its item, `layer.<name>`). */
export type UnfreeOp = { op: "unfree"; path: string };

export const FREE_WORDS = {
  notLayout: "Only the texts and the picture of a slide made from a layout can be placed freely.",
  list: "A bullet or a figure belongs to its list, so it stays in the layout. Move it within the list, or ask the assistant.",
  holder: "This part holds other parts, so it stays in the layout. Move it as a whole, or select one of its texts.",
  joint: "This line is drawn together with another text of the slide, so it stays in the layout. Move it as it is.",
  chart: "A chart stays in its layout. Move or size it as it is.",
  code: "This text is worked out in code in the slide's file, so it cannot be placed freely. Ask the assistant.",
  picture: "This picture is not one of the deck's own files, so it cannot be placed freely.",
  hidden: "This part is hidden. Show it first, then place it freely.",
  taken: "The slide already has a text box, picture or shape with this part's name. Ask the assistant to rename it.",
  unseen: "The slide has not shown where this part is yet. Try again in a moment.",
  notFreed: "This was not taken out of the layout, so there is nothing to put back.",
  gone: "This part changed since the slide was shown. Click it again in a moment.",
} as const;

const LOOKS: readonly string[] = LAYER_LOOKS;

/** What a part placed freely becomes: a text in a look, or a picture. */
type Freeable = { kind: "text"; text: string } | { kind: "image" };

/** Whether a part of the slide can be placed freely: what it becomes, or why not. */
export function freeable(file: string, src: string, path: string): Freeable | { why: string } {
  const doc = readSlide(file, src);
  if (!doc) return { why: FREE_WORDS.notLayout };
  const info = partName(doc.layout, path);
  if (!info) return { why: FREE_WORDS.gone };
  if (info.index !== null) return { why: FREE_WORDS.list };
  const field = Object.values(LAYOUT_SCHEMA[doc.layout]!.props).find((f) => f.part === path);
  if (!field) return { why: FREE_WORDS.holder };
  if (field.kind === "slot") return { why: path === "chart" ? FREE_WORDS.chart : FREE_WORDS.holder };
  if (field.kind === "picture") return { kind: "image" };
  if (field.kind !== "text") return { why: FREE_WORDS.holder };
  if (!LOOKS.includes(path)) return { why: FREE_WORDS.joint };
  const node = nodeAt(doc, path);
  if (!node || node.why || typeof node.value !== "string") return { why: node?.why ? FREE_WORDS.code : FREE_WORDS.gone };
  return { kind: "text", text: node.value };
}

/** Why a selected part cannot be placed freely now (null: it can), from the file. */
export function freeWhy(file: string, src: string, path: string): string | null {
  const f = freeable(file, src, path);
  if ("why" in f) return f.why;
  const doc = readSlide(file, src)!;
  if ("why" in doc.parts) return doc.parts.why;
  if (partHidden(doc.parts.overrides[path]?.hidden) !== null) return FREE_WORDS.hidden;
  const layer = readLayer(file, src);
  if (!layer) return FREE_WORDS.notLayout;
  if ("why" in layer) return layer.why;
  if (layer.items.some((i) => i.id === path)) return FREE_WORDS.taken;
  if (layer.items.length >= LAYER_MAX) return LAYER_WORDS.full;
  if (f.kind === "image") {
    const at = locatePicture(file, src, { kind: "part", part: path });
    if ("ok" in at || !stateOf(at).path) return FREE_WORDS.picture;
  }
  return null;
}

/** The part a layer item was taken from (its name), or null: the item's id names a
 *  part of the slide's layout that can be placed freely, and that part is hidden. */
export function freedPart(file: string, src: string, item: LayerEntry, layer?: LayerDoc): string | null {
  if (file.endsWith(".mdx") || (layer && layer.form !== "layout")) return null;
  const doc = readSlide(file, src);
  if (!doc || "why" in doc.parts || !Object.hasOwn(LAYOUT_PARTS, doc.layout)) return null;
  const name = item.id;
  if (!partName(doc.layout, name) || partHidden(doc.parts.overrides[name]?.hidden) === null) return null;
  const f = freeable(file, src, name);
  if ("why" in f || (f.kind === "text") !== (item.kind === "text") || (f.kind === "image") !== (item.kind === "image")) return null;
  return name;
}

/** A part placed freely, by its item's path: the part's name and its noun. */
export function freedOf(file: string, src: string, path: string): { part: string; noun: string } | null {
  const layer = readLayer(file, src);
  if (!layer || "why" in layer) return null;
  const item = layerItem(layer, path);
  const part = item ? freedPart(file, src, item, layer) : null;
  return part ? { part, noun: partNoun(part) } : null;
}

const whole = (n: unknown, lo: number, hi: number): number | null => (typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi ? n : null);

/** A box the page reported, checked: finite numbers within twice the canvas. */
function readBox(b: unknown): { x: number; y: number; w: number; h: number } | null {
  if (!b || typeof b !== "object") return null;
  const o = b as Record<string, unknown>;
  const x = whole(o.x, -1280, 2560);
  const y = whole(o.y, -720, 1440);
  const w = whole(o.w, 1, 2560);
  const h = whole(o.h, 1, 1440);
  return x === null || y === null || w === null || h === null ? null : { x, y, w, h };
}

/** A fixed size by hand as steps from the size the layout gives the words (`own`, as
 *  the page showed it), with the part's own steps on top; none without `own`. */
function stepFrom(o: PartOverride, own: number | undefined): number {
  const step = stepOf(o.step) ?? 0;
  if (!o.size || !Object.hasOwn(TEXT_SIZE_PX, o.size)) return step;
  if (!own || own <= 0) return step;
  const px = TEXT_SIZE_PX[o.size] * 1.125 ** step;
  return Math.max(-4, Math.min(8, Math.round(Math.log(px / own) / Math.log(1.125))));
}

/** The ops that place a part freely: the item at the place it shows (its id the part's
 *  name), then the part hidden (its own place by hand let go, its look by hand kept for
 *  the way back); the item selected afterwards. */
export function freeOps(file: string, src: string, op: FreeOp): { ops: Array<Record<string, unknown>> } | { code: "invalid" | "unknown" | "code" | "not-layout" | "bounds"; why: string } {
  const why = freeWhy(file, src, op.path);
  if (why) return { code: why === FREE_WORDS.notLayout ? "not-layout" : why === LAYER_WORDS.full ? "bounds" : why === FREE_WORDS.gone ? "unknown" : why === FREE_WORDS.code ? "code" : "invalid", why };
  const f = freeable(file, src, op.path) as Freeable;
  const box = readBox(op.box);
  if (!box) return { code: "invalid", why: FREE_WORDS.unseen };
  const doc = readSlide(file, src)!;
  const current: PartOverride = "why" in doc.parts ? {} : (doc.parts.overrides[op.path] ?? {});
  let item: Record<string, unknown>;
  if (f.kind === "text") {
    // Where its words are: a kicker's after its rule.
    const at = readBox(op.box.words) ?? box;
    item = { kind: "text", look: op.path, x: Math.round(at.x), y: Math.round(at.y), w: Math.ceil(at.w) + 1, text: f.text };
    if (current.tone) item.tone = current.tone;
    const step = stepFrom(current, typeof op.box.own === "number" ? op.box.own : undefined);
    if (step) item.step = step;
    if (current.align) item.align = current.align;
    if (current.bold === true) item.bold = true;
    if (current.italic === true) item.italic = true;
  } else {
    const at = locatePicture(file, src, { kind: "part", part: op.path });
    const state = "ok" in at ? null : stateOf(at);
    if (!state?.path) return { code: "invalid", why: FREE_WORDS.picture };
    item = { kind: "image", src: state.path, alt: state.alt ?? "", x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) };
    // A photo filling its place keeps doing so: its crop and the point it keeps.
    item.fit = state.fit;
    if (state.focus !== "50% 50%") item.focus = state.focus;
  }
  const kept = keepOnCanvas(f.kind, undefined, item as { x: number; y: number; w: number; h?: number });
  item.x = kept.x;
  item.y = kept.y;
  const { x: _x, y: _y, w: _w, h: _h, ...look } = current;
  return {
    ops: [
      // Hidden in its space, so nothing else on the slide moves; its order among the
      // layout's parts goes with its place.
      { op: "override", path: op.path, patch: { kind: "put", value: { ...withoutZ(look), hidden: "keep-space" } } },
      { op: "insert", list: "layer", value: item, id: op.path },
    ],
  };
}

const withoutZ = (o: PartOverride): PartOverride => {
  const { z: _z, ...rest } = o;
  return rest;
};

/** Whether a part placed freely keeps its space in the layout (`hidden: "keep-space"`),
 *  so Delete on its item closes the space up in the same change. */
export function freedKeepsSpace(file: string, src: string, part: string): boolean {
  const doc = readSlide(file, src);
  return !!doc && !("why" in doc.parts) && doc.parts.overrides[part]?.hidden === "keep-space";
}

/** The ops that put a part placed freely back: the item taken away, its words written
 *  to the part where they differ, the part shown at its place in the layout again. */
export function putBackOps(file: string, src: string, op: UnfreeOp): { ops: Array<Record<string, unknown>> } | { code: "invalid" | "unknown"; why: string } {
  const layer = readLayer(file, src);
  if (!layer || "why" in layer) return { code: "unknown", why: FREE_WORDS.notFreed };
  const item = layerItem(layer, op.path);
  if (!item) return { code: "unknown", why: FREE_WORDS.gone };
  const part = freedPart(file, src, item, layer);
  if (!part) return { code: "invalid", why: FREE_WORDS.notFreed };
  const ops: Array<Record<string, unknown>> = [{ op: "remove", path: op.path }];
  if (item.kind === "text") {
    const f = freeable(file, src, part);
    const words = item.value.text;
    if (typeof words !== "string") return { code: "invalid", why: FREE_WORDS.code };
    if (!("why" in f) && f.kind === "text" && f.text !== words) ops.push({ op: "text", path: part, from: 0, to: plainText(f.text).length, markup: words });
  }
  ops.push({ op: "override", path: part, patch: { kind: "hide", hidden: false } });
  return { ops };
}

/** The part a text or mark op on a layer item also goes to: the hidden part the item was
 *  taken from, while its words are the item's (so the two stay one text). */
export function mirrorPart(file: string, src: string, path: string): string | null {
  const layer = readLayer(file, src);
  if (!layer || "why" in layer) return null;
  const item = layerItem(layer, path);
  if (!item || item.kind !== "text") return null;
  const part = freedPart(file, src, item, layer);
  if (!part) return null;
  const f = freeable(file, src, part);
  return !("why" in f) && f.kind === "text" && f.text === item.value.text ? part : null;
}

export const freeRefusal = (r: { code: Parameters<typeof refuse>[0]; why: string }): OpPlanned => refuse(r.code, r.why);
