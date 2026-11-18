// Where a part sits on the slide and how big it is, printed. The page reports only
// numbers: how far a part's top-left corner moved and, for a resize, its new size, in
// canvas pixels (the slide is 1280x720). On an MDX slide the `override` op of a block
// (`block.N`) wraps it in `<Box x={..} y={..}>` on lines of its own the first time and
// rewrites those numbers after that; a resize writes the Box's `w` and `h`, or, when
// the Box holds one part sized by its own props (a registry chart, an `<svg>` stating
// width and height), that part's `width` and `height`, so a chart is never stretched.
// Only a Box of the components': a file that imports or defines its own is the
// assistant's to change. Every number is clamped. Pure and browser-safe.

import { attrOf, scanElementAt, type JsxAttr, type JsxElement } from "../jsx-scan";
import { elementsOf, findComponents, type CatalogEntry, type ComponentRef } from "../components";
import { componentPath, planComponentOp } from "./component";
import type { Splice } from "../splice";
import { boxNumbers, mdxNodeAt, readMdx, type BoxNumbers } from "./read-mdx";
import { finish, refuse, type OpPlanned } from "./result";

/** The slide canvas, in pixels. */
export const CANVAS_W = 1280;
export const CANVAS_H = 720;
/** The smallest size a part takes by hand. */
export const MIN_SIZE = 8;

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

/** What the person did: the top-left corner moved by (dx, dy); for a resize, the
 *  new width and/or height. Canvas pixels, whole numbers. */
export interface LayoutChange {
  dx: number;
  dy: number;
  w?: number;
  h?: number;
  /** A line's or an arrow's end that moved by (dx, dy), the other staying where it is. */
  end?: "start" | "end";
}

/** What planning a place or a size needs beyond the slide's file: the registry's
 *  items (a chart's default size), and the deck's other files (a chart's size kept
 *  in a constant). */
export interface BoxOptions {
  catalog?: readonly CatalogEntry[];
  read?: (file: string) => string | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
export const clampX = (v: number) => clamp(v, -CANVAS_W, CANVAS_W);
export const clampY = (v: number) => clamp(v, -CANVAS_H, CANVAS_H);
export const clampW = (v: number) => clamp(v, MIN_SIZE, CANVAS_W);
export const clampH = (v: number) => clamp(v, MIN_SIZE, CANVAS_H);

// ---- numbers in attributes ----

export type NumAttr = { state: "absent" } | { state: "number"; value: number; attr: JsxAttr } | { state: "code" };

const NUM_BRACED = /^\{\s*(-?\d+(?:\.\d+)?)\s*\}$/;
const NUM_QUOTED = /^(["'])(-?\d+(?:\.\d+)?)\1$/;

/** What an element's attribute says as a number: a literal, absent, or code. */
export function numAttr(src: string, el: JsxElement, name: string): NumAttr {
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

export interface Sized {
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
export function sizedParts(file: string, src: string, catalog: readonly CatalogEntry[]): Sized[] {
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

/** The splices that give a sized part a new width and height, or why not in words
 *  (`code`: its size is set in code). */
export function resizeSized(opts: BoxOptions, file: string, src: string, part: Sized, w: number | undefined, h: number | undefined): Splice[] | { code: "code"; words: string } {
  const out: Splice[] = [];
  const want: Array<["width" | "height", number]> = [];
  if (w !== undefined && w !== part.width) want.push(["width", clampW(w)]);
  if (h !== undefined && h !== part.height) want.push(["height", clampH(h)]);
  if (want.length === 0) return out;
  if (part.width === null || part.height === null) return { code: "code", words: LAYOUT_WORDS.sizeInCode };
  if (part.ref) {
    // A registry component's props follow the inspector's rules (a literal, a
    // default written out, a const of the file used only there).
    const catalog = opts.catalog ?? [];
    const path = componentPath(file, src, catalog, part.ref);
    if (!path) return { code: "code", words: LAYOUT_WORDS.sizeInCode };
    for (const [prop, value] of want) {
      const plan = planComponentOp(file, src, { op: "set", path: `${path}.${prop}`, value }, catalog);
      if (!plan.ok) return { code: "code", words: plan.code === "code" ? LAYOUT_WORDS.sizeInCode : plan.words };
      out.push(...plan.splices);
    }
    return out;
  }
  for (const [prop, value] of want) {
    const n = numAttr(src, part.el, prop);
    if (n.state !== "number") return { code: "code", words: LAYOUT_WORDS.sizeInCode };
    const s = setNumber(src, n.attr, value);
    if (s) out.push(s);
  }
  return out;
}

/** A sized part's size after a resize. */
export function sizeAfter(part: Sized, change: LayoutChange): { width: number; height: number } {
  return { width: change.w !== undefined ? clampW(change.w) : part.width!, height: change.h !== undefined ? clampH(change.h) : part.height! };
}

// ---- Box ----

const BOX_ATTRS = ["x", "y", "w", "h"] as const;

/** Splices turning a Box's numbers into `next` (null: the attribute goes). New
 *  attributes keep the order x y w h. */
function boxSplices(src: string, el: JsxElement, next: BoxNumbers): Splice[] {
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

/** The opening of a Box written around a block: `<Box x={40} y={-16}>`. */
export function boxOpen(attrs: BoxNumbers): string {
  return `<Box${BOX_ATTRS.filter((k) => attrs[k] !== null).map((k) => ` ${k}={${attrs[k]}}`).join("")}>`;
}

/** Apply splices given in file offsets to a slice of the file that starts at `offset`. */
function applyInside(text: string, offset: number, splices: readonly Splice[]): string {
  let out = text;
  for (const s of [...splices].sort((a, b) => b.from - a.from)) out = out.slice(0, s.from - offset) + s.insert + out.slice(s.to - offset);
  return out;
}

/** The one element inside a Box, when the Box holds nothing else. */
export function onlyChild(src: string, box: JsxElement): JsxElement | null {
  if (box.children.length !== 1) return null;
  const c = box.children[0]!;
  const rest = src.slice(box.childrenFrom, c.from) + src.slice(c.to, box.childrenTo);
  return rest.trim() === "" ? c : null;
}

/** Blocks that take a place of their own. */
export const MOVABLE = new Set(["paragraph", "heading", "list", "quote", "jsx", "rule"]);

/** The override op of an MDX block: a move and/or a resize. */
export type BoxPatch = { kind: "move" } & LayoutChange;

/** Plan the place and size of a top-level block of an MDX slide (`block.N`). Selects
 *  the block where it is afterwards. */
export function planBoxOverride(file: string, src: string, path: string, change: LayoutChange, opts: BoxOptions = {}): OpPlanned {
  const doc = readMdx(file, src);
  const node = typeof path === "string" && !path.includes(".item.") ? mdxNodeAt(doc, path) : undefined;
  if (!node) return refuse("stale", LAYOUT_WORDS.stale);
  const block = node.block;
  if (!MOVABLE.has(block.kind)) return refuse("invalid", LAYOUT_WORDS.invalid);
  const el = block.kind === "jsx" ? scanElementAt(src, block.from) : null;
  if (block.kind === "jsx" && (!el || el.to !== block.to)) return refuse("invalid", LAYOUT_WORDS.invalid);
  if (!doc.boxOurs) return refuse("invalid", LAYOUT_WORDS.ownBox);
  // A sized part (a chart), alone in the block or in its Box, is resized through its
  // own props, never stretched.
  const inside = el ? (el.name === "Box" ? onlyChild(src, el) : el) : null;
  const sized = inside ? (sizedParts(file, src, opts.catalog ?? []).find((s) => s.el.from === inside.from) ?? null) : null;
  const resize = change.w !== undefined || change.h !== undefined;
  let inner: Splice[] = [];
  if (resize && sized) {
    const r = resizeSized(opts, file, src, sized, change.w, change.h);
    if (!Array.isArray(r)) return refuse(r.code, r.words);
    inner = r;
  }
  const done = (splices: Splice[]) => {
    const p = finish(src, splices, null);
    if (!p.ok) return refuse("invalid", LAYOUT_WORDS.invalid);
    // The block keeps its start; its end moves by what changed inside it.
    let delta = 0;
    for (const s of p.splices) if (s.from >= block.from && s.to <= block.to) delta += s.insert.length - (s.to - s.from);
    return { ok: true as const, splices: p.splices, selection: { path, at: { kind: "block" as const, from: block.from, to: block.to + delta } } };
  };

  if (el && el.name === "Box") {
    const now = boxNumbers(src, el);
    if (!now) return refuse("code", LAYOUT_WORDS.placeInCode);
    const next = { ...now };
    const x = clampX((now.x ?? 0) + change.dx);
    const y = clampY((now.y ?? 0) + change.dy);
    next.x = x === 0 ? null : x;
    next.y = y === 0 ? null : y;
    if (resize && !sized) {
      if (change.w !== undefined) next.w = clampW(change.w);
      if (change.h !== undefined) next.h = clampH(change.h);
    }
    return done([...boxSplices(src, el, next), ...inner]);
  }

  // Not wrapped yet: the first move or resize wraps the block in a Box.
  const x = clampX(change.dx);
  const y = clampY(change.dy);
  const attrs: BoxNumbers = { x: x === 0 ? null : x, y: y === 0 ? null : y, w: null, h: null };
  if (resize && !sized) {
    if (change.w !== undefined) attrs.w = clampW(change.w);
    if (change.h !== undefined) attrs.h = clampH(change.h);
  }
  if (BOX_ATTRS.every((k) => attrs[k] === null)) return done(inner);
  const text = src.slice(block.from, block.to);
  const body = applyInside(text, block.from, inner);
  return done([{ from: block.from, to: block.to, expect: text, insert: `${boxOpen(attrs)}\n\n${body}\n\n</Box>` }]);
}
