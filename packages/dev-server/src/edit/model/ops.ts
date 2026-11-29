// Changes to a slide's document model, planned against a fresh reading of its file
// and printed as checked splices, so transport, refusal, the live document's
// transaction and Undo stay what they are. One entry, `planOp` (and `planOps` for
// several as one change), for every change by hand on a layout slide: `text` and
// `mark` (text.ts), `set` on a figure or a picture's setting (figure.ts,
// picture.ts), `override` of a part (override.ts), and here the list changes: a new item (what the layout's schema says a new one starts as), an
// item taken out, an item moved within its list or into another list of the same
// kind (the other column). The `parts` overrides of the lists touched are renumbered
// in the same change, so a bullet moved or coloured by hand keeps its look when the
// bullets above it change, and follows its item to the other column. Items are
// written in the file's own style: its quotes, its separators, a trailing comma, the
// indentation of the neighbours. A list written as code, a spread, a key written
// twice, or a list at its bound refuses, with the reason in words. Pure and
// browser-safe.

import type { LayoutList } from "@liebstoeckel/components/markup";
import { attrOf } from "../jsx-scan";
import { literalText, readLiteral, type Lit } from "../literal-value";
import type { Splice } from "../splice";
import { MODEL_WORDS, nodeAt, readSlide, type DocNode, type SlideDoc } from "./read";
import { planFigureSet, FIGURE_PATH } from "./figure";
import { planOverride, type OverrideOp, type PartChange } from "./override";
import { planPictureSet, PICTURE_PATH, type SetOp } from "./picture";
import { finish, OP_WORDS, refuse, type OpPlanned, type OpSelection } from "./result";
import { chainOps, planTextOp, type MarkOp, type TextOp } from "./text";
import { planAtOps } from "./mdx-text";
import { planMdxMove, planMdxRemove } from "./mdx-blocks";
import { planBoxOverride, type BoxOptions } from "./box";
import { COMPONENT_PATH, planComponentOp } from "./component";
import { cleanItem } from "./clipboard";
import { freeOps, mirrorPart, putBackOps, type FreeOp, type UnfreeOp } from "./free";
import { isLayerOp, LAYER_PATH, planLayerOp, type LayerOrder } from "./layer";
import { LAYOUT_PATH, planLayoutSet } from "./map-layout";
import { isOptionalText, planAttrInsert, planTextRemove, type AttrInsertOp } from "./add-text";
import { NOTES_PATH, planNotesSet } from "./notes";

export { finish, OP_WORDS, type OpPlanned, type OpRefusal, type OpSelection } from "./result";

/** A list change. Lists and items are named by path: `bullets`, `left.bullets`,
 *  `stat`; `bullets.2`, `stat.0`. */
export type ListOp =
  /** A new item at `index` (0 to the list's length), as the schema's new item, or
   *  with `value` (a pasted or duplicated item's, checked against the list's item). */
  | { op: "insert"; list: string; index: number; value?: unknown }
  | { op: "remove"; path: string }
  /** To `index` of `list` (counted without the item itself). */
  | { op: "move"; path: string; to: { list: string; index: number } };

/** A list's items in words: "bullet", "figure". */
export function itemNoun(list: string, plural = false): string {
  const base = /(^|\.)bullets$/.test(list) ? "bullet" : list === "stat" ? "figure" : "item";
  return plural ? `${base}s` : base;
}

const COUNT_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
export const count = (n: number) => COUNT_WORDS[n] ?? String(n);

/** Why a list takes no more items, in words. */
export function fullWords(l: LayoutList): string {
  if (l.part === "stat") return `A big-number slide shows at most ${count(l.max)} figures.`;
  if (l.part.includes(".")) return `A column takes at most ${count(l.max)} ${itemNoun(l.part, true)}.`;
  return `This list takes at most ${count(l.max)} ${itemNoun(l.part, true)}.`;
}

/** Why a list keeps its items, in words. */
export function lastWords(l: LayoutList): string {
  if (l.part === "stat") return `A big-number slide keeps at least ${count(l.min)} figure${l.min === 1 ? "" : "s"}. Ask the assistant for another layout.`;
  return `This list keeps at least ${count(l.min)} ${itemNoun(l.part, l.min !== 1)}. Ask the assistant for another layout.`;
}

const ITEM = /^(.+)\.(0|[1-9]\d?)$/;

/** The array behind a list path, as the file writes it: the attribute's literal, or
 *  an object prop's entry. `missing`: the object prop has no such key yet (a column
 *  without bullets), with where a new entry goes. */
export type ListAt =
  | { state: "array"; lit: Extract<Lit, { kind: "array" }> }
  | { state: "missing"; object: Extract<Lit, { kind: "object" }>; key: string }
  | { state: "refused"; words: string };

export function listAt(doc: SlideDoc, src: string, l: LayoutList): ListAt {
  const [prop, key] = l.path.split(".") as [string, string | undefined];
  const a = attrOf(doc.element, prop);
  if (doc.element.attrs.some((x) => x.name === null)) return { state: "refused", words: MODEL_WORDS.spread };
  if (!a || !a.value || src[a.value.from] !== "{") return { state: "refused", words: MODEL_WORDS.code };
  const lit = readLiteral(src, a.value.from + 1, a.value.to - 1);
  if (!lit) return { state: "refused", words: MODEL_WORDS.code };
  if (key === undefined) return lit.kind === "array" ? { state: "array", lit } : { state: "refused", words: MODEL_WORDS.code };
  if (lit.kind !== "object") return { state: "refused", words: MODEL_WORDS.code };
  if (lit.entries.some((e) => e.key === "children")) return { state: "refused", words: OP_WORDS.children };
  const e = lit.entries.find((x) => x.key === key);
  if (!e) return { state: "missing", object: lit, key };
  return e.value.kind === "array" ? { state: "array", lit: e.value } : { state: "refused", words: MODEL_WORDS.code };
}

/** The line indentation at a place. */
function indentAt(src: string, at: number): string {
  const line = src.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(src.slice(line, at))![0];
}

/** The separator between two items of an array, in the array's own style. */
function itemGap(src: string, lit: Extract<Lit, { kind: "array" }>): string {
  const items = lit.items;
  for (let i = 1; i < items.length; i++) {
    const g = src.slice(items[i - 1]!.to, items[i]!.from);
    if (/^\s*,\s*$/.test(g)) return g;
  }
  const body = src.slice(lit.from, lit.to);
  if (body.includes("\n") && items.length > 0) return `,\n${indentAt(src, items[0]!.from)}`;
  return ", ";
}

/** The quote the file's strings use around a list, for new strings (never a
 *  template string: a new item is plain text). */
export function quoteNear(lit: Lit | null): '"' | "'" {
  const strings = (l: Lit): Array<Extract<Lit, { kind: "string" }>> => (l.kind === "string" ? [l] : l.kind === "array" ? l.items.flatMap(strings) : l.kind === "object" ? l.entries.flatMap((e) => strings(e.value)) : []);
  const s = lit ? strings(lit).find((x) => x.quote !== "`") : undefined;
  return s?.quote === "'" ? "'" : '"';
}

/** Splices that put `text` in as item `index` of the array. */
export function insertSplices(src: string, lit: Extract<Lit, { kind: "array" }>, index: number, text: string): Splice[] {
  const items = lit.items;
  if (items.length === 0) {
    const inner = src.slice(lit.from + 1, lit.to - 1);
    return [{ from: lit.from + 1, to: lit.to - 1, expect: inner, insert: text }];
  }
  const gap = itemGap(src, lit);
  if (index < items.length) {
    const at = items[index]!.from;
    return [{ from: at, to: at, expect: "", insert: text + gap }];
  }
  const last = items[items.length - 1]!;
  const trailing = /^\s*,/.exec(src.slice(last.to, lit.to - 1));
  if (trailing) {
    // A trailing comma: the new item goes after it, and keeps one of its own.
    const at = last.to + trailing[0].length;
    return [{ from: at, to: at, expect: "", insert: gap.replace(/^\s*,/, "") + text + "," }];
  }
  return [{ from: last.to, to: last.to, expect: "", insert: gap + text }];
}

/** Splices that take item `index` out of the array, with its separator. */
export function removeSplices(src: string, lit: Extract<Lit, { kind: "array" }>, index: number): Splice[] {
  const items = lit.items;
  const item = items[index]!;
  if (items.length === 1) {
    const inner = src.slice(lit.from + 1, lit.to - 1);
    return [{ from: lit.from + 1, to: lit.to - 1, expect: inner, insert: "" }];
  }
  const next = items[index + 1];
  if (next) return [{ from: item.from, to: next.from, expect: src.slice(item.from, next.from), insert: "" }];
  const prev = items[index - 1]!;
  return [{ from: prev.to, to: item.to, expect: src.slice(prev.to, item.to), insert: "" }];
}

/** Where to type in a new item: its text, all of it selected (typing replaces it). */
function typeInto(l: LayoutList, path: string): OpSelection {
  const v = l.newItem;
  if (typeof v === "string") return { path, text: { from: 0, to: v.length, expect: v } };
  // An object: the first text field that is a part of its own (a figure's label).
  if (l.item.kind === "object" && v && typeof v === "object") {
    for (const [k, f] of Object.entries(l.item.fields)) {
      const s = (v as Record<string, unknown>)[k];
      if (f.part && f.kind === "text" && typeof s === "string") return { path: `${path}.${f.part}`, text: { from: 0, to: s.length, expect: s } };
    }
  }
  return { path };
}

/** The new name of a `parts` key after the lists change, or null when it goes. Keys
 *  of other parts keep their names. */
export type Rename = (list: string, index: number, piece: string | null) => { list: string; index: number; piece?: string | null } | null;

function renameKey(key: string, lists: readonly LayoutList[], rename: Rename): string | null | undefined {
  for (const l of lists) {
    if (!key.startsWith(`${l.part}.`)) continue;
    const m = /^(0|[1-9]\d?)(?:\.([a-z]{1,20}))?$/.exec(key.slice(l.part.length + 1));
    if (!m) continue;
    if (m[2] && !l.pieces.includes(m[2])) continue;
    const to = rename(l.part, Number(m[1]), m[2] ?? null);
    if (to === null) return null;
    const piece = to.piece === undefined ? m[2] : to.piece;
    return `${to.list}.${to.index}${piece ? `.${piece}` : ""}`;
  }
  return undefined;
}

/** Splices that rename and drop `parts` keys, each where it is written (the rest of
 *  the overrides keep their text). */
export function partsSplices(doc: SlideDoc, src: string, lists: readonly LayoutList[], rename: Rename): Splice[] | { words: string } {
  if (!doc.parts.attr) return [];
  if ("why" in doc.parts) return { words: doc.parts.why };
  const a = attrOf(doc.element, "parts")!;
  const lit = readLiteral(src, a.value!.from + 1, a.value!.to - 1);
  if (!lit || lit.kind !== "object") return { words: MODEL_WORDS.partsCode };
  const out: Splice[] = [];
  const gone = new Set<number>();
  const names = lit.entries.map((e) => renameKey(e.key, lists, rename));
  // A key renamed onto one that stays as it is (an override left over for a line that
  // was empty): the renamed one is the part's look now, the old one goes.
  const renamed = new Set(names.filter((n, i) => typeof n === "string" && n !== lit.entries[i]!.key));
  lit.entries.forEach((e, i) => {
    let to = names[i];
    if ((to === undefined || to === e.key) && renamed.has(e.key)) to = null;
    if (to === undefined || to === e.key) return;
    if (to === null) {
      gone.add(i);
      return;
    }
    const keyText = e.keyQuote ? `${e.keyQuote}${to}${e.keyQuote}` : JSON.stringify(to);
    out.push({ from: e.keyFrom, to: e.keyTo, expect: src.slice(e.keyFrom, e.keyTo), insert: keyText });
  });
  if (gone.size === 0) return out;
  if (gone.size === lit.entries.length) {
    // No override left: the prop goes, with the space before it (its own line, when
    // it had one).
    let from = a.from;
    while (from > doc.element.nameTo && /\s/.test(src[from - 1]!)) from--;
    return [{ from, to: a.to, expect: src.slice(from, a.to), insert: "" }];
  }
  // Runs of entries that go, each with the separator after it (or before it, at the end).
  const entries = lit.entries;
  for (let i = 0; i < entries.length; ) {
    if (!gone.has(i)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < entries.length && gone.has(j + 1)) j++;
    const next = entries[j + 1];
    const from = next ? entries[i]!.keyFrom : entries[i - 1]!.value.to;
    const to = next ? next.keyFrom : entries[j]!.value.to;
    out.push({ from, to, expect: src.slice(from, to), insert: "" });
    i = j + 1;
  }
  return out;
}


/** Why the node at a path, or a node around it (a column written as code), cannot
 *  be changed by hand; null when nothing says so. */
export function whyAt(doc: SlideDoc, path: string): string | null {
  for (let p = path; p; p = p.includes(".") ? p.slice(0, p.lastIndexOf(".")) : "") {
    const n = nodeAt(doc, p);
    if (n?.why) return n.why;
  }
  return null;
}

/** A list of this slide by path, with its node. */
export function listNode(doc: SlideDoc, path: string): { node: DocNode; l: LayoutList & { count: number } } | null {
  const node = nodeAt(doc, path);
  return node?.kind === "list" && node.list ? { node, l: node.list } : null;
}

/** An item of this slide by path: its list and its place. */
export function itemNode(doc: SlideDoc, path: string): { node: DocNode; list: { node: DocNode; l: LayoutList & { count: number } }; index: number } | null {
  if (typeof path !== "string" || path.length > 60) return null;
  const m = ITEM.exec(path);
  if (!m) return null;
  const list = listNode(doc, m[1]!);
  const node = nodeAt(doc, path);
  if (!list || !node || node.kind !== "item") return null;
  return { node, list, index: Number(m[2]) };
}

const isIndex = (n: unknown, max: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;

/** A change to a layout slide's document model, named by path. */
export type Op = ListOp | TextOp | MarkOp | SetOp | OverrideOp | LayerInsertOp | LayerOrderOp | FreeOp | UnfreeOp | AttrInsertOp;

/** A step of a layer item in the slide's one order (behind the layout's content, the
 *  content, in front). */
export type LayerOrderOp = { op: "order"; path: string; to: LayerOrder };

/** A new item on the slide's free layer (`index`: its place in the order, the front
 *  when left out; `value`: its kind and fields, a picture by its deck path). */
export type LayerInsertOp = { op: "insert"; list: "layer"; index?: number; value: unknown };

/** An MDX slide's path: a block or an item of a list (`block.3`, `block.3.item.1`). */
const MDX_PATH = /^block\.\d{1,3}(?:\.item\.\d{1,3}){0,4}$/;

/** What planning may need beyond the slide's file: the registry's catalog (a chart's
 *  props and default size), a constant in another file. */
export type OpOptions = BoxOptions;

/** Plan one change on a slide file. */
export function planOp(file: string, src: string, op: Op, opts: OpOptions = {}): OpPlanned {
  if (!op || typeof op !== "object") return refuse("invalid", OP_WORDS.invalid);
  // A text the page found by a hint of its own (an MDX text's stamp, a string the
  // code states plainly): planned where it is written.
  if ((op.op === "text" || op.op === "mark") && op.at) return planAtOps(src, [op]);
  // A layout's part placed freely, or put back: ops of their own kinds, as one change.
  if (op.op === "free" || op.op === "unfree") {
    const r = op.op === "free" ? freeOps(file, src, op) : putBackOps(file, src, op);
    if ("why" in r) return refuse(r.code, r.why);
    return planOps(file, src, r.ops as Op[], opts);
  }
  // The slide's speaker notes, on either kind of slide.
  if (op.op === "set" && op.path === NOTES_PATH) return planNotesSet(file, src, op.value);
  // A text the layout slide does not state yet, written in; one emptied, taken out.
  if (op.op === "insert" && "attr" in op) return planAttrInsert(file, src, op);
  if (op.op === "remove" && typeof op.path === "string" && !/\.\d{1,2}$/.test(op.path) && !LAYER_PATH.test(op.path) && !file.endsWith(".mdx")) {
    const doc = readSlide(file, src);
    if (doc && isOptionalText(doc, op.path)) return planTextRemove(file, src, op.path);
  }
  // Words typed or marked in a text box taken out of the layout go to the hidden part
  // too, so the two stay one text (the item stays selected).
  if ((op.op === "text" || op.op === "mark") && typeof op.path === "string" && LAYER_PATH.test(op.path)) {
    const part = mirrorPart(file, src, op.path);
    if (part) {
      let first: OpPlanned | null = null;
      const r = chainOps(src, [(t) => (first = planLayerOp(file, t, op as Parameters<typeof planLayerOp>[2])), (t) => planTextOp(file, t, { ...op, path: part } as TextOp | MarkOp)]);
      const kept = first as OpPlanned | null;
      return r.ok && kept && kept.ok ? { ...r, selection: kept.selection } : r;
    }
  }
  // The free layer: its items on either kind of slide (`layer.t1`).
  if (isLayerOp(op as { op?: unknown })) return planLayerOp(file, src, op as Parameters<typeof planLayerOp>[2]);
  // A registry component's props, on any slide (`component.0.data.2.value`).
  const named = op.op === "insert" ? op.list : "path" in op ? op.path : null;
  if (typeof named === "string" && COMPONENT_PATH.test(named)) {
    if (op.op === "text" || op.op === "mark" || op.op === "override") return refuse("invalid", OP_WORDS.invalid);
    return planComponentOp(file, src, op as Parameters<typeof planComponentOp>[2], opts.catalog ?? []);
  }
  if (file.endsWith(".mdx") && "path" in op && typeof op.path === "string" && MDX_PATH.test(op.path)) {
    if (op.op === "move") return planMdxMove(file, src, op.path, op.to);
    if (op.op === "remove") return planMdxRemove(file, src, op.path);
    if (op.op === "override" && op.patch && op.patch.kind === "move") return planBoxOverride(file, src, op.path, op.patch, opts);
    return refuse("invalid", OP_WORDS.invalid);
  }
  if (op.op === "text" || op.op === "mark") return planTextOp(file, src, op);
  if (op.op === "override") return planOverride(file, src, op);
  if (op.op === "set") {
    // The slide's layout: its root element written again for another layout.
    if (op.path === LAYOUT_PATH) return planLayoutSet(file, src, op.value);
    if (!readSlide(file, src)) return refuse("not-layout", OP_WORDS.notLayout);
    if (typeof op.path === "string" && FIGURE_PATH.test(op.path)) return planFigureSet(file, src, op.path, op.value);
    if (typeof op.path === "string" && PICTURE_PATH.test(op.path)) return planPictureSet(file, src, op.path, op.value);
    return refuse("unknown", OP_WORDS.unknown);
  }
  return planListOp(file, src, op as ListOp);
}

/** Plan changes on a slide file, each on the text the ones before leave, as one
 *  change (one undo step); the selection the last one leaves. Texts found by the
 *  page's hints are all planned on the same text instead (their places are the
 *  page's, in the file as it is). */
export function planOps(file: string, src: string, ops: readonly Op[], opts: OpOptions = {}): OpPlanned {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 32) return refuse("invalid", OP_WORDS.invalid);
  const found = ops.filter((o) => (o.op === "text" || o.op === "mark") && o.at).length;
  if (found > 0) return found === ops.length ? planAtOps(src, ops as ReadonlyArray<TextOp | MarkOp>) : refuse("invalid", OP_WORDS.invalid);
  if (ops.length > 16) return refuse("invalid", OP_WORDS.invalid);
  if (ops.length === 1) return planOp(file, src, ops[0]!, opts);
  return chainOps(src, ops.map((op) => (text: string) => planOp(file, text, op, opts)));
}

/** The ops a change from the editor's bar to a selected part makes: the figure is a
 *  `set` on the stat, everything else an override. */
export function partChangeOps(path: string, change: PartChange): Op[] {
  if (change && change.kind === "figure") return [{ op: "set", path: `${path}.figure`, value: change.text }];
  if (change && change.kind === "free") return [{ op: "free", path, box: change.box }];
  if (change && change.kind === "putBack") return [{ op: "unfree", path }];
  if (LAYER_PATH.test(path) && change) {
    // A text box's look is its own settings; its size is its step ("as the slide sets
    // it" takes that off), a fixed size goes on its words, not on it.
    if (change.kind === "style" && typeof change.size !== "string") {
      const v: Record<string, unknown> = {};
      for (const k of ["tone", "align", "bold", "italic"] as const) if (change[k] !== undefined) v[k] = change[k];
      if (change.size === null) v.step = null;
      if (Object.keys(v).length) return [{ op: "set", path, value: v }];
    }
    if (change.kind === "move") return [{ op: "set", path, value: { dx: change.dx } }];
    return [{ op: "set", path, value: { [change.kind]: true } }];
  }
  return [{ op: "override", path, patch: change }];
}

function planListOp(file: string, src: string, op: ListOp): OpPlanned {
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", OP_WORDS.notLayout);
  const lists = doc.nodes.flatMap((n) => (n.kind === "list" && n.list ? [n.list] : []));

  if (op.op === "insert") {
    const ln = typeof op.list === "string" ? listNode(doc, op.list) : null;
    // A column without bullets yet has a list node with no range.
    if (!ln) {
      const why = typeof op.list === "string" ? whyAt(doc, op.list) : null;
      return why ? refuse("code", why) : refuse("unknown", OP_WORDS.unknown);
    }
    if (ln.node.why) return refuse("code", ln.node.why);
    const { l } = ln;
    if (!isIndex(op.index, l.count)) return refuse("invalid", OP_WORDS.invalid);
    if (l.count >= l.max) return refuse("bounds", fullWords(l));
    const at = listAt(doc, src, l);
    if (at.state === "refused") return refuse("code", at.words);
    const given = op.value !== undefined;
    const value = given ? cleanItem(l, op.value) : l.newItem;
    if (value === null || value === undefined) return refuse("invalid", OP_WORDS.kind);
    const splices: Splice[] = [];
    if (at.state === "missing") {
      const text = literalText(value, quoteNear(at.object));
      if (text === null) return refuse("invalid", OP_WORDS.invalid);
      splices.push(...entrySplices(src, at.object, at.key, `[${text}]`));
    } else {
      const text = literalText(value, quoteNear(at.lit));
      if (text === null) return refuse("invalid", OP_WORDS.invalid);
      splices.push(...insertSplices(src, at.lit, op.index, text));
    }
    const parts = partsSplices(doc, src, lists, (list, i) => (list === l.part && i >= op.index ? { list, index: i + 1 } : { list, index: i }));
    if (!Array.isArray(parts)) return refuse("code", parts.words);
    // A pasted item is selected as a whole; a new one with its text ready to type.
    return finish(src, [...splices, ...parts], given ? { path: `${l.part}.${op.index}` } : typeInto(l, `${l.part}.${op.index}`));
  }

  if (op.op === "remove") {
    const it = itemNode(doc, op.path);
    if (!it) {
      const why = typeof op.path === "string" ? whyAt(doc, op.path) : null;
      return why ? refuse("code", why) : refuse("unknown", OP_WORDS.unknown);
    }
    const { l } = it.list;
    if (it.list.node.why) return refuse("code", it.list.node.why);
    if (l.count <= l.min) return refuse("bounds", lastWords(l));
    const at = listAt(doc, src, l);
    if (at.state !== "array") return refuse("code", at.state === "refused" ? at.words : MODEL_WORDS.code);
    const parts = partsSplices(doc, src, lists, (list, i) => (list !== l.part ? { list, index: i } : i === it.index ? null : { list, index: i > it.index ? i - 1 : i }));
    if (!Array.isArray(parts)) return refuse("code", parts.words);
    // The item that takes its place is selected, so another Delete goes on; at the
    // end the one before it; with none left, the part around the list.
    const left = l.count - 1;
    const selection: OpSelection = left === 0 ? { path: l.container ?? l.part } : { path: `${l.part}.${Math.min(it.index, left - 1)}` };
    return finish(src, [...removeSplices(src, at.lit, it.index), ...parts], selection);
  }

  if (op.op === "move") {
    const it = itemNode(doc, op.path);
    if (!it || !op.to || typeof op.to !== "object") {
      const why = typeof op.path === "string" ? whyAt(doc, op.path) : null;
      return why ? refuse("code", why) : refuse("unknown", OP_WORDS.unknown);
    }
    const from = it.list.l;
    if (it.list.node.why) return refuse("code", it.list.node.why);
    const target = typeof op.to.list === "string" ? listNode(doc, op.to.list) : null;
    if (!target) {
      const why = typeof op.to.list === "string" ? whyAt(doc, op.to.list) : null;
      return why ? refuse("code", why) : refuse("unknown", OP_WORDS.unknown);
    }
    if (target.node.why) return refuse("code", target.node.why);
    const to = target.l;
    const at = listAt(doc, src, from);
    if (at.state !== "array") return refuse("code", at.state === "refused" ? at.words : MODEL_WORDS.code);
    const items = at.lit.items;

    if (to.part === from.part) {
      if (!isIndex(op.to.index, from.count - 1)) return refuse("invalid", OP_WORDS.invalid);
      const a = it.index;
      const b = op.to.index;
      if (a === b) return { ok: true, splices: [], selection: { path: op.path } };
      // The items between the two places change texts; separators stay.
      const texts = items.map((x) => src.slice(x.from, x.to));
      const order = texts.slice();
      const [moved] = order.splice(a, 1);
      order.splice(b, 0, moved!);
      const splices: Splice[] = [];
      for (let k = Math.min(a, b); k <= Math.max(a, b); k++) if (order[k] !== texts[k]) splices.push({ from: items[k]!.from, to: items[k]!.to, expect: texts[k]!, insert: order[k]! });
      const parts = partsSplices(doc, src, lists, (list, i) => {
        if (list !== from.part) return { list, index: i };
        if (i === a) return { list, index: b };
        if (a < b && i > a && i <= b) return { list, index: i - 1 };
        if (b < a && i >= b && i < a) return { list, index: i + 1 };
        return { list, index: i };
      });
      if (!Array.isArray(parts)) return refuse("code", parts.words);
      return finish(src, [...splices, ...parts], { path: `${from.part}.${b}` });
    }

    // Into another list: only one that takes the same items (the other column).
    if (JSON.stringify(to.item) !== JSON.stringify(from.item)) return refuse("invalid", OP_WORDS.invalid);
    if (!isIndex(op.to.index, to.count)) return refuse("invalid", OP_WORDS.invalid);
    if (from.count <= from.min) return refuse("bounds", lastWords(from));
    if (to.count >= to.max) return refuse("bounds", fullWords(to));
    const dest = listAt(doc, src, to);
    if (dest.state === "refused") return refuse("code", dest.words);
    const text = src.slice(items[it.index]!.from, items[it.index]!.to);
    const splices = [...removeSplices(src, at.lit, it.index), ...(dest.state === "missing" ? entrySplices(src, dest.object, dest.key, `[${text}]`) : insertSplices(src, dest.lit, op.to.index, text))];
    const b = op.to.index;
    const parts = partsSplices(doc, src, lists, (list, i) => {
      if (list === from.part) return i === it.index ? { list: to.part, index: b } : { list, index: i > it.index ? i - 1 : i };
      if (list === to.part) return { list, index: i >= b ? i + 1 : i };
      return { list, index: i };
    });
    if (!Array.isArray(parts)) return refuse("code", parts.words);
    return finish(src, [...splices, ...parts], { path: `${to.part}.${b}` });
  }
  return refuse("invalid", OP_WORDS.invalid);
}

/** Splices that add `key: value` to an object literal, in its style. */
export function entrySplices(src: string, obj: Extract<Lit, { kind: "object" }>, key: string, value: string): Splice[] {
  const last = obj.entries[obj.entries.length - 1];
  if (!last) {
    const inner = src.slice(obj.from + 1, obj.to - 1);
    return [{ from: obj.from + 1, to: obj.to - 1, expect: inner, insert: ` ${key}: ${value} ` }];
  }
  let gap = ", ";
  for (let i = 1; i < obj.entries.length; i++) {
    const g = src.slice(obj.entries[i - 1]!.value.to, obj.entries[i]!.keyFrom);
    if (/^\s*,\s*$/.test(g)) {
      gap = g;
      break;
    }
  }
  const trailing = /^\s*,/.exec(src.slice(last.value.to, obj.to - 1));
  if (trailing) {
    const at = last.value.to + trailing[0].length;
    return [{ from: at, to: at, expect: "", insert: `${gap.replace(/^\s*,/, "")}${key}: ${value},` }];
  }
  return [{ from: last.value.to, to: last.value.to, expect: "", insert: `${gap}${key}: ${value}` }];
}

/** Read a list change from a message: only the shapes above, paths that look like
 *  part names, small whole numbers. Null for anything else. */
export function readListOp(raw: unknown): ListOp | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const path = (v: unknown) => typeof v === "string" && /^[a-z]{1,20}(\.[a-z]{1,20})?(\.\d{1,2})?$/.test(v);
  const index = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 99;
  if (o.op === "insert" && path(o.list) && index(o.index)) return { op: "insert", list: o.list as string, index: o.index as number };
  if (o.op === "remove" && path(o.path)) return { op: "remove", path: o.path as string };
  const to = o.to as Record<string, unknown> | undefined;
  if (o.op === "move" && path(o.path) && to && typeof to === "object" && path(to.list) && index(to.index)) return { op: "move", path: o.path as string, to: { list: to.list as string, index: to.index as number } };
  return null;
}

/** The selected part's place among a slide's lists, for adding, removing and
 *  reordering items: an item (its list and index) or the part around a list (a
 *  column, the list of bullets), with the reasons in words the list takes no more,
 *  or keeps its items. */
export interface ListState {
  list: string;
  /** The selected item; null with the part around the list selected. */
  index: number | null;
  /** A piece of the item is selected (its second line, a figure's label), not all of it:
   *  Delete hides that piece, it does not take the item out. */
  piece?: boolean;
  count: number;
  /** "bullet", "figure". */
  noun: string;
  /** Why no item can be added, or null. */
  full: string | null;
  /** Why no item can be removed, or null. */
  last: string | null;
  /** The other list its items can go to (the other column), and what it is called. */
  other: { list: string; words: string; full: string | null } | null;
  /** Why the list cannot be changed by hand at all (written as code), or null. */
  why: string | null;
}

/** What `path` is among the slide's lists, or null when it is in none. */
export function listState(doc: SlideDoc, path: string): ListState | null {
  if (typeof path !== "string") return null;
  // A piece of an item (a bullet's second line, a figure's label) stands for its item.
  const piece = /^(.+\.(?:0|[1-9]\d?))\.([a-z]{1,20})$/.exec(path);
  const itemPath = piece ? piece[1]! : path;
  const m = ITEM.exec(itemPath);
  const lists = doc.nodes.filter((n) => n.kind === "list" && n.list);
  let node = m ? lists.find((n) => n.path === m[1]) : undefined;
  let index: number | null = null;
  if (node && m) {
    index = Number(m[2]);
    if (index >= node.list!.count || nodeAt(doc, itemPath)?.kind !== "item") return null;
    if (piece && !node.list!.pieces.includes(piece[2]!)) return null;
  } else {
    if (piece) return null;
    node = lists.find((n) => n.list!.container === path);
    if (!node) return null;
  }
  const l = node.list!;
  const why = whyAt(doc, l.part) ?? (doc.element.attrs.some((a) => a.name === null) ? MODEL_WORDS.spread : null);
  const twin = lists.find((n) => n !== node && JSON.stringify(n.list!.item) === JSON.stringify(l.item));
  const side = (p: string) => (p.startsWith("left.") ? "the left column" : p.startsWith("right.") ? "the right column" : "the other list");
  return {
    list: l.part,
    index,
    piece: !!piece,
    count: l.count,
    noun: itemNoun(l.part),
    full: l.count >= l.max ? fullWords(l) : null,
    last: l.count <= l.min ? lastWords(l) : null,
    other: twin && !twin.why && !whyAt(doc, twin.path) ? { list: twin.path, words: side(twin.path), full: twin.list!.count >= twin.list!.max ? fullWords(twin.list!) : null } : null,
    why,
  };
}
