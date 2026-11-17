// From what a person did on the rendered slide to splices on its source. The
// frame says which text changed and how (its edit stamp or its rendered value);
// the planner looks at the file itself and decides, so a report from the frame is
// only ever a request: the file has to agree with it, the file has to belong to the
// slide on the stage, and what gets written is always plain text inside the text it
// replaces (MDX prose, a quoted string, a line of JSX text), escaped so it cannot
// become markup or code. Marks (bold, italic, strikethrough, links, a brand colour
// or size) are only written into MDX prose. Pure and browser-safe.

import { scanOpeningTag, setAttrSplice } from "../jsx-tag";
import { findLiterals, literalSplices, matchableText } from "../literals";
import { keyFits, listTextAt, planListKey, planOps, readSlide, stringPath, type ListKey, type ListText, type Op, type OpPlanned, type OpSelection } from "../model";
import { findRich, pickRich, type RichString } from "../rich";
import { applySplices, minimalSplice, orderedSplices, splicesFit, type Splice } from "../splice";

/** Brand colours text can take, with the words the bar shows. */
export const TONES = [
  { value: "text", label: "Text" },
  { value: "muted", label: "Muted" },
  { value: "primary", label: "Primary" },
  { value: "accent", label: "Accent" },
  { value: "accent2", label: "Second accent" },
] as const;
export type Tone = (typeof TONES)[number]["value"];

/** The sizes of `Text`'s own scale, with the words the bar shows. */
export const SIZES = [
  { value: "sm", label: "Small" },
  { value: "md", label: "Medium" },
  { value: "lg", label: "Large" },
  { value: "xl", label: "Extra large" },
  { value: "2xl", label: "Huge" },
] as const;
export type Size = (typeof SIZES)[number]["value"];

export type Format = "bold" | "italic" | "strike";
const MARK: Record<Format, string> = { bold: "**", italic: "*", strike: "~~" };
/** Other spellings of the same mark that count when removing it. */
const MARK_ALT: Record<Format, string[]> = { bold: ["**", "__"], italic: ["*", "_"], strike: ["~~", "~"] };

/** Where the changed text is: an MDX text node by its edit stamp, text the slide's
 *  code states plainly, by value (the `nth` of `of` equal texts on the slide, in
 *  page order), or the whole text of a layout's text prop as it shows (the page saw
 *  the layout's marker on it; the file decides; `part`: the layout part the page
 *  found it in, which names an empty text). `original` is the text as the slide
 *  showed it. */
export type EditTarget =
  | { kind: "stamp"; file: string; from: number; to: number; exact: boolean; original: string }
  | { kind: "literal"; original: string; nth: number; of: number }
  | { kind: "rich"; original: string; nth: number; of: number; part?: string };

export interface TextChange {
  target: EditTarget;
  now: string;
}

export type Wrap = { kind: "format"; format: Format } | { kind: "link"; href: string } | { kind: "text"; attr: "tone" | "size"; value: string };

/** A mark applied to the first change: around [a, b) of its new text, removed
 *  from the whole of it, or a colour or size set on the whole of it. On a layout's
 *  text (a rich target) removing and restyling take a range [a, b) too. */
export type EditOp =
  | { op: "wrap"; a: number; b: number; with: Wrap }
  | { op: "unwrap"; mark: Format | "link"; a?: number; b?: number }
  | { op: "restyle"; attr: "tone" | "size"; value: string; a?: number; b?: number };

/** A list key pressed while a bullet's text is typed in, with the caret's place in
 *  the text as typed now: saved with the text, as one change. */
export interface ListKeyPress {
  key: ListKey;
  at: number;
}

export interface EditCommit {
  changes: TextChange[];
  op?: EditOp;
  list?: ListKeyPress;
}

/** The slide on the stage: its own file and the deck files it uses (deck-relative). */
export interface SlideFiles {
  file: string | null;
  uses: readonly string[];
}

export interface PlanContext {
  /** A deck file's current text, or null. */
  read(file: string): string | null;
  slide: SlideFiles;
}

export type RefusalCode = "stale" | "not-on-slide" | "from-code" | "ambiguous" | "no-marks" | "invalid" | "too-much";

export interface Refusal {
  code: RefusalCode;
  /** What to tell the person. */
  words: string;
}

/** How a list key went: applied (what to select next), or not, with why in words
 *  (null: nothing to say; `once`: say it the first time only). The typed text is
 *  saved either way. */
export type ListKeyResult = { done: true; selection: OpSelection | null } | { done: false; words: string | null; once?: boolean };

export type Planned = { ok: true; file: string; splices: Splice[]; list?: ListKeyResult } | { ok: false; refusal: Refusal };

/** What a target allows, checked against the file before anything is typed. `list`:
 *  the text is a bullet's text or its second line, which take the list keys. */
export type Allowed = { ok: true; file: string; marks: boolean; list?: ListText } | { ok: false; refusal: Refusal };

export const WORDS: Record<RefusalCode, string> = {
  stale: "This slide changed since it was shown. Your text is kept; it is saved once the slide has caught up.",
  "not-on-slide": "This text is not part of the slide's own files. Ask the assistant to change it.",
  "from-code": "This text comes from the slide's layout or data. Ask the assistant to change it.",
  ambiguous: "This text appears more than once on the slide. Ask the assistant to change this one.",
  "no-marks": "Bold, italic, links, colours and sizes work on the text of the slide's layout and on text written in MDX. This text is set in code: ask the assistant.",
  invalid: "This change cannot be made by hand. Ask the assistant.",
  "too-much": "This change is too large to make by hand. Ask the assistant.",
};

const refuse = (code: RefusalCode, words = WORDS[code]): { ok: false; refusal: Refusal } => ({ ok: false, refusal: { code, words } });

export const MAX_CHANGES = 16;
export const MAX_TEXT = 4000;

const SOURCE_FILE = /\.(tsx|jsx|ts|js|mdx)$/;

/** Escape typed text for MDX prose: characters that would start markup. */
export function escapeMdx(text: string): string {
  return text.replace(/[\\*_`[\]<>{}~|]/g, "\\$&");
}

/** The offset in `text` of the character that would start a heading, a quote or a
 *  list once `text` follows `lead` on its line (`lead` is the line's source before
 *  it), or -1. A backslash in front of that character keeps the line a paragraph:
 *  `\# Title`, `\- item`, and for an ordered-list marker after its number,
 *  `1\. Hello` (a backslash before a digit is no escape and would show). */
function blockMarkAt(lead: string, text: string): number {
  if (!/^[ \t]*\d*$/.test(lead)) return -1;
  const m = /^[ \t]*(?:\d+[.)]|[#>+=-])/.exec(lead + text);
  return m ? m[0].length - 1 - lead.length : -1;
}

/** The offset in a line's source of the character that makes the line a heading
 *  (`# Title`, or a line of `=` or `-` under a paragraph's line), a list item, a
 *  quote or a rule, or -1. Unlike blockMarkAt it is exact about what follows the
 *  mark, so it can tell a line that becomes markup from one that already was. */
function blockStartAt(line: string): number {
  const indent = /^[ \t]*/.exec(line)![0].length;
  const rest = line.slice(indent);
  const ordered = /^(\d{1,9})[.)](?=[ \t]|$)/.exec(rest);
  if (ordered) return indent + ordered[1]!.length;
  if (/^(?:#{1,6}(?=[ \t]|$)|[-+*](?=[ \t]|$)|>|=+[ \t]*$|-+[ \t]*$|([*_])(?:[ \t]*\1){2,}[ \t]*$)/.test(rest)) return indent;
  return -1;
}

const lineOf = (s: string) => {
  const k = s.indexOf("\n");
  return k < 0 ? s : s.slice(0, k);
};

/** The source of a line before `at`, or null when `at` is past more than a
 *  list marker's worth of it (no mark can start there). */
function lineLead(source: string, at: number): string | null {
  let i = at;
  while (i > 0 && source[i - 1] !== "\n") {
    i--;
    if (at - i > 64) return null;
  }
  return source.slice(i, at);
}

/** A line's source before some text without the list and quote markers it
 *  starts with (`- `, `1. `, `> `): what follows them can start a heading or a
 *  list of its own, so the checks above look at the rest. */
function innerLead(lead: string | null): string | null {
  if (lead === null) return null;
  for (;;) {
    const m = /^[ \t]*(?:>[ \t]?|[-+*][ \t]+|\d{1,9}[.)][ \t]+)/.exec(lead);
    if (!m) return lead;
    lead = lead.slice(m[0].length);
  }
}

/** Typed text as MDX prose: one line, escaped. `lead` is the line's source before
 *  it (null when it does not start a line's text). */
function proseOf(typed: string, lead: string | null): string {
  const flat = typed.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");
  const escaped = escapeMdx(flat);
  const k = lead === null ? -1 : blockMarkAt(lead, escaped);
  return k < 0 ? escaped : `${escaped.slice(0, k)}\\${escaped.slice(k)}`;
}

const ENTITIES: Record<string, string> = { nbsp: "\u00a0", lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" };

/** What a slice of MDX prose renders as, with each rendered character's offset in
 *  the slice (and the slice's length at the end): MDX's backslash escapes and the
 *  common entities are one character each. */
function renderMap(slice: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  for (let i = 0; i < slice.length; ) {
    const c = slice[i]!;
    if (c === "\\" && /[\\`*_{}[\]()#+\-.!<>~|=]/.test(slice[i + 1] ?? "")) {
      map.push(i);
      text += slice[i + 1];
      i += 2;
      continue;
    }
    if (c === "&") {
      const m = /^&(nbsp|lt|gt|quot|amp|#39);/.exec(slice.slice(i, i + 8));
      if (m) {
        map.push(i);
        text += ENTITIES[m[1]!];
        i += m[0].length;
        continue;
      }
    }
    map.push(i);
    text += c;
    i++;
  }
  map.push(slice.length);
  return { text, map };
}

/** A range of MDX prose: no JSX, expressions, code or ESM in it. */
function plainProse(slice: string): boolean {
  return !/[<{}`]/.test(slice.replace(/\\[<{}`]/g, "")) && !/(^|\n)\s*(import|export)\b/.test(slice);
}

function stampFileOk(ctx: PlanContext, file: string): boolean {
  if (!file.endsWith(".mdx")) return false;
  return file === ctx.slide.file || ctx.slide.uses.includes(file);
}

/** Locate a stamped text node in its file: its source range now, and whether the
 *  source is the rendered text verbatim. */
function locateStamp(source: string, t: Extract<EditTarget, { kind: "stamp" }>): { from: number; to: number } | null {
  if (!Number.isInteger(t.from) || !Number.isInteger(t.to) || t.from < 0 || t.to < t.from || t.to - t.from > MAX_TEXT) return null;
  if (t.exact) {
    // The node's end moves with edits to it; its start and its text decide.
    const to = t.from + t.original.length;
    if (to > source.length || source.slice(t.from, to) !== t.original || !plainProse(t.original)) return null;
    return { from: t.from, to };
  }
  if (t.to > source.length) return null;
  const slice = source.slice(t.from, t.to);
  if (renderMap(slice).text !== t.original || !plainProse(slice)) return null;
  return { from: t.from, to: t.to };
}

function literalsOf(ctx: PlanContext, original: string) {
  const file = ctx.slide.file;
  if (!file || !SOURCE_FILE.test(file)) return null;
  const source = ctx.read(file);
  if (source === null) return null;
  return { file, source, found: findLiterals(source, original) };
}

/** The layout text a rich target means, in the slide's own file: null when the
 *  file has none that shows it. */
function richOf(ctx: PlanContext, t: Extract<EditTarget, { kind: "rich" }>): { file: string; source: string; string: RichString } | "ambiguous" | null {
  const file = ctx.slide.file;
  if (!file || !/\.(tsx|jsx|mdx)$/.test(file)) return null;
  const source = ctx.read(file);
  if (source === null) return null;
  const picked = pickRich(findRich(file, source, t.original, t.part), t.nth, t.of);
  if (picked === "ambiguous") return "ambiguous";
  return picked === "not-found" ? null : { file, source, string: picked };
}

/** Whether a layout text is a bullet's text or its second line. */
function listTextOf(file: string, source: string, s: RichString): ListText | null {
  const doc = readSlide(file, source);
  return doc ? listTextAt(doc, s.path) : null;
}

/** The ops a commit makes on a layout text at `path`: the typed text (checked
 *  against the text the page showed), then its mark. Null when the mark does not fit
 *  with the typing (a mark taken off while typing). */
function typedOps(path: string, original: string, now: string, op: EditOp | undefined): Op[] | null {
  const out: Op[] = [];
  if (now !== original) out.push({ op: "text", path, value: now, was: original });
  if (!op) return out;
  const len = now.length;
  if (op.op === "wrap") {
    const w = op.with;
    const r = { path, from: op.a, to: op.b };
    if (w.kind === "format") out.push({ op: "mark", ...r, mark: w.format, value: true });
    else if (w.kind === "link") out.push({ op: "mark", ...r, mark: "link", value: w.href });
    else out.push({ op: "mark", ...r, mark: w.attr, value: w.value });
    return out;
  }
  if (now !== original) return null;
  const r = op.a === undefined && op.b === undefined ? { path, from: 0, to: len } : { path, from: op.a ?? -1, to: op.b ?? -1 };
  if (op.op === "unwrap") out.push(op.mark === "link" ? { op: "mark", ...r, mark: "link", value: null } : { op: "mark", ...r, mark: op.mark, value: false });
  else out.push({ op: "mark", ...r, mark: op.attr, value: op.value });
  return out;
}

/** Pick the literal a target means: the only one, or the nth when the slide shows
 *  as many equal texts as the file has. */
function pickLiteral<T>(found: T[], t: { nth: number; of: number }): T | "none" | "ambiguous" {
  if (found.length === 0) return "none";
  if (found.length === 1) return found[0]!;
  if (Number.isInteger(t.nth) && t.of === found.length && t.nth >= 0 && t.nth < found.length) return found[t.nth]!;
  return "ambiguous";
}

/** What the person may do with a text before they type: whether it can be changed
 *  by hand, and whether marks can go on it. */
export function checkTarget(ctx: PlanContext, t: EditTarget): Allowed {
  if (typeof t.original !== "string" || t.original.length > MAX_TEXT) return refuse("too-much");
  if (t.kind === "stamp") {
    if (!stampFileOk(ctx, t.file)) return refuse("not-on-slide");
    const source = ctx.read(t.file);
    if (source === null) return refuse("not-on-slide");
    if (!locateStamp(source, t)) return refuse("stale");
    return { ok: true, file: t.file, marks: true };
  }
  if (t.kind === "rich") {
    const rich = richOf(ctx, t);
    if (rich === "ambiguous") return refuse("ambiguous");
    if (rich) {
      const list = listTextOf(rich.file, rich.source, rich.string);
      return { ok: true, file: rich.file, marks: true, ...(list ? { list } : {}) };
    }
    // Not a layout's text prop after all: as text the code states plainly, words only.
  }
  if (!matchableText(t.original)) return refuse("from-code");
  const lits = literalsOf(ctx, t.original);
  if (!lits) return refuse("from-code");
  const lit = pickLiteral(lits.found, t);
  if (lit === "none") return refuse("from-code");
  if (lit === "ambiguous") return refuse("ambiguous");
  return { ok: true, file: lits.file, marks: false };
}

function wrapMarkers(w: Wrap): [string, string] | null {
  if (w.kind === "format") return MARK[w.format] ? [MARK[w.format], MARK[w.format]] : null;
  if (w.kind === "link") {
    if (!/^(https?:\/\/|mailto:)[^\s()<>"'`\\]+$/.test(w.href) || w.href.length > 2000) return null;
    return ["[", `](${w.href})`];
  }
  if (w.attr === "tone" && !TONES.some((t) => t.value === w.value)) return null;
  if (w.attr === "size" && !SIZES.some((s) => s.value === w.value)) return null;
  return [`<Text ${w.attr}="${w.value}">`, "</Text>"];
}

/** The text change of one stamped node, with an optional wrap of now[a, b). The
 *  rendered text is diffed first, so unchanged text keeps its source as it is
 *  (escapes and entities included); only the typed part is escaped. */
function stampSplice(source: string, range: { from: number; to: number }, t: Extract<EditTarget, { kind: "stamp" }>, now: string, wrap?: { a: number; b: number; with: Wrap }): Splice | null | { problem: RefusalCode } {
  const old = source.slice(range.from, range.to);
  const { text: before, map } = renderMap(old);
  if (before !== t.original) return { problem: "stale" };
  let pre = 0;
  while (pre < before.length && pre < now.length && before[pre] === now[pre]) pre++;
  let suf = 0;
  while (suf < before.length - pre && suf < now.length - pre && before[before.length - 1 - suf] === now[now.length - 1 - suf]) suf++;
  const srcFrom = map[pre]!;
  const lead = innerLead(lineLead(source, range.from + srcFrom));
  // The typed text can complete a mark with the unchanged text after it (`1`
  // typed before `. Hello`): then that text up to the mark is written again,
  // escaped with the rest. Text up to a mark is digits and spaces, one source
  // character per rendered one.
  const tailMark = lead === null ? -1 : blockMarkAt(lead + proseOf(now.slice(pre, now.length - suf), lead), old.slice(map[before.length - suf]!));
  if (tailMark >= 0) suf -= tailMark + 1;
  const srcTo = map[before.length - suf]!;
  const mid = now.slice(pre, now.length - suf);
  const midSource = proseOf(mid, lead);
  let next = old.slice(0, srcFrom) + midSource + old.slice(srcTo);
  // The edit can also make markup of a mark character already on the line, before
  // the typed text or after it: `#tag topic` with `tag` deleted, or a line `=x`
  // under a paragraph's line with the `x` deleted. Escape that character, unless
  // the line was that markup already (the text of a list item or a heading).
  let guard = -1;
  if (lead !== null) {
    const at = blockStartAt(lead + lineOf(next.slice(srcFrom)));
    if (at >= 0 && at !== blockStartAt(lead + lineOf(old.slice(srcFrom)))) {
      guard = srcFrom - lead.length + at;
      if (guard < 0) return { problem: "invalid" };
      next = `${next.slice(0, guard)}\\${next.slice(guard)}`;
    }
  }
  const shift = (pos: number) => (guard >= 0 && pos > guard ? pos + 1 : pos);
  if (wrap) {
    const markers = wrapMarkers(wrap.with);
    if (!markers) return { problem: "invalid" };
    if (!Number.isInteger(wrap.a) || !Number.isInteger(wrap.b) || wrap.a < 0 || wrap.b > now.length || wrap.b <= wrap.a) return { problem: "invalid" };
    // A mark must hold text, not only spaces at its edges (`** word**` is no bold).
    const inner = now.slice(wrap.a, wrap.b);
    if (!inner.trim() || inner.trim() !== inner) return { problem: "invalid" };
    const delta = midSource.length - (srcTo - srcFrom);
    const toSource = (pos: number) => {
      if (pos <= pre) return map[pos]!;
      if (pos >= now.length - suf) return map[pos - (now.length - before.length)]! + delta;
      return srcFrom + proseOf(mid.slice(0, pos - pre), lead).length;
    };
    const a = shift(toSource(wrap.a));
    const b = shift(toSource(wrap.b));
    next = next.slice(0, a) + markers[0] + next.slice(a, b) + markers[1] + next.slice(b);
  }
  return minimalSplice(range.from, old, next);
}

/** Remove a mark around the whole of a node: its markers sit right outside it. */
function unwrapSplices(source: string, range: { from: number; to: number }, mark: Format | "link"): Splice[] | null {
  if (mark === "link") {
    if (source[range.from - 1] !== "[" || !source.startsWith("](", range.to)) return null;
    const close = source.indexOf(")", range.to + 2);
    if (close < 0 || close - range.to > 2002 || /[\s(]/.test(source.slice(range.to + 2, close))) return null;
    return [
      { from: range.from - 1, to: range.from, expect: "[", insert: "" },
      { from: range.to, to: close + 1, expect: source.slice(range.to, close + 1), insert: "" },
    ];
  }
  for (const m of MARK_ALT[mark]) {
    if (source.slice(range.from - m.length, range.from) === m && source.slice(range.to, range.to + m.length) === m) {
      // `***x***` is bold and italic: removing italic must not eat a bold marker.
      const outerBefore = source[range.from - m.length - 1];
      const outerAfter = source[range.to + m.length];
      if (mark === "italic" && (outerBefore === m || outerAfter === m) && source.slice(range.from - 3, range.from) !== "***") continue;
      return [
        { from: range.from - m.length, to: range.from, expect: m, insert: "" },
        { from: range.to, to: range.to + m.length, expect: m, insert: "" },
      ];
    }
  }
  return null;
}

/** Set a colour or size on the whole of a node: on the `<Text>` that wraps exactly
 *  it, or by wrapping it in one. */
function restyleSplices(source: string, range: { from: number; to: number }, attr: "tone" | "size", value: string): Splice[] | null {
  const markers = wrapMarkers({ kind: "text", attr, value });
  if (!markers) return null;
  const close = "</Text>";
  if (source.startsWith(close, range.to)) {
    const open = source.lastIndexOf("<Text", range.from);
    const tag = open >= 0 && range.from - open < 4000 ? scanOpeningTag(source, open) : null;
    if (tag && tag.name === "Text" && tag.end === range.from) return [setAttrSplice(source, tag, attr, value)];
  }
  return [
    { from: range.from, to: range.from, expect: "", insert: markers[0] },
    { from: range.to, to: range.to, expect: "", insert: markers[1] },
  ];
}

/** Normalise what a browser put into edited text: no-break spaces it added for
 *  spaces the person typed become spaces again (unless the slide had them). */
export function typedText(original: string, now: string): string {
  return original.includes("\u00a0") ? now : now.replace(/\u00a0/g, " ");
}

/** A layout text's typed change and the list key pressed in it, as one change: the
 *  key is planned on the file with the text already in it, and both go as one splice
 *  (one change set, one undo step). A key the text does not take is refused; one the
 *  slide refuses still saves the text, with the words why. */
function planWithKey(file: string, source: string, s: RichString, textSplices: Splice[], now: string, press: ListKeyPress): Planned {
  if (!Number.isInteger(press.at) || press.at < 0 || press.at > now.length) return refuse("invalid");
  const kind = listTextOf(file, source, s);
  if (!kind || !keyFits(press.key, kind)) return refuse("invalid");
  const typed = textSplices.length ? applySplices(source, textSplices) : { ok: true as const, text: source };
  if (!typed.ok) return refuse("stale");
  const k = planListKey(file, typed.text, s.path, press.key, press.at);
  if (!k.ok) return { ok: true, file, splices: textSplices, list: { done: false, words: k.words, ...("once" in k && k.once ? { once: true } : {}) } };
  const after = applySplices(typed.text, k.splices);
  if (!after.ok) return refuse("invalid");
  const one = minimalSplice(0, source, after.text);
  return { ok: true, file, splices: one ? [one] : [], list: { done: true, selection: k.selection } };
}

/** An op's refusal as the page and the bars take it: a part written as code is the
 *  assistant's, a part the slide does not have (yet) is a slide behind its file. */
export function opRefusal(p: Extract<OpPlanned, { ok: false }>): Refusal {
  const code: RefusalCode = p.code === "code" ? "from-code" : p.code === "unknown" || p.code === "not-layout" || p.code === "stale" ? "stale" : "invalid";
  return { code, words: p.words };
}

/** Plan ops on the slide's own file (one change, one undo step). */
export function planSlideOps(ctx: PlanContext, ops: readonly Op[]): { ok: true; file: string; splices: Splice[]; selection: OpSelection | null } | { ok: false; refusal: Refusal } {
  const file = ctx.slide.file;
  const src = file ? ctx.read(file) : null;
  if (!file || src === null) return refuse("not-on-slide");
  const plan = planOps(file, src, ops);
  return plan.ok ? { ok: true, file, splices: plan.splices, selection: plan.selection } : { ok: false, refusal: opRefusal(plan) };
}

/** Plan one commit from the frame: all its changes on one file, or a refusal. */
export function planEdit(ctx: PlanContext, commit: EditCommit): Planned {
  const changes = commit.changes;
  if (!Array.isArray(changes) || changes.length === 0) return refuse("invalid");
  if (changes.length > MAX_CHANGES) return refuse("too-much");
  if (commit.list && (changes.length !== 1 || changes[0]!.target?.kind !== "rich")) return refuse("invalid");
  let file: string | null = null;
  let source: string | null = null;
  const splices: Splice[] = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i]!;
    const t = c.target;
    if (typeof c.now !== "string" || c.now.length > MAX_TEXT || typeof t?.original !== "string" || t.original.length > MAX_TEXT) return refuse("too-much");
    const now = typedText(t.original, c.now);
    const op = i === 0 ? commit.op : undefined;
    if (t.kind === "stamp") {
      if (!stampFileOk(ctx, t.file)) return refuse("not-on-slide");
      if (file !== null && file !== t.file) return refuse("invalid");
      file = t.file;
      source ??= ctx.read(file);
      if (source === null) return refuse("not-on-slide");
      const range = locateStamp(source, t);
      if (!range) return refuse("stale");
      if (op?.op === "unwrap" || op?.op === "restyle") {
        if (now !== t.original) return refuse("invalid");
        const s = op.op === "unwrap" ? unwrapSplices(source, range, op.mark) : restyleSplices(source, range, op.attr, op.value);
        if (!s) return refuse("invalid");
        splices.push(...s);
        continue;
      }
      const s = stampSplice(source, range, t, now, op?.op === "wrap" ? op : undefined);
      if (s && "problem" in s) return refuse(s.problem);
      if (s) splices.push(s);
      continue;
    }
    if (t.kind === "rich") {
      const rich = richOf(ctx, t);
      if (rich === "ambiguous") return refuse("ambiguous");
      if (rich) {
        // A layout text is one change of its own: the whole text as it shows.
        if (changes.length !== 1) return refuse("invalid");
        const ops = typedOps(stringPath(rich.string.path), t.original, now, op);
        if (!ops) return refuse("invalid");
        const plan: OpPlanned = ops.length ? planOps(rich.file, rich.source, ops) : { ok: true, splices: [], selection: null };
        if (!plan.ok) return plan.code === "stale" || plan.code === "unknown" || plan.code === "not-layout" ? refuse("stale") : plan.code === "code" ? refuse("from-code", plan.words) : refuse("invalid");
        if (!commit.list) return { ok: true, file: rich.file, splices: plan.splices };
        if (op) return refuse("invalid");
        return planWithKey(rich.file, rich.source, rich.string, plan.splices, now, commit.list);
      }
    }
    if (t.kind !== "literal" && t.kind !== "rich") return refuse("invalid");
    // The list keys are a layout's bullets' only.
    if (commit.list) return refuse("invalid");
    if (op) return refuse("no-marks");
    const lits = literalsOf(ctx, t.original);
    if (!lits) return refuse("from-code");
    if (file !== null && file !== lits.file) return refuse("invalid");
    file = lits.file;
    source ??= lits.source;
    const lit = pickLiteral(lits.found, t);
    if (lit === "none") return refuse("from-code");
    if (lit === "ambiguous") return refuse("ambiguous");
    const s = literalSplices(source, lit, t.original, now);
    if ("problem" in s) return s.problem === "stale" ? refuse("stale") : refuse("invalid", s.problem);
    splices.push(...s);
  }
  if (file === null || source === null) return refuse("invalid");
  if (splices.length === 0) return { ok: true, file, splices };
  const sorted = orderedSplices(splices);
  if (!sorted) return refuse("invalid");
  if (!splicesFit(source, sorted)) return refuse("stale");
  return { ok: true, file, splices: sorted };
}
