// Blocks of an MDX slide, read from the file itself, and moving or removing one of
// them by hand. The page names a block by its edit stamp (`data-lst-b` for a block
// at the top of the file, `data-lst-i` for a list item); the planner accepts the
// request only when the stamp's range is exactly one of the blocks it finds in the
// file, and works out the neighbour and the change from the file alone. A page that
// lies about a range gets a refusal, never a cut through the middle of something.
//
// The scan follows the MDX compiler's block rules closely enough for the ranges it
// stamps (tests compare the two): blank lines separate blocks, fenced code, ESM,
// JSX elements spanning lines, headings, lists with their items (nested lists
// included), quotes and paragraphs. Anything it cannot read the same way is simply
// not a block here, so it is refused. Pure, linear and browser-safe.

import { orderedSplices, splicesFit, type Splice } from "../splice";
import type { PlanContext, Refusal } from "./old-plan";

export type BlockKind = "paragraph" | "heading" | "list" | "item" | "quote" | "code" | "esm" | "jsx" | "rule" | "other";

export interface Block {
  kind: BlockKind;
  /** The block in the file: its first character to the end of its last line's content. */
  from: number;
  to: number;
  /** A list's items; an item's own blocks (a nested list). */
  children?: Block[];
  /** An item: where its content starts (after the marker and its spaces), and the
   *  marker itself (`-`, `*`, `+`, or a number with `.` or `)`). */
  content?: number;
  marker?: string;
}

interface Line {
  /** Offset of text[0] in the file. */
  at: number;
  text: string;
}

/** Bounds: a slide file is small; past these the scan gives up (nothing is a block). */
const MAX_SOURCE = 512 * 1024;
const MAX_DEPTH = 8;

const blankLine = (l: Line) => /^\s*$/.test(l.text);
const indentOf = (t: string) => /^ */.exec(t)![0].length;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const ESM = /^(?:import|export)\b/;
const JSX = /^ {0,3}<[A-Za-z_$>/]/;
const LIST = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;

function linesOf(source: string): Line[] {
  const out: Line[] = [];
  let at = 0;
  for (const text of source.split("\n")) {
    out.push({ at, text: text.endsWith("\r") ? text.slice(0, -1) : text });
    at += text.length + 1;
  }
  return out;
}

/** Where a line ends (trailing spaces count: the compiler's ranges include them). */
const endOf = (l: Line) => l.at + l.text.length;
const startOf = (l: Line) => l.at + indentOf(l.text);

/** A line that starts a block of its own (and so ends a paragraph). */
function interrupts(t: string): boolean {
  if (FENCE.test(t) || HEADING.test(t) || QUOTE.test(t) || RULE.test(t)) return true;
  const m = LIST.exec(t);
  // An ordered item interrupts a paragraph only when it starts at 1, and an empty one never.
  return !!m && m[3] !== "" && (!/^\d/.test(m[2]!) || /^1[.)]$/.test(m[2]!));
}

/**
 * Where a JSX element that starts at `start` ends (just past its last `>`), or -1
 * when its tags do not balance. Expressions in braces and strings in them are
 * skipped; text between tags is read as text.
 */
function jsxEnd(src: string, start: number, limit: number): number {
  let depth = 0;
  let i = start;
  while (i < limit) {
    const c = src[i]!;
    if (c === "{") {
      // An expression: skip to its matching brace, strings included.
      let d = 0;
      for (; i < limit; i++) {
        const x = src[i]!;
        if (x === '"' || x === "'" || x === "`") {
          const q = x;
          for (i++; i < limit && src[i] !== q; i++) if (src[i] === "\\") i++;
          continue;
        }
        if (x === "{") d++;
        else if (x === "}" && --d === 0) break;
      }
      if (i >= limit) return -1;
      i++;
      continue;
    }
    if (c === "<" && /[A-Za-z_$>/]/.test(src[i + 1] ?? "")) {
      const closing = src[i + 1] === "/";
      // Read the tag to its `>`, skipping attribute strings and expressions.
      let j = i + 1;
      let selfClosing = false;
      while (j < limit) {
        const x = src[j]!;
        if (x === '"' || x === "'") {
          const q = x;
          for (j++; j < limit && src[j] !== q; j++);
          j++;
          continue;
        }
        if (x === "{") {
          let d = 0;
          for (; j < limit; j++) {
            if (src[j] === "{") d++;
            else if (src[j] === "}" && --d === 0) break;
          }
          j++;
          continue;
        }
        if (x === ">") {
          selfClosing = src[j - 1] === "/";
          break;
        }
        j++;
      }
      if (j >= limit) return -1;
      if (closing) depth--;
      else if (!selfClosing) depth++;
      i = j + 1;
      if (depth < 0) return -1;
      if (depth === 0) return i;
      continue;
    }
    i++;
  }
  return -1;
}

/** Just past the brace that closes the one at `start`, strings skipped; -1 when it never closes. */
function exprEnd(src: string, start: number): number {
  let d = 0;
  for (let i = start; i < src.length; i++) {
    const x = src[i]!;
    if (x === '"' || x === "'" || x === "`") {
      for (i++; i < src.length && src[i] !== x; i++) if (src[i] === "\\") i++;
      continue;
    }
    if (x === "{") d++;
    else if (x === "}" && --d === 0) return i + 1;
  }
  return -1;
}

/** The blocks in `lines` (all at one level), in order. */
function scan(src: string, lines: Line[], level: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  const top = level === 0;
  while (i < lines.length) {
    const l = lines[i]!;
    const t = l.text;
    if (blankLine(l)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(t);
    if (fence) {
      const mark = fence[1]!;
      let j = i + 1;
      const close = new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}[ \\t]*$`);
      while (j < lines.length && !close.test(lines[j]!.text)) j++;
      const last = lines[Math.min(j, lines.length - 1)]!;
      out.push({ kind: "code", from: startOf(l), to: endOf(last) });
      i = j + 1;
      continue;
    }
    if (top && ESM.test(t)) {
      let j = i;
      while (j + 1 < lines.length && !blankLine(lines[j + 1]!)) j++;
      out.push({ kind: "esm", from: l.at, to: endOf(lines[j]!) });
      i = j + 1;
      continue;
    }
    if (HEADING.test(t)) {
      out.push({ kind: "heading", from: startOf(l), to: endOf(l) });
      i++;
      continue;
    }
    if (RULE.test(t)) {
      out.push({ kind: "rule", from: startOf(l), to: endOf(l) });
      i++;
      continue;
    }
    if (top && /^ {0,3}\{/.test(t)) {
      // An expression block: to its matching brace.
      const start = startOf(l);
      const end = exprEnd(src, start);
      let j = i;
      while (end >= 0 && j + 1 < lines.length && lines[j]!.at + lines[j]!.text.length < end) j++;
      if (end < 0) j = lines.length - 1;
      out.push({ kind: "other", from: start, to: end < 0 ? endOf(lines[j]!) : Math.max(end, endOf(lines[j]!)) });
      i = j + 1;
      continue;
    }
    if (JSX.test(t)) {
      const start = startOf(l);
      const limit = Math.min(src.length, (lines[lines.length - 1]!.at + lines[lines.length - 1]!.text.length));
      const end = top ? jsxEnd(src, start, limit) : -1;
      // The element must end its line; then it is a block of its own.
      let j = i;
      while (end >= 0 && j + 1 < lines.length && lines[j]!.at + lines[j]!.text.length < end) j++;
      if (end >= 0 && src.slice(end, lines[j]!.at + lines[j]!.text.length).trim() === "") {
        out.push({ kind: "jsx", from: start, to: end });
        i = j + 1;
        continue;
      }
      // Not a block JSX element as far as this scan can tell.
      let k = i;
      while (k + 1 < lines.length && !blankLine(lines[k + 1]!)) k++;
      out.push({ kind: "other", from: start, to: endOf(lines[k]!) });
      i = k + 1;
      continue;
    }
    if (QUOTE.test(t)) {
      let j = i;
      while (j + 1 < lines.length && !blankLine(lines[j + 1]!)) j++;
      out.push({ kind: "quote", from: startOf(l), to: endOf(lines[j]!) });
      i = j + 1;
      continue;
    }
    const lm = LIST.exec(t);
    if (lm) {
      const r = list(src, lines, i, level);
      out.push(r.block);
      i = r.next;
      continue;
    }
    // A paragraph: up to a blank line or a line that starts a block; a setext
    // underline makes it a heading.
    let j = i;
    let kind: BlockKind = "paragraph";
    while (j + 1 < lines.length) {
      const n = lines[j + 1]!;
      if (blankLine(n)) break;
      if (SETEXT.test(n.text)) {
        j++;
        kind = "heading";
        break;
      }
      if (interrupts(n.text)) break;
      j++;
    }
    out.push({ kind, from: startOf(l), to: endOf(lines[j]!) });
    i = j + 1;
  }
  return out;
}

/** A list starting at lines[i]: its items (each with its own blocks) and the line after it. */
function list(src: string, lines: Line[], i: number, level: number): { block: Block; next: number } {
  const first = LIST.exec(lines[i]!.text)!;
  const bullet = /^[-*+]$/.test(first[2]!);
  const same = (m: RegExpExecArray) => (bullet ? m[2] === first[2] : /^\d/.test(m[2]!) && m[2]!.slice(-1) === first[2]!.slice(-1));
  const base = first[1]!.length;
  const items: Block[] = [];
  let j = i;
  let end = i;
  while (j < lines.length) {
    const m = LIST.exec(lines[j]!.text);
    if (!m || m[1]!.length !== base || !same(m)) break;
    const l = lines[j]!;
    const markerAt = l.at + m[1]!.length;
    const spaces = m[3]!.length;
    // The content indent: past the marker and up to four spaces (more is code).
    const pad = spaces === 0 || spaces > 4 ? 1 : spaces;
    const contentCol = m[1]!.length + m[2]!.length + pad;
    const inner: Line[] = [{ at: l.at + Math.min(contentCol, l.text.length), text: l.text.slice(Math.min(contentCol, l.text.length)) }];
    let last = j;
    let k = j + 1;
    let gap = false;
    while (k < lines.length) {
      const n = lines[k]!;
      if (blankLine(n)) {
        gap = true;
        inner.push({ at: n.at, text: "" });
        k++;
        continue;
      }
      const ind = indentOf(n.text);
      if (ind >= contentCol) {
        inner.push({ at: n.at + contentCol, text: n.text.slice(contentCol) });
        last = k;
        gap = false;
        k++;
        continue;
      }
      // A lazy continuation line of the item's paragraph (no blank line before it).
      if (!gap && !interrupts(n.text) && !LIST.test(n.text) && !JSX.test(n.text)) {
        inner.push({ at: n.at, text: n.text });
        last = k;
        k++;
        continue;
      }
      break;
    }
    // Trailing blank lines are the list's, not the item's.
    inner.length = inner.length - (k - 1 - last);
    const children = level < MAX_DEPTH ? scan(src, inner, level + 1).filter((b) => b.kind === "list") : [];
    items.push({ kind: "item", from: markerAt, to: endOf(lines[last]!), content: l.at + Math.min(contentCol, l.text.length), marker: m[2]!, children });
    end = last;
    j = last + 1;
    // Blank lines between items keep the list going when another item follows.
    while (j < lines.length && blankLine(lines[j]!)) j++;
    const nm = j < lines.length ? LIST.exec(lines[j]!.text) : null;
    if (!nm || nm[1]!.length !== base || !same(nm)) break;
  }
  return { block: { kind: "list", from: items[0]!.from, to: items[items.length - 1]!.to, children: items }, next: end + 1 };
}

/** The top-level blocks of an MDX file, with lists' items. */
export function mdxBlocks(source: string): Block[] {
  if (source.length > MAX_SOURCE) return [];
  return scan(source, linesOf(source), 0);
}

/** A block as the page names it: its stamp's file and range, a top-level block or a list item. */
export interface BlockTarget {
  kind: "block" | "item";
  file: string;
  from: number;
  to: number;
}

export type BlockAction = "up" | "down" | "delete";

export type BlockPlanned =
  | { ok: true; file: string; splices: Splice[]; /** Where the block is after a move, to select it again. */ select?: { from: number; to: number } }
  | { ok: false; refusal: Refusal };

export const BLOCK_WORDS = {
  stale: "This slide changed since it was shown. Try again in a moment.",
  "not-on-slide": "This part is not in the slide's own file. Ask the assistant to change it.",
  edge: "This part cannot move further that way.",
  "next-to-code": "This part sits next to the slide's code. Ask the assistant to move it.",
  invalid: "This part cannot be changed by hand. Ask the assistant.",
} as const;

const no = (code: Refusal["code"], words: string): BlockPlanned => ({ ok: false, refusal: { code, words } });

/** Find a target among the blocks: its siblings and its place among them. */
function locate(blocks: Block[], t: BlockTarget): { siblings: Block[]; at: number; parent: Block | null } | null {
  if (t.kind === "block") {
    const at = blocks.findIndex((b) => b.from === t.from && b.to === t.to);
    return at >= 0 && blocks[at]!.kind !== "esm" && blocks[at]!.kind !== "code" ? { siblings: blocks, at, parent: null } : null;
  }
  const walk = (list: Block[]): { siblings: Block[]; at: number; parent: Block | null } | null => {
    for (const b of list) {
      if (b.kind === "list" && b.children) {
        const at = b.children.findIndex((c) => c.from === t.from && c.to === t.to);
        if (at >= 0) return { siblings: b.children, at, parent: b };
      }
      const hit = b.children ? walk(b.children) : null;
      if (hit) return hit;
    }
    return null;
  };
  return walk(blocks);
}

/** The offset where the line holding `at` starts. */
const lineStart = (src: string, at: number) => src.lastIndexOf("\n", at - 1) + 1;

/** Plan moving a block one place up or down, or removing it, on the slide's MDX file. */
export function planBlock(ctx: PlanContext, target: BlockTarget, action: BlockAction): BlockPlanned {
  const file = target.file;
  if (!file.endsWith(".mdx") || (file !== ctx.slide.file && !ctx.slide.uses.includes(file))) return no("not-on-slide", BLOCK_WORDS["not-on-slide"]);
  const src = ctx.read(file);
  if (src === null) return no("not-on-slide", BLOCK_WORDS["not-on-slide"]);
  const found = locate(mdxBlocks(src), target);
  if (!found) return no("stale", BLOCK_WORDS.stale);
  const { siblings, at } = found;
  const self = siblings[at]!;
  const splices: Splice[] = [];
  let select: { from: number; to: number } | undefined;

  if (action === "up" || action === "down") {
    const other = siblings[action === "up" ? at - 1 : at + 1];
    if (!other) return no("invalid", BLOCK_WORDS.edge);
    if (other.kind === "esm" || other.kind === "code" || other.kind === "other") return no("invalid", BLOCK_WORDS["next-to-code"]);
    const [a, b] = action === "up" ? [other, self] : [self, other];
    if (self.kind === "item") {
      // Items keep their markers where they are (a numbered list keeps counting);
      // only what follows the marker changes places. Content that runs over several
      // lines is indented for its marker, so the markers must be as wide.
      if (a.content === undefined || b.content === undefined) return no("invalid", BLOCK_WORDS.invalid);
      const multi = src.slice(a.content, a.to).includes("\n") || src.slice(b.content, b.to).includes("\n");
      if (multi && a.content - a.from !== b.content - b.from) return no("invalid", BLOCK_WORDS.invalid);
      const aText = src.slice(a.content, a.to);
      const bText = src.slice(b.content, b.to);
      const mid = src.slice(a.to, b.content);
      splices.push({ from: a.content, to: b.to, expect: src.slice(a.content, b.to), insert: bText + mid + aText });
      // The moved item now sits behind the other slot's marker.
      const slot = action === "up" ? a : b;
      const at = action === "up" ? a.from : a.content + bText.length + mid.length - (b.content - b.from);
      select = { from: at, to: at + (slot.content! - slot.from) + src.slice(self.content!, self.to).length };
    } else {
      const aText = src.slice(a.from, a.to);
      const bText = src.slice(b.from, b.to);
      const mid = src.slice(a.to, b.from);
      if (mid.trim() !== "") return no("invalid", BLOCK_WORDS.invalid);
      splices.push({ from: a.from, to: b.to, expect: src.slice(a.from, b.to), insert: bText + mid + aText });
      const at = action === "up" ? a.from : a.from + bText.length + mid.length;
      select = { from: at, to: at + (self.to - self.from) };
    }
  } else {
    const next = siblings[at + 1];
    const prev = siblings[at - 1];
    let from: number;
    let to: number;
    if (next) {
      // Up to the next sibling: it moves into this one's place, indentation included.
      from = self.from;
      to = next.from;
    } else if (prev) {
      from = prev.to;
      to = self.to;
    } else {
      // The only one: its whole line(s) go.
      from = lineStart(src, self.from);
      to = src[self.to] === "\n" ? self.to + 1 : self.to;
    }
    splices.push({ from, to, expect: src.slice(from, to), insert: "" });
    // A numbered list that loses its first item keeps its first number.
    if (self.kind === "item" && next && at === 0 && /^\d/.test(self.marker ?? "") && next.marker !== self.marker) {
      const num = self.marker!.slice(0, -1);
      const nextNum = next.marker!.slice(0, -1);
      splices.push({ from: next.from, to: next.from + nextNum.length, expect: nextNum, insert: num });
    }
  }
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return no("invalid", BLOCK_WORDS.invalid);
  return { ok: true, file, splices: sorted, ...(select !== undefined ? { select } : {}) };
}

/** What can be done with a block before the person asks: whether it can move up,
 *  move down, and be removed. Null when the planner does not know the block. */
export function blockOptions(ctx: PlanContext, target: BlockTarget): { up: boolean; down: boolean; remove: boolean } | null {
  const file = target.file;
  if (!file.endsWith(".mdx") || (file !== ctx.slide.file && !ctx.slide.uses.includes(file))) return null;
  const src = ctx.read(file);
  if (src === null) return null;
  const found = locate(mdxBlocks(src), target);
  if (!found) return null;
  const ok = (b: Block | undefined) => !!b && b.kind !== "esm" && b.kind !== "code" && b.kind !== "other";
  return { up: ok(found.siblings[found.at - 1]), down: ok(found.siblings[found.at + 1]), remove: true };
}
