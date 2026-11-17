// Marks on the text of a layout slide: the layouts of @liebstoeckel/components
// render their text props with a small inline markup (`**bold**`,
// `[word]{tone=accent}`, `[text](https://...)`), so a mark from the formatting bar
// is a change inside one string of the slide's own file. The page names the text as
// it shows (the nth of as many equal texts on the slide) and the change: new text,
// or a mark over a range of it. The editor finds the strings of the slide's one
// layout element, in the text props that layout documents, that render as that
// text, applies the change to the marks per character and writes the string back
// inside its quotes, escaped for JavaScript and for the markup. Nothing else of the
// file is read as slide text: a forged page can at most mark text the slide shows
// in a layout's text prop. Pure and browser-safe.

import { LAYOUT_PARTS, parseRich, plainText, serialiseRich, TEXT_SIZES, TEXT_TONES, type CharMarks, type Mark, type RichRun } from "@liebstoeckel/components/markup";
import { elementsOf, namedImports } from "./components";
import { attrOf, type JsxElement } from "./jsx-scan";
import { quoteString, readLiteral, type Lit } from "./literal-value";
import { minimalSplice, type Splice } from "./splice";

/** The package whose layouts read the markup. */
export const LAYOUT_PACKAGE = "@liebstoeckel/components";

/** A text prop's string in the slide's file. */
export interface RichString {
  /** The prop it sits in, as a path (`title`, `bullets.2.detail`, `left.heading`). */
  path: string;
  /** The whole literal's range: quotes included (a JSX attribute's quotes, or a
   *  JavaScript string's). */
  from: number;
  to: number;
  /** A JSX attribute string (`title="..."`, no escapes) or a JavaScript string. */
  form: "attr" | "js";
  quote: '"' | "'" | "`";
  /** The string's value: what the layout reads. */
  value: string;
}

/** The slide's layout element and the layout it is. */
export interface LayoutElement {
  el: JsxElement;
  layout: string;
}

/** The one element of a slide file that is a layout imported from the layouts'
 *  package (under its own name or another), or null: none, or more than one. */
export function layoutElement(file: string, src: string): LayoutElement | null {
  const local = new Map<string, string>();
  for (const b of namedImports(src)) if (b.spec === LAYOUT_PACKAGE && Object.hasOwn(LAYOUT_PARTS, b.imported)) local.set(b.local, b.imported);
  if (local.size === 0) return null;
  const els = elementsOf(file, src);
  if (!els) return null;
  const hits = els.filter((e) => local.has(e.name));
  return hits.length === 1 ? { el: hits[0]!, layout: local.get(hits[0]!.name)! } : null;
}

type Shape = "string" | "bullets" | "column" | "stats";

/** The text props of each layout and what they hold. */
const TEXT_PROPS: Record<string, Record<string, Shape>> = {
  TitleSlide: { kicker: "string", title: "string", subtitle: "string", byline: "string", date: "string" },
  SectionSlide: { title: "string", subtitle: "string" },
  BulletsSlide: { kicker: "string", title: "string", bullets: "bullets" },
  TwoColumnSlide: { kicker: "string", title: "string", left: "column", right: "column" },
  QuoteSlide: { quote: "string", attribution: "string", role: "string" },
  BigStatSlide: { kicker: "string", title: "string", stats: "stats" },
  ChartSlide: { kicker: "string", title: "string", insight: "string" },
  ClosingSlide: { title: "string", subtitle: "string", contact: "string", url: "string" },
  ImageSlide: { kicker: "string", title: "string", caption: "string" },
};

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/** A JSX attribute string's value: what JSX reads from it (HTML entities decoded),
 *  or null when it holds an entity this does not know. */
export function jsxAttrString(raw: string): string | null {
  let unknown = false;
  const out = raw.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]{2,8});/g, (m, e: string) => {
    if (e.startsWith("#x")) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith("#")) return String.fromCodePoint(Number(e.slice(1)));
    if (Object.hasOwn(ENTITY, e)) return ENTITY[e]!;
    unknown = true;
    return m;
  });
  return unknown ? null : out;
}

function jsString(path: string, lit: Lit, out: RichString[]): void {
  if (lit.kind !== "string") return;
  out.push({ path, from: lit.from, to: lit.to, form: "js", quote: lit.quote, value: lit.value });
}

function entry(lit: Lit, key: string): Lit | undefined {
  return lit.kind === "object" ? lit.entries.find((e) => e.key === key)?.value : undefined;
}

function walk(path: string, shape: Shape, lit: Lit, out: RichString[]): void {
  if (shape === "string") return jsString(path, lit, out);
  if (shape === "bullets") {
    if (lit.kind !== "array") return;
    lit.items.forEach((item, i) => {
      if (item.kind === "string") return jsString(`${path}.${i}`, item, out);
      const text = entry(item, "text");
      const detail = entry(item, "detail");
      if (text) jsString(`${path}.${i}`, text, out);
      if (detail) jsString(`${path}.${i}.detail`, detail, out);
    });
    return;
  }
  if (shape === "column") {
    for (const key of ["heading", "text"]) {
      const v = entry(lit, key);
      if (v) jsString(`${path}.${key}`, v, out);
    }
    const b = entry(lit, "bullets");
    if (b) walk(`${path}.bullets`, "bullets", b, out);
    return;
  }
  if (lit.kind !== "array") return;
  lit.items.forEach((item, i) => {
    for (const key of ["label", "note"]) {
      const v = entry(item, key);
      if (v) jsString(`${path}.${i}.${key}`, v, out);
    }
  });
}

/** The strings in a layout element's text props, in file order. Props given as
 *  code (a variable, a call, a spread) hold none. */
export function layoutStrings(src: string, found: LayoutElement): RichString[] {
  const props = TEXT_PROPS[found.layout];
  if (!props) return [];
  const out: RichString[] = [];
  for (const a of found.el.attrs) {
    if (!a.name || !a.value || !Object.hasOwn(props, a.name)) continue;
    const shape = props[a.name]!;
    const raw = src.slice(a.value.from, a.value.to);
    const q = raw[0];
    if (q === '"' || q === "'") {
      if (shape !== "string") continue;
      const value = jsxAttrString(raw.slice(1, -1));
      if (value !== null) out.push({ path: a.name, from: a.value.from, to: a.value.to, form: "attr", quote: q, value });
      continue;
    }
    if (q !== "{") continue;
    const lit = readLiteral(src, a.value.from + 1, a.value.to - 1);
    if (lit) walk(a.name, shape, lit, out);
  }
  return out.sort((x, y) => x.from - y.from);
}

/** Longest text a mark goes on by hand. */
export const MAX_RICH = 2000;

export const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s()<>"'`\\]+$/;

/** The strings of a slide file's layout that render as `shown`, in file order. With
 *  `part` (the layout part the page found the text in), a string written at that path
 *  is the one, when there is one; an empty text is found only that way (the slide can
 *  hold empty strings it does not show). */
export function findRich(file: string, src: string, shown: string, part?: string): RichString[] {
  if (typeof shown !== "string" || shown.length > MAX_RICH) return [];
  const empty = shown === "";
  if (!empty && !shown.trim()) return [];
  if (empty && typeof part !== "string") return [];
  const found = layoutElement(file, src);
  if (!found) return [];
  const want = shown.replace(/\u00a0/g, " ");
  const all = layoutStrings(src, found).filter((s) => s.value.length <= MAX_RICH && plainText(s.value).replace(/\u00a0/g, " ") === want);
  const at = typeof part === "string" ? all.filter((s) => s.path === part) : [];
  return at.length === 1 || empty ? at : all;
}

/** A change to a layout text: new text, or a mark, a link or a colour/size over
 *  [a, b) of it (`on` false and `href` null take one off). */
export type RichChange =
  | { op: "text"; now: string }
  | { op: "mark"; a: number; b: number; mark: Mark; on: boolean }
  | { op: "link"; a: number; b: number; href: string | null }
  | { op: "style"; a: number; b: number; tone?: string; size?: string };

type Chars = { ch: string; marks: CharMarks }[];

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

const KEYS = ["bold", "italic", "strike", "href", "tone", "size"] as const;
function clean(m: CharMarks): CharMarks {
  const out: CharMarks = {};
  for (const k of KEYS) if (m[k] !== undefined && m[k] !== false) (out as Record<string, unknown>)[k] = m[k];
  return out;
}

/** A change applied to a string's value: the new value, or why it cannot be made. */
export function applyRich(value: string, change: RichChange): { ok: true; value: string } | { ok: false; why: "invalid" | "cannot-write" } {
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
  } else {
    const { a, b } = change;
    const ai = units.indexOf(a);
    const bi = units.indexOf(b);
    if (!Number.isInteger(a) || !Number.isInteger(b) || ai < 0 || bi < 0 || bi <= ai) return { ok: false, why: "invalid" };
    // A mark holds text, not only the spaces at its edges.
    const inner = plain.slice(a, b);
    if (!inner.trim()) return { ok: false, why: "invalid" };
    if (change.op === "mark" && change.mark !== "bold" && change.mark !== "italic" && change.mark !== "strike") return { ok: false, why: "invalid" };
    if (change.op === "link" && change.href !== null && (typeof change.href !== "string" || change.href.length > 2000 || !SAFE_HREF.test(change.href))) return { ok: false, why: "invalid" };
    if (change.op === "style") {
      if (change.tone !== undefined && !(TEXT_TONES as readonly string[]).includes(change.tone)) return { ok: false, why: "invalid" };
      if (change.size !== undefined && !(TEXT_SIZES as readonly string[]).includes(change.size)) return { ok: false, why: "invalid" };
      if (change.tone === undefined && change.size === undefined) return { ok: false, why: "invalid" };
    }
    next = chars.map((c, i) => {
      if (i < ai || i >= bi) return c;
      const m: CharMarks = { ...c.marks };
      if (change.op === "mark") {
        if (change.on) m[change.mark] = true;
        else delete m[change.mark];
      } else if (change.op === "link") {
        if (change.href === null) delete m.href;
        else m.href = change.href;
      } else {
        if (change.tone !== undefined) m.tone = change.tone as CharMarks["tone"];
        if (change.size !== undefined) m.size = change.size as CharMarks["size"];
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

export type RichPlanned = { ok: true; string: RichString; value: string; splices: Splice[] } | { ok: false; why: "not-found" | "ambiguous" | "invalid" | "cannot-write" };

/** Pick the string a page target means: the only one that renders as its text, or
 *  the nth when the slide shows as many of them as the file has. */
export function pickRich(found: RichString[], nth: number, of: number): RichString | "not-found" | "ambiguous" {
  if (found.length === 0) return "not-found";
  if (found.length === 1) return found[0]!;
  if (Number.isInteger(nth) && of === found.length && nth >= 0 && nth < found.length) return found[nth]!;
  return "ambiguous";
}

/** Plan changes, applied in order, on the nth of `of` texts that show `shown`. */
export function planRich(file: string, src: string, target: { shown: string; nth: number; of: number; part?: string }, changes: readonly RichChange[]): RichPlanned {
  const s = pickRich(findRich(file, src, target.shown, target.part), target.nth, target.of);
  if (typeof s === "string") return { ok: false, why: s };
  let value = s.value;
  for (const c of changes) {
    const r = applyRich(value, c);
    if (!r.ok) return r;
    value = r.value;
  }
  if (value === s.value) return { ok: true, string: s, value, splices: [] };
  const before = src.slice(s.from, s.to);
  const splice = minimalSplice(s.from, before, writeRichString(s, value));
  return { ok: true, string: s, value, splices: splice ? [splice] : [] };
}
