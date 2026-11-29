// The texts of a layout slide as the file writes them: the one layout element of a
// slide file, the strings in the text props that layout documents (with their path,
// where they are and how they are quoted), and which of them a page means when it
// names a text by how it shows (the nth of as many equal texts on the slide). The
// editor turns such a page's hint into a path here; the changes themselves are the
// text and mark ops of the document model. Nothing else of the file is read as slide
// text: a forged page can at most name text the slide shows in a layout's text prop.
// Pure and browser-safe.

import { LAYOUT_SCHEMA, plainText } from "@liebstoeckel/components/markup";
import { elementsOf, namedImports } from "./components";
import { attrOf, type JsxElement } from "./jsx-scan";
import { readLiteral, type Lit } from "./literal-value";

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
  for (const b of namedImports(src)) if (b.spec === LAYOUT_PACKAGE && Object.hasOwn(LAYOUT_SCHEMA, b.imported)) local.set(b.local, b.imported);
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
  // A big-number slide's part names say `stat` where the prop is `stats`.
  const at = typeof part === "string" ? all.filter((s) => s.path.replace(/^stats\./, "stat.") === part) : [];
  return at.length === 1 || empty ? at : all;
}

/** Pick the string a page target means: the only one that renders as its text, or
 *  the nth when the slide shows as many of them as the file has. */
export function pickRich(found: RichString[], nth: number, of: number): RichString | "not-found" | "ambiguous" {
  if (found.length === 0) return "not-found";
  if (found.length === 1) return found[0]!;
  if (Number.isInteger(nth) && of === found.length && nth >= 0 && nth < found.length) return found[nth]!;
  return "ambiguous";
}
