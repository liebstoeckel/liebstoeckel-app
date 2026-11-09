// Moving, sizing and styling a whole part of a layout slide: the layouts of
// @liebstoeckel/components take a `parts` prop of per-part overrides keyed by the
// part names each layout documents (`title`, `bullets.2`, `stat.1.label`). The page
// names a part and a change in numbers or from a closed set; the editor finds the
// one layout element of the slide's own file, checks the name against that
// layout's names and the file's own array lengths (`bullets.3` only with four
// bullets), reads the `parts` literal only when it is plain data (code or a spread
// is refused), and writes the whole object back with the change. The first change
// adds the prop; taking the last override away removes it. Pure and browser-safe.

import { LAYOUT_PARTS, TEXT_SIZES, TEXT_TONES, type PartOverride } from "@liebstoeckel/components/markup";
import { attrOf, type JsxElement } from "./jsx-scan";
import { readLiteral, valueOf } from "./literal-value";
import { layoutElement, type LayoutElement } from "./rich";
import type { Splice } from "./splice";
import { statFigure, FIGURE_WORDS } from "./figure";

/** What a part name is: its name without the index, the index, the array the index
 *  counts in, and whether the part is text of its own (it takes text styles). */
export interface PartInfo {
  base: string;
  index: number | null;
  array: string | null;
  text: boolean;
}

/** Whether `name` is a part of `layout` as written: `title`, `bullets.2`,
 *  `stat.1.label`. Lookups never reach inherited keys. */
export function partName(layout: string, name: unknown): PartInfo | null {
  if (typeof layout !== "string" || typeof name !== "string" || name.length > 40) return null;
  if (!Object.hasOwn(LAYOUT_PARTS, layout)) return null;
  const spec = LAYOUT_PARTS[layout]!;
  if (spec.fixed.includes(name)) return { base: name, index: null, array: null, text: !spec.containers.includes(name) };
  // The words before the index name the array (`stat`, `left.bullets`), a word after it a piece of the item.
  const m = /^([a-z]+(?:\.[a-z]+)?)\.(0|[1-9]\d?)(?:\.([a-z]+))?$/.exec(name);
  if (!m) return null;
  const base = m[3] ? `${m[1]}.${m[3]}` : m[1]!;
  if (!spec.indexed.includes(base) || !Object.hasOwn(spec.arrays, m[1]!)) return null;
  return { base, index: Number(m[2]), array: spec.arrays[m[1]!]!, text: true };
}

/** A part's name in words, for a person: "the heading", "bullet 3", "bullet 1 in
 *  the left column". */
export function partNoun(name: string): string {
  const m = /^(?:(left|right)\.)?([a-z]+)\.(\d{1,2})(?:\.([a-z]+))?$/.exec(name);
  if (m) {
    const [, column, list, index, piece] = m;
    const item = `${list === "bullets" ? "bullet" : "figure"} ${Number(index) + 1}${column ? ` in the ${column} column` : ""}`;
    if (!piece) return item;
    return piece === "detail" ? `the second line of ${item}` : piece === "label" ? `the label of ${item}` : `the note under ${item}`;
  }
  return Object.hasOwn(NOUNS, name) ? NOUNS[name]! : "this part";
}

const NOUNS: Record<string, string> = {
  kicker: "the kicker",
  title: "the heading",
  subtitle: "the subtitle",
  byline: "the byline",
  index: "the section number",
  list: "the list",
  left: "the left column",
  right: "the right column",
  quote: "the quote",
  attribution: "the attribution",
  stats: "the figures",
  aside: "the side part",
  chart: "the chart",
  insight: "the takeaway",
  contact: "the contact line",
};

/** A change to a whole part. Offsets and sizes in canvas pixels, whole numbers. */
export type PartChange =
  | { kind: "move"; dx: number; dy: number; w?: number; h?: number }
  | { kind: "style"; tone?: string | null; size?: string | null; align?: string | null; bold?: boolean; italic?: boolean }
  | { kind: "hide"; hidden: boolean }
  | { kind: "reset" }
  /** A big-number slide's figure, typed as it should show (`45%`, `24/7`). */
  | { kind: "figure"; text: string };

export type PartRefusal = "no-layout" | "unknown-part" | "not-literal" | "not-text" | "invalid";

export type PartsPlanned = { ok: true; splices: Splice[]; parts: Record<string, PartOverride>; layout: string } | { ok: false; why: PartRefusal };

const CANVAS_W = 1280;
const CANVAS_H = 720;
const MIN = 8;
const ALIGNS = ["start", "center", "end"] as const;

/** The array an index counts in, as the element states it: a prop (`stats`) or a
 *  key of a prop's literal object (`left.bullets`). `none` when it is not there;
 *  `code` when the file writes it, or the object holding it, as code (a variable, a
 *  call, a spread) or names the key twice: its items are not the editor's to count. */
function arrayAt(src: string, el: JsxElement, path: string): { state: "none" } | { state: "code" } | { state: "array"; length: number } {
  const [prop, key] = path.split(".");
  const a = attrOf(el, prop!);
  if (!a) return { state: "none" };
  if (!a.value || src[a.value.from] !== "{") return { state: "code" };
  let lit = readLiteral(src, a.value.from + 1, a.value.to - 1);
  if (!lit) return { state: "code" };
  if (key !== undefined) {
    if (lit.kind !== "object") return { state: "code" };
    const entries = lit.entries.filter((e) => e.key === key);
    if (entries.length === 0) return { state: "none" };
    if (entries.length > 1) return { state: "code" };
    lit = entries[0]!.value;
  }
  return lit.kind === "array" ? { state: "array", length: lit.items.length } : { state: "code" };
}



/** What a part name may look like, wherever one is read (a page's message, a
 *  `parts` key): a word, an optional second word, an index, a word
 *  (`title`, `bullets.2.detail`, `left.bullets.1`). Whether the slide's layout has
 *  it is `partName`'s to say. The page's own copy (in the edit frame, which cannot
 *  import) is tested to be this one. */
export const PART_NAME = /^[a-z]{1,20}(\.[a-z]{1,20})?(\.\d{1,2}(\.[a-z]{1,20})?)?$/;

/** The overrides a layout element states: none, or a literal object of objects.
 *  Null when `parts` is code. */
export function readParts(src: string, el: JsxElement): Record<string, PartOverride> | null {
  if (el.attrs.some((a) => a.name === null)) return null;
  const a = attrOf(el, "parts");
  if (!a) return {};
  if (!a.value || src[a.value.from] !== "{") return null;
  const lit = readLiteral(src, a.value.from + 1, a.value.to - 1);
  if (!lit || lit.kind !== "object") return null;
  const out: Record<string, PartOverride> = {};
  for (const e of lit.entries) {
    // Only names a part can have, never an inherited key such as __proto__.
    if (e.value.kind !== "object" || !PART_NAME.test(e.key) || Object.hasOwn(out, e.key)) return null;
    out[e.key] = valueOf(e.value) as PartOverride;
  }
  return out;
}

/** The part a name means on this slide: checked against the layout and the file. */
export function findPart(file: string, src: string, name: unknown): { found: LayoutElement; info: PartInfo; current: Record<string, PartOverride> } | { ok: false; why: PartRefusal } {
  const found = layoutElement(file, src);
  if (!found) return { ok: false, why: "no-layout" };
  const info = partName(found.layout, name);
  if (!info) return { ok: false, why: "unknown-part" };
  if (info.index !== null) {
    const arr = info.array ? arrayAt(src, found.el, info.array) : ({ state: "none" } as const);
    if (arr.state === "code") return { ok: false, why: "not-literal" };
    if (arr.state === "none" || info.index >= arr.length) return { ok: false, why: "unknown-part" };
  }
  const current = readParts(src, found.el);
  if (!current) return { ok: false, why: "not-literal" };
  return { found, info, current };
}

const whole = (n: unknown, lo: number, hi: number) => (typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi ? n : null);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Plan one change to a named part of the slide's layout. */
export function planPart(file: string, src: string, name: unknown, change: PartChange): PartsPlanned {
  const f = findPart(file, src, name);
  if ("ok" in f) return f;
  const { found, info, current } = f;
  const key = name as string;
  const prev: PartOverride = Object.hasOwn(current, key) ? { ...current[key] } : {};
  const next: PartOverride = { ...prev };
  if (change.kind === "move") {
    const dx = whole(change.dx, -2 * CANVAS_W, 2 * CANVAS_W);
    const dy = whole(change.dy, -2 * CANVAS_W, 2 * CANVAS_W);
    if (dx === null || dy === null) return { ok: false, why: "invalid" };
    const at = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    const x = clamp(Math.round(at(prev.x) + dx), -CANVAS_W, CANVAS_W);
    const y = clamp(Math.round(at(prev.y) + dy), -CANVAS_H, CANVAS_H);
    if (x) next.x = x;
    else delete next.x;
    if (y) next.y = y;
    else delete next.y;
    if (change.w !== undefined) {
      const w = whole(change.w, MIN, CANVAS_W);
      if (w === null) return { ok: false, why: "invalid" };
      next.w = w;
    }
    if (change.h !== undefined) {
      const h = whole(change.h, MIN, CANVAS_H);
      if (h === null) return { ok: false, why: "invalid" };
      next.h = h;
    }
  } else if (change.kind === "style") {
    if (!info.text) return { ok: false, why: "not-text" };
    const pick = (v: string | null | undefined, set: readonly string[], k: "tone" | "size" | "align") => {
      if (v === undefined) return true;
      if (v === null) {
        delete next[k];
        return true;
      }
      if (typeof v !== "string" || !set.includes(v)) return false;
      (next as Record<string, unknown>)[k] = v;
      return true;
    };
    if (!pick(change.tone, TEXT_TONES, "tone") || !pick(change.size, TEXT_SIZES, "size") || !pick(change.align, ALIGNS, "align")) return { ok: false, why: "invalid" };
    for (const k of ["bold", "italic"] as const) {
      const v = change[k];
      if (v === true) next[k] = true;
      else if (v === false) delete next[k];
      else if (v !== undefined) return { ok: false, why: "invalid" };
    }
  } else if (change.kind === "hide") {
    if (change.hidden === true) next.hidden = true;
    else if (change.hidden === false) delete next.hidden;
    else return { ok: false, why: "invalid" };
  } else if (change.kind === "reset") {
    for (const k of Object.keys(next)) delete (next as Record<string, unknown>)[k];
  } else return { ok: false, why: "invalid" };

  const parts: Record<string, PartOverride> = {};
  for (const [k, v] of Object.entries(current)) if (k !== key) parts[k] = v;
  if (Object.keys(next).length) parts[key] = next;
  // In the order the file had them, a new one last.
  const order = [...Object.keys(current).filter((k) => Object.hasOwn(parts, k)), ...(Object.hasOwn(current, key) ? [] : Object.hasOwn(parts, key) ? [key] : [])];
  const ordered: Record<string, PartOverride> = {};
  for (const k of order) ordered[k] = parts[k]!;
  return { ok: true, layout: found.layout, parts: ordered, splices: partsSplices(src, found.el, ordered) };
}

const KEY_ORDER = ["x", "y", "w", "h", "tone", "size", "align", "bold", "italic", "hidden"] as const;

/** `{ title: { x: 40, y: -12 }, "bullets.2": { tone: "accent" } }`, or null when empty. */
export function writeParts(parts: Record<string, PartOverride>): string | null {
  const entries = Object.entries(parts).filter(([, o]) => o && Object.keys(o).length);
  if (!entries.length) return null;
  const obj = (o: PartOverride) => {
    const known = KEY_ORDER.filter((k) => o[k] !== undefined).map((k) => `${k}: ${JSON.stringify(o[k])}`);
    // Keys this editor does not know (written by someone else) stay as they were.
    const other = Object.keys(o)
      .filter((k) => !(KEY_ORDER as readonly string[]).includes(k))
      .map((k) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify((o as Record<string, unknown>)[k])}`);
    return `{ ${[...known, ...other].join(", ")} }`;
  };
  return `{ ${entries.map(([k, o]) => `${/^[a-z]+$/.test(k) ? k : JSON.stringify(k)}: ${obj(o)}`).join(", ")} }`;
}

function partsSplices(src: string, el: JsxElement, parts: Record<string, PartOverride>): Splice[] {
  const a = attrOf(el, "parts");
  const text = writeParts(parts);
  if (a) {
    if (text === null) {
      // The attribute and the space before it go.
      let from = a.from;
      while (from > el.nameTo && /[ \t]/.test(src[from - 1]!)) from--;
      return [{ from, to: a.to, expect: src.slice(from, a.to), insert: "" }];
    }
    const now = `parts={${text}}`;
    return src.slice(a.from, a.to) === now ? [] : [{ from: a.from, to: a.to, expect: src.slice(a.from, a.to), insert: now }];
  }
  if (text === null) return [];
  // A new attribute after the element's last one.
  const at = el.attrs.length ? el.attrs[el.attrs.length - 1]!.to : el.nameTo;
  return [{ from: at, to: at, expect: "", insert: ` parts={${text}}` }];
}

/** A big-number figure as the bar shows it: its text as the file states it, or why
 *  it cannot be typed by hand. */
export type PartFigure = { text: string } | { why: string };

/** What a part of this slide takes by hand: it moves and resizes, a text part takes
 *  text styles, and a figure of a big-number slide takes its figure typed. Null
 *  when the slide does not know it. */
export function partOptions(file: string, src: string, name: unknown): { ok: true; text: boolean; layout: string; current: PartOverride; figure: PartFigure | null } | { ok: false; why: PartRefusal } {
  const f = findPart(file, src, name);
  if ("ok" in f) return f;
  let figure: PartFigure | null = null;
  if (f.found.layout === "BigStatSlide" && f.info.base === "stat") {
    const s = statFigure(file, src, name);
    figure = s.ok ? { text: s.text } : { why: FIGURE_WORDS[s.why] };
  }
  return { ok: true, text: f.info.text, layout: f.found.layout, current: Object.hasOwn(f.current, name as string) ? f.current[name as string]! : {}, figure };
}
