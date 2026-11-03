// Just enough of a JSX opening-tag scanner to read and rewrite one attribute in
// place (`<Text tone="accent">` to `<Text tone="primary">`), so a hand edit changes
// one value and nothing else. Works on MDX and TSX source alike. Pure and
// browser-safe.

import type { Splice } from "./splice";

export interface TagAttr {
  name: string;
  /** Start of the attribute name. */
  from: number;
  /** End of the whole attribute (after its value, or its name if bare). */
  to: number;
  /** The value's range including quotes or braces; null for a bare attribute. */
  value: { from: number; to: number } | null;
}

export interface OpeningTag {
  name: string;
  from: number;
  nameEnd: number;
  /** Index just past the closing `>` (or `/>`). */
  end: number;
  selfClosing: boolean;
  attrs: TagAttr[];
}

const NAME = /[A-Za-z0-9_.:$-]/;
/** The longest opening tag looked at (a hand edit only reads small tags). */
const MAX_TAG = 4000;

/** Skip a balanced `{...}` starting at `i` (src[i] === "{"); returns the index after it,
 *  or -1 when it does not close within MAX_TAG characters. */
function skipBraces(src: string, i: number): number {
  let depth = 0;
  const stop = Math.min(src.length, i + MAX_TAG);
  for (; i < stop; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === "\\") i++;
    } else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

export function scanOpeningTag(src: string, at: number): OpeningTag | null {
  if (src[at] !== "<") return null;
  let i = at + 1;
  const nameStart = i;
  while (i < src.length && NAME.test(src[i]!)) i++;
  if (i === nameStart) return null;
  const tag: OpeningTag = { name: src.slice(nameStart, i), from: at, nameEnd: i, end: -1, selfClosing: false, attrs: [] };
  const stop = Math.min(src.length, at + MAX_TAG);
  while (i < stop) {
    while (i < stop && /\s/.test(src[i]!)) i++;
    if (src.startsWith("/>", i)) return { ...tag, end: i + 2, selfClosing: true };
    if (src[i] === ">") return { ...tag, end: i + 1 };
    if (src[i] === "{") {
      const after = skipBraces(src, i);
      if (after < 0) return null;
      i = after;
      continue;
    }
    const aFrom = i;
    while (i < src.length && NAME.test(src[i]!)) i++;
    if (i === aFrom) return null;
    const name = src.slice(aFrom, i);
    let j = i;
    while (j < src.length && /\s/.test(src[j]!)) j++;
    if (src[j] !== "=") {
      tag.attrs.push({ name, from: aFrom, to: i, value: null });
      continue;
    }
    j++;
    while (j < src.length && /\s/.test(src[j]!)) j++;
    const vFrom = j;
    if (src[j] === '"' || src[j] === "'") {
      const q = src[j];
      j++;
      while (j < src.length && src[j] !== q) j++;
      j++;
    } else if (src[j] === "{") {
      j = skipBraces(src, j);
      if (j < 0) return null;
    } else return null;
    tag.attrs.push({ name, from: aFrom, to: j, value: { from: vFrom, to: j } });
    i = j;
  }
  return null;
}

/** The splice that sets `name={value}` on a tag: replaces the value when the
 *  attribute exists, adds it after the tag name otherwise. */
export function setAttrSplice(src: string, tag: OpeningTag, name: string, value: number | string): Splice {
  const literal = typeof value === "number" ? `{${value}}` : JSON.stringify(value);
  const a = tag.attrs.find((x) => x.name === name);
  if (a?.value) return { from: a.value.from, to: a.value.to, expect: src.slice(a.value.from, a.value.to), insert: literal };
  return { from: tag.nameEnd, to: tag.nameEnd, expect: "", insert: ` ${name}=${literal}` };
}
