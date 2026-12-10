// Which words of a walked slide come from which literal of its code, and how an edit of a
// text box's words goes back to one literal.
//
// The deck is built once more with the slide's literals marked (see `markSource`) and the
// slide read as the walk reads it. A text node of that build whose characters are exactly
// one marker and that literal's words comes from that literal; every other text node (a
// prop passed on, data, an expression, a literal shown twice) is computed. The walk's text
// boxes then get, per stretch of their words, the literal it comes from or none.
//
// An MDX slide is read the same way from a build with the compiler's edit stamps instead of
// markers: each text node of that build says where it sits in its file, and one whose
// source is its words verbatim comes from that span of the Markdown (see `mdx.ts`).
//
// On the way back, an edit patches one literal when its change falls within the words of
// one literal, and only then; anything else is reported with a reason, so nothing is
// guessed. Pure: no browser, no file.

import type { Capture, WalkNode, WalkText } from "../walk/types";
import { nodeIds } from "../walk/export";
import { marksIn, stripMarks, type Literal } from "./tsx";

/** The text nodes of a capture, in document order: their characters as the DOM holds them. */
export const textNodes = (cap: Capture): Array<{ entry: number; el: number; text: string; whiteSpace: string; transform: string; stamp?: string }> =>
  cap.inline.flatMap((x, entry) => (x.kind === "text" ? [{ entry, el: x.el, text: x.segs.map((s) => s.text).join(""), whiteSpace: x.style.whiteSpace, transform: x.style.transform, ...(x.stamp !== undefined ? { stamp: x.stamp } : {}) }] : []));

/** A text node's edit stamp read: its file, and its range with whether the source is its
 *  words verbatim, or `made` for a text node the compiler made up. Null when it does not read. */
export function parseStamp(stamp: string): { file: string; from: number; to: number; exact: boolean } | { file: string; made: true } | null {
  const cut = stamp.lastIndexOf("|");
  if (cut <= 0) return null;
  const file = stamp.slice(0, cut);
  const entry = stamp.slice(cut + 1);
  if (entry === "-") return { file, made: true };
  const m = /^(\d{1,9}),(\d{1,9}),([01])$/.exec(entry);
  if (!m) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return to < from ? null : { file, from, to, exact: m[3] === "1" };
}

/** Whether a capture comes from a build with edit stamps. */
export const stamped = (cap: Capture): boolean => cap.inline.some((x) => x.kind === "text" && x.stamp !== undefined);

/** Pairs of equal items, by the longest common subsequence: [index in a, index in b]. */
export function lcsPairs<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = eq(a[i]!, b[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i]!, b[j]!)) {
      out.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/** Why a text node's words trace to a literal or do not:
 *  - `literal`: exactly one literal's words, shown once, set as plain words (patchable);
 *  - `escaped` (MDX): its source is not its words verbatim (an escape or an entity);
 *  - `generated` (MDX): the compiler made the text up, so it has no place in the source;
 *  - `no-literal`: the marked build shows no marker in it: its words come from outside the
 *    slide's own literals (a prop passed on, data, an expression, an import, a component's own text);
 *  - `several`: it holds the words of more than one literal (a concatenation);
 *  - `reshaped`: one literal's marker, but not exactly its words (the code cut, joined or formatted them);
 *  - `repeated`: the literal shows more than once on the slide;
 *  - `white-space`: set with preserved white space (`pre`, `pre-wrap`, ...);
 *  - `text-transform`: a CSS case change other than uppercase;
 *  - `unpaired`: the marked build drew the slide's text differently, so the node pairs with nothing. */
export type NodeWhy = "literal" | "no-literal" | "several" | "reshaped" | "repeated" | "white-space" | "text-transform" | "unpaired" | "escaped" | "generated";

/** For each text node of the walk's capture, the literal its words come from (or null) and why.
 *  `marked` is the same slide's capture from the build with marked literals, or for an MDX
 *  slide from the build with edit stamps (only the slide's own file's stamps kept). */
export function tracedNodes(walk: Capture, marked: Capture, lits: readonly Literal[]): Array<{ lit: number | null; why: NodeWhy }> {
  if (stamped(marked)) return stampedNodes(walk, marked, lits);
  const w = textNodes(walk);
  const t = textNodes(marked);
  const shown = new Map<number, number>();
  for (const x of t) for (const n of marksIn(x.text)) shown.set(n, (shown.get(n) ?? 0) + 1);
  const out: Array<{ lit: number | null; why: NodeWhy }> = w.map(() => ({ lit: null, why: "unpaired" }));
  for (const [i, j] of lcsPairs(w, t, (a, b) => a.text === stripMarks(b.text))) {
    const x = t[j]!;
    const w_ = w[i]!;
    const marks = marksIn(x.text);
    const at = out[i]!;
    if (marks.length === 0) at.why = "no-literal";
    else if (marks.length > 1) at.why = "several";
    else {
      const n = marks[0]!;
      const lit = lits[n];
      if (!lit || stripMarks(x.text) !== lit.value) at.why = "reshaped";
      else if (shown.get(n) !== 1) at.why = "repeated";
      else if (!/^(normal|nowrap)$/.test(w_.whiteSpace)) at.why = "white-space";
      else if (!/^(none|uppercase)$/.test(w_.transform)) at.why = "text-transform";
      else out[i] = { lit: n, why: "literal" };
    }
  }
  return out;
}

/** The plain-words checks every traced node passes: its words set as they stand. */
const setAsWords = (n: { whiteSpace: string; transform: string }): NodeWhy | null =>
  !/^(normal|nowrap)$/.test(n.whiteSpace) ? "white-space" : !/^(none|uppercase)$/.test(n.transform) ? "text-transform" : null;

/** An MDX slide's text nodes against its spans: a node of the stamped build whose stamp
 *  names a span of the slide's file, verbatim, with the span's words, comes from it. Text
 *  without a stamp (a component's own words, a prop, an expression) is `no-literal`. */
function stampedNodes(walk: Capture, marked: Capture, lits: readonly Literal[]): Array<{ lit: number | null; why: NodeWhy }> {
  const w = textNodes(walk);
  const t = textNodes(marked);
  const byRange = new Map(lits.map((l) => [`${l.start},${l.end}`, l]));
  const shown = new Map<string, number>();
  for (const x of t) if (x.stamp !== undefined) shown.set(x.stamp, (shown.get(x.stamp) ?? 0) + 1);
  const out: Array<{ lit: number | null; why: NodeWhy }> = w.map(() => ({ lit: null, why: "unpaired" }));
  for (const [i, j] of lcsPairs(w, t, (a, b) => a.text === b.text)) {
    const x = t[j]!;
    const at = out[i]!;
    const st = x.stamp === undefined ? null : parseStamp(x.stamp);
    if (!st) at.why = "no-literal";
    else if ("made" in st) at.why = "generated";
    else if (!st.exact) at.why = "escaped";
    else {
      const lit = byRange.get(`${st.from},${st.to}`);
      if (!lit) at.why = "no-literal";
      else if (x.text !== lit.value) at.why = "reshaped";
      else if (shown.get(x.stamp!) !== 1) at.why = "repeated";
      else {
        const why = setAsWords(w[i]!);
        if (why) at.why = why;
        else out[i] = { lit: lit.n, why: "literal" };
      }
    }
  }
  return out;
}

/** For each text node of the walk's capture, the literal its words come from, or null. */
export const literalOfNodes = (walk: Capture, marked: Capture, lits: readonly Literal[]): Array<number | null> => tracedNodes(walk, marked, lits).map((x) => x.lit);

/** A stretch of a text box's words (offsets in its normalized words) and the literal it
 *  comes from (-1: computed). Words not covered by a stretch are the white space between
 *  two nodes. */
export type Seg = [start: number, end: number, lit: number];

/** Words compared as words: white space collapsed to single spaces, ends trimmed. */
export const normalize = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Words as `normalize` gives them, but white space holding a line break as one line break:
 *  the same length and offsets as `normalize`, with the lines told apart. */
export const byLines = (s: string): string => s.replace(/\s+/g, (m) => (/[\n\r\v\u2028\u2029]/.test(m) ? "\n" : " ")).trim();

/** The number of lines of a text box's words (paragraphs and line breaks). */
export const lineCount = (s: string): number => (byLines(s) ? byLines(s).split("\n").length : 0);

/** A walk text box's words: its paragraphs one per line, line breaks as they stand. */
export const boxText = (t: WalkText): string => t.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n");

/** Which text nodes form each text box: those whose nearest box-forming ancestor (an element
 *  some text box was made from) is the box's element. */
export function nodesOfBoxes(cap: Capture, boxes: readonly WalkText[]): Map<WalkText, number[]> {
  const byEl = new Map<number, WalkText>();
  for (const b of boxes) byEl.set(b.el, b);
  const out = new Map<WalkText, number[]>(boxes.map((b) => [b, []]));
  textNodes(cap).forEach((x, k) => {
    for (let at: number | null = x.el; at !== null; at = cap.els[at]?.parent ?? null) {
      const b = byEl.get(at);
      if (b) {
        out.get(b)!.push(k);
        return;
      }
    }
  });
  return out;
}

/** The stretches of a box's normalized words, from its text nodes in order (each with its
 *  literal or null). A node whose words are not the next words of the box (a list's marker)
 *  is skipped; null when the nodes do not spell the box's words. */
export function segmentsOf(text: string, nodes: ReadonlyArray<{ text: string; lit: number | null }>): Seg[] | null {
  const norm = normalize(text);
  const owner = new Array<number>(norm.length).fill(-1);
  // Non-space characters of the box, matched in order to the nodes' non-space characters.
  const dense: number[] = [];
  for (let i = 0; i < norm.length; i++) if (norm[i] !== " ") dense.push(i);
  let at = 0;
  nodes.forEach((nd, k) => {
    const flat = nd.text.replace(/\s+/g, "");
    if (!flat) return;
    const ahead = dense.slice(at, at + flat.length).map((i) => norm[i]).join("");
    if (ahead !== flat) return;
    for (let c = 0; c < flat.length; c++) owner[dense[at + c]!] = k;
    at += flat.length;
  });
  if (at !== dense.length) return null;
  // A space between two characters of one node is that node's.
  for (let i = 0; i < norm.length; i++) {
    if (norm[i] !== " ") continue;
    const before = owner[i - 1];
    const after = owner[i + 1];
    if (before !== undefined && before >= 0 && before === after) owner[i] = before;
  }
  const segs: Seg[] = [];
  let i = 0;
  while (i < norm.length) {
    const k = owner[i]!;
    if (k < 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < norm.length && owner[j] === k) j++;
    segs.push([i, j, nodes[k]!.lit ?? -1]);
    i = j;
  }
  return segs;
}

/** A text box of a walked slide: its item id, its words and their stretches. */
export interface BoxTrace {
  item: string;
  text: string;
  segs: Seg[];
}

/** The trace of every text box of a walked slide. `marked` null: the marked build could not
 *  be read, so every box is computed. */
export function traceBoxes(nodes: readonly WalkNode[], walk: Capture, marked: Capture | null, lits: readonly Literal[]): BoxTrace[] {
  const ids = nodeIds(nodes);
  const boxes = [...ids.keys()].filter((n): n is WalkText => n.kind === "text");
  const litOf = marked ? literalOfNodes(walk, marked, lits) : textNodes(walk).map(() => null);
  const nodesText = textNodes(walk);
  const members = nodesOfBoxes(walk, boxes);
  return boxes.map((b) => {
    const text = boxText(b);
    const segs = segmentsOf(text, members.get(b)!.map((k) => ({ text: nodesText[k]!.text, lit: litOf[k] ?? null })));
    // A box whose nodes do not spell its words is computed as a whole.
    const norm = normalize(text);
    return { item: ids.get(b)!, text, segs: segs ?? (norm ? [[0, norm.length, -1]] : []) };
  });
}

/** Why a slide's text is not traced at all: its file is neither code nor MDX (`not-code`),
 *  it carries no source (`no-source`), the marked or stamped build failed (`build`), or its
 *  code or Markdown has no words of its own (`no-literal`). Files of an earlier export may
 *  also say `mdx`: an MDX slide before MDX was traced. */
export type SlideWhy = "mdx" | "not-code" | "no-source" | "build" | "no-literal";

/** A text node of a walked slide's native text boxes, for a report of the tracing: its
 *  words and why they trace or do not (`box-unspelled`: the box's words are not its nodes'
 *  words in order, so the box is computed as a whole). */
export interface NodeStat {
  item: string;
  words: number;
  why: NodeWhy | SlideWhy | "box-unspelled";
}

const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** Per text node of the slide's native text boxes: its words and why it traces or does not.
 *  `untraced`: why the slide could not be traced at all (every node then has that reason). */
export function traceStats(nodes: readonly WalkNode[], walk: Capture, marked: Capture | null, lits: readonly Literal[], untraced?: SlideWhy): NodeStat[] {
  const ids = nodeIds(nodes);
  const boxes = [...ids.keys()].filter((n): n is WalkText => n.kind === "text");
  const nodesText = textNodes(walk);
  const traced = marked ? tracedNodes(walk, marked, lits) : null;
  const members = nodesOfBoxes(walk, boxes);
  return boxes.flatMap((b) => {
    const ks = members.get(b)!;
    // The nodes that spell the box's words (a list's marker node does not), by their stretches.
    const segs = segmentsOf(boxText(b), ks.map((k, i) => ({ text: nodesText[k]!.text, lit: i })));
    const used = segs ? ks.filter((_, i) => segs.some(([, , l]) => l === i)) : ks.filter((k) => wordCount(nodesText[k]!.text) > 0);
    return used.map((k): NodeStat => ({ item: ids.get(b)!, words: wordCount(nodesText[k]!.text), why: untraced ?? (!traced ? "build" : !segs ? "box-unspelled" : traced[k]!.why) }));
  });
}

// ---- edits back ----

/** What an edit of a box's words does to its source: which literal takes which words, or
 *  why none can. `across`: the change spans words from more than one place in the code;
 *  `computed`: its words come from a prop passed on, data or an expression; `empty`: every
 *  word of a literal was deleted; `segment`: the trace's stretch does not hold the
 *  literal's words (a trace that does not fit its source). */
export type PatchPlan = { lit: number; value: string } | { refuse: "across" | "computed" | "empty" | "segment" | "literal-index"; why: string };

/** The plan for an edit of a box's words: `before` and `after` are its words as written
 *  and as found; null when they are the same words. */
export function planPatch(before: string, after: string, segs: readonly Seg[], lits: readonly Literal[]): PatchPlan | null {
  const a = normalize(before);
  const b = normalize(after);
  if (a === b) return null;
  // Where the change is, found with the line breaks kept (offsets are those of the words
  // compared as words): a word added at the end of a line stays on that line rather than
  // sliding over the white space onto the next one.
  const aL = byLines(before);
  const bL = byLines(after);
  let p = 0;
  while (p < aL.length && p < bL.length && aL[p] === bL[p]) p++;
  let s = 0;
  while (s < aL.length - p && s < bL.length - p && aL[aL.length - 1 - s] === bL[bL.length - 1 - s]) s++;
  const from = p;
  const to = a.length - s;
  const segAt = (i: number) => segs.find(([x, y]) => i >= x && i < y);
  let seg: Seg | undefined;
  if (from < to) {
    seg = segAt(from);
    if (!seg || to > seg[1]) return { refuse: "across", why: "the change spans words from more than one place in the code" };
  } else {
    // An insertion: between two characters of one stretch, or at its edge beside white space
    // between nodes or the box's own start or end.
    const left = from > 0 ? segAt(from - 1) : undefined;
    const right = from < a.length ? segAt(from) : undefined;
    if (left && right && left !== right) return { refuse: "across", why: "the insertion sits between words from two places in the code" };
    seg = left ?? right;
    if (!seg) return { refuse: "across", why: "the insertion sits between words from two places in the code" };
  }
  const [x, y, lit] = seg;
  if (lit < 0) return { refuse: "computed", why: "its words come from a prop passed on, data or an expression, not from one literal" };
  const l = lits[lit];
  if (!l) return { refuse: "literal-index", why: "the trace names a literal the source does not have" };
  if (normalize(l.value) !== a.slice(x, y)) return { refuse: "segment", why: "the literal's words are not the words the box shows" };
  const words = b.slice(x, y + (b.length - a.length));
  if (!words.trim()) return { refuse: "empty", why: "every word of a literal was deleted" };
  const lead = /^\s*/.exec(l.value)![0];
  const trail = l.value.length > lead.length ? /\s*$/.exec(l.value)![0] : "";
  return { lit, value: `${lead}${words}${trail}` };
}
