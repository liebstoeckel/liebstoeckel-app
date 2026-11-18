// JavaScript literals as a slide states them (`[{ label: "Q1", value: 128 }]`, `"row"`,
// `{560}`), read with every value's place in the source so a hand edit can rewrite
// one value, add or remove an array item, or swap two, and leave the rest of the
// text (its formatting, comments, quote style) as it was. Only plain data counts:
// strings (no `${}`), numbers, true, false, null, arrays and objects with plain
// keys. An identifier, a call, a spread or a computed key makes the whole literal
// "not a literal". Pure and browser-safe.

import type { Splice } from "./splice";

export type Lit =
  | { kind: "string"; from: number; to: number; value: string; quote: '"' | "'" | "`" }
  | { kind: "number"; from: number; to: number; value: number }
  | { kind: "boolean"; from: number; to: number; value: boolean }
  | { kind: "null"; from: number; to: number }
  | { kind: "array"; from: number; to: number; items: Lit[] }
  | { kind: "object"; from: number; to: number; entries: LitEntry[] }
  /** A bare name (`logo`), read only when a reader asks for it (`idents`): a binding
   *  the reader checks itself, never a value. */
  | { kind: "ident"; from: number; to: number; name: string };

export interface LitEntry {
  key: string;
  keyFrom: number;
  keyTo: number;
  /** The key as written: bare, or quoted. */
  keyQuote: '"' | "'" | null;
  value: Lit;
}

/** Literals larger than this are not read (a hand edit changes small data). */
const MAX_NODES = 5000;
const MAX_DEPTH = 12;

function skip(src: string, i: number, end: number): number {
  for (;;) {
    while (i < end && /\s/.test(src[i]!)) i++;
    if (src.startsWith("//", i)) {
      const nl = src.indexOf("\n", i);
      i = nl < 0 || nl > end ? end : nl + 1;
    } else if (src.startsWith("/*", i)) {
      const e = src.indexOf("*/", i + 2);
      if (e < 0 || e + 2 > end) return -1;
      i = e + 2;
    } else return i;
  }
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0" };

function readString(src: string, i: number, end: number): { value: string; to: number; quote: '"' | "'" | "`" } | null {
  const q = src[i] as '"' | "'" | "`";
  let out = "";
  for (let j = i + 1; j < end; j++) {
    const c = src[j]!;
    if (c === q) return { value: out, to: j + 1, quote: q };
    if (q === "`" && c === "$" && src[j + 1] === "{") return null;
    if (c === "\n" && q !== "`") return null;
    if (c === "\\") {
      const n = src[j + 1];
      if (n === undefined) return null;
      if (n === "u") {
        const m = /^u(?:\{([0-9a-fA-F]{1,6})\}|([0-9a-fA-F]{4}))/.exec(src.slice(j + 1, j + 10));
        if (!m) return null;
        out += String.fromCodePoint(parseInt(m[1] ?? m[2]!, 16));
        j += m[0].length;
        continue;
      }
      if (n === "x") {
        const m = /^x([0-9a-fA-F]{2})/.exec(src.slice(j + 1, j + 4));
        if (!m) return null;
        out += String.fromCharCode(parseInt(m[1]!, 16));
        j += 3;
        continue;
      }
      if (n === "\n") {
        j++;
        continue;
      }
      out += ESCAPES[n] ?? n;
      j++;
      continue;
    }
    out += c;
  }
  return null;
}

const NUMBER = /^-?(?:0[xX][0-9a-fA-F]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)/;

/** The literal at `at` (white space and comments before it are skipped), ending
 *  before `end`; null when the text there is not plain data. */
export function readLiteral(src: string, at: number, end = src.length, opts: LiteralOptions = {}): Lit | null {
  const v = readLiteralAt(src, at, end, opts);
  if (!v) return null;
  // Only the literal itself may stand there (comments and space aside).
  const rest = skip(src, v.to, end);
  return rest >= 0 && rest === end ? v.lit : null;
}

/** The literal starting at `at` and where it ends, whatever follows it. */
/** `duplicates`: a key written twice is read (the reader reports it); `idents`: a bare
 *  name is read as an `ident` (the reader decides what it may be). */
export interface LiteralOptions {
  duplicates?: boolean;
  idents?: boolean;
}

export function readLiteralAt(src: string, at: number, end = src.length, opts: LiteralOptions = {}): { lit: Lit; to: number } | null {
  let nodes = 0;
  const value = (i: number, depth: number): { lit: Lit; to: number } | null => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) return null;
    i = skip(src, i, end);
    if (i < 0 || i >= end) return null;
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const s = readString(src, i, end);
      return s ? { lit: { kind: "string", from: i, to: s.to, value: s.value, quote: s.quote }, to: s.to } : null;
    }
    if (c === "[") {
      const items: Lit[] = [];
      let j = i + 1;
      for (;;) {
        j = skip(src, j, end);
        if (j < 0) return null;
        if (src[j] === "]") return { lit: { kind: "array", from: i, to: j + 1, items }, to: j + 1 };
        const v = value(j, depth + 1);
        if (!v) return null;
        items.push(v.lit);
        j = skip(src, v.to, end);
        if (j < 0) return null;
        if (src[j] === ",") j++;
        else if (src[j] !== "]") return null;
      }
    }
    if (c === "{") {
      const entries: LitEntry[] = [];
      let j = i + 1;
      for (;;) {
        j = skip(src, j, end);
        if (j < 0) return null;
        if (src[j] === "}") return { lit: { kind: "object", from: i, to: j + 1, entries }, to: j + 1 };
        let key: string;
        let keyQuote: '"' | "'" | null = null;
        const keyFrom = j;
        if (src[j] === '"' || src[j] === "'") {
          const s = readString(src, j, end);
          if (!s) return null;
          key = s.value;
          keyQuote = s.quote as '"' | "'";
          j = s.to;
        } else {
          const m = /^(?:[A-Za-z_$][\w$]*|\d+)/.exec(src.slice(j, Math.min(end, j + 200)));
          if (!m) return null;
          key = m[0];
          j += m[0].length;
        }
        const keyTo = j;
        j = skip(src, j, end);
        // Shorthand (`{ label }`), methods and spreads are code, not data.
        if (j < 0 || src[j] !== ":") return null;
        const v = value(j + 1, depth + 1);
        if (!v) return null;
        // A key written twice is not plain data (JavaScript keeps the last); a reader
        // that reports it asks for it.
        if (!opts.duplicates && entries.some((e) => e.key === key)) return null;
        entries.push({ key, keyFrom, keyTo, keyQuote, value: v.lit });
        j = skip(src, v.to, end);
        if (j < 0) return null;
        if (src[j] === ",") j++;
        else if (src[j] !== "}") return null;
      }
    }
    const m = NUMBER.exec(src.slice(i, Math.min(end, i + 64)));
    if (m && !/[\w$]/.test(src[i + m[0].length] ?? "")) {
      const n = Number(m[0].replace(/_/g, ""));
      if (!Number.isFinite(n)) return null;
      return { lit: { kind: "number", from: i, to: i + m[0].length, value: n }, to: i + m[0].length };
    }
    for (const [word, lit] of [["true", true], ["false", false], ["null", null]] as const) {
      if (src.startsWith(word, i) && !/[\w$]/.test(src[i + word.length] ?? "")) {
        const to = i + word.length;
        return { lit: lit === null ? { kind: "null", from: i, to } : { kind: "boolean", from: i, to, value: lit }, to };
      }
    }
    if (opts.idents) {
      const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, Math.min(end, i + 80)));
      if (id && !/[\w$.([]/.test(src[i + id[0].length] ?? "")) return { lit: { kind: "ident", from: i, to: i + id[0].length, name: id[0] }, to: i + id[0].length };
    }
    return null;
  };
  return value(at, 0);
}

/** The plain value of a literal. */
export function valueOf(lit: Lit): unknown {
  switch (lit.kind) {
    case "string":
    case "number":
    case "boolean":
      return lit.value;
    case "null":
      return null;
    case "array":
      return lit.items.map(valueOf);
    case "object":
      return Object.fromEntries(lit.entries.map((e) => [e.key, valueOf(e.value)]));
    case "ident":
      return undefined;
  }
}

/** A string as a quoted JavaScript literal in the given quote: quotes, backslashes,
 *  control characters and line separators escaped (never a template string). */
export function quoteString(value: string, quote: '"' | "'" = '"'): string {
  let out = quote;
  for (const ch of value) {
    if (ch === quote || ch === "\\") out += "\\" + ch;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\u2028") out += "\\u2028";
    else if (ch === "\u2029") out += "\\u2029";
    else if (ch < " ") out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return out + quote;
}

/** A number as source text, or null when it cannot be one. */
export function numberText(n: number): string | null {
  if (!Number.isFinite(n)) return null;
  return Object.is(n, -0) ? "0" : String(n);
}

/** A plain value as literal source text, strings in `quote`. Null for anything
 *  that is not plain data. */
export function literalText(value: unknown, quote: '"' | "'" = '"'): string | null {
  if (typeof value === "string") return quoteString(value, quote);
  if (typeof value === "number") return numberText(value);
  if (typeof value === "boolean") return String(value);
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const parts = value.map((v) => literalText(v, quote));
    return parts.every((p) => p !== null) ? `[${parts.join(", ")}]` : null;
  }
  if (typeof value === "object") {
    const parts = Object.entries(value as Record<string, unknown>).map(([k, v]) => {
      const t = literalText(v, quote);
      return t === null ? null : `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : quoteString(k, quote)}: ${t}`;
    });
    return parts.every((p) => p !== null) ? (parts.length ? `{ ${parts.join(", ")} }` : "{}") : null;
  }
  return null;
}

/** The quote a literal's strings use, for new strings written next to them. */
export function quoteOf(lit: Lit | null): '"' | "'" {
  if (!lit) return '"';
  if (lit.kind === "string") return lit.quote === "'" ? "'" : '"';
  const kids = lit.kind === "array" ? lit.items : lit.kind === "object" ? lit.entries.map((e) => e.value) : [];
  for (const k of kids) {
    const q = quoteOf(k);
    if (k.kind === "string" || k.kind === "array" || k.kind === "object") return q;
  }
  return '"';
}

/** Replace one literal's text. */
export function replaceLit(src: string, lit: Lit, text: string): Splice {
  return { from: lit.from, to: lit.to, expect: src.slice(lit.from, lit.to), insert: text };
}
