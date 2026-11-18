// The document model of an MDX slide: a reading of its blocks, rebuilt from the text
// on every change and never stored. Each top-level block is a node `block.N` (in file
// order, the slide's imports and code included, so a path names the same block
// whatever the page shows), each item of a list `block.N.item.M`, and an item of a
// list inside an item `block.N.item.M.item.K`. A node knows its kind, where it is
// written and, when it cannot be changed by hand (code, an import, something the
// scan cannot read the way the compiler does), why. A `<Box>` of the components'
// around a block is that block's place on the slide: its numbers are the node's
// override. The build stamps blocks and items with their ranges in the file
// (`data-lst-b`, `data-lst-i`); `mdxPathAt` turns such a range into a path, exactly
// where an editor checks it. A `<Text tone size highlight>` of the components' around words is
// their colour, size or highlight by hand, a `<u>` their underline: `mdxTexts` reads
// both. Pure and browser-safe.

import { mdxBlocks, type Block, type BlockKind } from "../blocks";
import { namedImports } from "../components";
import { attrOf, scanElementAt, type JsxElement } from "../jsx-scan";

export const MDX_WORDS = {
  code: "This is the slide's code. Ask the assistant to change it.",
  unread: "This part is written in a way that cannot be changed by hand. Ask the assistant.",
  layer: "The free layer's items cannot be changed by hand here. Ask the assistant.",
} as const;

/** Where a `<Box>` puts its block, as the file states it (null: not stated). */
export type BoxNumbers = Record<"x" | "y" | "w" | "h", number | null>;

export interface MdxNode {
  path: string;
  kind: BlockKind;
  /** The block or item in the file (an item from its marker). */
  range: { from: number; to: number };
  block: Block;
  /** An item: its list's path (`block.3.item`) and its place in it. */
  item?: { list: string; index: number };
  /** A `<Box>` of ours around this block: its numbers, or null when they are code. */
  box?: BoxNumbers | null;
  /** A `<Box>` of ours: the source it wraps (between its tags). */
  inside?: { from: number; to: number };
  /** Why it cannot be changed by hand, in words. */
  why?: string;
}

export interface MdxDoc {
  kind: "mdx";
  file: string;
  blocks: Block[];
  nodes: MdxNode[];
  /** `<Box>` here is the components' own (MDX gets it without an import), not one
   *  the file imports or defines. */
  boxOurs: boolean;
}

const FIXED = new Set<BlockKind>(["esm", "code", "other"]);

/** Whether `<Name>` in this MDX file is the components' own (MDX slides get `Box`
 *  and `Text` without an import), not one the file imports or defines. */
export function componentIsOurs(src: string, name: "Box" | "Text" | "Layer"): boolean {
  if (namedImports(src).some((b) => b.local === name)) return false;
  const word = new RegExp(`^(?:import|export)\\b[^\\n]*\\b${name}\\b`, "m");
  const defined = new RegExp(`^(?:export\\s+)?(?:const|let|var|function|class)\\s+${name}\\b`, "m");
  return !word.test(src) && !defined.test(src);
}

/** Whether `<Box>` in this MDX file is the components' Box. */
export const boxIsOurs = (src: string): boolean => componentIsOurs(src, "Box");

const BOX_ATTRS = ["x", "y", "w", "h"] as const;
const NUM_BRACED = /^\{\s*(-?\d+(?:\.\d+)?)\s*\}$/;
const NUM_QUOTED = /^(["'])(-?\d+(?:\.\d+)?)\1$/;

/** The numbers a Box states; null when one of them is code (or a spread). */
export function boxNumbers(src: string, el: JsxElement): BoxNumbers | null {
  if (el.attrs.some((a) => a.name === null)) return null;
  const out: BoxNumbers = { x: null, y: null, w: null, h: null };
  for (const k of BOX_ATTRS) {
    const a = attrOf(el, k);
    if (!a) continue;
    if (!a.value) return null;
    const m = NUM_BRACED.exec(src.slice(a.value.from, a.value.to)) ?? NUM_QUOTED.exec(src.slice(a.value.from, a.value.to));
    if (!m) return null;
    out[k] = Number(m[m.length - 1]);
  }
  return out;
}

/** Read an MDX slide file. */
export function readMdx(file: string, src: string): MdxDoc {
  const blocks = mdxBlocks(src);
  const ours = boxIsOurs(src);
  const layerOurs = componentIsOurs(src, "Layer");
  const nodes: MdxNode[] = [];
  const items = (list: Block, base: string) => {
    list.children?.forEach((it, m) => {
      const path = `${base}.item.${m}`;
      nodes.push({ path, kind: "item", range: { from: it.from, to: it.to }, block: it, item: { list: `${base}.item`, index: m } });
      // A list inside an item: its items are the item's own (one such list; more than
      // one inside an item is the assistant's to change).
      const inner = it.children ?? [];
      if (inner.length === 1) items(inner[0]!, path);
    });
  };
  blocks.forEach((b, n) => {
    const path = `block.${n}`;
    const node: MdxNode = { path, kind: b.kind, range: { from: b.from, to: b.to }, block: b, item: { list: "block", index: n } };
    if (FIXED.has(b.kind)) node.why = MDX_WORDS.code;
    if (b.kind === "jsx" && layerOurs) {
      // The components' free layer: a list of items, not a block to move or delete.
      const el = scanElementAt(src, b.from);
      if (el && el.name === "Layer" && el.to === b.to) node.why = MDX_WORDS.layer;
    }
    if (b.kind === "jsx" && ours) {
      const el = scanElementAt(src, b.from);
      if (el && el.name === "Box" && el.to === b.to) {
        node.box = boxNumbers(src, el);
        if (!el.selfClosing) node.inside = { from: el.childrenFrom, to: el.childrenTo };
      }
    }
    nodes.push(node);
    if (b.kind === "list") items(b, path);
  });
  return { kind: "mdx", file, blocks, nodes, boxOurs: ours };
}

export function mdxNodeAt(doc: MdxDoc, path: string): MdxNode | undefined {
  return doc.nodes.find((n) => n.path === path);
}

/** The path of the block or item a page names by its stamp (its range in the file):
 *  only a range that is exactly one, of the kind it says. A top-level block of code
 *  is never named. */
export function mdxPathAt(doc: MdxDoc, stamp: { kind: "block" | "item"; from: number; to: number }): string | null {
  const n = doc.nodes.find((x) => x.range.from === stamp.from && x.range.to === stamp.to && (stamp.kind === "item" ? x.kind === "item" : !x.path.includes(".item.")));
  if (!n) return null;
  if (stamp.kind === "block" && (n.kind === "esm" || n.kind === "code")) return null;
  return n.path;
}

/** The innermost item or top-level block a range of text is in (a text's stamp). */
export function mdxNodeAround(doc: MdxDoc, from: number, to: number): MdxNode | null {
  let best: MdxNode | null = null;
  for (const n of doc.nodes) if (n.range.from <= from && to <= n.range.to && (!best || n.range.to - n.range.from <= best.range.to - best.range.from)) best = n;
  return best;
}

/** A list path's items (`block` for the slide's blocks, `block.3.item` for a list's). */
export function mdxListItems(doc: MdxDoc, list: string): MdxNode[] {
  return doc.nodes.filter((n) => n.item?.list === list).sort((a, b) => a.item!.index - b.item!.index);
}

/** A `<Text>` of the components' on an MDX slide: the colour and size it gives the
 *  words inside, as the editor writes them. */
export interface MdxText {
  tone: string | null;
  size: string | null;
  highlight: string | null;
  /** Its size in steps (`step={2}`), or null. */
  step?: number | null;
  /** An underline (`<u>`) rather than a `<Text>`. */
  underline?: true;
  /** The element in the file, and the source between its tags. */
  range: { from: number; to: number };
  inside: { from: number; to: number };
}

const PLAIN_VALUE = /^(?:"([^"\\{}<>\n]*)"|'([^'\\{}<>\n]*)'|\{\s*"([^"\\{}<>\n]*)"\s*\})$/;
const NO_TEXT: ReadonlySet<BlockKind> = new Set(["esm", "code"]);

/** Every `<Text tone size highlight>` of the components and every `<u>` outside code and
 *  imports, in file order, whose colour, size and highlight are written as plain strings
 *  (one given as code, or a spread, is the slide's code, not a hand edit). No `<Text>`
 *  when the file imports or defines a `Text` of its own. */
export function mdxTexts(doc: MdxDoc, src: string): MdxText[] {
  const ours = componentIsOurs(src, "Text");
  const out: MdxText[] = [];
  for (const b of doc.blocks) {
    if (NO_TEXT.has(b.kind)) continue;
    const re = /<(Text|u)[\s>]/g;
    const part = src.slice(b.from, b.to);
    for (let m = re.exec(part); m; m = re.exec(part)) {
      if (m[1] === "Text" && !ours) continue;
      const el = scanElementAt(src, b.from + m.index);
      if (!el || el.name !== m[1] || el.selfClosing || el.attrs.some((a) => a.name === null)) continue;
      if (el.name === "u") {
        if (el.attrs.length === 0) out.push({ tone: null, size: null, highlight: null, underline: true, range: { from: el.from, to: el.to }, inside: { from: el.childrenFrom, to: el.childrenTo } });
        continue;
      }
      const read = (name: "tone" | "size" | "highlight"): string | null | undefined => {
        const a = attrOf(el, name);
        if (!a) return null;
        const v = a.value ? PLAIN_VALUE.exec(src.slice(a.value.from, a.value.to)) : null;
        return v ? (v[1] ?? v[2] ?? v[3])! : undefined;
      };
      const tone = read("tone");
      const size = read("size");
      const highlight = read("highlight");
      // A step is a number in braces, as the editor writes it (`step={2}`).
      const sa = attrOf(el, "step");
      const sv = sa?.value ? /^\{\s*(-?\d{1,2})\s*\}$/.exec(src.slice(sa.value.from, sa.value.to)) : null;
      const step = !sa ? null : sv ? Number(sv[1]) : undefined;
      if (tone === undefined || size === undefined || highlight === undefined || step === undefined || (tone === null && size === null && highlight === null && !step)) continue;
      out.push({ tone, size, highlight, ...(step ? { step } : {}), range: { from: el.from, to: el.to }, inside: { from: el.childrenFrom, to: el.childrenTo } });
    }
  }
  return out;
}
