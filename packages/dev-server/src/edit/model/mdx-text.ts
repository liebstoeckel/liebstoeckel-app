// The text ops on texts the page finds by a hint of its own, printed: an MDX text
// node by its edit stamp (prose of the slide's MDX file, with its marks: `**`, `*`,
// `~~`, `<u>`, links and `<Text>` for a brand colour, size or highlight), and a string the slide's code
// states plainly, found by its value. The editor turns the page's hint into `at` (where
// the text is written) at its boundary; here the file decides again: the stamp must
// still be plain prose that renders as what the page showed, the string must still be
// there with that value. What is written is always plain text inside the text it
// replaces, escaped so it can never become markup or code (a character that would
// start a heading, a list or a quote at a line's start gets a backslash; a line that
// would start with `import` or `export`, module code to MDX, gets its first letter as
// a character reference: `&#105;mport`). Several
// texts of one file are planned on the same text and go as one change. Pure and
// browser-safe.

import { findLiterals, literalSplices } from "../literals";
import { scanOpeningTag, setAttrSplice } from "../jsx-tag";
import { minimalSplice, orderedSplices, splicesFit, type Splice } from "../splice";
import { HIGHLIGHT_TONES, stepOf, TEXT_TONES, type CharMarks, type TextTone } from "@liebstoeckel/components/markup";
import { refuse, type OpPlanned } from "./result";
import { LOCK_WORDS } from "../lock-words";
import { stepMarks, TEXT_WORDS, type MarkOp, type TextOp } from "./text";

/** How a colour control groups the tones: the text colours, the brand's colours, their
 *  soft tints, their strong shades, the chart colours. */
export type ToneGroup = "text" | "brand" | "soft" | "strong" | "chart";

const BASE: Record<string, string> = { primary: "Primary", accent: "Accent", accent2: "Second accent" };
/** A tone in the words a person reads: "Accent, soft", "Chart colour 3". */
function toneLabel(t: TextTone): string {
  if (t === "text") return "Text";
  if (t === "muted") return "Muted";
  if (t.startsWith("viz-")) return `Chart colour ${Number(t.slice(4)) + 1}`;
  const [base, form] = t.split("-") as [string, string | undefined];
  return form ? `${BASE[base]}, ${form === "soft" ? "soft" : "strong"}` : BASE[base]!;
}
const toneGroup = (t: TextTone): ToneGroup => (t === "text" || t === "muted" ? "text" : t.startsWith("viz-") ? "chart" : t.endsWith("-soft") ? "soft" : t.endsWith("-deep") ? "strong" : "brand");

/** Brand colours text can take, with the words the bar shows and their group. */
export const TONES: ReadonlyArray<{ value: TextTone; label: string; group: ToneGroup }> = TEXT_TONES.map((t) => ({ value: t, label: toneLabel(t), group: toneGroup(t) }));
export type Tone = TextTone;

/** The colours a highlight takes, drawn in their soft tint behind the words. */
export const HIGHLIGHTS: ReadonlyArray<{ value: string; label: string }> = HIGHLIGHT_TONES.map((t) => ({ value: t, label: BASE[t]! }));

/** The sizes of `Text`'s own scale, with the words the bar shows. */
export const SIZES = [
  { value: "sm", label: "Small" },
  { value: "md", label: "Medium" },
  { value: "lg", label: "Large" },
  { value: "xl", label: "Extra large" },
  { value: "2xl", label: "Huge" },
] as const;
export type Size = (typeof SIZES)[number]["value"];

export type Format = "bold" | "italic" | "strike" | "underline";
/** A mark's markers before and after the words. */
const MARK: Record<Format, [string, string]> = { bold: ["**", "**"], italic: ["*", "*"], strike: ["~~", "~~"], underline: ["<u>", "</u>"] };
/** Other spellings of the same mark that count when removing it. */
const MARK_ALT: Record<Format, [string, string][]> = {
  bold: [
    ["**", "**"],
    ["__", "__"],
  ],
  italic: [
    ["*", "*"],
    ["_", "_"],
  ],
  strike: [
    ["~~", "~~"],
    ["~", "~"],
  ],
  underline: [["<u>", "</u>"]],
};

/** What a `<Text>` sets on the words it holds (`step` only as the editor writes it:
 *  a whole number from -4 to 8, never 0). */
export type TextAttr = "tone" | "size" | "highlight" | "step";
export type Wrap = { kind: "format"; format: Format } | { kind: "link"; href: string } | { kind: "text"; attr: TextAttr; value: string };

/** The longest text changed by hand at once. */
export const MAX_TEXT = 4000;

/** Where a text is written, from the page's hint: an MDX text node by its stamp (its
 *  range in the file; `exact`: the source is the text as shown, so its end moves with
 *  typing), or a string the code states plainly, by its range. */
export type TextAt = { kind: "stamp"; from: number; to: number; exact: boolean } | { kind: "literal"; from: number; to: number };
export type StampAt = Extract<TextAt, { kind: "stamp" }>;

/** Escape typed text for MDX prose: characters that would start markup. */
export function escapeMdx(text: string): string {
  return text.replace(/[\\*_`[\]<>{}~|]/g, "\\$&");
}

/** The offset in `text` of the character that would start a heading, a quote or a
 *  list once `text` follows `lead` on its line (`lead` is the line's source before
 *  it), or -1. A backslash in front of that character keeps the line a paragraph:
 *  `\# Title`, `\- item`, and for an ordered-list marker after its number,
 *  `1\. Hello` (a backslash before a digit is no escape and would show). */
export function blockMarkAt(lead: string, text: string): number {
  if (!/^[ \t]*\d*$/.test(lead)) return -1;
  const m = /^[ \t]*(?:\d+[.)]|[#>+=-])/.exec(lead + text);
  return m ? m[0].length - 1 - lead.length : -1;
}

/** The offset in a line's source of the character that makes the line a heading
 *  (`# Title`, or a line of `=` or `-` under a paragraph's line), a list item, a
 *  quote or a rule, or -1. Unlike blockMarkAt it is exact about what follows the
 *  mark, so it can tell a line that becomes markup from one that already was. */
export function blockStartAt(line: string): number {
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
export function lineLead(source: string, at: number): string | null {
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
export function innerLead(lead: string | null): string | null {
  if (lead === null) return null;
  for (;;) {
    const m = /^[ \t]*(?:>[ \t]?|[-+*][ \t]+|\d{1,9}[.)][ \t]+)/.exec(lead);
    if (!m) return lead;
    lead = lead.slice(m[0].length);
  }
}

/** Typed text as MDX prose: one line, escaped. `lead` is the line's source before
 *  it (null when it does not start a line's text). */
export function proseOf(typed: string, lead: string | null): string {
  const flat = typed.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");
  const escaped = escapeMdx(flat);
  const k = lead === null ? -1 : blockMarkAt(lead, escaped);
  return k < 0 ? escaped : `${escaped.slice(0, k)}\\${escaped.slice(k)}`;
}

const ENTITIES: Record<string, string> = { nbsp: "\u00a0", lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&", "#101": "e", "#105": "i" };

/** A word at a line's start (or the text's) that MDX reads as module code when it
 *  starts a line: `import duties rose` fails the build, `export const x = 1` runs. */
const ESM_WORD = /(^|\n)([ \t]*)(import|export)\b/g;
/** The first letter of an ESM word as a character reference: it shows as the letter
 *  and keeps the line prose. */
const ESM_REF: Record<string, string> = { i: "&#105;", e: "&#101;" };

/** The ESM words of a text (as offsets of their first letter). */
export function esmWordsAt(text: string): number[] {
  return [...text.matchAll(ESM_WORD)].map((m) => m.index + m[1]!.length + m[2]!.length);
}

/** What a slice of MDX prose renders as, with each rendered character's offset in
 *  the slice (and the slice's length at the end): MDX's backslash escapes and the
 *  common entities are one character each. */
export function renderMap(slice: string): { text: string; map: number[] } {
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
      const m = /^&(nbsp|lt|gt|quot|amp|#39|#101|#105);/.exec(slice.slice(i, i + 8));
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
export function plainProse(slice: string): boolean {
  return !/[<{}`]/.test(slice.replace(/\\[<{}`]/g, "")) && !/(^|\n)\s*(import|export)\b/.test(slice);
}

/** Locate a stamped text node in its file: its source range now, and whether the
 *  source is the rendered text verbatim. */
export function locateStamp(source: string, t: StampAt & { original: string }): { from: number; to: number } | null {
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


/** A `<Text>` attribute's value is one of its closed set. */
export function textAttrOk(attr: unknown, value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (attr === "tone") return TONES.some((t) => t.value === value);
  if (attr === "size") return SIZES.some((s) => s.value === value);
  if (attr === "highlight") return HIGHLIGHTS.some((h) => h.value === value);
  if (attr === "step") return /^-?[1-8]$/.test(value) && stepOf(Number(value)) !== null;
  return false;
}

function wrapMarkers(w: Wrap): [string, string] | null {
  if (w.kind === "format") return Object.hasOwn(MARK, w.format) ? MARK[w.format] : null;
  if (w.kind === "link") {
    if (!/^(https?:\/\/|mailto:)[^\s()<>"'`\\]+$/.test(w.href) || w.href.length > 2000) return null;
    return ["[", `](${w.href})`];
  }
  if (!textAttrOk(w.attr, w.value)) return null;
  return [textOpen({ [w.attr]: w.value }), "</Text>"];
}

/** The opening of a `<Text>` as the editor writes it: `<Text tone="accent" size="lg" step={2} highlight="primary">`. */
export function textOpen(props: { tone?: string | null; size?: string | null; step?: string | number | null; highlight?: string | null }): string {
  const step = props.step === null || props.step === undefined ? null : stepOf(Number(props.step));
  return `<Text${props.tone ? ` tone="${props.tone}"` : ""}${props.size ? ` size="${props.size}"` : ""}${step ? ` step={${step}}` : ""}${props.highlight ? ` highlight="${props.highlight}"` : ""}>`;
}

/** The text change of one stamped node, with an optional wrap of now[a, b). The
 *  rendered text is diffed first, so unchanged text keeps its source as it is
 *  (escapes and entities included); only the typed part is escaped. */
function stampSplice(source: string, range: { from: number; to: number }, t: { original: string }, now: string, wrap?: { a: number; b: number; with: Wrap }): Splice | null | { problem: "stale" | "invalid" } {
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
  // A line of the text that now starts with `import` or `export`: its first letter as
  // a character reference, so MDX keeps it prose and it reads back as such. The edit
  // is on one line, so one such word at most is new; the text had none before.
  const esm = esmWordsAt(next);
  if (esm.length > 1) return { problem: "invalid" };
  const ref = esm.length ? ESM_REF[next[esm[0]!]!]! : "";
  if (ref) next = `${next.slice(0, esm[0]!)}${ref}${next.slice(esm[0]! + 1)}`;
  const shift = (pos: number) => {
    const p = guard >= 0 && pos > guard ? pos + 1 : pos;
    return ref && p > esm[0]! ? p + ref.length - 1 : p;
  };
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
  if (mark === "underline") {
    if (source.slice(range.from - 3, range.from) !== "<u>" || !source.startsWith("</u>", range.to)) return null;
    return [
      { from: range.from - 3, to: range.from, expect: "<u>", insert: "" },
      { from: range.to, to: range.to + 4, expect: "</u>", insert: "" },
    ];
  }
  if (mark === "link") {
    if (source[range.from - 1] !== "[" || !source.startsWith("](", range.to)) return null;
    const close = source.indexOf(")", range.to + 2);
    if (close < 0 || close - range.to > 2002 || /[\s(]/.test(source.slice(range.to + 2, close))) return null;
    return [
      { from: range.from - 1, to: range.from, expect: "[", insert: "" },
      { from: range.to, to: close + 1, expect: source.slice(range.to, close + 1), insert: "" },
    ];
  }
  for (const [m] of MARK_ALT[mark]) {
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

/** The `<Text>` that wraps exactly a node, or null. */
function textAround(source: string, range: { from: number; to: number }) {
  if (!source.startsWith("</Text>", range.to)) return null;
  const open = source.lastIndexOf("<Text", range.from);
  const tag = open >= 0 && range.from - open < 4000 ? scanOpeningTag(source, open) : null;
  return tag && tag.name === "Text" && tag.end === range.from ? tag : null;
}

/** Set a colour, size or highlight on the whole of a node: on the `<Text>` that wraps
 *  exactly it, or by wrapping it in one. */
function restyleSplices(source: string, range: { from: number; to: number }, attr: TextAttr, value: string): Splice[] | null {
  const markers = wrapMarkers({ kind: "text", attr, value });
  if (!markers) return null;
  const tag = textAround(source, range);
  if (tag) return [setAttrSplice(source, tag, attr, attr === "step" ? Number(value) : value)];
  return [
    { from: range.from, to: range.from, expect: "", insert: markers[0] },
    { from: range.to, to: range.to, expect: "", insert: markers[1] },
  ];
}

/** A `<Text>`'s size as it states it: its fixed size and its step (null when it writes
 *  either in a way the editor does not read: an expression, a value out of its set). */
function textSize(source: string, tag: NonNullable<ReturnType<typeof textAround>>): Pick<CharMarks, "size" | "step"> | null {
  const out: Pick<CharMarks, "size" | "step"> = {};
  for (const a of tag.attrs) {
    if (a.name !== "size" && a.name !== "step") continue;
    const raw = a.value ? source.slice(a.value.from, a.value.to) : "";
    const m = /^(?:"([^"]*)"|'([^']*)'|\{\s*(-?\d{1,2})\s*\})$/.exec(raw);
    if (!m) return null;
    const v = m[1] ?? m[2] ?? m[3]!;
    if (a.name === "size") {
      if (!SIZES.some((x) => x.value === v)) return null;
      out.size = v as CharMarks["size"];
    } else {
      // `step="2"` is a string, which `<Text>` does not take: only `step={2}` counts.
      if (m[3] === undefined) return null;
      const n = stepOf(Number(v));
      if (n === null) return null;
      if (n) out.step = n;
    }
  }
  return out;
}

/** The opening of a `<Text>` written again with its size attributes replaced: the
 *  others kept as they are written. Null when the tag holds anything else (a spread). */
function retagSize(source: string, tag: NonNullable<ReturnType<typeof textAround>>, step: number | null): { open: string; empty: boolean } | null {
  // Only named attributes between the name and the end: a spread or a comment is left alone.
  let rest = source.slice(tag.nameEnd, tag.end);
  for (const a of [...tag.attrs].sort((x, y) => y.from - x.from)) rest = rest.slice(0, a.from - tag.nameEnd) + rest.slice(a.to - tag.nameEnd);
  if (rest.replace(/\s+/g, "") !== ">") return null;
  const kept = tag.attrs.filter((a) => a.name !== "size" && a.name !== "step").map((a) => source.slice(a.from, a.to));
  if (kept.length === 0 && !step) return { open: "", empty: true };
  return { open: `<Text${kept.map((k) => ` ${k}`).join("")}${step ? ` step={${step}}` : ""}>`, empty: false };
}

/** The whole of a node one step larger or smaller: the `<Text>` that wraps exactly it
 *  takes its step from its own (a fixed size turned into steps from `own`), the `<Text>`
 *  gone when nothing is left on it; a node without one is wrapped in `<Text step={1}>`. */
function restepSplices(source: string, range: { from: number; to: number }, by: 1 | -1, own: number | null): Splice[] | { refused: string } | null {
  const tag = textAround(source, range);
  if (!tag) {
    return [
      { from: range.from, to: range.from, expect: "", insert: textOpen({ step: by }) },
      { from: range.to, to: range.to, expect: "", insert: "</Text>" },
    ];
  }
  const now = textSize(source, tag);
  if (!now) return null;
  const m = stepMarks(now, by, own);
  if (m === "unseen") return { refused: TEXT_WORDS.unseen };
  if (m === "limit") return { refused: by > 0 ? TEXT_WORDS.largest : TEXT_WORDS.smallest };
  return sizeTag(source, tag, range, m.step ?? null);
}

/** The `<Text>` around a node with its size set to `step` (null: no size at all). */
function sizeTag(source: string, tag: NonNullable<ReturnType<typeof textAround>>, range: { from: number; to: number }, step: number | null): Splice[] | null {
  const t = retagSize(source, tag, step);
  if (!t) return null;
  const old = source.slice(tag.from, tag.end);
  if (!t.empty) return t.open === old ? [] : [{ from: tag.from, to: tag.end, expect: old, insert: t.open }];
  return [
    { from: tag.from, to: tag.end, expect: old, insert: "" },
    { from: range.to, to: range.to + 7, expect: "</Text>", insert: "" },
  ];
}

/** Take a colour or a highlight off the whole of a node: the attribute off the `<Text>`
 *  that wraps exactly it, the whole `<Text>` when nothing else is on it. Null when no
 *  such `<Text>` sets it. */
function unstyleSplices(source: string, range: { from: number; to: number }, attr: "tone" | "highlight"): Splice[] | null {
  const tag = textAround(source, range);
  if (!tag || tag.attrs.some((a) => !a.name)) return null;
  const own = tag.attrs.find((a) => a.name === attr);
  if (!own) return null;
  if (tag.attrs.length === 1) {
    return [
      { from: tag.from, to: tag.end, expect: source.slice(tag.from, tag.end), insert: "" },
      { from: range.to, to: range.to + 7, expect: "</Text>", insert: "" },
    ];
  }
  // Only the attribute and the space before it.
  let from = own.from;
  while (from > tag.nameEnd && /\s/.test(source[from - 1]!)) from--;
  return [{ from, to: own.to, expect: source.slice(from, own.to), insert: "" }];
}

/** The mark a mark op puts on an MDX text: a wrap around [from, to) of the typed text,
 *  or, on the whole of it, a mark taken off, a colour, size or highlight set, or a
 *  colour or highlight taken off. */
function markOf(op: MarkOp, len: number): { wrap: Wrap } | { unwrap: Format | "link" } | { restyle: TextAttr; value: string } | { unstyle: "tone" | "highlight" } | { restep: 1 | -1; own: number | null } | { unsize: true } | null {
  if (op.mark === "bold" || op.mark === "italic" || op.mark === "strike" || op.mark === "underline") {
    if (op.value === true) return { wrap: { kind: "format", format: op.mark } };
    return op.value === false ? { unwrap: op.mark } : null;
  }
  if (op.mark === "link") {
    if (typeof op.value === "string") return { wrap: { kind: "link", href: op.value } };
    return op.value === null ? { unwrap: "link" } : null;
  }
  if ((op.mark === "tone" || op.mark === "highlight") && op.value === null) return { unstyle: op.mark };
  // A size taken off: on the whole text only (the `<Text>` around exactly it).
  if (op.mark === "size" && op.value === null) return op.from === 0 && op.to === len ? { unsize: true } : null;
  if (op.mark === "step" && (op.value === 1 || op.value === -1)) {
    // On the whole text: the step of the `<Text>` around exactly it; on some of its
    // words: a `<Text step>` around them, which goes from the size around it.
    if (op.from === 0 && op.to === len) return { restep: op.value, own: typeof op.own === "number" && Number.isFinite(op.own) && op.own > 0 && op.own <= 10_000 ? op.own : null };
    return { wrap: { kind: "text", attr: "step", value: String(op.value) } };
  }
  if ((op.mark === "tone" || op.mark === "size" || op.mark === "highlight") && typeof op.value === "string") {
    // On the whole text: on the `<Text>` around exactly it, or a new one.
    if (op.from === 0 && op.to === len) return { restyle: op.mark, value: op.value };
    return { wrap: { kind: "text", attr: op.mark, value: op.value } };
  }
  return null;
}

/** Plan text ops found by the page's hint (each with `at`), a mark only right after
 *  the first one's text: every text planned on `src` itself, as one change. */
export function planAtOps(src: string, ops: ReadonlyArray<TextOp | MarkOp>): OpPlanned {
  const splices: Splice[] = [];
  for (let i = 0; i < ops.length; i++) {
    const t = ops[i]!;
    if (t.op !== "text" || !t.at || typeof t.was !== "string" || typeof t.value !== "string") return refuse("invalid", PAGE_WORDS.invalid);
    const next = ops[i + 1];
    const mark = next && next.op === "mark" ? next : null;
    if (mark) {
      if (i !== 0 || !mark.at || mark.at.kind !== t.at.kind || mark.at.from !== t.at.from || mark.at.to !== t.at.to) return refuse("invalid", PAGE_WORDS.invalid);
      i++;
    }
    const at = t.at;
    const was = t.was;
    const now = t.value;
    if (was.length > MAX_TEXT || now.length > MAX_TEXT) return refuse("invalid", PAGE_WORDS["too-much"]);
    if (at.kind === "literal") {
      if (mark) return refuse("no-marks", PAGE_WORDS["no-marks"]);
      const lit = findLiterals(src, was).find((l) => l.from === at.from && l.to === at.to);
      if (!lit) return refuse("code", PAGE_WORDS["from-code"]);
      const s = literalSplices(src, lit, was, now);
      if ("problem" in s) return s.problem === "stale" ? refuse("stale", PAGE_WORDS.stale) : refuse("invalid", s.problem);
      splices.push(...s);
      continue;
    }
    const range = locateStamp(src, { ...at, original: was });
    if (!range) return refuse("stale", PAGE_WORDS.stale);
    const m = mark ? markOf(mark, now.length) : null;
    if (mark && !m) return refuse("invalid", PAGE_WORDS.invalid);
    if (m && !("wrap" in m)) {
      if (now !== was) return refuse("invalid", PAGE_WORDS.invalid);
      const unsize = () => {
        const tag = textAround(src, range);
        return tag && textSize(src, tag) ? sizeTag(src, tag, range, null) : null;
      };
      const s = "unwrap" in m ? unwrapSplices(src, range, m.unwrap) : "unstyle" in m ? unstyleSplices(src, range, m.unstyle) : "restep" in m ? restepSplices(src, range, m.restep, m.own) : "unsize" in m ? unsize() : restyleSplices(src, range, m.restyle, m.value);
      if (s && "refused" in s) return refuse("invalid", s.refused);
      if (!s) return refuse("invalid", PAGE_WORDS.invalid);
      splices.push(...s);
      continue;
    }
    const s = stampSplice(src, range, { original: was }, now, m && "wrap" in m ? { a: mark!.from, b: mark!.to, with: m.wrap } : undefined);
    if (s && "problem" in s) return refuse(s.problem, PAGE_WORDS[s.problem]);
    if (s) splices.push(s);
  }
  if (splices.length === 0) return { ok: true, splices, selection: null };
  const sorted = orderedSplices(splices);
  if (!sorted) return refuse("invalid", PAGE_WORDS.invalid);
  if (!splicesFit(src, sorted)) return refuse("stale", PAGE_WORDS.stale);
  return { ok: true, splices: sorted, selection: null };
}

/** Why a text from the page cannot be changed or saved, in words. */
export const PAGE_WORDS = {
  stale: "This slide changed since it was shown. Your text is kept; it is saved once the slide has caught up.",
  "not-on-slide": "This text is not part of the slide's own files. Ask the assistant to change it.",
  "from-code": "This text comes from the slide's layout or data. Ask the assistant to change it.",
  ambiguous: "This text appears more than once on the slide. Ask the assistant to change this one.",
  "no-marks": "Bold, italic, underline, links, colours, highlights and sizes work on the text of the slide's layout and on text written in MDX. This text is set in code: ask the assistant.",
  invalid: "This change cannot be made by hand. Ask the assistant.",
  "too-much": "This change is too large to make by hand. Ask the assistant.",
  "not-by-hand": LOCK_WORDS.layerKind,
} as const;
