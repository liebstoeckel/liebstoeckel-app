// Moving and resizing a part of a slide by hand. The page reports only numbers: how
// far the part's top-left corner moved and, for a resize, its new size, in canvas
// pixels (the slide is 1280x720). Where the part is and what it says now come from
// the slide's file:
//
// - a block of an MDX slide, named by its edit stamp, must be exactly one top-level
//   block the file has (as for moving blocks up and down). The first move wraps it
//   in `<Box x={..} y={..}>` on lines of its own; later moves rewrite those numbers.
//   A resize writes the Box's `w` and `h`, or, when the Box holds one part sized by
//   its own props (a registry chart), that part's `width` and `height`.
// - a part sized by its props (a chart's `<svg width height>`, an image with width
//   and height) is found by its size: among the elements of the slide's own file
//   whose width and height are that size, as many as the page shows, in order. A
//   resize rewrites its `width` and `height`. It moves only on an MDX slide, where
//   it is a block of its own or the one part of a Box; on a TSX slide the layout
//   places it.
//
// Every change is splices on one file, each carrying the text it replaces. Nothing
// the page says chooses what is written beyond picking among the file's own parts.
// Pure and browser-safe.

import { mdxBlocks, type Block } from "./blocks";
import { attrOf, scanElementAt, type JsxAttr, type JsxElement } from "./jsx-scan";
import { elementsOf, findComponents, namedImports, planComponentEdit, type CatalogEntry, type ComponentRef } from "./components";
import { orderedSplices, splicesFit, type Splice } from "./splice";
import type { PlanContext, Refusal, RefusalCode } from "./plan";
import { partName, partOptions, planPart, type PartChange, type PartRefusal } from "./parts";
import { layoutElement } from "./rich";
import { FIGURE_WORDS, planFigure } from "./figure";

/** The slide canvas, in pixels. */
export const CANVAS_W = 1280;
export const CANVAS_H = 720;
/** The smallest size a part takes by hand. */
export const MIN_SIZE = 8;

/** A part as the page names it: a stamped MDX block, or a part sized by its props
 *  (the `nth` of `of` elements of this size the slide shows, in page order). */
export type LayoutTarget =
  | { kind: "block"; file: string; from: number; to: number }
  | { kind: "sized"; width: number; height: number; nth: number; of: number }
  /** A part of the slide's layout by its name (`title`, `bullets.2`). */
  | { kind: "part"; part: string };

/** What the person did: the top-left corner moved by (dx, dy); for a resize, the
 *  new width and/or height. Canvas pixels, whole numbers. */
export interface LayoutChange {
  dx: number;
  dy: number;
  w?: number;
  h?: number;
}

export interface LayoutContext extends PlanContext {
  /** The registry's items, to find registry components and their default sizes. */
  catalog?: readonly CatalogEntry[];
}

/** What can be done with a part, before the person drags it. */
export interface LayoutOptions {
  move: boolean;
  resize: boolean;
  /** Why it cannot move (or be resized), in words. */
  why: string | null;
  /** The registry component, when the part is one (to open it in Properties). */
  component: ComponentRef | null;
}

export type LayoutPlanned =
  | {
      ok: true;
      file: string;
      splices: Splice[];
      /** The block to select afterwards (its range in the changed file). */
      select?: { file: string; from: number; to: number };
      /** A sized part's size afterwards, to find it again. */
      size?: { width: number; height: number };
    }
  | { ok: false; refusal: Refusal };

export const LAYOUT_WORDS = {
  stale: "This slide changed since it was shown. Try again in a moment.",
  "not-on-slide": "This part is not in the slide's own file. Ask the assistant to move it.",
  layout: "The slide's layout places this part. You can resize it here; to move it, ask the assistant.",
  markup: "This part sits inside other markup. Ask the assistant to move it.",
  ownBox: "This slide defines a Box of its own. Ask the assistant to move this part.",
  sizeInCode: "This size is set in code. Ask the assistant to change it.",
  placeInCode: "This position is set in code. Ask the assistant to change it.",
  ambiguous: "Another part on this slide has the same size, so this one cannot be told apart. Ask the assistant to change it.",
  invalid: "This part cannot be moved by hand. Ask the assistant.",
  partInCode: "This part is set in code, so it cannot be changed by hand. Ask the assistant to change it.",
  noPart: "This part changed since the slide was shown. Click it again in a moment.",
} as const;

/** Why a layout part cannot be changed, in words. */
export function partWords(why: PartRefusal): { code: RefusalCode; words: string } {
  if (why === "not-literal") return { code: "from-code", words: LAYOUT_WORDS.partInCode };
  if (why === "unknown-part" || why === "no-layout") return { code: "stale", words: LAYOUT_WORDS.noPart };
  if (why === "not-text") return { code: "invalid", words: "Colours and sizes go on its words: click a text inside it." };
  return { code: "invalid", words: LAYOUT_WORDS.invalid };
}

/** The part of the slide's layout a sized element (a chart) sits in: the layout's
 *  children, or its `aside`, when that part holds it alone. */
function layoutPartOf(file: string, src: string, el: JsxElement): string | null {
  const found = layoutElement(file, src);
  if (!found) return null;
  const { el: lay, layout } = found;
  let name: string | null = null;
  if (!lay.selfClosing && el.from >= lay.childrenFrom && el.to <= lay.childrenTo) {
    const rest = src.slice(lay.childrenFrom, el.from) + src.slice(el.to, lay.childrenTo);
    if (rest.trim() === "") name = "chart";
  } else {
    const aside = attrOf(lay, "aside");
    if (aside?.value && el.from >= aside.value.from && el.to <= aside.value.to) {
      const inner = src.slice(aside.value.from + 1, aside.value.to - 1);
      if (inner.trim() === src.slice(el.from, el.to).trim()) name = "aside";
    }
  }
  return name && partName(layout, name) ? name : null;
}

const refuse = (code: RefusalCode, words: string): { ok: false; refusal: Refusal } => ({ ok: false, refusal: { code, words } });

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
const clampX = (v: number) => clamp(v, -CANVAS_W, CANVAS_W);
const clampY = (v: number) => clamp(v, -CANVAS_H, CANVAS_H);
const clampW = (v: number) => clamp(v, MIN_SIZE, CANVAS_W);
const clampH = (v: number) => clamp(v, MIN_SIZE, CANVAS_H);

// ---- numbers in attributes ----

type NumAttr = { state: "absent" } | { state: "number"; value: number; attr: JsxAttr } | { state: "code" };

const NUM_BRACED = /^\{\s*(-?\d+(?:\.\d+)?)\s*\}$/;
const NUM_QUOTED = /^(["'])(-?\d+(?:\.\d+)?)\1$/;

/** What an element's attribute says as a number: a literal, absent, or code. */
function numAttr(src: string, el: JsxElement, name: string): NumAttr {
  const a = attrOf(el, name);
  if (!a) return el.attrs.some((x) => x.name === null) ? { state: "code" } : { state: "absent" };
  if (!a.value) return { state: "code" };
  const v = src.slice(a.value.from, a.value.to);
  const m = NUM_BRACED.exec(v) ?? NUM_QUOTED.exec(v);
  if (!m) return { state: "code" };
  return { state: "number", value: Number(m[m.length - 1]), attr: a };
}

/** The splice that sets a numeric attribute's value (written as `{n}`). */
function setNumber(src: string, a: JsxAttr, value: number): Splice | null {
  if (!a.value) return null;
  const text = src.slice(a.value.from, a.value.to);
  const next = `{${value}}`;
  return text === next ? null : { from: a.value.from, to: a.value.to, expect: text, insert: next };
}

// ---- parts sized by their props ----

interface Sized {
  el: JsxElement;
  /** Null when the file does not state it plainly (code). */
  width: number | null;
  height: number | null;
  /** A registry component: its ref (for Properties and its prop rules). */
  ref: ComponentRef | null;
}

function propDefault(item: CatalogEntry, name: string): number | null {
  const p = item.propsSchema?.properties[name];
  return p && p.type === "number" && typeof p.default === "number" ? p.default : null;
}

/** The elements of a slide file whose size comes from `width` and `height`: the
 *  registry components that take both (their defaults count), and any other element
 *  that states both. */
function sizedParts(file: string, src: string, catalog: readonly CatalogEntry[]): Sized[] {
  const out: Sized[] = [];
  const registry = new Set<number>();
  for (const c of findComponents(file, src, catalog)) {
    const props = c.item.propsSchema?.properties ?? {};
    if (props.width?.type !== "number" || props.height?.type !== "number") continue;
    registry.add(c.element.from);
    const size = (name: "width" | "height") => {
      const n = numAttr(src, c.element, name);
      return n.state === "number" ? n.value : n.state === "absent" ? propDefault(c.item, name) : null;
    };
    out.push({ el: c.element, width: size("width"), height: size("height"), ref: { file, from: c.from, tag: c.tag } });
  }
  for (const el of elementsOf(file, src) ?? []) {
    if (registry.has(el.from) || !attrOf(el, "width") || !attrOf(el, "height")) continue;
    const w = numAttr(src, el, "width");
    const h = numAttr(src, el, "height");
    out.push({ el, width: w.state === "number" ? w.value : null, height: h.state === "number" ? h.value : null, ref: null });
  }
  return out.sort((a, b) => a.el.from - b.el.from);
}

/** The part a sized target names, in the slide's own file. */
function findSized(ctx: LayoutContext, t: Extract<LayoutTarget, { kind: "sized" }>): { file: string; src: string; part: Sized } | { ok: false; refusal: Refusal } {
  const file = ctx.slide.file;
  const src = file ? ctx.read(file) : null;
  if (!file || src === null) return refuse("not-on-slide", LAYOUT_WORDS["not-on-slide"]);
  const parts = sizedParts(file, src, ctx.catalog ?? []);
  const same = parts.filter((p) => p.width === t.width && p.height === t.height);
  if (same.length === 0) return refuse("stale", LAYOUT_WORDS.stale);
  // As many as the page shows, and none whose size the file leaves to code (it
  // could be one of them).
  if (same.length !== t.of || t.nth >= same.length || parts.some((p) => p.width === null || p.height === null)) return refuse("ambiguous", LAYOUT_WORDS.ambiguous);
  return { file, src, part: same[t.nth]! };
}

/** The splices that give a sized part a new width and height. */
function resizeSized(ctx: LayoutContext, file: string, src: string, part: Sized, w: number | undefined, h: number | undefined): Splice[] | { ok: false; refusal: Refusal } {
  const out: Splice[] = [];
  const want: Array<["width" | "height", number]> = [];
  if (w !== undefined && w !== part.width) want.push(["width", clampW(w)]);
  if (h !== undefined && h !== part.height) want.push(["height", clampH(h)]);
  if (want.length === 0) return out;
  if (part.width === null || part.height === null) return refuse("from-code", LAYOUT_WORDS.sizeInCode);
  if (part.ref) {
    // A registry component's props follow the inspector's rules (a literal, a
    // default written out, a const of the file used only there).
    for (const [prop, value] of want) {
      const plan = planComponentEdit({ read: (f) => (f === file ? src : ctx.read(f)), catalog: ctx.catalog ?? [], slideFile: file }, part.ref, { kind: "set", prop, value });
      if (!plan.ok) return refuse("from-code", plan.refusal.code === "from-code" ? LAYOUT_WORDS.sizeInCode : plan.refusal.words);
      for (const c of plan.changes) if ("splices" in c) out.push(...c.splices);
    }
    return out;
  }
  for (const [prop, value] of want) {
    const n = numAttr(src, part.el, prop);
    if (n.state !== "number") return refuse("from-code", LAYOUT_WORDS.sizeInCode);
    const s = setNumber(src, n.attr, value);
    if (s) out.push(s);
  }
  return out;
}

// ---- Box ----

/** Whether `<Box>` in this MDX file is ours (the components' Box, which MDX gets
 *  without an import), not one the file imports or defines. */
function boxIsOurs(src: string): boolean {
  if (namedImports(src).some((b) => b.local === "Box")) return false;
  return !/^(?:import|export)\b[^\n]*\bBox\b/m.test(src) && !/^(?:export\s+)?(?:const|let|var|function|class)\s+Box\b/m.test(src);
}

const BOX_ATTRS = ["x", "y", "w", "h"] as const;
type BoxAttr = (typeof BOX_ATTRS)[number];

/** The numbers a Box states, or why it cannot be changed by hand. */
function boxNumbers(src: string, el: JsxElement): Record<BoxAttr, number | null> | null {
  if (el.attrs.some((a) => a.name === null)) return null;
  const out = { x: null, y: null, w: null, h: null } as Record<BoxAttr, number | null>;
  for (const k of BOX_ATTRS) {
    const n = numAttr(src, el, k);
    if (n.state === "code") return null;
    out[k] = n.state === "number" ? n.value : null;
  }
  return out;
}

/** Splices turning a Box's numbers into `next` (null: the attribute goes). New
 *  attributes keep the order x y w h. */
function boxSplices(src: string, el: JsxElement, next: Record<BoxAttr, number | null>): Splice[] {
  const out: Splice[] = [];
  const inserts = new Map<number, string>();
  for (const [i, k] of BOX_ATTRS.entries()) {
    const a = attrOf(el, k);
    const v = next[k];
    if (a) {
      if (v === null) {
        // The attribute and the space before it go.
        let from = a.from;
        while (from > el.nameTo && /\s/.test(src[from - 1]!)) from--;
        out.push({ from, to: a.to, expect: src.slice(from, a.to), insert: "" });
      } else {
        const s = setNumber(src, a, v);
        if (s) out.push(s);
      }
      continue;
    }
    if (v === null) continue;
    // After the nearest attribute that comes before it in x y w h, else after the name.
    let at = el.nameTo;
    for (let j = i - 1; j >= 0; j--) {
      const prev = attrOf(el, BOX_ATTRS[j]!);
      if (prev) {
        at = prev.to;
        break;
      }
    }
    inserts.set(at, (inserts.get(at) ?? "") + ` ${k}={${v}}`);
  }
  for (const [at, text] of inserts) out.push({ from: at, to: at, expect: "", insert: text });
  return out;
}

/** The opening of a Box written around a block. */
function boxOpen(attrs: Record<BoxAttr, number | null>): string {
  return `<Box${BOX_ATTRS.filter((k) => attrs[k] !== null).map((k) => ` ${k}={${attrs[k]}}`).join("")}>`;
}

/** Apply splices given in file offsets to a slice of the file that starts at `offset`. */
function applyInside(text: string, offset: number, splices: readonly Splice[]): string {
  let out = text;
  for (const s of [...splices].sort((a, b) => b.from - a.from)) out = out.slice(0, s.from - offset) + s.insert + out.slice(s.to - offset);
  return out;
}

// ---- blocks ----

interface BlockPart {
  file: string;
  src: string;
  block: Block;
  /** The block's element when it is a JSX element. */
  el: JsxElement | null;
}

const MOVABLE = new Set(["paragraph", "heading", "list", "quote", "jsx", "rule"]);

function findBlock(ctx: LayoutContext, t: Extract<LayoutTarget, { kind: "block" }>): BlockPart | { ok: false; refusal: Refusal } {
  const file = t.file;
  if (!file.endsWith(".mdx") || (file !== ctx.slide.file && !ctx.slide.uses.includes(file))) return refuse("not-on-slide", LAYOUT_WORDS["not-on-slide"]);
  const src = ctx.read(file);
  if (src === null) return refuse("not-on-slide", LAYOUT_WORDS["not-on-slide"]);
  const block = mdxBlocks(src).find((b) => b.from === t.from && b.to === t.to);
  if (!block) return refuse("stale", LAYOUT_WORDS.stale);
  if (!MOVABLE.has(block.kind)) return refuse("invalid", LAYOUT_WORDS.invalid);
  const el = block.kind === "jsx" ? scanElementAt(src, block.from) : null;
  if (block.kind === "jsx" && (!el || el.to !== block.to)) return refuse("invalid", LAYOUT_WORDS.invalid);
  return { file, src, block, el };
}

/** The one element inside a Box, when the Box holds nothing else. */
function onlyChild(src: string, box: JsxElement): JsxElement | null {
  if (box.children.length !== 1) return null;
  const c = box.children[0]!;
  const rest = src.slice(box.childrenFrom, c.from) + src.slice(c.to, box.childrenTo);
  return rest.trim() === "" ? c : null;
}

/** Plan a move and/or resize of a block of the slide's MDX file. */
function planBlockLayout(ctx: LayoutContext, part: BlockPart, change: LayoutChange, sizedInside: Sized | null): LayoutPlanned {
  const { file, src, block, el } = part;
  if (!boxIsOurs(src)) return refuse("invalid", LAYOUT_WORDS.ownBox);
  const resize = change.w !== undefined || change.h !== undefined;
  const isBox = !!el && el.name === "Box";
  // A sized part (a chart) is resized through its own props, never stretched.
  const sized = sizedInside;
  let inner: Splice[] = [];
  if (resize && sized) {
    const r = resizeSized(ctx, file, src, sized, change.w, change.h);
    if (!Array.isArray(r)) return r;
    inner = r;
  }
  const size = sized && resize ? { width: change.w !== undefined ? clampW(change.w) : sized.width!, height: change.h !== undefined ? clampH(change.h) : sized.height! } : undefined;

  if (isBox) {
    const now = boxNumbers(src, el!);
    if (!now) return refuse("from-code", LAYOUT_WORDS.placeInCode);
    const next = { ...now };
    const x = clampX((now.x ?? 0) + change.dx);
    const y = clampY((now.y ?? 0) + change.dy);
    next.x = x === 0 ? null : x;
    next.y = y === 0 ? null : y;
    if (resize && !sized) {
      if (change.w !== undefined) next.w = clampW(change.w);
      if (change.h !== undefined) next.h = clampH(change.h);
    }
    const splices = [...boxSplices(src, el!, next), ...inner];
    return finish(file, src, splices, block, size);
  }

  // Not wrapped yet: the first move or resize wraps the block in a Box.
  const x = clampX(change.dx);
  const y = clampY(change.dy);
  const attrs: Record<BoxAttr, number | null> = { x: x === 0 ? null : x, y: y === 0 ? null : y, w: null, h: null };
  if (resize && !sized) {
    if (change.w !== undefined) attrs.w = clampW(change.w);
    if (change.h !== undefined) attrs.h = clampH(change.h);
  }
  if (BOX_ATTRS.every((k) => attrs[k] === null)) return finish(file, src, inner, block, size);
  const text = src.slice(block.from, block.to);
  const body = applyInside(text, block.from, inner);
  return finish(file, src, [{ from: block.from, to: block.to, expect: text, insert: `${boxOpen(attrs)}\n\n${body}\n\n</Box>` }], block, size);
}

/** Checked splices, and where the block is afterwards. */
function finish(file: string, src: string, splices: Splice[], block: Block | null, size?: { width: number; height: number }): LayoutPlanned {
  if (splices.length === 0) return { ok: true, file, splices: [], ...(block ? { select: { file, from: block.from, to: block.to } } : {}), ...(size ? { size } : {}) };
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", LAYOUT_WORDS.invalid);
  let select: { file: string; from: number; to: number } | undefined;
  if (block) {
    // The block keeps its start; its end moves by what changed inside it.
    let delta = 0;
    for (const s of sorted) if (s.from >= block.from && s.to <= block.to) delta += s.insert.length - (s.to - s.from);
    select = { file, from: block.from, to: block.to + delta };
  }
  return { ok: true, file, splices: sorted, ...(select ? { select } : {}), ...(size ? { size } : {}) };
}

/** The block a sized part moves with on an MDX slide: the part itself when it is
 *  a block of its own, or the Box it is the one part of. */
function blockOfSized(src: string, part: Sized): Block | null {
  for (const b of mdxBlocks(src)) {
    if (b.kind !== "jsx") continue;
    if (b.from === part.el.from && b.to === part.el.to) return b;
    if (b.from <= part.el.from && part.el.to <= b.to) {
      const el = scanElementAt(src, b.from);
      if (el && el.name === "Box" && onlyChild(src, el)?.from === part.el.from) return b;
      return null;
    }
  }
  return null;
}

// ---- the planner ----

/** What can be done with a part before the person drags it; null when the file
 *  does not know it (the slide is behind, or the part is not the slide's). */
export function layoutOptions(ctx: LayoutContext, target: LayoutTarget): LayoutOptions | { ok: false; refusal: Refusal } {
  if (target.kind === "part") {
    const file = ctx.slide.file;
    const src = file ? ctx.read(file) : null;
    if (!file || src === null) return refuse("not-on-slide", LAYOUT_WORDS["not-on-slide"]);
    const o = partOptions(file, src, target.part);
    if (!o.ok) {
      const w = partWords(o.why);
      return refuse(w.code, w.words);
    }
    return { move: true, resize: true, why: null, component: null };
  }
  if (target.kind === "block") {
    const part = findBlock(ctx, target);
    if ("ok" in part) return part;
    if (!boxIsOurs(part.src)) return { move: false, resize: false, why: LAYOUT_WORDS.ownBox, component: null };
    const inside = part.el ? (part.el.name === "Box" ? onlyChild(part.src, part.el) : part.el) : null;
    const sized = inside ? (sizedParts(part.file, part.src, ctx.catalog ?? []).find((s) => s.el.from === inside.from) ?? null) : null;
    const resize = !sized || (sized.width !== null && sized.height !== null);
    return { move: true, resize, why: resize ? null : LAYOUT_WORDS.sizeInCode, component: sized?.ref ?? null };
  }
  const found = findSized(ctx, target);
  if ("ok" in found) return found;
  const { file, src, part } = found;
  const resize = part.width !== null && part.height !== null;
  const mdx = file.endsWith(".mdx");
  // On a layout slide the chart moves with the layout's part that holds it.
  const inPart = !mdx ? layoutPartOf(file, src, part.el) : null;
  if (inPart) return { move: true, resize, why: resize ? null : LAYOUT_WORDS.sizeInCode, component: part.ref };
  const block = mdx ? blockOfSized(src, part) : null;
  const move = !!block && boxIsOurs(src);
  const why = move ? (resize ? null : LAYOUT_WORDS.sizeInCode) : !mdx ? LAYOUT_WORDS.layout : !boxIsOurs(src) ? LAYOUT_WORDS.ownBox : LAYOUT_WORDS.markup;
  return { move, resize, why, component: part.ref };
}

/** Plan moving and/or resizing a part, from the file alone. */
export function planLayout(ctx: LayoutContext, target: LayoutTarget, change: LayoutChange): LayoutPlanned {
  const moved = change.dx !== 0 || change.dy !== 0;
  if (target.kind === "part") {
    const file = ctx.slide.file;
    const src = file ? ctx.read(file) : null;
    if (!file || src === null) return refuse("not-on-slide", LAYOUT_WORDS["not-on-slide"]);
    const plan = planPart(file, src, target.part, { kind: "move", dx: change.dx, dy: change.dy, ...(change.w !== undefined ? { w: change.w } : {}), ...(change.h !== undefined ? { h: change.h } : {}) });
    if (!plan.ok) {
      const w = partWords(plan.why);
      return refuse(w.code, w.words);
    }
    return finish(file, src, plan.splices, null);
  }
  if (target.kind === "block") {
    const part = findBlock(ctx, target);
    if ("ok" in part) return part;
    let sized: Sized | null = null;
    if (part.el) {
      const inside = part.el.name === "Box" ? onlyChild(part.src, part.el) : part.el;
      if (inside) sized = sizedParts(part.file, part.src, ctx.catalog ?? []).find((s) => s.el.from === inside.from) ?? null;
    }
    return planBlockLayout(ctx, part, change, sized);
  }
  const found = findSized(ctx, target);
  if ("ok" in found) return found;
  const { file, src, part } = found;
  if (!moved) {
    const r = resizeSized(ctx, file, src, part, change.w, change.h);
    if (!Array.isArray(r)) return r;
    const size = { width: change.w !== undefined ? clampW(change.w) : part.width!, height: change.h !== undefined ? clampH(change.h) : part.height! };
    return finish(file, src, r, null, size);
  }
  if (!file.endsWith(".mdx")) {
    // A chart in a layout's part: the part moves, the chart's own size changes.
    const name = layoutPartOf(file, src, part.el);
    if (!name) return refuse("invalid", LAYOUT_WORDS.layout);
    const sizeSplices = resizeSized(ctx, file, src, part, change.w, change.h);
    if (!Array.isArray(sizeSplices)) return sizeSplices;
    const plan = planPart(file, src, name, { kind: "move", dx: change.dx, dy: change.dy });
    if (!plan.ok) {
      const w = partWords(plan.why);
      return refuse(w.code, w.words);
    }
    const size = { width: change.w !== undefined ? clampW(change.w) : part.width!, height: change.h !== undefined ? clampH(change.h) : part.height! };
    return finish(file, src, [...plan.splices, ...sizeSplices], null, size);
  }
  const block = blockOfSized(src, part);
  if (!block) return refuse("invalid", LAYOUT_WORDS.markup);
  const el = scanElementAt(src, block.from);
  if (!el) return refuse("invalid", LAYOUT_WORDS.invalid);
  return planBlockLayout(ctx, { file, src, block, el }, change, part);
}

/** Restyle, hide, show or reset a whole part of the slide's layout (the editor's
 *  bar asks; the page only said which part is selected). */
export function planPartChange(ctx: PlanContext, name: string, change: PartChange): LayoutPlanned {
  const file = ctx.slide.file;
  const src = file ? ctx.read(file) : null;
  if (!file || src === null) return refuse("not-on-slide", LAYOUT_WORDS["not-on-slide"]);
  if (change.kind === "move") return refuse("invalid", LAYOUT_WORDS.invalid);
  if (change.kind === "figure") {
    // The figure lives in the stat itself, not in `parts`.
    const fig = planFigure(file, src, name, change.text);
    if (!fig.ok) return refuse(fig.why === "invalid" ? "invalid" : fig.why === "no-layout" || fig.why === "unknown-part" ? "stale" : "from-code", FIGURE_WORDS[fig.why]);
    return finish(file, src, fig.splices, null);
  }
  const plan = planPart(file, src, name, change);
  if (!plan.ok) {
    const w = partWords(plan.why);
    return refuse(w.code, w.words);
  }
  return finish(file, src, plan.splices, null);
}
