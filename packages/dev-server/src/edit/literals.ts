// Text a slide's code states plainly: a string in quotes (`title="Where they come
// from."`, `bullets={["One", "Two"]}`) or a line of JSX text (`<p>Hello</p>`). A
// layout renders it as it is, so text on the slide can be matched back to the
// source by value, without a parser. Only what is unambiguous counts: the rendered
// text must appear in exactly that form, and an edit writes it back so that it
// can never leave its string (or its JSX text) whatever the person typed.
// Pure and browser-safe.

import type { Splice } from "./splice";

export type LiteralKind = "quoted" | "jsx-text";

export interface Literal {
  kind: LiteralKind;
  /** The text's own range (inside the quotes for a quoted string). */
  from: number;
  to: number;
  /** The quote character of a quoted string. */
  quote?: '"' | "'";
}

/** Longest text matched by value (a title, a bullet; never a paragraph of code). */
export const MAX_LITERAL = 2000;
/** Occurrences looked at per search, so a crafted file cannot make it slow. */
const MAX_OCCURRENCES = 200;

/** Attributes whose strings are never slide text, even when they equal it. */
const NOT_TEXT = /(?:^|[\s{,(])(?:className|class|style|src|href|id|key|ref|type|as|htmlFor|role|data-[\w-]+|aria-[\w-]+)\s*=\s*$/;
/** A module specifier: `from "x"`, `import "x"`, `import("x")`, `require("x")`. */
const SPECIFIER = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*$/;

function isSpace(c: string | undefined): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

/** What an occurrence of `text` at `at` is, or null when it is not plain slide text. */
function classify(source: string, at: number, text: string): Literal | null {
  const end = at + text.length;
  const before = source[at - 1];
  const after = source[end];
  const lead = source.slice(Math.max(0, at - 41), at - 1);
  if ((before === '"' || before === "'") && after === before) {
    if (text.includes(before)) return null;
    if (SPECIFIER.test(lead) || NOT_TEXT.test(lead)) return null;
    return { kind: "quoted", from: at, to: end, quote: before };
  }
  if (before === "`" || after === "`") return null;
  // JSX text: only whitespace between it and the tags (or braces) around it.
  let i = at - 1;
  while (i >= 0 && isSpace(source[i])) i--;
  let j = end;
  while (j < source.length && isSpace(source[j])) j++;
  if (source[i] === ">" && (source[j] === "<" || source[j] === "{") && source[i - 1] !== "=") return { kind: "jsx-text", from: at, to: end };
  return null;
}

/** Can `text` be matched by value at all: one line, no characters that would make
 *  its source differ from what renders. */
export function matchableText(text: string): boolean {
  return text.trim().length > 0 && text.length <= MAX_LITERAL && !/[\n\r\\{}<>`\u2028\u2029]/.test(text) && !/&[#\w]+;/.test(text);
}

/** Every place in `source` where `text` is a quoted string or JSX text, in file order. */
export function findLiterals(source: string, text: string): Literal[] {
  if (!matchableText(text)) return [];
  const out: Literal[] = [];
  let seen = 0;
  for (let at = source.indexOf(text); at >= 0 && seen < MAX_OCCURRENCES; at = source.indexOf(text, at + 1), seen++) {
    const lit = classify(source, at, text);
    if (lit) out.push(lit);
  }
  return out;
}

/** Why typed text cannot be written into a literal of this kind, or null. */
export function literalProblem(now: string): string | null {
  if (/[\n\r\\\u2028\u2029]/.test(now)) return "Line breaks and backslashes cannot go into this text by hand.";
  if (/&[#\w]+;/.test(now)) return "This text would be read as an HTML entity.";
  if (now.length > MAX_LITERAL) return "This text is too long to change by hand.";
  return null;
}

/** The splices that turn `lit` (currently `original`) into `now`. Quoted strings
 *  keep their quote unless the new text contains it, then they switch to the other
 *  one; JSX text with characters JSX reads as code becomes a quoted expression. */
export function literalSplices(source: string, lit: Literal, original: string, now: string): Splice[] | { problem: string } {
  const problem = literalProblem(now);
  if (problem) return { problem };
  if (source.slice(lit.from, lit.to) !== original) return { problem: "stale" };
  if (lit.kind === "quoted") {
    const q = lit.quote!;
    if (!now.includes(q)) return diff(lit.from, original, now);
    const other = q === '"' ? "'" : '"';
    if (now.includes(other)) return { problem: "This text has both kinds of quotation marks; change it through the assistant." };
    // The whole string, quotes included, in the other quote.
    return [{ from: lit.from - 1, to: lit.to + 1, expect: q + original + q, insert: other + now + other }];
  }
  if (/[{}<>]/.test(now) || now.trim() !== now) {
    return [{ from: lit.from, to: lit.to, expect: original, insert: `{${JSON.stringify(now)}}` }];
  }
  return diff(lit.from, original, now);
}

function diff(offset: number, before: string, after: string): Splice[] {
  let pre = 0;
  while (pre < before.length && pre < after.length && before[pre] === after[pre]) pre++;
  let suf = 0;
  while (suf < before.length - pre && suf < after.length - pre && before[before.length - 1 - suf] === after[after.length - 1 - suf]) suf++;
  if (pre === before.length && pre === after.length) return [];
  return [{ from: offset + pre, to: offset + before.length - suf, expect: before.slice(pre, before.length - suf), insert: after.slice(pre, after.length - suf) }];
}
