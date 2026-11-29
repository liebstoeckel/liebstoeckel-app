// A text a layout slide does not state yet, added by hand, and taken out again once
// its words are all gone. A layout's optional texts (a kicker, a subtitle, a caption,
// a byline) are props the file may leave out; the slide shows nothing for them then,
// so there is nothing on it to click and type into. `insert` of an attribute writes
// one in, in the layout schema's order among the props the file states, on a line of
// its own when the element writes its props one per line, in the quote the file's
// other strings use; it starts with the schema's placeholder words (or a word of its
// own) and selects them, so typing replaces them. `remove` of such a text prop takes
// the attribute out again, only while its words are empty (what is left after a
// person deleted them all). Only props of the layout that render as a part of their
// own. Pure and browser-safe.

import { LAYOUT_SCHEMA, plainText } from "@liebstoeckel/components/markup";
import { quoteString } from "../literal-value";
import type { Splice } from "../splice";
import { MODEL_WORDS, nodeAt, readSlide, type SlideDoc } from "./read";
import { finish, OP_WORDS, refuse, type OpPlanned } from "./result";

/** A text prop written in: its prop name, and the words it starts with (the schema's
 *  placeholder when left out). */
export type AttrInsertOp = { op: "insert"; attr: string; value?: string };

export const ADD_TEXT_WORDS = {
  there: "This slide has that text already. Click it on the slide to change it.",
  notOptional: "This text is not one this slide can add or take away.",
  notEmpty: "This text still has words. Delete them first, or ask the assistant.",
} as const;

/** The words a new text starts with when the layout has no placeholder for it. */
const START: Record<string, string> = {
  kicker: "A word above the title",
  byline: "Your name",
  contact: "Where to find you",
  title: "Title",
};

/** What a person calls a text prop, for "Add a ..." (the prop's own name otherwise). */
const NOUN: Record<string, string> = {
  kicker: "kicker",
  title: "title",
  subtitle: "subtitle",
  insight: "takeaway",
  caption: "caption",
  byline: "byline",
  contact: "contact line",
  attribution: "name of who said it",
};

/** A text the slide can take but does not state. */
export interface MissingText {
  /** The prop (`kicker`). */
  attr: string;
  /** The part it shows as (`kicker`). */
  path: string;
  /** "Add a kicker", "Add an ...". */
  label: string;
  /** The words it starts with. */
  start: string;
}

const article = (noun: string) => (/^[aeiou]/i.test(noun) ? "an" : "a");

/** The words a new text of a layout's prop starts with. */
export function startWords(layout: string, attr: string): string | null {
  const f = Object.hasOwn(LAYOUT_SCHEMA, layout) ? LAYOUT_SCHEMA[layout]!.props[attr] : undefined;
  if (!f || f.kind !== "text") return null;
  return typeof f.placeholder === "string" ? f.placeholder : (START[attr] ?? attr.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()));
}

/** Whether a prop of a layout is an optional text that shows as a part of its own. */
function optionalText(layout: string, attr: string): { part: string } | null {
  const f = Object.hasOwn(LAYOUT_SCHEMA, layout) && Object.hasOwn(LAYOUT_SCHEMA[layout]!.props, attr) ? LAYOUT_SCHEMA[layout]!.props[attr]! : undefined;
  if (!f || f.kind !== "text" || f.required || !f.part || attr === "children") return null;
  return { part: f.part };
}

/** The optional texts of a slide's layout its file does not state, in the schema's
 *  order. None when the slide hands its props over with a spread. */
export function missingTexts(doc: SlideDoc): MissingText[] {
  if (doc.element.attrs.some((a) => a.name === null)) return [];
  const out: MissingText[] = [];
  for (const attr of Object.keys(LAYOUT_SCHEMA[doc.layout]!.props)) {
    const o = optionalText(doc.layout, attr);
    if (!o || doc.element.attrs.some((a) => a.name === attr)) continue;
    const noun = NOUN[attr] ?? attr.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
    out.push({ attr, path: o.part, label: `Add ${article(noun)} ${noun}`, start: startWords(doc.layout, attr)! });
  }
  return out;
}

/** The quote the element's string attributes use (a double quote when none says). */
function attrQuote(src: string, doc: SlideDoc): '"' | "'" {
  for (const a of doc.element.attrs) {
    const c = a.value ? src[a.value.from] : undefined;
    if (c === '"' || c === "'") return c;
  }
  return '"';
}

/** A text as a JSX attribute's value in the file's quote: a plain attribute string
 *  while the words allow it, else a JavaScript string in braces. */
function attrValue(value: string, q: '"' | "'"): string {
  if (!value.includes(q) && !/[&{}<>\\\n\r\u2028\u2029\u00a0]/.test(value)) return q + value + q;
  return `{${quoteString(value, q)}}`;
}

/** The line indentation at a place. */
function indentAt(src: string, at: number): string {
  const line = src.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(src.slice(line, at))![0];
}

/** The splice that writes `text` (a whole attribute) into the element, in the
 *  schema's order among the props it states: after the last one the schema lists
 *  before it, else before the first one. On a line of its own when the element puts
 *  its props on lines of their own. */
function attrSplice(src: string, doc: SlideDoc, attr: string, text: string): Splice {
  const el = doc.element;
  const order = Object.keys(LAYOUT_SCHEMA[doc.layout]!.props);
  const rank = (name: string | null) => (name === null ? -1 : order.indexOf(name));
  const mine = order.indexOf(attr);
  const named = el.attrs.filter((a) => a.name !== null);
  const before = named.filter((a) => rank(a.name) >= 0 && rank(a.name) < mine);
  const prev = before[before.length - 1];
  const next = prev ? undefined : named[0];
  // One per line: the white space before some attribute holds a line break; a new
  // line takes the indentation of the first attribute that starts one.
  const starts = named.find((a, i) => /\n/.test(src.slice(i === 0 ? el.nameTo : named[i - 1]!.to, a.from)));
  const gap = starts ? `\n${indentAt(src, starts.from)}` : " ";
  if (prev) return { from: prev.to, to: prev.to, expect: "", insert: gap + text };
  if (next) return { from: next.from, to: next.from, expect: "", insert: text + gap };
  return { from: el.nameTo, to: el.nameTo, expect: "", insert: ` ${text}` };
}

/** Plan the insert of a text prop the slide does not state. */
export function planAttrInsert(file: string, src: string, op: AttrInsertOp): OpPlanned {
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", OP_WORDS.notLayout);
  if (typeof op.attr !== "string" || op.attr.length > 40) return refuse("invalid", OP_WORDS.invalid);
  const o = optionalText(doc.layout, op.attr);
  if (!o) return refuse("invalid", ADD_TEXT_WORDS.notOptional);
  if (doc.element.attrs.some((a) => a.name === null)) return refuse("code", MODEL_WORDS.spread);
  if (doc.element.attrs.some((a) => a.name === op.attr)) return refuse("invalid", ADD_TEXT_WORDS.there);
  const words = op.value === undefined ? startWords(doc.layout, op.attr)! : op.value;
  if (typeof words !== "string" || words.length === 0 || words.length > 400 || /[\n\r\u2028\u2029]/.test(words)) return refuse("invalid", OP_WORDS.invalid);
  const text = `${op.attr}=${attrValue(words, attrQuote(src, doc))}`;
  const shown = plainText(words);
  return finish(src, [attrSplice(src, doc, op.attr, text)], { path: o.part, text: { from: 0, to: shown.length, expect: shown } });
}

/** The layout prop a text path names, when it is an optional text the slide states. */
function statedOptional(doc: SlideDoc, path: string): { attr: string; a: SlideDoc["element"]["attrs"][number] } | null {
  for (const attr of Object.keys(LAYOUT_SCHEMA[doc.layout]!.props)) {
    const o = optionalText(doc.layout, attr);
    if (!o || o.part !== path) continue;
    const named = doc.element.attrs.filter((a) => a.name === attr);
    return named.length === 1 ? { attr, a: named[0]! } : null;
  }
  return null;
}

/** Whether `path` names an optional text prop of the slide (stated or not): the panel
 *  and the page take an emptied one out instead of keeping an empty string. */
export function isOptionalText(doc: SlideDoc, path: string): boolean {
  return Object.keys(LAYOUT_SCHEMA[doc.layout]!.props).some((attr) => optionalText(doc.layout, attr)?.part === path);
}

/** Plan taking out an optional text prop whose words are all gone. */
export function planTextRemove(file: string, src: string, path: string): OpPlanned {
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", OP_WORDS.notLayout);
  if (doc.element.attrs.some((a) => a.name === null)) return refuse("code", MODEL_WORDS.spread);
  const s = statedOptional(doc, path);
  const n = nodeAt(doc, path);
  if (!s || !n) return refuse("unknown", OP_WORDS.unknown);
  if (n.why) return refuse("code", n.why);
  if (typeof n.value !== "string") return refuse("code", MODEL_WORDS.code);
  if (plainText(n.value).trim() !== "") return refuse("invalid", ADD_TEXT_WORDS.notEmpty);
  // The attribute, with the white space before it (its own line, when it had one).
  let from = s.a.from;
  while (from > doc.element.nameTo && /\s/.test(src[from - 1]!)) from--;
  return finish(src, [{ from, to: s.a.to, expect: src.slice(from, s.a.to), insert: "" }], null);
}

/** The removals of every optional text the slide states with no words (after typing
 *  in one ends): none when there is none. */
export function emptyTextOps(file: string, src: string): Array<{ op: "remove"; path: string }> {
  const doc = readSlide(file, src);
  if (!doc || doc.element.attrs.some((a) => a.name === null)) return [];
  const out: Array<{ op: "remove"; path: string }> = [];
  for (const attr of Object.keys(LAYOUT_SCHEMA[doc.layout]!.props)) {
    const o = optionalText(doc.layout, attr);
    const n = o ? nodeAt(doc, o.part) : undefined;
    if (o && n && n.range && !n.why && typeof n.value === "string" && plainText(n.value).trim() === "" && statedOptional(doc, o.part)) out.push({ op: "remove", path: o.part });
  }
  return out;
}
