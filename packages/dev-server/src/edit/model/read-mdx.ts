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
// where an editor checks it. Pure and browser-safe.

import { mdxBlocks, type Block, type BlockKind } from "../blocks";
import { namedImports } from "../components";
import { attrOf, scanElementAt, type JsxElement } from "../jsx-scan";

export const MDX_WORDS = {
  code: "This is the slide's code. Ask the assistant to change it.",
  unread: "This part is written in a way that cannot be changed by hand. Ask the assistant.",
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

/** Whether `<Box>` in this MDX file is the components' Box, not one the file imports
 *  or defines. */
export function boxIsOurs(src: string): boolean {
  if (namedImports(src).some((b) => b.local === "Box")) return false;
  return !/^(?:import|export)\b[^\n]*\bBox\b/m.test(src) && !/^(?:export\s+)?(?:const|let|var|function|class)\s+Box\b/m.test(src);
}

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
    if (b.kind === "jsx" && ours) {
      const el = scanElementAt(src, b.from);
      if (el && el.name === "Box" && el.to === b.to) node.box = boxNumbers(src, el);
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
