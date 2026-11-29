// A slide's speaker notes as a node of its document: `export const notes = "..."` in
// the slide's own file (TSX or MDX), read when it is a plain string (quotes or a
// template string without `${}`), and written with `set` on the path `notes`. A
// text without line breaks keeps the quote it was written in (a double quote for new
// notes); one with line breaks is a template string. Quotes, backslashes, backticks
// and `${` are escaped, so the file reads back as exactly the words typed. Empty
// notes take the export out again. Notes the file works out in code (JSX, a call, a
// name) are shown read-only, with the reason in words. Pure and browser-safe.

import { quoteString, readLiteralAt } from "../literal-value";
import type { Splice } from "../splice";
import { mdxBlocks } from "../blocks";
import { finish, OP_WORDS, refuse, type OpPlanned } from "./result";

export const NOTES_PATH = "notes";

export const NOTES_WORDS = {
  code: "These notes are written in code in the slide's file (with formatting or worked out). Change them in the Code tab, or ask the assistant.",
  twice: "This slide's file states its notes twice. Ask the assistant to tidy it up.",
  tooLong: "Speaker notes by hand take up to 20,000 characters.",
} as const;

/** Notes by hand take this many characters at most. */
export const NOTES_MAX = 20_000;

/** The notes as the file states them. */
export type NotesNode =
  /** None yet. */
  | { state: "absent" }
  /** A plain string: its words, where its literal is, and its quote. */
  | { state: "text"; value: string; range: { from: number; to: number }; quote: '"' | "'" | "`"; statement: { from: number; to: number } }
  /** Code, or written twice: read-only, `why` says so. */
  | { state: "code"; why: string };

const EXPORT = /^[ \t]*export[ \t]+(?:const|let)[ \t]+notes\b[ \t]*(?::[^=\n]*)?=[ \t]*/gm;

/** Where the file may state its exports: all of a code file; of an MDX file, its ESM
 *  blocks only (prose that says "export const notes" is no export). */
function exportRanges(file: string, src: string): Array<{ from: number; to: number }> {
  if (!file.endsWith(".mdx")) return [{ from: 0, to: src.length }];
  return mdxBlocks(src)
    .filter((b) => b.kind === "esm")
    .map((b) => ({ from: b.from, to: b.to }));
}

/** The end of a statement after its expression: an optional semicolon on the same
 *  line, then the line break. */
function statementEnd(src: string, at: number): number {
  let i = at;
  while (i < src.length && (src[i] === " " || src[i] === "\t")) i++;
  if (src[i] === ";") i++;
  while (i < src.length && (src[i] === " " || src[i] === "\t")) i++;
  if (src[i] === "\r") i++;
  if (src[i] === "\n") i++;
  return i;
}

/** Read a slide file's notes. */
export function readNotes(file: string, src: string): NotesNode {
  const hits: Array<{ from: number; at: number; end: number }> = [];
  for (const r of exportRanges(file, src)) {
    const part = src.slice(r.from, r.to);
    for (const m of part.matchAll(EXPORT)) hits.push({ from: r.from + m.index!, at: r.from + m.index! + m[0].length, end: r.to });
  }
  if (hits.length === 0) return { state: "absent" };
  if (hits.length > 1) return { state: "code", why: NOTES_WORDS.twice };
  const h = hits[0]!;
  const v = readLiteralAt(src, h.at, h.end);
  if (!v || v.lit.kind !== "string") return { state: "code", why: NOTES_WORDS.code };
  // Only the string may stand there: a `+` or a call after it is code.
  const rest = src.slice(v.to, h.end);
  if (!/^[ \t]*;?[ \t]*(\r?\n|$)/.test(rest)) return { state: "code", why: NOTES_WORDS.code };
  return { state: "text", value: v.lit.value, range: { from: v.lit.from, to: v.lit.to }, quote: v.lit.quote, statement: { from: h.from, to: statementEnd(src, v.to) } };
}

/** A template string of the words: backslashes, backticks and `${` escaped. */
function templateString(value: string): string {
  let out = "`";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" || ch === "`") out += "\\" + ch;
    else if (ch === "$" && value[i + 1] === "{") out += "\\$";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\u2028") out += "\\u2028";
    else if (ch === "\u2029") out += "\\u2029";
    else if (ch < " " && ch !== "\n" && ch !== "\t") out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return out + "`";
}

/** The words as a string literal: one line keeps the quote it had (a double quote
 *  for new notes, and for notes that were a template string); line breaks make it a
 *  template string. */
export function notesLiteral(value: string, quote: '"' | "'" | "`" = '"'): string {
  if (/\n/.test(value)) return templateString(value);
  return quoteString(value, quote === "'" ? "'" : '"');
}

/** Whether the file's statements end with a semicolon (its imports, else its exports). */
function semicolons(src: string): boolean {
  const lines = src.split("\n").filter((l) => /^\s*(import|export)\b/.test(l));
  const ending = lines.filter((l) => /[;)}\]"'`\w]\s*$/.test(l));
  if (ending.length === 0) return true;
  return ending.filter((l) => /;\s*$/.test(l)).length * 2 >= ending.length;
}

/** Plan new notes for a slide: written in, changed, or taken out when empty. */
export function planNotesSet(file: string, src: string, value: unknown): OpPlanned {
  if (typeof value !== "string") return refuse("invalid", OP_WORDS.invalid);
  if (value.length > NOTES_MAX) return refuse("invalid", NOTES_WORDS.tooLong);
  const words = value.replace(/\r\n?/g, "\n");
  const n = readNotes(file, src);
  if (n.state === "code") return refuse("code", n.why);
  const empty = words.trim() === "";
  if (n.state === "absent") {
    if (empty) return { ok: true, splices: [], selection: null };
    // At the end of the file, after a blank line (an MDX export is a paragraph of its own).
    const end = src.length;
    const lead = src.endsWith("\n\n") ? "" : src.endsWith("\n") ? "\n" : src.length === 0 ? "" : "\n\n";
    const semi = !file.endsWith(".mdx") && semicolons(src) ? ";" : "";
    return finish(src, [{ from: end, to: end, expect: "", insert: `${lead}export const notes = ${notesLiteral(words)}${semi}\n` }], null);
  }
  if (empty) {
    // The statement goes, with a blank line before it that only set it apart.
    let from = n.statement.from;
    const before = src.slice(0, from);
    const blank = /\n[ \t]*\n$/.exec(before);
    if (blank && n.statement.to >= src.length) from -= blank[0].length - 1;
    return finish(src, [{ from, to: n.statement.to, expect: src.slice(from, n.statement.to), insert: "" }], null);
  }
  if (words === n.value) return { ok: true, splices: [], selection: null };
  const text = notesLiteral(words, n.quote);
  return finish(src, [{ from: n.range.from, to: n.range.to, expect: src.slice(n.range.from, n.range.to), insert: text }], null);
}
