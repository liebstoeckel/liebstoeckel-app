// A skimmer for TSX and MDX source that finds JSX elements with their ranges: the
// opening tag and its attributes, the children, the closing tag. Not a parser: it
// walks the code far enough to step over strings, template literals, comments,
// regular expressions and nested JSX (whose text may hold quotes), and it gives up
// (returns null) on anything it cannot read, so a caller refuses rather than
// guesses. Offsets are UTF-16 code units into the source. Pure and browser-safe.

export interface JsxAttr {
  /** A name, or null for a spread (`{...rest}`). */
  name: string | null;
  from: number;
  to: number;
  /** The value's range including its quotes or braces; null for a bare attribute. */
  value: { from: number; to: number } | null;
}

export interface JsxElement {
  /** The tag name as written (`BarChart`, `ui.Card`, `div`); "" for a fragment. */
  name: string;
  from: number;
  nameFrom: number;
  nameTo: number;
  /** Just past the opening tag's `>` (or `/>`). */
  openEnd: number;
  selfClosing: boolean;
  attrs: JsxAttr[];
  /** The children's range (empty for a self-closing element). */
  childrenFrom: number;
  childrenTo: number;
  /** The closing tag's start (`</`), or the end for a self-closing element. */
  closeFrom: number;
  /** Just past the whole element. */
  to: number;
  children: JsxElement[];
}

/** Work bound per scan, so a crafted file cannot make it slow. */
const MAX_STEPS = 2_000_000;
const NAME_START = /[A-Za-z_$]/;
const NAME = /[A-Za-z0-9_$.:-]/;
const SPACE = /\s/;

export class Budget {
  steps = 0;
  tick(): boolean {
    return ++this.steps < MAX_STEPS;
  }
}

/** The last character before `i` that is not white space or inside a comment we
 *  can see on the way back (a `//` comment is not tracked: callers pass positions
 *  in code, where that is rare). */
function prevSignificant(src: string, i: number): { ch: string; at: number } {
  let j = i - 1;
  while (j >= 0) {
    if (SPACE.test(src[j]!)) {
      j--;
      continue;
    }
    if (src[j] === "/" && src[j - 1] === "*") {
      const open = src.lastIndexOf("/*", j - 2);
      if (open < 0) break;
      j = open - 1;
      continue;
    }
    break;
  }
  return j < 0 ? { ch: "", at: -1 } : { ch: src[j]!, at: j };
}

const EXPR_WORDS = new Set(["return", "yield", "await", "default", "case", "else", "in", "of", "typeof", "void", "do"]);

/** Whether `i` (a `<` or `/`) sits where an expression starts. */
function expressionStart(src: string, i: number): boolean {
  const p = prevSignificant(src, i);
  if (p.at < 0) return true;
  if ("([{,;=:?!&|>+-*%~^".includes(p.ch)) return true;
  if (/[A-Za-z_$]/.test(p.ch)) {
    let k = p.at;
    while (k >= 0 && /[A-Za-z0-9_$]/.test(src[k]!)) k--;
    return EXPR_WORDS.has(src.slice(k + 1, p.at + 1));
  }
  return false;
}

function skipString(src: string, i: number): number {
  const q = src[i]!;
  for (i++; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\") i++;
    else if (c === q) return i + 1;
    else if (c === "\n") return -1;
  }
  return -1;
}

function skipTemplate(src: string, i: number, b: Budget): number {
  for (i++; i < src.length && b.tick(); i++) {
    const c = src[i]!;
    if (c === "\\") i++;
    else if (c === "`") return i + 1;
    else if (c === "$" && src[i + 1] === "{") {
      const end = skipCode(src, i + 2, "}", b);
      if (end < 0) return -1;
      i = end - 1;
    }
  }
  return -1;
}

function skipRegex(src: string, i: number): number {
  let inClass = false;
  for (i++; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\") i++;
    else if (c === "\n") return -1;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      i++;
      while (i < src.length && /[a-z]/i.test(src[i]!)) i++;
      return i;
    }
  }
  return -1;
}

/**
 * Walk code from `i` to the `close` bracket that ends it (")", "]" or "}"; null:
 * to the end of the source). Returns the index just past it, or -1. JSX found on
 * the way is reported to `onElement`.
 */
export function skipCode(src: string, i: number, close: string | null, b: Budget = new Budget(), onElement?: (el: JsxElement) => void): number {
  const stack: string[] = [];
  const PAIR: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  while (i < src.length) {
    if (!b.tick()) return -1;
    const c = src[i]!;
    if (c === '"' || c === "'") {
      const e = skipString(src, i);
      if (e < 0) return -1;
      i = e;
      continue;
    }
    if (c === "`") {
      const e = skipTemplate(src, i, b);
      if (e < 0) return -1;
      i = e;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) return -1;
      i = e + 2;
      continue;
    }
    if (c === "/" && expressionStart(src, i)) {
      const e = skipRegex(src, i);
      if (e < 0) return -1;
      i = e;
      continue;
    }
    if (c === "<" && (NAME_START.test(src[i + 1] ?? "") || src[i + 1] === ">") && expressionStart(src, i)) {
      const el = scanElementAt(src, i, b);
      if (el) {
        onElement?.(el);
        i = el.to;
        continue;
      }
      i++;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      stack.push(PAIR[c]!);
      i++;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      if (stack.length === 0) {
        if (c === close) return i + 1;
        return -1;
      }
      if (stack.pop() !== c) return -1;
      i++;
      continue;
    }
    i++;
  }
  return close === null ? src.length : -1;
}

/** An attribute value or children expression `{...}` starting at `i`: the index after it. */
function skipBraces(src: string, i: number, b: Budget, onElement?: (el: JsxElement) => void): number {
  return src[i] === "{" ? skipCode(src, i + 1, "}", b, onElement) : -1;
}

function readName(src: string, i: number): number {
  if (!NAME_START.test(src[i] ?? "")) return i;
  while (i < src.length && NAME.test(src[i]!)) i++;
  return i;
}

function skipSpaceAndComments(src: string, i: number): number {
  for (;;) {
    while (i < src.length && SPACE.test(src[i]!)) i++;
    if (src.startsWith("/*", i)) {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) return -1;
      i = e + 2;
    } else if (src.startsWith("//", i)) {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl + 1;
    } else return i;
  }
}

/** The JSX element starting at `at` (a `<`), or null when it is not one we can read. */
export function scanElementAt(src: string, at: number, b: Budget = new Budget()): JsxElement | null {
  if (src[at] !== "<") return null;
  const children: JsxElement[] = [];
  const nameFrom = at + 1;
  const nameTo = readName(src, nameFrom);
  const name = src.slice(nameFrom, nameTo);
  const el: JsxElement = { name, from: at, nameFrom, nameTo, openEnd: -1, selfClosing: false, attrs: [], childrenFrom: -1, childrenTo: -1, closeFrom: -1, to: -1, children };
  let i = nameTo;
  if (name === "" && src[i] !== ">") return null;
  // Type arguments on a component (`<Select<string> ...>`) are not read.
  if (src[i] === "<") return null;
  for (;;) {
    if (!b.tick()) return null;
    i = skipSpaceAndComments(src, i);
    if (i < 0 || i >= src.length) return null;
    if (src.startsWith("/>", i)) {
      el.openEnd = i + 2;
      el.selfClosing = true;
      el.childrenFrom = el.childrenTo = el.closeFrom = el.to = i + 2;
      return el;
    }
    if (src[i] === ">") {
      el.openEnd = i + 1;
      break;
    }
    if (src[i] === "{") {
      const e = skipBraces(src, i, b, (child) => children.push(child));
      if (e < 0) return null;
      el.attrs.push({ name: null, from: i, to: e, value: null });
      i = e;
      continue;
    }
    const aFrom = i;
    const aTo = readName(src, i);
    if (aTo === aFrom) return null;
    let j = skipSpaceAndComments(src, aTo);
    if (j < 0) return null;
    if (src[j] !== "=") {
      el.attrs.push({ name: src.slice(aFrom, aTo), from: aFrom, to: aTo, value: null });
      i = aTo;
      continue;
    }
    j = skipSpaceAndComments(src, j + 1);
    if (j < 0) return null;
    const vFrom = j;
    if (src[j] === '"' || src[j] === "'") {
      // JSX attribute strings have no escapes and may span lines.
      const close = src.indexOf(src[j]!, j + 1);
      if (close < 0) return null;
      j = close + 1;
    } else if (src[j] === "{") {
      j = skipBraces(src, j, b, (child) => children.push(child));
      if (j < 0) return null;
    } else if (src[j] === "<") {
      const inner = scanElementAt(src, j, b);
      if (!inner) return null;
      children.push(inner);
      j = inner.to;
    } else return null;
    el.attrs.push({ name: src.slice(aFrom, aTo), from: aFrom, to: j, value: { from: vFrom, to: j } });
    i = j;
  }
  // Children: text, {expressions}, elements, up to the matching closing tag.
  el.childrenFrom = el.openEnd;
  i = el.openEnd;
  while (i < src.length) {
    if (!b.tick()) return null;
    const c = src[i]!;
    if (c === "{") {
      const e = skipBraces(src, i, b, (child) => children.push(child));
      if (e < 0) return null;
      i = e;
      continue;
    }
    if (c === "<") {
      if (src[i + 1] === "/") {
        const nf = skipSpaceAndComments(src, i + 2);
        if (nf < 0) return null;
        const nt = readName(src, nf);
        const close = skipSpaceAndComments(src, nt);
        if (close < 0 || src[close] !== ">" || src.slice(nf, nt) !== name) return null;
        el.childrenTo = i;
        el.closeFrom = i;
        el.to = close + 1;
        return el;
      }
      const child = scanElementAt(src, i, b);
      if (!child) return null;
      children.push(child);
      i = child.to;
      continue;
    }
    i++;
  }
  return null;
}

/** Every top-level JSX element of TSX/JSX code, in order (nested ones are their children). */
export function scanCode(src: string): JsxElement[] | null {
  const out: JsxElement[] = [];
  const end = skipCode(src, 0, null, new Budget(), (el) => out.push(el));
  return end < 0 ? null : out;
}

/** Every element of a tree, depth first, in source order. */
export function flatten(els: readonly JsxElement[]): JsxElement[] {
  const out: JsxElement[] = [];
  const walk = (list: readonly JsxElement[]) => {
    for (const el of [...list].sort((a, b) => a.from - b.from)) {
      out.push(el);
      walk(el.children);
    }
  };
  walk(els);
  return out;
}

/** The attribute `name` of an element. */
export function attrOf(el: JsxElement, name: string): JsxAttr | undefined {
  return el.attrs.find((a) => a.name === name);
}
