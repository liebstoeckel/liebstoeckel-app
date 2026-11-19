// The parts of a layout slide: the layouts of @liebstoeckel/components take a
// `parts` prop of per-part overrides keyed by the part names each layout documents
// (`title`, `bullets.2`, `stat.1.label`). Here: whether a name is a part of a
// layout, a part's name in words, the overrides a slide states, and the part a name
// means on a slide (checked against the layout and the file's own array lengths).
// The changes themselves are the `override` op of the document model. Pure and
// browser-safe.

import { LAYOUT_PARTS, type PartOverride } from "@liebstoeckel/components/markup";
import { attrOf, type JsxElement } from "./jsx-scan";
import { readLiteral, valueOf } from "./literal-value";
import { layoutElement, type LayoutElement } from "./rich";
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
  image: "the picture",
  caption: "the caption",
};

export type PartRefusal = "no-layout" | "unknown-part" | "not-literal" | "not-text" | "invalid";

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
