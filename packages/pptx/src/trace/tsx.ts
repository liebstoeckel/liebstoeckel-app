// The literals of a TSX or JSX slide: the strings of its own code whose words may show on
// the slide (JSX text, a string handed to a component as a prop, a string or a template
// without expressions in braces), where each one sits in the file, marking them for a
// build that shows which words come from which, and writing new words back into one of
// them in its own form.
//
// The TypeScript compiler reads the code. It is loaded only when a slide is traced or
// patched, so a deck without slides drawn by their own code never loads it.

import type TS from "typescript";
import { literalProblem } from "@liebstoeckel/dev-server/edit";

/** `mdx-text`: a span of an MDX slide's Markdown (see `mdx.ts`); the others are TSX or JSX. */
export type LiteralKind = "jsx-text" | "jsx-attr" | "string" | "template" | "mdx-text";

/** A string literal of the slide's source whose words may show on the slide. */
export interface Literal {
  /** Its number in the source, in source order from 0. */
  n: number;
  kind: LiteralKind;
  /** Its place in the source, as UTF-16 offsets: the whole token (quotes included) or the JSX text. */
  start: number;
  end: number;
  /** The words it renders as (JSX text with its white space handled as JSX does, entities decoded). */
  value: string;
}

let loaded: Promise<typeof TS> | null = null;
/** The TypeScript compiler, loaded on first use. */
const typescript = (): Promise<typeof TS> => (loaded ??= import("typescript").then((m) => ((m as { default?: typeof TS }).default ?? (m as unknown as typeof TS))));

/** Props of a component that name a look or a thing rather than hold words: never marked,
 *  so a marker cannot change what the component draws. */
const NOT_WORDS = new Set(["className", "class", "style", "key", "ref", "id", "href", "src", "as", "type", "role", "name", "variant", "tone", "kind", "size", "color", "icon", "align", "layout", "brand", "slot"]);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/** HTML entities as JSX decodes them; null for an entity outside the few it is sure of. */
export function decodeEntities(s: string): string | null {
  let bad = false;
  const out = s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(cp) || cp > 0x10ffff) return ((bad = true), m);
      return String.fromCodePoint(cp);
    }
    const v = ENTITIES[e];
    if (v === undefined) bad = true;
    return v ?? m;
  });
  return bad ? null : out;
}

/** JSX text as it renders: each line trimmed (the first only at its end, the last only at
 *  its start), lines with nothing left dropped, the rest joined by one space. */
export function cookJsxText(raw: string): string | null {
  const lines = raw.split(/\r\n|\n|\r/);
  const kept: string[] = [];
  lines.forEach((line, i) => {
    let l = line;
    if (i > 0) l = l.replace(/^[ \t]+/, "");
    if (i < lines.length - 1) l = l.replace(/[ \t]+$/, "");
    if (l) kept.push(l);
  });
  return decodeEntities(kept.join(" "));
}

/** Whether the tracing reads a file of this kind (TSX or JSX). */
export const traceable = (file: string): boolean => /\.(tsx|jsx)$/i.test(file);

/** The literals of a slide's source whose words may show on the slide, in source order. */
export async function findLiterals(source: string, file: string): Promise<Literal[]> {
  const ts = await typescript();
  const kind = /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.jsx$/i.test(file) ? ts.ScriptKind.JSX : /\.ts$/i.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const out: Omit<Literal, "n">[] = [];
  const stringish = (e: TS.Expression | undefined): e is TS.StringLiteral | TS.NoSubstitutionTemplateLiteral => !!e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e));
  const visit = (node: TS.Node): void => {
    if (ts.isJsxText(node)) {
      if (!node.containsOnlyTriviaWhiteSpaces) {
        const value = cookJsxText(source.slice(node.pos, node.end));
        if (value) out.push({ kind: "jsx-text", start: node.pos, end: node.end, value });
      }
      return;
    }
    if (ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) && stringish(node.expression)) {
      const e = node.expression;
      out.push({ kind: ts.isStringLiteral(e) ? "string" : "template", start: e.getStart(sf), end: e.end, value: e.text });
      return;
    }
    if (ts.isJsxAttribute(node) && node.initializer) {
      const owner = node.parent.parent;
      const name = node.name.getText(sf);
      if ((ts.isJsxOpeningElement(owner) || ts.isJsxSelfClosingElement(owner)) && /^[A-Z]/.test(owner.tagName.getText(sf)) && !NOT_WORDS.has(name) && !name.startsWith("on")) {
        const init = node.initializer;
        if (ts.isStringLiteral(init)) {
          const value = decodeEntities(source.slice(init.getStart(sf) + 1, init.end - 1));
          if (value !== null) out.push({ kind: "jsx-attr", start: init.getStart(sf), end: init.end, value });
        } else if (ts.isJsxExpression(init) && stringish(init.expression)) {
          const e = init.expression;
          out.push({ kind: ts.isStringLiteral(e) ? "string" : "template", start: e.getStart(sf), end: e.end, value: e.text });
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out.sort((a, b) => a.start - b.start).map((l, n) => ({ ...l, n }));
}

// ---- markers ----

const OPEN = "\uE000";
const CLOSE = "\uE001";
/** The private-use marker that names a literal in a marked build. */
export const markOf = (n: number): string => `${OPEN}${n}${CLOSE}`;
const MARK = /\uE000(\d+)\uE001/g;

/** The words of a marked text node without its markers. */
export const stripMarks = (s: string): string => s.replace(MARK, "");

/** The literal numbers a marked text node holds, in order. */
export const marksIn = (s: string): number[] => [...s.matchAll(MARK)].map((m) => Number(m[1]));

/** The source with a marker at the start of each literal's words. */
export function markSource(source: string, lits: readonly Literal[]): string {
  let out = source;
  for (const l of [...lits].sort((a, b) => b.start - a.start)) {
    const at = l.kind === "jsx-text" ? l.start + Math.max(0, source.slice(l.start, l.end).search(/\S/)) : l.start + 1;
    out = `${out.slice(0, at)}${markOf(l.n)}${out.slice(at)}`;
  }
  return out;
}

// ---- new words back ----

const jsString = (v: string, q: string): string => `${q}${v.replace(/\\/g, "\\\\").replace(new RegExp(q, "g"), `\\${q}`).replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")}${q}`;

/** A literal's new source text for new words, in the literal's own form. Every character
 *  that could end the literal or start code is escaped for its form. */
export function literalSource(l: Literal, raw: string, value: string): string {
  switch (l.kind) {
    case "jsx-text": {
      const lead = /^\s*/.exec(raw)![0];
      const trail = /\s*$/.exec(raw.slice(lead.length))![0];
      const core = value.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\{/g, "&#123;").replace(/\}/g, "&#125;");
      // The value's own leading and trailing space are those the raw text renders: kept as they are.
      return `${lead}${core}${trail}`;
    }
    case "jsx-attr": {
      const q = raw[0] === "'" ? "'" : '"';
      return /["'&\n\r{}<>]/.test(value) ? `{${JSON.stringify(value)}}` : `${q}${value}${q}`;
    }
    case "string":
      return jsString(value, raw[0] === "'" ? "'" : '"');
    case "mdx-text":
      throw new Error("a span of Markdown is patched by patchSpan");
    case "template":
      return `\`${value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;
  }
}

/** Why new words cannot go into a literal at all (the hand editor's rules for typed text:
 *  no line breaks or backslashes, nothing read as an entity, not too long), or null. */
export const wordsProblem = (value: string): string | null => literalProblem(value);

/** The source with one literal's words replaced, and nothing else changed. Throws when the
 *  result does not read back as the same literals with only that one's words new. */
export async function patchLiteral(source: string, file: string, l: Literal, value: string): Promise<string> {
  const raw = source.slice(l.start, l.end);
  const next = `${source.slice(0, l.start)}${literalSource(l, raw, value)}${source.slice(l.end)}`;
  const before = await findLiterals(source, file);
  const after = await findLiterals(next, file);
  // The same literals in the same order, each with its words, the patched one with the new words.
  const same = before.length === after.length && before.every((b, i) => (b.n === l.n ? after[i]!.value === value : after[i]!.value === b.value && after[i]!.kind === b.kind));
  if (!same) throw new Error(`the patched literal does not read back as ${JSON.stringify(value)}`);
  return next;
}

/** The 1-based line of an offset in a source. */
export function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}
