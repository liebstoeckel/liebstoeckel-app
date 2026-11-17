// Pictures by hand: naming a picture added to a deck, and changing one on a slide
// (what it shows in words, how it fills its frame, the point a crop keeps, the file
// it imports). A slide imports a picture by its path, as any deck does
// (`import counter from "../assets/counter.webp"`), and shows it with `<Image>`, a
// plain `<img>` or a layout's image place (`image={{ src: counter, alt: "..." }}`).
// The page names the picture by its size (an `<Image>` that states its width and
// height) or by the layout's part (`image`); where it is and what it says now come
// from the slide's file, and every change is splices that carry the text they
// replace. Pure and browser-safe.

import { attrOf, type JsxElement } from "./jsx-scan";
import { mdxBlocks } from "./blocks";
import { elementsOf, resolveSpec, specFor } from "./components";
import { readLiteralAt, quoteString, type Lit } from "./literal-value";
import { layoutElement } from "./rich";
import { orderedSplices, splicesFit, type Splice } from "./splice";
import type { PlanContext, Refusal, RefusalCode } from "./plan";

// ---- naming a picture in the deck ----

/** Words JavaScript keeps for itself (and a few names a slide already uses). */
const RESERVED = new Set(
  "break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await async of undefined NaN Infinity arguments eval React Image Box Text Plugin".split(" "),
);

/** A short file name for a picture: lower case letters, digits and dashes. */
export function imageSlug(name: string): string {
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const slug = base
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "image";
}

/** The name a slide imports the picture under: `counter-photo` becomes
 *  `counterPhoto`; never a reserved word. */
export function importName(slug: string): string {
  const camel = imageSlug(slug).replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  const name = /^[a-z]/.test(camel) ? camel : `image${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
  return RESERVED.has(name) ? `${name}Image` : name;
}

/** Where a picture goes: the path that already holds the same picture, else
 *  `assets/<slug><ext>`, numbered when another picture or file holds that name. */
export function imagePath(manifest: Record<string, { hash: string }>, files: Iterable<string>, slug: string, ext: string, hash: string): { path: string; reused: boolean } {
  const same = Object.entries(manifest).find(([, r]) => r.hash === hash);
  if (same) return { path: same[0], reused: true };
  const taken = new Set([...Object.keys(manifest), ...files]);
  const clean = imageSlug(slug);
  for (let n = 1; ; n++) {
    const path = `assets/${clean}${n === 1 ? "" : `-${n}`}${ext}`;
    if (!taken.has(path)) return { path, reused: false };
  }
}

export function orientationOf(width: number, height: number): "landscape" | "portrait" | "square" {
  if (Math.abs(width - height) <= Math.max(width, height) * 0.05) return "square";
  return width > height ? "landscape" : "portrait";
}

/** The frame a picture inserted on a slide gets: its own shape, at most this big
 *  (canvas pixels; the slide is 1280x720). */
export const IMAGE_FRAME = { width: 640, height: 420 } as const;

/** A picture's size fitted into `box`, its shape kept, whole pixels. */
export function fittedSize(width: number, height: number, box: { width: number; height: number } = IMAGE_FRAME): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: box.width, height: box.height };
  const scale = Math.min(box.width / width, box.height / height, 1);
  return { width: Math.max(8, Math.round(width * scale)), height: Math.max(8, Math.round(height * scale)) };
}

/** A string as a JSX attribute value: quoted as it is when that reads the same,
 *  else a JavaScript string in braces (JSX attribute strings know no escapes). */
export function attrString(value: string): string {
  return /^[^"&{}<>\\\n\r\u2028\u2029]*$/.test(value) ? `"${value}"` : `{${quoteString(value)}}`;
}

/** The text of a slide file where names can be bound or used: all of a code file;
 *  of an MDX file, its imports, exports and JSX, and the expressions and tags in its
 *  prose (a word in a sentence is not a name). */
export function codeText(file: string, src: string): string {
  if (!file.endsWith(".mdx")) return src;
  const parts: string[] = [];
  for (const b of mdxBlocks(src)) {
    const text = src.slice(b.from, b.to);
    if (b.kind === "esm" || b.kind === "jsx") parts.push(text);
    else for (const m of text.matchAll(/\{[^}]*\}|<[^>]*>/g)) parts.push(m[0]);
  }
  return parts.join("\n");
}

/** A free name in `src` for a new binding, from `hint` (`file` tells MDX prose apart). */
export function freeBinding(src: string, hint: string, file = ""): string | null {
  const code = codeText(file, src).replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
  const used = (n: string) => new RegExp(`(?<![\\w$.])${n}(?![\\w$])`).test(code);
  const base = importName(hint);
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? base : `${base}${n}`;
    if (!used(name)) return name;
  }
  return null;
}

// ---- default imports of pictures ----

export interface ImageImport {
  local: string;
  spec: string;
  /** The deck path the specifier names. */
  path: string;
  /** The specifier's string, quotes included. */
  specFrom: number;
  specTo: number;
}

export const IMAGE_SPEC = /\.(webp|png|jpe?g|gif)$/i;

/** The default imports of picture files in a slide file. */
export function imageImports(file: string, src: string): ImageImport[] {
  const out: ImageImport[] = [];
  const re = /^[ \t]*import\s+([A-Za-z_$][\w$]*)\s+from\s*(["'])([^"'\n]+)\2/gm;
  for (const m of src.matchAll(re)) {
    const spec = m[3]!;
    if (!IMAGE_SPEC.test(spec)) continue;
    const path = resolveSpec(file, spec);
    if (!path) continue;
    const specFrom = m.index! + m[0].length - spec.length - 2;
    out.push({ local: m[1]!, spec, path, specFrom, specTo: specFrom + spec.length + 2 });
  }
  return out;
}

/** The line that imports a picture into a slide file. */
export function imageImportLine(file: string, name: string, path: string): string {
  return `import ${name} from ${JSON.stringify(specFor(file, path))};`;
}

// ---- the picture a selection names ----

export const IMAGE_WORDS = {
  stale: "This slide changed since it was shown. Try again in a moment.",
  code: "This picture is set in code, so it cannot be changed by hand. Ask the assistant to change it.",
  notOurs: "This picture is not one of the deck's own files, so it cannot be changed by hand. Ask the assistant.",
  plain: "Fill, Fit and Focus work on pictures shown with Image. Ask the assistant to change this one.",
  focus: "Focus applies when the picture fills its frame.",
  invalid: "This change cannot be made to the picture by hand. Ask the assistant.",
} as const;

const refuse = (code: RefusalCode, words: string): { ok: false; refusal: Refusal } => ({ ok: false, refusal: { code, words } });

/** One entry of a layout's image object: a string, an identifier (the picture), or
 *  code (anything else). */
export interface ObjEntry {
  key: string;
  /** The whole entry, key to value. */
  from: number;
  to: number;
  value: { from: number; to: number; ident: string | null; string: (Lit & { kind: "string" }) | null };
}

function skipSpace(src: string, i: number, end: number): number {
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

/** A layout's `image={{ ... }}` object: its entries, where it closes. Null when it
 *  is not a plain object (a spread, a call, a computed key). */
function readImageObject(src: string, from: number, to: number): { open: number; close: number; entries: ObjEntry[] } | null {
  // The attribute's braces, then the object's.
  let i = skipSpace(src, from + 1, to - 1);
  if (i < 0 || src[i] !== "{") return null;
  const open = i;
  const end = to - 1;
  const entries: ObjEntry[] = [];
  i++;
  for (;;) {
    i = skipSpace(src, i, end);
    if (i < 0 || i >= end) return null;
    if (src[i] === "}") {
      const after = skipSpace(src, i + 1, end);
      return after === end ? { open, close: i, entries } : null;
    }
    const k = /^(?:[A-Za-z_$][\w$]*|"[A-Za-z_$][\w$]*"|'[A-Za-z_$][\w$]*')/.exec(src.slice(i, Math.min(end, i + 80)));
    if (!k) return null;
    const key = k[0].replace(/^["']|["']$/g, "");
    const entryFrom = i;
    i = skipSpace(src, i + k[0].length, end);
    if (i < 0 || src[i] !== ":") return null;
    i = skipSpace(src, i + 1, end);
    if (i < 0) return null;
    const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, Math.min(end, i + 80)));
    let value: ObjEntry["value"];
    if (id && !["true", "false", "null"].includes(id[0])) {
      value = { from: i, to: i + id[0].length, ident: id[0], string: null };
    } else {
      const lit = readLiteralAt(src, i, end);
      if (!lit) return null;
      value = { from: lit.lit.from, to: lit.lit.to, ident: null, string: lit.lit.kind === "string" ? lit.lit : null };
    }
    if (entries.some((e) => e.key === key)) return null;
    i = skipSpace(src, value.to, end);
    if (i < 0) return null;
    entries.push({ key, from: entryFrom, to: value.to, value });
    if (src[i] === ",") i++;
    else if (src[i] !== "}") return null;
  }
}

/** What the slide's file says about a picture now. */
export interface PictureState {
  file: string;
  /** `element`: an `<Image>` or `<img>`; `layout`: a layout's image place. */
  form: "element" | "layout";
  /** `<Image>` and layouts take fit and focus; a plain `<img>` does not. */
  fits: boolean;
  /** The deck path of the picture file it imports, or null (an outside URL, code). */
  path: string | null;
  /** The text read out for it; "" marks it decorative; null when the file does not say. */
  alt: string | null;
  fit: "cover" | "contain";
  /** CSS object-position as written, "50% 50%" when the file does not say. */
  focus: string;
}

/** A picture on the stage, as the page names it. */
export type PictureTarget = { kind: "sized"; width: number; height: number; nth: number; of: number } | { kind: "part"; part: string };

export interface Located {
  file: string;
  src: string;
  form: "element" | "layout";
  el: JsxElement;
  /** For a layout: the image object. */
  obj?: { open: number; close: number; entries: ObjEntry[] };
}

const NUMERIC = /^\{\s*(\d+(?:\.\d+)?)\s*\}$|^(["'])(\d+(?:\.\d+)?)\2$/;

function numberOf(src: string, el: JsxElement, name: string): number | null {
  const a = attrOf(el, name);
  if (!a?.value) return null;
  const m = NUMERIC.exec(src.slice(a.value.from, a.value.to));
  return m ? Number(m[1] ?? m[3]) : null;
}

/** The picture a target names in the slide's own file, or why not. */
function locate(ctx: PlanContext, target: PictureTarget): Located | { ok: false; refusal: Refusal } {
  const file = ctx.slide.file;
  const src = file ? ctx.read(file) : null;
  if (!file || src === null) return refuse("not-on-slide", IMAGE_WORDS.notOurs);
  return locatePicture(file, src, target);
}

/** The picture a target names in a slide file, or why not. */
export function locatePicture(file: string, src: string, target: PictureTarget): Located | { ok: false; refusal: Refusal } {
  if (target.kind === "part") {
    if (target.part !== "image") return refuse("invalid", IMAGE_WORDS.invalid);
    const found = layoutElement(file, src);
    const a = found ? attrOf(found.el, "image") : undefined;
    if (!found || !a?.value) return refuse("stale", IMAGE_WORDS.stale);
    if (src[a.value.from] !== "{") return refuse("from-code", IMAGE_WORDS.code);
    const obj = readImageObject(src, a.value.from, a.value.to);
    if (!obj) return refuse("from-code", IMAGE_WORDS.code);
    return { file, src, form: "layout", el: found.el, obj };
  }
  // Pictures that state their size, in file order; the page names one by size.
  const els = (elementsOf(file, src) ?? []).filter((e) => (e.name === "Image" || e.name === "img") && attrOf(e, "width") && attrOf(e, "height"));
  const same = els.filter((e) => numberOf(src, e, "width") === target.width && numberOf(src, e, "height") === target.height);
  if (same.length === 0) return refuse("stale", IMAGE_WORDS.stale);
  if (same.length !== target.of || target.nth >= same.length) return refuse("ambiguous", "Another picture on this slide has the same size, so this one cannot be told apart. Ask the assistant to change it.");
  return { file, src, form: "element", el: same[target.nth]! };
}

export function srcBinding(l: Located): string | null {
  if (l.form === "layout") return l.obj!.entries.find((e) => e.key === "src")?.value.ident ?? null;
  const a = attrOf(l.el, "src");
  if (!a?.value) return null;
  const m = /^\{\s*([A-Za-z_$][\w$]*)\s*\}$/.exec(l.src.slice(a.value.from, a.value.to));
  return m ? m[1]! : null;
}

/** A string prop of the element as written: its value, absent, or code. */
export function attrText(src: string, el: JsxElement, name: string): string | null | undefined {
  const a = attrOf(el, name);
  if (!a) return undefined;
  if (!a.value) return null;
  const raw = src.slice(a.value.from, a.value.to);
  if (raw[0] === '"' || raw[0] === "'") return raw.slice(1, -1);
  const lit = readLiteralAt(src, a.value.from + 1, a.value.to - 1);
  if (lit && lit.lit.kind === "string" && skipSpace(src, lit.to, a.value.to - 1) === a.value.to - 1) return lit.lit.value;
  return null;
}

export function stateOf(l: Located): PictureState {
  const binding = srcBinding(l);
  const imp = binding ? imageImports(l.file, l.src).find((i) => i.local === binding) : undefined;
  const get = (key: string): string | null | undefined => {
    if (l.form === "element") return attrText(l.src, l.el, key);
    const e = l.obj!.entries.find((x) => x.key === key);
    return e ? (e.value.string?.value ?? null) : undefined;
  };
  const alt = get("alt");
  const fit = get("fit");
  const focus = get("focus");
  return {
    file: l.file,
    form: l.form,
    fits: l.form === "layout" || l.el.name === "Image",
    path: imp?.path ?? null,
    alt: typeof alt === "string" ? alt : null,
    fit: fit === "contain" ? "contain" : "cover",
    focus: typeof focus === "string" && focus.trim() ? focus : "50% 50%",
  };
}

/** What the slide's file says about the picture a target names, or why it cannot
 *  be changed by hand. */
export function pictureAt(ctx: PlanContext, target: PictureTarget): { ok: true; state: PictureState } | { ok: false; refusal: Refusal } {
  const l = locate(ctx, target);
  if ("ok" in l) return l;
  return { ok: true, state: stateOf(l) };
}

/** A change to a picture: what it shows in words ("" marks it decorative), how it
 *  fills its frame, the point a crop keeps (percent of the picture), or the file it
 *  imports (a replacement of another type). */
export type PictureChange =
  | { kind: "alt"; alt: string }
  | { kind: "fit"; fit: "cover" | "contain" }
  | { kind: "focus"; x: number; y: number }
  | { kind: "path"; to: string };

export type PicturePlanned = { ok: true; file: string; splices: Splice[] } | { ok: false; refusal: Refusal };

/** The most text a description takes by hand. */
export const MAX_ALT = 300;

/** A focus point as the `focus` prop writes it: whole percents, 0 to 100. */
export function focusText(x: number, y: number): string {
  const pc = (v: number) => Math.min(100, Math.max(0, Math.round(Number.isFinite(v) ? v : 50)));
  return `${pc(x)}% ${pc(y)}%`;
}

/** The focus point a `focus` value states, in percent (keywords and percents;
 *  anything else is the middle). */
export function focusPoint(focus: string): { x: number; y: number } {
  const words: Record<string, number> = { left: 0, top: 0, center: 50, right: 100, bottom: 100 };
  const parts = focus.trim().toLowerCase().split(/\s+/);
  const read = (s: string | undefined) => (s === undefined ? 50 : s in words ? words[s]! : /^\d+(\.\d+)?%$/.test(s) ? Math.min(100, Math.max(0, Number(s.slice(0, -1)))) : 50);
  if (parts.length === 1 && (parts[0] === "top" || parts[0] === "bottom")) return { x: 50, y: read(parts[0]) };
  if (parts.length === 2 && (parts[0] === "top" || parts[0] === "bottom" || parts[1] === "left" || parts[1] === "right")) return { x: read(parts[1]), y: read(parts[0]) };
  return { x: read(parts[0]), y: read(parts[1]) };
}

/** The splice that sets a string prop of an element, as a JSX attribute. */
function setElementString(src: string, el: JsxElement, name: string, value: string): Splice {
  const a = attrOf(el, name);
  const text = attrString(value);
  if (a?.value) return { from: a.value.from, to: a.value.to, expect: src.slice(a.value.from, a.value.to), insert: text };
  if (a) return { from: a.from, to: a.to, expect: src.slice(a.from, a.to), insert: `${name}=${text}` };
  // After the last attribute (or the name), on its line.
  const last = el.attrs[el.attrs.length - 1];
  const at = last ? last.to : el.nameTo;
  return { from: at, to: at, expect: "", insert: ` ${name}=${text}` };
}

/** The splice that sets a string entry of a layout's image object. */
function setObjectString(src: string, obj: { open: number; close: number; entries: ObjEntry[] }, key: string, value: string): Splice {
  const e = obj.entries.find((x) => x.key === key);
  const text = quoteString(value);
  if (e) return { from: e.value.from, to: e.value.to, expect: src.slice(e.value.from, e.value.to), insert: text };
  const last = obj.entries[obj.entries.length - 1];
  if (!last) return { from: obj.open + 1, to: obj.close, expect: src.slice(obj.open + 1, obj.close), insert: ` ${key}: ${text} ` };
  // After the last entry: a trailing comma stays where it was.
  const between = src.slice(last.to, obj.close);
  const comma = between.indexOf(",");
  if (comma >= 0) {
    const at = last.to + comma + 1;
    const multiline = between.includes("\n");
    const indent = multiline ? /^[ \t]*/.exec(src.slice(src.lastIndexOf("\n", last.from - 1) + 1))![0] : "";
    return { from: at, to: at, expect: "", insert: multiline ? `\n${indent}${key}: ${text},` : ` ${key}: ${text},` };
  }
  return { from: last.to, to: last.to, expect: "", insert: `, ${key}: ${text}` };
}

/** Plan a change to the picture a target names, from the file alone. */
export function planPicture(ctx: PlanContext, target: PictureTarget, change: PictureChange): PicturePlanned {
  const l = locate(ctx, target);
  if ("ok" in l) return l;
  const { file, src } = l;
  const state = stateOf(l);
  const splices: Splice[] = [];
  const set = (key: string, value: string) => {
    splices.push(l.form === "element" ? setElementString(src, l.el, key, value) : setObjectString(src, l.obj!, key, value));
  };
  switch (change.kind) {
    case "alt": {
      if (typeof change.alt !== "string") return refuse("invalid", IMAGE_WORDS.invalid);
      const alt = change.alt.replace(/\s+/g, " ").trim();
      if (alt.length > MAX_ALT) return refuse("invalid", `A description takes up to ${MAX_ALT} characters.`);
      if (state.alt === alt) return { ok: true, file, splices: [] };
      // Only a description the file states as a string (or none) is rewritten.
      if (state.alt === null && (l.form === "element" ? attrText(src, l.el, "alt") === null : l.obj!.entries.some((e) => e.key === "alt"))) return refuse("from-code", IMAGE_WORDS.code);
      set("alt", alt);
      break;
    }
    case "fit": {
      if (!state.fits) return refuse("invalid", IMAGE_WORDS.plain);
      if (change.fit !== "cover" && change.fit !== "contain") return refuse("invalid", IMAGE_WORDS.invalid);
      if (state.fit === change.fit) return { ok: true, file, splices: [] };
      set("fit", change.fit);
      break;
    }
    case "focus": {
      if (!state.fits) return refuse("invalid", IMAGE_WORDS.plain);
      if (state.fit === "contain") return refuse("invalid", IMAGE_WORDS.focus);
      const text = focusText(change.x, change.y);
      if (state.focus === text) return { ok: true, file, splices: [] };
      set("focus", text);
      break;
    }
    case "path": {
      const binding = srcBinding(l);
      const imp = binding ? imageImports(file, src).find((i) => i.local === binding) : undefined;
      if (!imp) return refuse("from-code", IMAGE_WORDS.notOurs);
      if (!IMAGE_SPEC.test(change.to) || change.to.includes("..") || change.to.startsWith("/")) return refuse("invalid", IMAGE_WORDS.invalid);
      if (imp.path === change.to) return { ok: true, file, splices: [] };
      splices.push({ from: imp.specFrom, to: imp.specTo, expect: src.slice(imp.specFrom, imp.specTo), insert: JSON.stringify(specFor(file, change.to)) });
      break;
    }
    default:
      return refuse("invalid", IMAGE_WORDS.invalid);
  }
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return refuse("stale", IMAGE_WORDS.stale);
  return { ok: true, file, splices: sorted };
}

/** Whether any file but `except` imports the picture at `path`. */
export function otherImporters(read: (f: string) => string | null, files: Iterable<string>, path: string, except: string): boolean {
  for (const f of files) {
    if (f === except || !/\.(tsx|jsx|ts|js|mdx)$/.test(f)) continue;
    const src = read(f);
    if (src && imageImports(f, src).some((i) => i.path === path)) return true;
  }
  return false;
}
