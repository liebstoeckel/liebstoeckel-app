// The list changes of an MDX slide, printed: a block (`block.N`) or a list item
// (`block.N.item.M`) moved among its own siblings or taken out, and the list keys
// while an item's text is typed in (Enter cuts the item in two at the caret,
// Backspace at its start joins it to the item before, an empty one is taken out;
// Delete at its end joins the next one to it; Tab puts it under the item above, as
// the last item of a list inside that one, and Shift+Tab brings an item of such a
// list back out after the item it was under; Up and Down at its first or last line
// go on to the item above or below, at any depth).
// Neighbours that are code (an import, a code block, an expression) never trade places
// with a block. Items keep their markers where they are, so a numbered list keeps
// counting; a list that counts up (1, 2, 3) is numbered again after an item comes or
// goes, a list written `1. 1. 1.` stays as it is. Text moved onto a line of its own is
// escaped where it would start a heading, a list or a quote. Pure and browser-safe.

import { BLOCK_WORDS, type Block } from "../blocks";
import { applySplices, minimalSplice, orderedSplices, splicesFit, type Splice } from "../splice";
import { blockStartAt, esmWordsAt } from "./mdx-text";
import { MDX_WORDS, mdxListItems, mdxNodeAt, readMdx, type MdxDoc, type MdxNode } from "./read-mdx";
import { refuse, type OpPlanned, type OpSelection } from "./result";
import type { ListKey } from "./keys";


export const MDX_KEY_WORDS = {
  lines: "This bullet runs over more than one line, so Enter, Backspace and Delete cannot split or join it here. Ask the assistant.",
  marks: "Enter splits a bullet outside bold, italic, links and colours only. Move the caret, or ask the assistant.",
  nestLines: "This bullet or the one above runs over more than one line, so Tab and Shift+Tab cannot move it here. Ask the assistant.",
  first: "The first bullet has no bullet above it to go under.",
  nestMany: "The bullet above holds more than one list, so Tab cannot put this one under it. Ask the assistant.",
  outdentRest: "The bullets after this one are indented differently, so Shift+Tab cannot bring it out here. Ask the assistant.",
  joined: "These two bullets cannot be joined by hand. Ask the assistant.",
} as const;

/** The offset where the line holding `at` starts. */
const lineStart = (src: string, at: number) => src.lastIndexOf("\n", at - 1) + 1;

const ok = (src: string, splices: Splice[], selection: OpSelection | null): OpPlanned => {
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", BLOCK_WORDS.invalid);
  return { ok: true, splices: sorted, selection };
};

/** A block or item that is not code, by path. */
function movable(doc: MdxDoc, path: string): MdxNode | null {
  const n = typeof path === "string" && path.length <= 80 ? mdxNodeAt(doc, path) : undefined;
  if (!n || !n.item) return null;
  if (!n.path.includes(".item.") && (n.kind === "esm" || n.kind === "code")) return null;
  return n;
}

/** One place up or down among its siblings. */
function swap(src: string, doc: MdxDoc, node: MdxNode, dir: "up" | "down"): OpPlanned {
  const siblings = mdxListItems(doc, node.item!.list);
  const at = node.item!.index;
  const self = node.block;
  const other = siblings[dir === "up" ? at - 1 : at + 1]?.block;
  if (!other) return refuse("invalid", BLOCK_WORDS.edge);
  if (other.kind === "esm" || other.kind === "code" || other.kind === "other") return refuse("invalid", BLOCK_WORDS["next-to-code"]);
  const [a, b] = dir === "up" ? [other, self] : [self, other];
  const path = `${node.item!.list}.${dir === "up" ? at - 1 : at + 1}`;
  if (self.kind === "item") {
    // Items keep their markers where they are (a numbered list keeps counting); only
    // what follows the marker changes places. Content that runs over several lines is
    // indented for its marker, so the markers must be as wide.
    if (a.content === undefined || b.content === undefined) return refuse("invalid", BLOCK_WORDS.invalid);
    const multi = src.slice(a.content, a.to).includes("\n") || src.slice(b.content, b.to).includes("\n");
    if (multi && a.content - a.from !== b.content - b.from) return refuse("invalid", BLOCK_WORDS.invalid);
    const aText = src.slice(a.content, a.to);
    const bText = src.slice(b.content, b.to);
    const mid = src.slice(a.to, b.content);
    // The moved item now sits behind the other slot's marker.
    const slot = dir === "up" ? a : b;
    const from = dir === "up" ? a.from : a.content + bText.length + mid.length - (b.content - b.from);
    const to = from + (slot.content! - slot.from) + src.slice(self.content!, self.to).length;
    return ok(src, [{ from: a.content, to: b.to, expect: src.slice(a.content, b.to), insert: bText + mid + aText }], { path, at: { kind: "item", from, to } });
  }
  const aText = src.slice(a.from, a.to);
  const bText = src.slice(b.from, b.to);
  const mid = src.slice(a.to, b.from);
  if (mid.trim() !== "") return refuse("invalid", BLOCK_WORDS.invalid);
  const from = dir === "up" ? a.from : a.from + bText.length + mid.length;
  return ok(src, [{ from: a.from, to: b.to, expect: src.slice(a.from, b.to), insert: bText + mid + aText }], { path, at: { kind: "block", from, to: from + (self.to - self.from) } });
}

/** Plan moving a block or item to `index` of its own list (counted without it): one
 *  place at a time, as one change. */
export function planMdxMove(file: string, src: string, path: string, to: { list: string; index: number }): OpPlanned {
  let doc = readMdx(file, src);
  const node = movable(doc, path);
  if (!node) return refuse("stale", BLOCK_WORDS.stale);
  if (node.why === MDX_WORDS.layer) return refuse("code", node.why);
  if (!to || to.list !== node.item!.list || !Number.isInteger(to.index) || to.index < 0) return refuse("invalid", BLOCK_WORDS.invalid);
  const from = node.item!.index;
  if (to.index === from) return { ok: true, splices: [], selection: { path, at: { kind: node.kind === "item" ? "item" : "block", ...node.range } } };
  const dir = to.index < from ? "up" : "down";
  const steps = Math.abs(to.index - from);
  if (steps === 1) return swap(src, doc, node, dir);
  if (steps > 99) return refuse("invalid", BLOCK_WORDS.invalid);
  let text = src;
  let cur: MdxNode = node;
  let last: OpPlanned | null = null;
  for (let k = 0; k < steps; k++) {
    last = swap(text, doc, cur, dir);
    if (!last.ok) return last;
    const r = applySplices(text, last.splices);
    if (!r.ok) return refuse("invalid", BLOCK_WORDS.invalid);
    text = r.text;
    doc = readMdx(file, text);
    const next = mdxNodeAt(doc, last.selection!.path);
    if (!next) return refuse("invalid", BLOCK_WORDS.invalid);
    cur = next;
  }
  const one = minimalSplice(0, src, text);
  return { ok: true, splices: one ? [one] : [], selection: last!.ok ? last!.selection : null };
}

/** Plan taking a block or item out of its list. */
export function planMdxRemove(file: string, src: string, path: string): OpPlanned {
  const doc = readMdx(file, src);
  const node = movable(doc, path);
  if (!node) return refuse("stale", BLOCK_WORDS.stale);
  if (node.why === MDX_WORDS.layer) return refuse("code", node.why);
  const siblings = mdxListItems(doc, node.item!.list).map((n) => n.block);
  const at = node.item!.index;
  const self = node.block;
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
  const splices: Splice[] = [{ from, to, expect: src.slice(from, to), insert: "" }];
  // A numbered list that loses its first item keeps its first number.
  if (self.kind === "item" && next && at === 0 && /^\d/.test(self.marker ?? "") && next.marker !== self.marker) {
    const num = self.marker!.slice(0, -1);
    const nextNum = next.marker!.slice(0, -1);
    splices.push({ from: next.from, to: next.from + nextNum.length, expect: nextNum, insert: num });
  }
  return ok(src, splices, null);
}

// ---- the list keys ----

/**
 * What an item's one line of prose shows, and where in its source a cut between two
 * shown characters stays outside every mark: `cuts[i]` is that place before shown
 * character i (null: only inside a mark). Escapes and entities are one character
 * each. Null when the line holds anything else than prose and marks (JSX other than
 * `<Text>`, an expression, code, a picture).
 */
export function inlineCuts(s: string): { text: string; cuts: Array<number | null>; starts: number[] } | null {
  let text = "";
  const cuts: Array<number | null> = [];
  const starts: number[] = [];
  const open: string[] = [];
  const mark = (p: number) => {
    if (open.length === 0 && cuts[text.length] === undefined) cuts[text.length] = p;
  };
  const toggle = (m: string) => {
    if (open[open.length - 1] === m) open.pop();
    else open.push(m);
  };
  let p = 0;
  while (p < s.length) {
    mark(p);
    const c = s[p]!;
    if (c === "\\" && /[\\`*_{}[\]()#+\-.!<>~|=]/.test(s[p + 1] ?? "")) {
      starts.push(p);
      text += s[p + 1];
      p += 2;
      continue;
    }
    if (c === "&") {
      const m = /^&(nbsp|lt|gt|quot|amp|#39|#101|#105);/.exec(s.slice(p, p + 8));
      if (m) {
        starts.push(p);
        text += { nbsp: " ", lt: "<", gt: ">", quot: '"', amp: "&", "#39": "'", "#101": "e", "#105": "i" }[m[1]!];
        p += m[0].length;
        continue;
      }
    }
    if (c === "`" || c === "{" || c === "}" || (c === "!" && s[p + 1] === "[")) return null;
    if (c === "*" || c === "_" || c === "~") {
      const run = /^(\*+|_+|~+)/.exec(s.slice(p))![0];
      // An underscore inside a word is a character, not a mark.
      if (c === "_" && /[\p{L}\p{N}]/u.test(s[p - 1] ?? "") && /[\p{L}\p{N}]/u.test(s[p + run.length] ?? "")) {
        for (let k = 0; k < run.length; k++) {
          starts.push(p + k);
          text += "_";
        }
        p += run.length;
        continue;
      }
      if (run.length > 3) return null;
      if (run.length === 3) {
        toggle(c + c);
        toggle(c);
      } else toggle(c === "~" ? "~" : run);
      p += run.length;
      continue;
    }
    if (c === "[") {
      open.push("[");
      p++;
      continue;
    }
    if (c === "]") {
      const m = /^\]\(([^()\s]*)\)/.exec(s.slice(p));
      if (!m || open[open.length - 1] !== "[") return null;
      open.pop();
      p += m[0].length;
      continue;
    }
    if (c === "<") {
      const m = /^<Text(?:\s+[a-z]+="[^"<>{}]*")*\s*>/.exec(s.slice(p)) ?? /^<\/Text\s*>/.exec(s.slice(p));
      if (!m) return null;
      if (m[0].startsWith("</")) {
        if (open[open.length - 1] !== "<Text>") return null;
        open.pop();
      } else open.push("<Text>");
      p += m[0].length;
      continue;
    }
    starts.push(p);
    text += c;
    p++;
  }
  mark(p);
  if (open.length > 0) return null;
  for (let i = 0; i <= text.length; i++) if (cuts[i] === undefined) cuts[i] = null;
  return { text, cuts, starts };
}

/** An item that takes the list keys: one line of prose (marks allowed), no list
 *  inside it. */
function oneLine(src: string, n: MdxNode): { content: number; line: string; shown: NonNullable<ReturnType<typeof inlineCuts>> } | null {
  const b = n.block;
  if (b.kind !== "item" || b.content === undefined || (b.children?.length ?? 0) > 0) return null;
  const line = src.slice(b.content, b.to);
  if (line.includes("\n")) return null;
  const shown = inlineCuts(line);
  return shown ? { content: b.content, line, shown } : null;
}

/** Whether the text at [from, to) of the file (a stamp) is the text of a list item
 *  that takes the list keys: an item of a top-level list, or of a list inside an item
 *  (`nested`, which takes Shift+Tab too). */
export function mdxListTextAt(doc: MdxDoc, src: string, from: number, to: number): "item" | "nested" | null {
  let best: MdxNode | null = null;
  for (const n of doc.nodes) if (n.range.from <= from && to <= n.range.to && (!best || n.range.to - n.range.from <= best.range.to - best.range.from)) best = n;
  if (!best || best.kind !== "item" || !oneLine(src, best)) return null;
  return parentOf(best.item!.list) ? "nested" : "item";
}

/** The path of the item a list is inside (`block.2.item.1` for `block.2.item.1.item`),
 *  or null for a top-level list. */
function parentOf(list: string): string | null {
  const m = /^(.+\.item\.\d+)\.item$/.exec(list);
  return m ? m[1]! : null;
}

/** A line's source that starts a heading, a list or a quote, escaped as prose; one
 *  that starts with `import` or `export` gets its first letter as a character
 *  reference (as typed text does), so the item's text reads as prose. */
function escapeStart(line: string): string {
  if (esmWordsAt(line)[0] === 0) return `${line[0] === "i" ? "&#105;" : "&#101;"}${line.slice(1)}`;
  const at = blockStartAt(line);
  return at < 0 ? line : `${line.slice(0, at)}\\${line.slice(at)}`;
}

/** The items of a numbered list that counts up (1, 2, 3 from its first number), or
 *  null when it does not. */
function counting(items: Block[]): number | null {
  const nums = items.map((b) => (b.marker && /^\d/.test(b.marker) ? Number(b.marker.slice(0, -1)) : NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums.every((n, i) => n === nums[0]! + i) ? nums[0]! : null;
}

/** Splices that number a counting list's items from `first`, those from `start` on
 *  getting `shift` added (an item came or went before them). */
function renumber(src: string, items: Block[], start: number, shift: number, first: number): Splice[] {
  const out: Splice[] = [];
  for (let k = start; k < items.length; k++) {
    const b = items[k]!;
    const num = b.marker!.slice(0, -1);
    const want = String(first + k + shift);
    if (num !== want) out.push({ from: b.from, to: b.from + num.length, expect: num, insert: want });
  }
  return out;
}

/** A list key's plan; `quiet`: nothing to say (Backspace at the start of the first
 *  item). */
export type MdxKeyPlanned = OpPlanned | { ok: false; code: "quiet"; words: null };

/** Plan a list key in the text of the item at `path`, the caret at `at` (characters
 *  of the item as it shows). */
export function planMdxListKey(file: string, src: string, path: string, key: ListKey, at: number): MdxKeyPlanned {
  const doc = readMdx(file, src);
  const node = typeof path === "string" ? mdxNodeAt(doc, path) : undefined;
  if (!node || node.kind !== "item" || !node.item) return refuse("stale", BLOCK_WORDS.stale);
  const quiet: MdxKeyPlanned = { ok: false, code: "quiet", words: null };
  if (key === "up" || key === "down") return moveTo(src, doc, node, key);
  if (key === "joinNext") {
    // Delete at the end of an item: the next one joins it, as Backspace at its start would.
    const next = mdxNodeAt(doc, `${node.item.list}.${node.item.index + 1}`);
    return next ? planMdxListKey(file, src, next.path, "join", 0) : quiet;
  }
  if (key === "indent" || key === "outdent") return nest(file, src, doc, node, key, at);
  const me = oneLine(src, node);
  if (!me) return refuse("invalid", MDX_KEY_WORDS.lines);
  const list = node.item.list;
  const items = mdxListItems(doc, list).map((n) => n.block);
  const i = node.item.index;
  const self = node.block;
  const first = counting(items);
  const indent = src.slice(lineStart(src, self.from), self.from);
  const loose = items.length > 1 && items.slice(1).some((b, k) => src.slice(items[k]!.to, b.from).includes("\n\n"));
  const gap = loose ? "\n\n" : "\n";
  const markerAt = (k: number) => (first === null ? self.marker! : `${first + k}${self.marker!.slice(-1)}`);
  const pad = src.slice(self.from + self.marker!.length, me.content);
  /** The change, and the item to type in afterwards with the caret there. */
  const done = (splices: Splice[], target: string, caret: { from: number; to: number }): MdxKeyPlanned => {
    const sorted = orderedSplices(splices);
    if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", BLOCK_WORDS.invalid);
    const r = applySplices(src, sorted);
    if (!r.ok) return refuse("invalid", BLOCK_WORDS.invalid);
    const after = readMdx(file, r.text);
    const n = mdxNodeAt(after, target);
    const line = n ? oneLine(r.text, n) : null;
    if (!n || !line) return refuse("invalid", BLOCK_WORDS.invalid);
    return { ok: true, splices: sorted, selection: { path: target, at: { kind: "item", ...n.range }, text: { ...caret, expect: line.shown.text } } };
  };

  if (key === "split") {
    if (!Number.isInteger(at) || at < 0 || at > me.shown.text.length) return refuse("invalid", BLOCK_WORDS.invalid);
    const cut = me.shown.cuts[at];
    if (cut === null || cut === undefined) return refuse("invalid", MDX_KEY_WORDS.marks);
    const head = me.line.slice(0, cut).replace(/[ \t]+$/, "");
    const tail = me.line.slice(cut).replace(/^[ \t]+/, "");
    const blank = (s: string) => (inlineCuts(s)?.text ?? s).trim() === "";
    // An empty item shows nothing the page could put a caret into: it holds a
    // no-break space, selected, so typing replaces it.
    const EMPTY = "&nbsp;";
    if (blank(head) && !blank(tail)) {
      // At the start of a text: an empty item goes in before it.
      const line = `${indent}${markerAt(i)}${pad}${EMPTY}${gap}`;
      const splices: Splice[] = [{ from: lineStart(src, self.from), to: lineStart(src, self.from), expect: "", insert: line }];
      if (first !== null) splices.push(...renumber(src, items, i, 1, first));
      return done(splices, `${list}.${i + 1}`, { from: 0, to: 0 });
    }
    const rest = blank(tail) ? EMPTY : escapeStart(tail);
    const splices: Splice[] = [];
    if (head !== me.line) splices.push({ from: me.content, to: self.to, expect: me.line, insert: head });
    splices.push({ from: self.to, to: self.to, expect: "", insert: `${gap}${indent}${markerAt(i + 1)}${pad}${rest}` });
    if (first !== null) splices.push(...renumber(src, items, i + 1, 1, first));
    return done(splices, `${list}.${i + 1}`, blank(tail) ? { from: 0, to: 1 } : { from: 0, to: 0 });
  }

  // join: Backspace at the start of the item.
  if (i === 0) return quiet;
  const prevNode = mdxNodeAt(doc, `${list}.${i - 1}`);
  const prev = prevNode ? oneLine(src, prevNode) : null;
  if (!prevNode || !prev) return refuse("invalid", MDX_KEY_WORDS.lines);
  const empty = me.shown.text.trim() === "";
  const prevText = prev.shown.text.trim() === "" ? "" : prev.line;
  let joined = empty ? prev.line : prevText + me.line;
  // The same mark on both sides of the seam (`**One**` and `**Two**`) becomes one.
  if (!empty && prevText && !inlineCuts(joined)) {
    const m = ["***", "**", "*", "___", "__", "_", "~~", "~"].find((k) => prevText.endsWith(k) && me.line.startsWith(k));
    if (m) joined = prevText.slice(0, -m.length) + me.line.slice(m.length);
  }
  const shown = inlineCuts(joined);
  // Read back: the two texts as one must show as the two did (marks that meet can merge).
  if (!shown || shown.text !== (empty ? prev.shown.text : (prevText ? prev.shown.text : "") + me.shown.text)) return refuse("invalid", MDX_KEY_WORDS.joined);
  const splices: Splice[] = [];
  if (joined !== prev.line) splices.push({ from: prev.content, to: prevNode.block.to, expect: prev.line, insert: joined });
  splices.push({ from: prevNode.block.to, to: self.to, expect: src.slice(prevNode.block.to, self.to), insert: "" });
  if (first !== null) splices.push(...renumber(src, items, i + 1, -1, first));
  const caret = prevText ? prev.shown.text.length : 0;
  return done(splices, `${list}.${i - 1}`, { from: caret, to: caret });
}

/** The items of the top-level list an item is in, at every depth, in reading order. */
function itemsAround(doc: MdxDoc, node: MdxNode): MdxNode[] {
  const top = /^(block\.\d+\.item)\./.exec(node.path)?.[1];
  if (!top) return [];
  return doc.nodes.filter((n) => n.kind === "item" && n.path.startsWith(`${top}.`)).sort((a, b) => a.range.from - b.range.from);
}

/** What an item's first line shows (the line its marker is on), or null when that line
 *  is not prose and marks. */
function firstShown(src: string, n: MdxNode): string | null {
  const b = n.block;
  if (b.kind !== "item" || b.content === undefined) return null;
  const end = src.indexOf("\n", b.content);
  return inlineCuts(src.slice(b.content, end < 0 || end > b.to ? b.to : end))?.text ?? null;
}

/** Up or Down at an item's first or last line: the item above or below (at any depth)
 *  with the caret at the end or the start of its first line. Nothing when there is
 *  none, or its first line is not prose. */
function moveTo(src: string, doc: MdxDoc, node: MdxNode, key: "up" | "down"): MdxKeyPlanned {
  const all = itemsAround(doc, node);
  const here = all.findIndex((n) => n.path === node.path);
  const to = here < 0 ? undefined : all[here + (key === "down" ? 1 : -1)];
  const shown = to ? firstShown(src, to) : null;
  if (!to || shown === null) return { ok: false, code: "quiet", words: null };
  const caret = key === "down" ? 0 : shown.length;
  return { ok: true, splices: [], selection: { path: to.path, at: { kind: "item", ...to.range }, text: { from: caret, to: caret, expect: shown } } };
}

/** The marker a new item of a list gets after `items`: the next number of a list that
 *  counts up, else the last item's marker. */
function nextMarker(items: Block[]): string {
  const last = items[items.length - 1]!;
  const first = counting(items);
  return first === null ? last.marker! : `${first + items.length}${last.marker!.slice(-1)}`;
}

/**
 * Tab: the item goes under the item above it, as the last item of the list inside that
 * one (a new list there, as wide as that item's own text is indented, its marker the
 * same kind as the item's: a bullet stays a bullet, a number starts at 1). Shift+Tab:
 * an item of a list inside another item comes back out after it; the items after it in
 * its list stay under it, as its own list. Only for items of one line of prose, and the
 * item above with one line of its own; the text and the caret stay as they are.
 */
function nest(file: string, src: string, doc: MdxDoc, node: MdxNode, key: "indent" | "outdent", at: number): MdxKeyPlanned {
  const me = oneLine(src, node);
  if (!me) return refuse("invalid", MDX_KEY_WORDS.nestLines);
  if (!Number.isInteger(at) || at < 0 || at > me.shown.text.length) return refuse("invalid", BLOCK_WORDS.invalid);
  const list = node.item!.list;
  const items = mdxListItems(doc, list).map((n) => n.block);
  const i = node.item!.index;
  const self = node.block;
  const first = counting(items);
  const pad = src.slice(self.from + self.marker!.length, me.content);
  const lineAt = lineStart(src, self.from);
  const done = (splices: Splice[], target: string): MdxKeyPlanned => {
    const sorted = orderedSplices(splices);
    if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", BLOCK_WORDS.invalid);
    const r = applySplices(src, sorted);
    if (!r.ok) return refuse("invalid", BLOCK_WORDS.invalid);
    const n = mdxNodeAt(readMdx(file, r.text), target);
    // Read back: the item is where it should be, showing what it showed (an item that
    // came out keeps the items after it under it).
    if (!n || firstShown(r.text, n) !== me.shown.text) return refuse("invalid", MDX_KEY_WORDS.nestLines);
    return { ok: true, splices: sorted, selection: { path: target, at: { kind: "item", ...n.range }, text: { from: at, to: at, expect: me.shown.text } } };
  };

  if (key === "indent") {
    if (i === 0) return refuse("invalid", MDX_KEY_WORDS.first);
    const prevNode = mdxNodeAt(doc, `${list}.${i - 1}`);
    if (!prevNode) return refuse("stale", BLOCK_WORDS.stale);
    const prev = prevNode.block;
    if (prev.content === undefined) return refuse("invalid", MDX_KEY_WORDS.nestLines);
    const inner = prev.children ?? [];
    if (inner.length > 1) return refuse("invalid", MDX_KEY_WORDS.nestMany);
    // The item above is one line of its own (a list of its own under it may follow).
    const prevEnd = inner.length ? lineStart(src, inner[0]!.from) - 1 : prev.to;
    if (src.slice(prev.content, prevEnd).includes("\n")) return refuse("invalid", MDX_KEY_WORDS.nestLines);
    const sub = inner[0]?.children ?? [];
    const indent = sub.length ? src.slice(lineStart(src, sub[0]!.from), sub[0]!.from) : " ".repeat(prev.content - lineStart(src, prev.from));
    const marker = sub.length ? nextMarker(sub) : /^\d/.test(self.marker!) ? `1${self.marker!.slice(-1)}` : self.marker!;
    // The item's line (with the gap before it) goes; it comes back as the last line
    // under the item above.
    const splices: Splice[] = [{ from: prev.to, to: self.to, expect: src.slice(prev.to, self.to), insert: `\n${indent}${marker}${pad}${me.line}` }];
    if (first !== null) splices.push(...renumber(src, items, i + 1, -1, first));
    return done(splices, `${prevNode.path}.item.${sub.length}`);
  }

  // outdent
  const parentPath = parentOf(list);
  if (!parentPath) return { ok: false, code: "quiet", words: null };
  const parentNode = mdxNodeAt(doc, parentPath);
  if (!parentNode || !parentNode.item) return refuse("stale", BLOCK_WORDS.stale);
  const parent = parentNode.block;
  const outer = mdxListItems(doc, parentNode.item.list).map((n) => n.block);
  const j = parentNode.item.index;
  const outerFirst = counting(outer);
  const outerIndent = src.slice(lineStart(src, parent.from), parent.from);
  const marker = outerFirst === null ? parent.marker! : `${outerFirst + j + 1}${parent.marker!.slice(-1)}`;
  const prefix = `${outerIndent}${marker}${pad}`;
  const rest = items.slice(i + 1);
  // The items after it stay where they are and become its own list: they must be
  // indented as far as its text now starts.
  if (rest.length && src.slice(lineStart(src, rest[0]!.from), rest[0]!.from).length !== prefix.length) return refuse("invalid", MDX_KEY_WORDS.outdentRest);
  const splices: Splice[] = [{ from: lineAt, to: me.content, expect: src.slice(lineAt, me.content), insert: prefix }];
  if (first !== null && rest.length) splices.push(...renumber(src, items, i + 1, -(i + 1), first));
  if (outerFirst !== null) splices.push(...renumber(src, outer, j + 1, 1, outerFirst));
  return done(splices, `${parentNode.item.list}.${j + 1}`);
}
