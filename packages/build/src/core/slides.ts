// The slide map: which source file each slide of a deck comes from, and which other
// deck files it uses. The deck entry is the structured part of a deck (it imports
// the slide components and passes them, in order, as `slides={[...]}`), so a static
// parse of the entry recovers the order without running anything, and a scan of the
// import lines below each slide finds the files it uses.
//
// Best effort by design: a slide written inline in the entry, built in a loop or
// returned by a call has no file of its own (`file: null`), and an import the scan
// cannot read is simply not counted. Deck sources are untrusted text here, so every
// pattern is bounded and large files are not scanned: the map is cheap enough to
// work out on every change, on a server's event loop or in a page.

import { readText, type Files } from "./files.ts";

export type { Files };
import { dirname, join, normalize } from "./path.ts";

export interface SlideMapEntry {
  /** 0-based position in the deck. */
  index: number;
  /** The slide's own source file, deck-relative, or null when the parse cannot tell. */
  file: string | null;
  /** Other deck files the slide's module imports, directly or further down, deck-relative and sorted. */
  uses: string[];
  /** Written as `{ slide: X, skip: true }`: left out when presenting. */
  skip: boolean;
}

export interface SlideMap {
  /** The deck entry the slides were read from, deck-relative. */
  entry: string;
  slides: SlideMapEntry[];
}

/** Files above this size are not scanned for imports (a deck's own modules are far smaller). */
const MAX_SCAN_BYTES = 512 * 1024;
/** At most this many files are followed below one deck, and this many bytes scanned. */
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

/** One import or re-export statement as the scan reads it: the clause between the
 *  keyword and `from` (empty for `import "x"` and `import("x")`) and the specifier. */
interface ImportStatement {
  clause: string;
  spec: string;
}

/** The longest stretch after `import`/`export` the scan looks at for its specifier. */
const MAX_STATEMENT = 2000;
const MAX_SPEC = 500;

/**
 * Every `import ... from "x"`, `export ... from "x"`, `import "x"` and `import("x")`
 * in a source file, in one pass. Hand-written rather than one regular expression:
 * deck sources are untrusted, and a pattern with nested repetition can take
 * polynomial time on a crafted file. Each statement is read up to the next
 * `import`/`export` keyword, a quote or a semicolon, and never further than
 * MAX_STATEMENT characters, so the whole scan is linear in the file's length.
 * Comments are not told apart (a commented-out import counts); for a slide map
 * that errs the right way.
 */
function scanImports(source: string): ImportStatement[] {
  const keywords: number[] = [];
  for (const m of source.matchAll(/\b(?:import|export)\b/g)) keywords.push(m.index!);
  const out: ImportStatement[] = [];
  for (let k = 0; k < keywords.length; k++) {
    const at = keywords[k]!;
    const isImport = source.startsWith("import", at);
    const start = at + 6;
    const limit = Math.min(source.length, start + MAX_STATEMENT, keywords[k + 1] ?? source.length);
    let q = start;
    while (q < limit && source[q] !== '"' && source[q] !== "'" && source[q] !== ";") q++;
    if (q >= limit || source[q] === ";") continue;
    const quote = source[q]!;
    let e = q + 1;
    const specEnd = Math.min(source.length, e + MAX_SPEC);
    while (e < specEnd && source[e] !== quote && source[e] !== "\n") e++;
    if (e >= specEnd || source[e] !== quote || e === q + 1) continue;
    const spec = source.slice(q + 1, e);
    const before = source.slice(start, q).trim();
    if (isImport && (before === "" || before === "(")) {
      out.push({ clause: "", spec });
      continue;
    }
    // `... from "x"`: the word right before the quote is `from`.
    if (!before.endsWith("from")) continue;
    const clause = before.slice(0, -4);
    if (clause !== "" && !/[\s}*]$/.test(clause)) continue;
    out.push({ clause: clause.trim(), spec });
  }
  return out;
}

/** Map of imported identifier to import specifier, covering default, named and
 *  namespace imports (`import * as slide from "./slides/02"` is the documented way
 *  to carry a slide's `notes`, so it must resolve). */
export function parseImports(source: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const { clause, spec } of scanImports(source)) {
    if (!clause) continue;
    const namespace = clause.match(/^\*\s*as\s+([A-Za-z_$][\w$]*)$/);
    if (namespace) {
      map.set(namespace[1]!, spec);
      continue;
    }
    // Default import (possibly followed by named): `X` or `X, { ... }`
    const defaultMatch = clause.match(/^([A-Za-z_$][\w$]*)\s*(?:,|$)/);
    if (defaultMatch) map.set(defaultMatch[1]!, spec);
    // Named imports: { A, B as C }
    const open = clause.indexOf("{");
    const close = clause.indexOf("}", open + 1);
    if (open >= 0 && close > open) {
      for (const part of clause.slice(open + 1, close).split(",")) {
        const [, alias] = part.trim().match(/^(?:[\w$]+\s+as\s+)?([A-Za-z_$][\w$]*)$/) ?? [];
        if (alias) map.set(alias, spec);
      }
    }
  }
  return map;
}

/** Every module specifier a source file names: static imports and re-exports,
 *  side-effect imports and dynamic `import("...")` with a literal. */
export function importSpecifiers(source: string): string[] {
  return [...new Set(scanImports(source).map((s) => s.spec))];
}

/** Blank out `//` and `/* *\/` comments with spaces (keeping newlines and every
 *  offset) so a comma or bracket inside one cannot shift the slide count. String
 *  contents are left as they are; the splitter below skips them. */
function blankComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "/" && (next === "/" || next === "*")) {
      const close = next === "/" ? source.indexOf("\n", i) : source.indexOf("*/", i + 2);
      const end = close === -1 ? source.length : next === "/" ? close : close + 2;
      out += source.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = skipString(source, i);
      out += source.slice(i, end);
      i = end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Index just past the string literal that opens at `start`. */
function skipString(source: string, start: number): number {
  const quote = source[start]!;
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (quote !== "`" && ch === "\n") return i;
    i++;
  }
  return source.length;
}

/** The [from, to) ranges of the top-level items in body[start, end): commas in
 *  strings, nested brackets, parens, braces, or JSX tags belong to one item. */
function splitTopLevel(body: string, start: number, end: number): Array<[number, number]> {
  const items: Array<[number, number]> = [];
  let from = start;
  let depth = 0;
  let i = start;
  while (i < end) {
    const ch = body[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      i = Math.min(skipString(body, i), end);
      continue;
    }
    if (ch === "[" || ch === "{" || ch === "(") depth++;
    else if (ch === "]" || ch === "}" || ch === ")") depth--;
    else if (ch === "<") {
      // A JSX tag opener: `<Name` or `</`; comparisons (`a < b`) are not
      // followed by an identifier start or slash.
      const after = body[i + 1] ?? "";
      if (/[A-Za-z_$\/>]/.test(after)) depth++;
    } else if (ch === ">" && depth > 0 && body[i - 1] !== "=") {
      // A tag close (`>` or `/>`); `=>` is an arrow, not a tag.
      depth--;
    } else if (ch === "," && depth === 0) {
      items.push([from, i]);
      from = i + 1;
    }
    i++;
  }
  items.push([from, end]);
  return items;
}

/** One item of a deck's slides array, as written. */
export interface SlideArrayItem {
  /** The item's text in the entry, trimmed: [from, to). */
  from: number;
  to: number;
  /** The slide's identifier: the item itself, or the `slide` of `{ slide: X, skip: true }`. Null for anything else (an inline element, a call). */
  ident: string | null;
  /** Written as `{ slide: X, skip: true }`: left out when presenting. */
  skip: boolean;
}

export interface SlideArray {
  /** The inside of the brackets: [from, to). */
  from: number;
  to: number;
  items: SlideArrayItem[];
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
const SKIP_WRAP = /^\{\s*(?:slide\s*:\s*([A-Za-z_$][\w$]*)\s*,\s*skip\s*:\s*(true|false)|skip\s*:\s*(true|false)\s*,\s*slide\s*:\s*([A-Za-z_$][\w$]*))\s*,?\s*\}$/;

/** What an item of the slides array names: a bare identifier, or a slide wrapped
 *  as `{ slide: X, skip: true }` (either key order, `skip: false` counts as shown). */
export function readSlideItem(text: string): { ident: string; skip: boolean } | null {
  const t = text.trim();
  if (IDENT.test(t)) return { ident: t, skip: false };
  if (t.length > 300) return null;
  const m = SKIP_WRAP.exec(t);
  if (!m) return null;
  return m[1] ? { ident: m[1], skip: m[2] === "true" } : { ident: m[4]!, skip: m[3] === "true" };
}

/**
 * The slides array of a deck entry, `slides={[ ... ]}` (JSX) or `slides: [ ... ]`
 * (object form), with every item's place in the source, so a tool can change the
 * list in place without touching its formatting or comments. Null when there is
 * no such array.
 */
export function slideArray(source: string): SlideArray | null {
  const blank = blankComments(source);
  const anchor = blank.match(/\bslides\s*(?:=\s*\{|:)\s*\[/);
  if (!anchor || anchor.index === undefined) return null;
  const start = anchor.index + anchor[0].length;
  // Scan to the matching close bracket, tolerating nested brackets and skipping
  // string contents.
  let depth = 1;
  let end = -1;
  for (let i = start; i < blank.length; i++) {
    const ch = blank[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(blank, i) - 1;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  const items: SlideArrayItem[] = [];
  for (const [a, b] of splitTopLevel(blank, start, end)) {
    let from = a;
    let to = b;
    while (from < to && /\s/.test(blank[from]!)) from++;
    while (to > from && /\s/.test(blank[to - 1]!)) to--;
    if (from === to) continue;
    const read = readSlideItem(blank.slice(from, to));
    items.push({ from, to, ident: read?.ident ?? null, skip: read?.skip ?? false });
  }
  return { from: start, to: end, items };
}

/** The ordered identifier list inside `slides={[ ... ]}` (JSX) or `slides: [ ... ]`
 *  (object form), a skipped slide's `{ slide: X, skip: true }` counting as X.
 *  Non-identifier items (inline elements, calls, spreads) become empty strings;
 *  null when there is no such array. */
export function parseSlideIdentifiers(rawSource: string): string[] | null {
  return slideArray(rawSource)?.items.map((i) => i.ident ?? "") ?? null;
}

/** The deck entry an index.html names: its module script's local `src`, relative
 *  to the page, or null (no module script, or one from elsewhere). Each tag is
 *  read on its own, so the scan stays linear in the page's length. */
export function entryFromHtml(html: string): string | null {
  for (const m of html.matchAll(/<script\b[^>]{0,1000}>/gi)) {
    const tag = m[0];
    const src = /\bsrc\s*=\s*["']([^"']{1,500})["']/i.exec(tag)?.[1];
    if (!src || !/\btype\s*=\s*["']module["']/i.test(tag)) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) return null;
    const rel = normalize(src.replace(/^\.\//, "")).slice(1);
    return rel || null;
  }
  return null;
}

/** Extensions tried for an import without one, in the order the build tries them,
 *  plus Markdown slides. */
const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".json", ".mdx", ".md", ".css"];

const within = (path: string, dir: string) => dir === "/" || path === dir || path.startsWith(`${dir}/`);

/** A relative specifier resolved to an existing deck file (virtual path), or null:
 *  the exact path, then with each extension, then as a folder's index file. */
function resolveRelative(files: Files, deckDir: string, fromDir: string, spec: string): string | null {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const base = join(fromDir, spec.replace(/[?#].*$/, ""));
  if (!within(base, deckDir) || base.includes("/node_modules/")) return null;
  const candidates = [base, ...EXTENSIONS.map((e) => base + e), ...EXTENSIONS.map((e) => `${base}/index${e}`)];
  for (const c of candidates) {
    if (files.stat(c) !== "file") continue;
    // A link that leads out of the deck is not one of its files.
    return within(files.realpath(c), deckDir) ? c : null;
  }
  return null;
}

const relativeTo = (deckDir: string, path: string) => (deckDir === "/" ? path.slice(1) : path.slice(deckDir.length + 1));

/**
 * The slide map of the deck in `deckDir` (a virtual path in `files`): its entry from
 * index.html, the slides in order with their source files, and for each the deck
 * files its module uses. Null when the deck has no entry or the entry no slides
 * array. Only the deck's own files are followed: packages are not part of a slide.
 */
export function slideMap(files: Files, deckDir: string): SlideMap | null {
  const dir = normalize(deckDir);
  const html = readText(files, join(dir, "index.html"));
  if (html === null) return null;
  const entryRel = entryFromHtml(html);
  if (!entryRel) return null;
  const entry = join(dir, entryRel);
  if (!within(entry, dir)) return null;
  const entryBytes = files.read(entry);
  if (!entryBytes || entryBytes.byteLength > MAX_SCAN_BYTES) return null;
  const source = new TextDecoder().decode(entryBytes);
  const array = slideArray(source);
  if (!array) return null;
  const imports = parseImports(source);

  // Each file's own deck imports, read once for the whole map.
  const direct = new Map<string, string[]>();
  let scanned = 0;
  const importsOf = (path: string): string[] => {
    const hit = direct.get(path);
    if (hit) return hit;
    const list: string[] = [];
    direct.set(path, list);
    if (direct.size > MAX_FILES || !/\.(tsx?|jsx?|mjs|cjs|mdx|md)$/.test(path)) return list;
    const bytes = files.read(path);
    if (!bytes || bytes.byteLength > MAX_SCAN_BYTES || scanned + bytes.byteLength > MAX_TOTAL_BYTES) return list;
    scanned += bytes.byteLength;
    const text = new TextDecoder().decode(bytes);
    for (const spec of importSpecifiers(text)) {
      const target = resolveRelative(files, dir, dirname(path), spec);
      if (target && target !== path && !list.includes(target)) list.push(target);
    }
    return list;
  };
  const usesOf = (file: string): string[] => {
    const seen = new Set<string>([file]);
    const queue = [file];
    while (queue.length > 0 && seen.size < MAX_FILES) {
      for (const next of importsOf(queue.shift()!)) {
        if (seen.has(next) || next === entry) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    seen.delete(file);
    return [...seen].map((p) => relativeTo(dir, p)).sort();
  };

  const slides = array.items.map(({ ident, skip }, index): SlideMapEntry => {
    const spec = ident ? imports.get(ident) : undefined;
    const file = spec ? resolveRelative(files, dir, dirname(entry), spec) : null;
    if (!file) return { index, file: null, uses: [], skip };
    return { index, file: relativeTo(dir, file), uses: usesOf(file), skip };
  });
  return { entry: relativeTo(dir, entry), slides };
}
