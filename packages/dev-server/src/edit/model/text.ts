// The text ops of a layout slide: `text` (the whole text of a part as typed; marks
// on the characters that stay keep their marks) and `mark` (bold, italic, strike,
// underline, a link, a brand colour, a size or a highlight over a range of it, in
// characters as shown). The
// layouts of @liebstoeckel/components render their text props with a small inline
// markup (`**bold**`, `[word]{tone=accent}`, `[text](https://...)`), so both are a
// change inside one string of the slide's own file: the string the path names, read
// back after writing to check it renders as meant, written inside its quotes and
// escaped for JavaScript and for the markup. Only strings in a layout's text props,
// never code. Pure and browser-safe.

import { highlightOf, parseRich, plainText, serialiseRich, stepOf, stepPx, TEXT_SIZE_PX, TEXT_SIZES, toneOf, type CharMarks, type Mark, type RichRun, type TextSize } from "@liebstoeckel/components/markup";
import { quoteString } from "../literal-value";
import { layoutElement, layoutStrings, MAX_RICH, SAFE_HREF, type RichString } from "../rich";
import { applySplices, diffSplices, minimalSplice } from "../splice";
import { nodeAt, readSlide, type SlideDoc } from "./read";
import { finish, OP_WORDS, refuse, type OpPlanned } from "./result";
import type { TextAt } from "./mdx-text";

/** A change to a layout text: new text, or a mark, a link or a colour, size or
 *  highlight over [a, b) of it (`on` false, `href` null and a style set to null take
 *  one off). */
export type RichChange =
  /** `range`: the part [from, to) of the text the change started from (UTF-16 units)
   *  that the person replaced, as the page saw it; used instead of the guess from the
   *  common start and end when it fits `now`. */
  | { op: "text"; now: string; range?: ReplacedRange }
  | { op: "mark"; a: number; b: number; mark: Mark; on: boolean }
  | { op: "link"; a: number; b: number; href: string | null }
  | { op: "style"; a: number; b: number; tone?: string | null; size?: string | null; highlight?: string | null }
  /** [a, b) one step larger (1) or smaller (-1), each character from its own size;
   *  `own`: the text's size without a size of its own, in canvas pixels, as the page
   *  showed it (what a fixed size is turned into steps from). */
  | { op: "step"; a: number; b: number; by: 1 | -1; own: number | null }
  /** The size taken off [a, b): its fixed size and its steps. */
  | { op: "unsize"; a: number; b: number }
  /** [a, b) replaced by marked text (a paste): its marks are its own, none inherited. */
  | { op: "splice"; a: number; b: number; markup: string };

type Chars = { ch: string; marks: CharMarks }[];

/** A stretch of a text, [from, to) in UTF-16 units. */
export type ReplacedRange = { from: number; to: number };

/** The replaced stretch a page sent with a typed text, when it fits: whole numbers
 *  inside the text it started from (`base`), on character boundaries (`units`, each
 *  character's start), and `now` is the base with only that stretch replaced. Anything
 *  else is not used (the change falls back to the guess), so a wrong range can only
 *  pick which marks the same characters keep. */
export function replacedRange(base: string, now: string, range: unknown, units: readonly number[]): ReplacedRange | null {
  const r = range && typeof range === "object" ? (range as Record<string, unknown>) : null;
  if (!r || !Number.isInteger(r.from) || !Number.isInteger(r.to)) return null;
  const from = r.from as number;
  const to = r.to as number;
  if (from < 0 || from > to || to > base.length || !units.includes(from) || !units.includes(to)) return null;
  const tail = base.length - to;
  if (now.length < from + tail) return null;
  const sp = (x: string) => x.replace(/\u00a0/g, " ");
  if (sp(now.slice(0, from)) !== sp(base.slice(0, from)) || sp(now.slice(now.length - tail)) !== sp(base.slice(to))) return null;
  // Never between the two halves of a character outside the basic plane.
  const cut = now.length - tail;
  if ((from > 0 && /[\udc00-\udfff]/.test(now[from] ?? "")) || (cut > from && cut < now.length && /[\udc00-\udfff]/.test(now[cut]!))) return null;
  return { from, to };
}

const charsOf = (runs: readonly RichRun[]): Chars => runs.flatMap((r) => Array.from(r.text, (ch) => ({ ch, marks: r.marks })));
function runsOf(chars: Chars): RichRun[] {
  const runs: RichRun[] = [];
  for (const c of chars) {
    const last = runs[runs.length - 1];
    if (last && JSON.stringify(last.marks) === JSON.stringify(c.marks)) last.text += c.ch;
    else runs.push({ text: c.ch, marks: c.marks });
  }
  return runs;
}

const KEYS = ["bold", "italic", "strike", "underline", "href", "tone", "size", "highlight", "step"] as const;
const MARKS: readonly string[] = ["bold", "italic", "strike", "underline"];
const STYLES = ["tone", "size", "highlight"] as const;
/** A style's value: one of its closed set, or null (take it off). */
const styleOk = (k: (typeof STYLES)[number], v: unknown): boolean =>
  v === null || (k === "tone" ? toneOf(v) !== null : k === "highlight" ? highlightOf(v) !== null : typeof v === "string" && (TEXT_SIZES as readonly string[]).includes(v));
function clean(m: CharMarks): CharMarks {
  const out: CharMarks = {};
  for (const k of KEYS) if (m[k] !== undefined && m[k] !== false) (out as Record<string, unknown>)[k] = m[k];
  return out;
}

/** The marks of a character one step larger (`by` 1) or smaller (-1): its step moved
 *  by one; a fixed size (`size="lg"`) turned into the first step past the size it shows
 *  now, from `own` (the size the text has without a size of its own), and taken off.
 *  "limit": it is as large (or small) as a step goes; "unseen": a fixed size, and the
 *  page has not said the text's own size. */
export function stepMarks(m: CharMarks, by: 1 | -1, own: number | null): CharMarks | "limit" | "unseen" {
  const cur = stepOf(m.step) ?? 0;
  let next: number;
  if (!m.size || !Object.hasOwn(TEXT_SIZE_PX, m.size)) next = cur + by;
  else {
    if (own === null) return "unseen";
    const shows = stepPx(TEXT_SIZE_PX[m.size as TextSize], cur);
    // The first step whose size is past what the words show now.
    if (by > 0) for (next = -4; next <= 8 && stepPx(own, next) <= shows; ) next++;
    else for (next = 8; next >= -4 && stepPx(own, next) >= shows; ) next--;
  }
  if (next < -4 || next > 8) return "limit";
  const out: CharMarks = { ...m };
  delete out.size;
  if (next === 0) delete out.step;
  else out.step = next as CharMarks["step"];
  return out;
}

/** Why a change to a text's characters cannot be made. */
export type RichWhy = "invalid" | "cannot-write" | "limit" | "unseen";

/** A change applied to a string's value: the new value, or why it cannot be made. */
export function applyRich(value: string, change: RichChange): { ok: true; value: string } | { ok: false; why: RichWhy } {
  const chars = charsOf(parseRich(value)).map((c) => ({ ch: c.ch, marks: clean(c.marks) }));
  // Offsets count UTF-16 units as the page does; a mark must not split a character.
  const units: number[] = [];
  let u = 0;
  for (const c of chars) {
    units.push(u);
    u += c.ch.length;
  }
  units.push(u);
  const plain = chars.map((c) => c.ch).join("");
  let next: Chars;
  if (change.op === "text") {
    const now = typeof change.now === "string" ? change.now.replace(/\u00a0/g, " ") : null;
    if (now === null || now.length > MAX_RICH || /[\n\r\u2028\u2029]/.test(now)) return { ok: false, why: "invalid" };
    const range = change.range !== undefined ? replacedRange(plain, now, change.range, units) : null;
    if (range) {
      // What the person replaced, as the page saw it: the characters typed over a
      // selection take the marks of the first one they replace (as a slide editor does),
      // typed at a caret the marks of the character before it (after it at the start);
      // never a link. Marks wholly inside the replaced stretch go with it.
      const ai = units.indexOf(range.from);
      const bi = units.indexOf(range.to);
      const inherit = { ...((bi > ai ? chars[ai]?.marks : (chars[ai - 1]?.marks ?? chars[ai]?.marks)) ?? {}) };
      delete inherit.href;
      const typed = Array.from(now.slice(range.from, now.length - (plain.length - range.to))).map((ch) => ({ ch, marks: inherit }));
      next = [...chars.slice(0, ai), ...typed, ...chars.slice(bi)];
    } else {
      const after = Array.from(now);
      const before = chars.map((c) => c.ch);
      let pre = 0;
      while (pre < before.length && pre < after.length && before[pre] === after[pre]) pre++;
      let suf = 0;
      while (suf < before.length - pre && suf < after.length - pre && before[before.length - 1 - suf] === after[after.length - 1 - suf]) suf++;
      // Typed characters take the marks of the character before them (after them at
      // the start), never its link.
      const inherit = { ...(chars[pre - 1]?.marks ?? chars[pre]?.marks ?? {}) };
      delete inherit.href;
      const typed = after.slice(pre, after.length - suf).map((ch) => ({ ch, marks: inherit }));
      next = [...chars.slice(0, pre), ...typed, ...chars.slice(chars.length - suf)];
    }
  } else if (change.op === "splice") {
    const ai = units.indexOf(change.a);
    const bi = units.indexOf(change.b);
    if (typeof change.markup !== "string" || change.markup.length > MAX_RICH || ai < 0 || bi < ai) return { ok: false, why: "invalid" };
    const put = charsOf(parseRich(change.markup)).map((c) => ({ ch: c.ch, marks: clean(c.marks) }));
    if (put.some((c) => /[\n\r\u2028\u2029]/.test(c.ch))) return { ok: false, why: "invalid" };
    next = [...chars.slice(0, ai), ...put, ...chars.slice(bi)];
  } else {
    const { a, b } = change;
    const ai = units.indexOf(a);
    const bi = units.indexOf(b);
    if (!Number.isInteger(a) || !Number.isInteger(b) || ai < 0 || bi < 0 || bi <= ai) return { ok: false, why: "invalid" };
    // A mark holds text, not only the spaces at its edges.
    const inner = plain.slice(a, b);
    if (!inner.trim()) return { ok: false, why: "invalid" };
    if (change.op === "mark" && !MARKS.includes(change.mark)) return { ok: false, why: "invalid" };
    if (change.op === "link" && change.href !== null && (typeof change.href !== "string" || change.href.length > 2000 || !SAFE_HREF.test(change.href))) return { ok: false, why: "invalid" };
    if (change.op === "style") {
      const given = STYLES.filter((k) => change[k] !== undefined);
      if (given.length === 0 || given.some((k) => !styleOk(k, change[k]))) return { ok: false, why: "invalid" };
    }
    if (change.op === "step") {
      if ((change.by !== 1 && change.by !== -1) || (change.own !== null && !(typeof change.own === "number" && Number.isFinite(change.own) && change.own > 0 && change.own <= 10_000))) return { ok: false, why: "invalid" };
      // Each character from its own size; one that is as large (or small) as a step
      // goes keeps it, and the change is refused only when none of them moves.
      const stepped = chars.map((c, i) => (i < ai || i >= bi ? c : { ch: c.ch, marks: stepMarks(c.marks, change.by, change.own) }));
      // A fixed size the page gave no size for is never guessed at.
      if (stepped.some((c) => c.marks === "unseen")) return { ok: false, why: "unseen" };
      if (!stepped.some((c, i) => i >= ai && i < bi && typeof c.marks !== "string")) return { ok: false, why: "limit" };
      next = stepped.map((c, i) => (typeof c.marks === "string" ? chars[i]! : (c as Chars[number])));
    } else
    next = chars.map((c, i) => {
      if (i < ai || i >= bi) return c;
      const m: CharMarks = { ...c.marks };
      if (change.op === "mark") {
        if (change.on) m[change.mark] = true;
        else delete m[change.mark];
      } else if (change.op === "unsize") {
        delete m.size;
        delete m.step;
      } else if (change.op === "link") {
        if (change.href === null) delete m.href;
        else m.href = change.href;
      } else {
        for (const k of STYLES) {
          const v = change[k];
          if (v === undefined) continue;
          if (v === null) delete m[k];
          else (m as Record<string, unknown>)[k] = v;
        }
      }
      return { ch: c.ch, marks: m };
    });
  }
  const written = serialiseRich(runsOf(next));
  // What is written must render as what was meant: read it back and compare.
  const back = charsOf(parseRich(written)).map((c) => ({ ch: c.ch, marks: clean(c.marks) }));
  if (back.length !== next.length || back.some((c, i) => c.ch !== next[i]!.ch || JSON.stringify(c.marks) !== JSON.stringify(clean(next[i]!.marks)))) return { ok: false, why: "cannot-write" };
  return { ok: true, value: written };
}

/** A text's characters with their marks, and the value written from them, checked
 *  by reading it back (null when the markup cannot say it). */
function marksOf(value: string): Chars {
  return charsOf(parseRich(value)).map((c) => ({ ch: c.ch, marks: clean(c.marks) }));
}
function written(chars: Chars): string | null {
  const out = serialiseRich(runsOf(chars));
  const back = marksOf(out);
  if (back.length !== chars.length || back.some((c, i) => c.ch !== chars[i]!.ch || JSON.stringify(c.marks) !== JSON.stringify(clean(chars[i]!.marks)))) return null;
  return out;
}

/** A text cut in two at `at` (UTF-16 units of the text as it shows), each half
 *  keeping its marks; null when `at` is not between two characters of it, or a half
 *  cannot be written. */
export function splitRich(value: string, at: number): [string, string] | null {
  const chars = marksOf(value);
  let u = 0;
  let i = 0;
  while (i < chars.length && u < at) u += chars[i++]!.ch.length;
  if (!Number.isInteger(at) || at < 0 || u !== at) return null;
  const a = written(chars.slice(0, i));
  const b = written(chars.slice(i));
  return a === null || b === null ? null : [a, b];
}

/** Two texts as one, each keeping its marks (null when the markup cannot say it). */
export function joinRich(a: string, b: string): string | null {
  return written([...marksOf(a), ...marksOf(b)]);
}

/** A string literal written back with a new value, in the form it had: a JSX
 *  attribute stays one while the value allows (no quote of its own, no `&`, one
 *  line), else it becomes an expression; a JavaScript string keeps its quote. */
export function writeRichString(s: RichString, value: string): string {
  if (s.form === "attr") {
    const q = s.quote === "'" ? "'" : '"';
    if (!value.includes(q) && !/[&\n\r\u2028\u2029\u00a0]/.test(value)) return q + value + q;
    return `{${quoteString(value, '"')}}`;
  }
  return quoteString(value, s.quote === "'" ? "'" : '"');
}


/** What a mark op puts on or takes off. `step`: one step larger or smaller. */
export type TextMark = "bold" | "italic" | "strike" | "underline" | "link" | "tone" | "size" | "highlight" | "step";

/** The whole text of a part as typed. `was`: the text the page showed before (the
 *  change is refused when the file does not show it any more). `at`: where the text is
 *  written when the page found it by a hint of its own (an MDX text's stamp, a string
 *  of the code by its value), as the editor's boundary resolved it. */
export type TextOp = { op: "text"; path: string; value: string; was?: string; at?: TextAt; range?: ReplacedRange } | PasteOp;
/** Marked text (the layouts' markup) put over [from, to) of a part's text, in characters
 *  as shown: a paste. Its marks are its own; the text around keeps its marks. */
export type PasteOp = { op: "text"; path: string; from: number; to: number; markup: string; at?: undefined; was?: undefined; range?: undefined };
/** A mark over [from, to) of a part's text, in characters as shown: bold, italic,
 *  strike and underline on (true) or off (false); a link's address (null takes it
 *  off); a brand colour, a size or a highlight by name (null takes it off; a size taken
 *  off takes its steps too); one step larger (`step`, 1) or smaller (-1), with `own`,
 *  the text's size without a size of its own as the page showed it (what a fixed size
 *  is turned into steps from: it only ever picks a step of the closed set). */
export type MarkOp = { op: "mark"; path: string; from: number; to: number; mark: TextMark; value: boolean | string | number | null; own?: number; at?: TextAt };

export const TEXT_WORDS = {
  notText: "Only the words of a text take this. Click a text on the slide.",
  changed: "This text changed while you typed. What you typed is kept on the slide; click it again to save it.",
  tooLong: "This text is too long to change by hand. Ask the assistant.",
  cannot: "This change cannot be written in this text. Ask the assistant.",
  link: "A link takes an address that starts with https://, http:// or mailto:.",
  largest: "These words are as large as a size by hand goes here (8 steps up).",
  smallest: "These words are as small as a size by hand goes here (4 steps down).",
  unseen: "The slide has not shown this text's size yet. Try again in a moment.",
} as const;

/** A layout string's path in the document model: the layouts name a big-number
 *  slide's figures `stat.N`, where the prop is `stats`. */
export const stringPath = (path: string): string => path.replace(/^stats\./, "stat.");

/** The string a text path names in the slide's file, or why it cannot be typed into. */
export function stringAt(doc: SlideDoc, src: string, path: string): RichString | { code: "unknown" | "code" | "invalid"; words: string } {
  const node = typeof path === "string" && path.length <= 60 ? nodeAt(doc, path) : undefined;
  if (!node) return { code: "unknown", words: OP_WORDS.unknown };
  // Only a text: a figure, a picture or a number has its own rules.
  if (node.kind !== "text" && !(node.kind === "item" && node.text)) return node.why ? { code: "code", words: node.why } : { code: "invalid", words: TEXT_WORDS.notText };
  const found = layoutElement(doc.file, src);
  const all = found ? layoutStrings(src, found).filter((s) => stringPath(s.path) === path) : [];
  if (all.length !== 1) return node.why ? { code: "code", words: node.why } : { code: "unknown", words: OP_WORDS.unknown };
  return all[0]!;
}

const same = (a: string, b: string) => a.replace(/\u00a0/g, " ") === b.replace(/\u00a0/g, " ");

/** The change a mark op makes, or null when its value does not fit the mark. */
export function changeOf(op: MarkOp): RichChange | null {
  const { from: a, to: b } = op;
  if (op.mark === "bold" || op.mark === "italic" || op.mark === "strike" || op.mark === "underline") return typeof op.value === "boolean" ? { op: "mark", a, b, mark: op.mark, on: op.value } : null;
  if (op.mark === "link") return op.value === null || typeof op.value === "string" ? { op: "link", a, b, href: op.value } : null;
  // A colour or a highlight is taken off with null; a size with its steps.
  if (op.mark === "tone" || op.mark === "highlight") return typeof op.value === "string" || op.value === null ? { op: "style", a, b, [op.mark]: op.value } : null;
  if (op.mark === "size") return typeof op.value === "string" ? { op: "style", a, b, size: op.value } : op.value === null ? { op: "unsize", a, b } : null;
  if (op.mark === "step") return op.value === 1 || op.value === -1 ? { op: "step", a, b, by: op.value, own: typeof op.own === "number" ? op.own : null } : null;
  return null;
}

/** Why a change to a text's characters was refused, in words. */
export function richWords(why: RichWhy, change: RichChange): string {
  if (why === "cannot-write") return TEXT_WORDS.cannot;
  if (why === "limit") return change.op === "step" && change.by < 0 ? TEXT_WORDS.smallest : TEXT_WORDS.largest;
  if (why === "unseen") return TEXT_WORDS.unseen;
  return OP_WORDS.invalid;
}

/** Plan a text or mark op on a slide's file. */
export function planTextOp(file: string, src: string, op: TextOp | MarkOp): OpPlanned {
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", OP_WORDS.notLayout);
  const s = stringAt(doc, src, op.path);
  if (!("form" in s)) return refuse(s.code, s.words);
  if (s.value.length > MAX_RICH) return refuse("invalid", TEXT_WORDS.tooLong);
  let change: RichChange | null;
  if (op.op === "text" && "markup" in op) {
    if (!Number.isInteger(op.from) || !Number.isInteger(op.to) || typeof op.markup !== "string") return refuse("invalid", OP_WORDS.invalid);
    change = { op: "splice", a: op.from, b: op.to, markup: op.markup };
  } else if (op.op === "text") {
    if (typeof op.value !== "string") return refuse("invalid", OP_WORDS.invalid);
    if (op.was !== undefined && (typeof op.was !== "string" || !same(plainText(s.value), op.was))) return refuse("stale", TEXT_WORDS.changed);
    // The replaced stretch is in the characters the page started from: only with that
    // text checked against the file's (the marks come from the file's characters now).
    change = { op: "text", now: op.value, ...(op.range !== undefined && op.was !== undefined ? { range: op.range } : {}) };
  } else {
    if (op.mark === "link" && op.value !== null && (typeof op.value !== "string" || op.value.length > 2000 || !SAFE_HREF.test(op.value))) return refuse("invalid", TEXT_WORDS.link);
    change = changeOf(op);
    if (!change) return refuse("invalid", OP_WORDS.invalid);
  }
  const r = applyRich(s.value, change);
  if (!r.ok) return refuse("invalid", richWords(r.why, change));
  if (r.value.length > MAX_RICH) return refuse("invalid", TEXT_WORDS.tooLong);
  if (r.value === s.value) return { ok: true, splices: [], selection: { path: op.path } };
  const splice = minimalSplice(s.from, src.slice(s.from, s.to), writeRichString(s, r.value));
  return finish(src, splice ? [splice] : [], op.op === "mark" ? { path: op.path, text: { from: op.from, to: op.to, expect: plainText(r.value).slice(op.from, op.to) } } : { path: op.path });
}

/** Several ops planned one after the other, each on the text the ones before leave:
 *  one change. */
export function chainOps(src: string, plans: Array<(text: string) => OpPlanned>): OpPlanned {
  let text = src;
  let last: OpPlanned | null = null;
  for (const plan of plans) {
    last = plan(text);
    if (!last.ok) return last;
    if (last.splices.length) {
      const r = applySplices(text, last.splices);
      if (!r.ok) return refuse("invalid", OP_WORDS.invalid);
      text = r.text;
    }
  }
  if (!last) return refuse("invalid", OP_WORDS.invalid);
  // Each place that changed as a splice of its own, so earlier undo steps keep their anchors.
  return { ok: true, splices: diffSplices(src, text), selection: last.selection };
}
