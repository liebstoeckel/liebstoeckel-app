// Moving and resizing a part of a slide by hand: what the page names and what a part
// allows, read from the slide's file. The page reports only numbers (how far a
// part's top-left corner moved and, for a resize, its new size, in canvas pixels)
// and names the part:
//
// - a block of an MDX slide by its edit stamp, which must be exactly one top-level
//   block the file has; it moves as its `override` op (`model/box.ts`: a `<Box>`
//   around it, a chart in it resized through its own props);
// - a part sized by its props (a chart's `<svg width height>`, an image with width
//   and height) by its size: among the elements of the slide's own file whose width
//   and height are that size, as many as the page shows, in order. It moves only on
//   an MDX slide, where it is a block of its own or the one part of a Box, and on a
//   layout slide with the layout's part that holds it;
// - a part of the slide's layout by its name.
//
// The editor's boundary (`page-ops.ts`) turns these into ops. Pure and
// browser-safe.

import { mdxBlocks, type Block } from "./blocks";
import { attrOf, scanElementAt, type JsxElement } from "./jsx-scan";
import type { CatalogEntry, ComponentRef } from "./components";
import type { Splice } from "./splice";
import type { PlanContext, Refusal, RefusalCode } from "./plan";
import { partName, partOptions, type PartRefusal } from "./parts";
import { layoutElement } from "./rich";
import { LAYOUT_WORDS, MOVABLE, onlyChild, sizedParts, type Sized } from "./model/box";
import { boxIsOurs } from "./model/read-mdx";

export { CANVAS_H, CANVAS_W, LAYOUT_WORDS, MIN_SIZE, type LayoutChange } from "./model/box";

/** A part as the page names it: a stamped MDX block, or a part sized by its props
 *  (the `nth` of `of` elements of this size the slide shows, in page order). */
export type LayoutTarget =
  | { kind: "block"; file: string; from: number; to: number }
  | { kind: "sized"; width: number; height: number; nth: number; of: number }
  /** A part of the slide's layout by its name (`title`, `bullets.2`). */
  | { kind: "part"; part: string };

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

/** Why a layout part cannot be changed, in words. */
export function partWords(why: PartRefusal): { code: RefusalCode; words: string } {
  if (why === "not-literal") return { code: "from-code", words: LAYOUT_WORDS.partInCode };
  if (why === "unknown-part" || why === "no-layout") return { code: "stale", words: LAYOUT_WORDS.noPart };
  if (why === "not-text") return { code: "invalid", words: "Colours and sizes go on its words: click a text inside it." };
  return { code: "invalid", words: LAYOUT_WORDS.invalid };
}

/** The part of the slide's layout a sized element (a chart) sits in: the layout's
 *  children, or its `aside`, when that part holds it alone. */
export function layoutPartOf(file: string, src: string, el: JsxElement): string | null {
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

/** The part a sized target names, in the slide's own file. */
export function findSized(ctx: LayoutContext, t: Extract<LayoutTarget, { kind: "sized" }>): { file: string; src: string; part: Sized } | { ok: false; refusal: Refusal } {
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

// ---- blocks ----

export interface BlockPart {
  file: string;
  src: string;
  block: Block;
  /** The block's element when it is a JSX element. */
  el: JsxElement | null;
}

export function findBlock(ctx: LayoutContext, t: Extract<LayoutTarget, { kind: "block" }>): BlockPart | { ok: false; refusal: Refusal } {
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

/** The block a sized part moves with on an MDX slide: the part itself when it is
 *  a block of its own, or the Box it is the one part of. */
export function blockOfSized(src: string, part: Sized): Block | null {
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

// ---- what a part allows ----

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
