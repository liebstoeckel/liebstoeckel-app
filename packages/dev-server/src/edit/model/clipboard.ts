// The clipboard of hand editing, as data. A copy on a layout slide is either an item of
// a list (a bullet, a figure: its value as plain data and its own overrides) or a text
// (its lines in the layouts' markup). The editor writes it in a type of its own
// (`application/x-liebstoeckel-edit+json`) beside plain text. Whatever a paste brings
// is read here as untrusted: that type through closed kinds and caps, every string
// parsed and written again as markup (so it is escaped when it is printed), item values
// later checked against the list they go into; HTML through an allowlist (bold, italic,
// strike, underline, web and mail links, line breaks), read by a small tokenizer, never by a live
// page; else plain text. Pure and browser-safe.

import { parseRich, serialiseRich, stepOf, type CharMarks, type LayoutList, type LayoutValue, type PartOverride, type RichRun } from "@liebstoeckel/components/markup";
import { MAX_RICH, SAFE_HREF } from "../rich";
import { cleanOverride } from "./override";
import { nodeAt, readSlide, type SlideDoc } from "./read";
import { itemValue, LAYER_PATH, layerItem, readLayer } from "./layer";

export const CLIP_MIME = "application/x-liebstoeckel-edit+json";

/** What is on the clipboard, read and checked. `noun` only says what the item was, in
 *  words; where it may go is the target list's schema's to say. */
export type Clip =
  | { kind: "item"; noun: "bullet" | "figure" | "item" | "layer"; value: unknown; parts?: Record<string, PartOverride> }
  | { kind: "text"; lines: string[] }
  /** Several items in one clip, in their order: text boxes, pictures and shapes of the
   *  free layer (each at its own place, so they keep their arrangement), or items of one
   *  list (with each one's own overrides, null where it has none). */
  | { kind: "items"; noun: "bullet" | "figure" | "item" | "layer"; values: unknown[]; parts?: Array<Record<string, PartOverride> | null> }
  /** A slide of the rail, copied in this tab: only its token is on the clipboard. */
  | { kind: "slide"; token: string };

/** The strings a paste hands over, as the browser names them. */
export interface ClipStrings {
  json?: string | null;
  html?: string | null;
  plain?: string | null;
}

/** `items`: the most items one clip holds; `budget`: the most values (strings, numbers,
 *  fields) all of them together hold, so many small items cost what one large one does. */
export const CLIP_LIMITS = { json: 64 * 1024, html: 512 * 1024, plain: 64 * 1024, lines: 50, items: 16, budget: 1200 } as const;

export const CLIP_WORDS = {
  nothing: "There is nothing on the clipboard to paste here.",
  select: "Select a bullet or a text on the slide first, then paste.",
  notLayout: "Pasting works on slides made from a layout. Here, click into a text and paste its words.",
  notHere: "Only texts, bullets and figures can be copied by hand.",
  container: "Select one bullet to copy it, or click into a text to copy its words.",
  many: "Several parts copy together when they are all text boxes, pictures and shapes, or all bullets or figures of one list. Select only those.",
} as const;

// ---- writing ----

/** The JSON and the plain text a copy writes. */
export function clipFormats(clip: Clip): { json: string; plain: string } {
  const one = (noun: string, v: unknown) => (noun === "layer" ? layerPlain(v) : itemPlain(v));
  const plain =
    clip.kind === "text" ? clip.lines.map(plainOf).join("\n") : clip.kind === "item" ? one(clip.noun, clip.value) : clip.kind === "items" ? clip.values.map((v) => one(clip.noun, v)).filter(Boolean).join("\n") : "";
  return { json: JSON.stringify({ liebstoeckel: 1, ...clip }), plain };
}

const plainOf = (markup: string) => parseRich(markup).map((r) => r.text).join("");

/** A layer item as plain text: a text box's words, a picture's description, a chart's
 *  rows (one line each, its values apart by tabs, as a spreadsheet takes them). */
function layerPlain(v: unknown): string {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  if (o.kind === "chart" && Array.isArray(o.data)) {
    const cell = (x: unknown) => (typeof x === "string" || typeof x === "number" || typeof x === "boolean" ? String(x).replace(/[\t\r\n]+/g, " ") : "");
    return o.data.map((r) => (r && typeof r === "object" ? Object.values(r as Record<string, unknown>).map(cell).filter(Boolean).join("\t") : "")).filter(Boolean).join("\n");
  }
  return typeof o.text === "string" ? plainOf(o.text) : typeof o.alt === "string" ? o.alt : "";
}

/** The registry charts the free layer items of a clip name (`bar-chart`), each once:
 *  what a paste needs in the deck besides the slide's own change. */
export function clipCharts(clip: Clip): string[] {
  const values = clip.kind === "item" && clip.noun === "layer" ? [clip.value] : clip.kind === "items" && clip.noun === "layer" ? clip.values : [];
  const out = new Set<string>();
  for (const v of values) {
    const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
    if (o && o.kind === "chart" && typeof o.chart === "string") out.add(o.chart);
  }
  return [...out];
}

/** An item's text as plain lines: a bullet and its second line, a figure with its label. */
function itemPlain(v: unknown): string {
  if (typeof v === "string") return plainOf(v);
  if (!v || typeof v !== "object") return "";
  const o = v as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? plainOf(o[k] as string) : typeof o[k] === "number" ? String(o[k]) : "");
  if ("label" in o || "value" in o) return [`${s("prefix")}${s("value")}${s("suffix")}`, s("label"), s("note")].filter(Boolean).join(" ");
  return [s("text"), s("detail")].filter(Boolean).join("\n");
}

/** The text an item shows, as markup (what it pastes as into a text). */
export function itemText(v: unknown): string {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return "";
  const o = v as Record<string, unknown>;
  if (typeof o.text === "string") return o.text;
  if (typeof o.label === "string") return o.label;
  return "";
}

// ---- copying ----

const ITEM = /^(.+)\.(0|[1-9]\d?)$/;

/** What a copy of the part at `path` of a layout slide puts on the clipboard: an item
 *  of a list with its own overrides, or a text; or why it cannot be copied. */
export function copyClip(file: string, src: string, path: string): Clip | { why: string } {
  if (typeof path === "string" && LAYER_PATH.test(path)) {
    // An item of the free layer: its fields, a picture by its deck path.
    const layer = readLayer(file, src);
    if (!layer || "why" in layer) return { why: layer ? layer.why : CLIP_WORDS.notHere };
    const item = layerItem(layer, path);
    const value = item ? itemValue(item) : null;
    return value ? { kind: "item", noun: "layer", value } : { why: CLIP_WORDS.notHere };
  }
  const doc = readSlide(file, src);
  if (!doc) return { why: CLIP_WORDS.notLayout };
  return copyFrom(doc, path);
}

function copyFrom(doc: SlideDoc, path: string): Clip | { why: string } {
  const node = typeof path === "string" && path.length <= 60 ? nodeAt(doc, path) : undefined;
  if (!node) return { why: CLIP_WORDS.notHere };
  if (node.why) return { why: node.why };
  if (node.kind === "item" && node.item) {
    if (node.value === undefined) return { why: CLIP_WORDS.notHere };
    const list = doc.nodes.find((n) => n.path === node.item!.list)?.list;
    const parts: Record<string, PartOverride> = {};
    const all = "overrides" in doc.parts ? doc.parts.overrides : {};
    for (const [k, o] of Object.entries(all)) {
      if (k === path) parts[""] = o;
      else if (k.startsWith(`${path}.`) && list?.pieces.includes(k.slice(path.length + 1))) parts[k.slice(path.length + 1)] = o;
    }
    const noun = /(^|\.)bullets$/.test(node.item.list) ? "bullet" : node.item.list === "stat" ? "figure" : "item";
    return { kind: "item", noun, value: node.value, ...(Object.keys(parts).length ? { parts } : {}) };
  }
  if (node.kind === "text" && typeof node.value === "string") return { kind: "text", lines: [node.value] };
  if (node.kind === "container" || node.kind === "list") return { why: CLIP_WORDS.container };
  return { why: CLIP_WORDS.notHere };
}

/** What a copy of several parts of a slide puts on the clipboard: its text boxes,
 *  pictures and shapes (in their order, back to front), or bullets or figures of one list
 *  (in the list's order, each with its own overrides); or why they cannot be copied
 *  together. One part is copied as `copyClip` copies it. */
export function copyManyClip(file: string, src: string, paths: readonly string[]): Clip | { why: string } {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > CLIP_LIMITS.items) return { why: CLIP_WORDS.many };
  const named = [...new Set(paths)].filter((p) => typeof p === "string" && p.length <= 60);
  if (named.length === 1) return copyClip(file, src, named[0]!);
  if (named.every((p) => LAYER_PATH.test(p))) {
    const layer = readLayer(file, src);
    if (!layer || "why" in layer) return { why: layer ? layer.why : CLIP_WORDS.notHere };
    const items = named.map((p) => layerItem(layer, p));
    if (items.some((i) => !i)) return { why: CLIP_WORDS.notHere };
    const values = items.sort((a, b) => a!.index - b!.index).map((i) => itemValue(i!));
    if (values.some((v) => !v)) return { why: CLIP_WORDS.notHere };
    return { kind: "items", noun: "layer", values };
  }
  const doc = readSlide(file, src);
  if (!doc) return { why: CLIP_WORDS.notLayout };
  const got: Array<{ list: string; index: number; clip: Extract<Clip, { kind: "item" }> }> = [];
  for (const p of named) {
    const node = nodeAt(doc, p);
    if (!node || node.kind !== "item" || !node.item || ITEM.exec(p)?.[1] !== node.item.list) return { why: CLIP_WORDS.many };
    const c = copyFrom(doc, p);
    if ("why" in c) return c;
    if (c.kind !== "item") return { why: CLIP_WORDS.many };
    got.push({ list: node.item.list, index: node.item.index, clip: c });
  }
  if (new Set(got.map((g) => g.list)).size !== 1) return { why: CLIP_WORDS.many };
  got.sort((a, b) => a.index - b.index);
  const parts = got.map((g) => g.clip.parts ?? null);
  return { kind: "items", noun: got[0]!.clip.noun, values: got.map((g) => g.clip.value), ...(parts.some(Boolean) ? { parts } : {}) };
}

/** The words [a, b) of a text (in characters as it shows) with their marks, as a copy
 *  puts them on the clipboard; null when nothing is selected or the range does not fit. */
export function wordsClip(markup: string, a: number, b: number): Clip | null {
  if (typeof markup !== "string" || markup.length > MAX_RICH) return null;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b <= a) return null;
  const runs = parseRich(markup);
  const len = runs.reduce((n, r) => n + r.text.length, 0);
  if (b > len) return null;
  const out: RichRun[] = [];
  let at = 0;
  for (const r of runs) {
    const from = Math.max(a, at);
    const to = Math.min(b, at + r.text.length);
    if (to > from) out.push({ text: r.text.slice(from - at, to - at), marks: r.marks });
    at += r.text.length;
  }
  const line = cleanMarkup(serialiseRich(out));
  return line ? { kind: "text", lines: [line] } : null;
}

// ---- reading ----

/** Plain text written as markup: characters that would start a mark are escaped. */
export const markupOf = (text: string): string => serialiseRich([{ text, marks: {} }]);

/** A string from outside as one line of markup, written again from what it renders
 *  as (so anything that is not a mark is escaped text), without control characters or
 *  line breaks; null when it is not a string or too long. */
export function cleanMarkup(v: unknown): string | null {
  if (typeof v !== "string" || v.length > MAX_RICH) return null;
  const text = v.replace(/[\t\n\r\u2028\u2029]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");
  const out = serialiseRich(parseRich(text).map((r) => ({ text: r.text, marks: cleanMarks(r.marks) })));
  return out.length <= MAX_RICH ? out : null;
}

function cleanMarks(m: CharMarks): CharMarks {
  const out: CharMarks = {};
  if (m.bold) out.bold = true;
  if (m.italic) out.italic = true;
  if (m.strike) out.strike = true;
  if (m.underline) out.underline = true;
  if (typeof m.href === "string" && m.href.length <= 2000 && SAFE_HREF.test(m.href)) out.href = m.href;
  if (m.tone) out.tone = m.tone;
  if (m.size) out.size = m.size;
  // A step only as the markup reads one: a whole number from -4 to 8.
  const step = stepOf(m.step);
  if (step) out.step = step;
  if (m.highlight) out.highlight = m.highlight;
  return out;
}

const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

/** A value as plain data only (strings, numbers, booleans, arrays and objects with
 *  plain keys), bounded in depth and size; null when it is anything else. */
function plainData(v: unknown, depth = 0, budget = { n: 400 }): unknown {
  if (--budget.n < 0 || depth > 4) return undefined;
  if (typeof v === "string") return v.length <= MAX_RICH ? v : undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v;
  if (Array.isArray(v)) {
    // A chart's rows: up to 100.
    if (v.length > 100) return undefined;
    const out = v.map((x) => plainData(x, depth + 1, budget));
    return out.every((x) => x !== undefined) ? out : undefined;
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!SAFE_KEY.test(k)) return undefined;
      const c = plainData(x, depth + 1, budget);
      if (c === undefined) return undefined;
      out[k] = c;
    }
    return out;
  }
  return undefined;
}

/** An item's own overrides from a clipboard, by piece (`""` the item itself), each through
 *  the override validator; null when none is left. */
function cleanParts(v: unknown): Record<string, PartOverride> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const parts: Record<string, PartOverride> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 8)) {
    if (k !== "" && !/^[a-z]{1,20}$/.test(k)) continue;
    const c = cleanOverride(x);
    if (c) parts[k] = c;
  }
  return Object.keys(parts).length ? parts : null;
}

/** The JSON form, read through its closed kinds; null for anything else. */
export function readClipJson(raw: unknown): Clip | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.liebstoeckel !== 1) return null;
  if (o.kind === "text") {
    if (!Array.isArray(o.lines) || o.lines.length === 0 || o.lines.length > CLIP_LIMITS.lines) return null;
    const lines = o.lines.map(cleanMarkup);
    return lines.every((l): l is string => l !== null) ? { kind: "text", lines } : null;
  }
  if (o.kind === "item") {
    const noun = o.noun === "bullet" || o.noun === "figure" || o.noun === "layer" ? o.noun : "item";
    const value = plainData(o.value);
    if (value === undefined || value === null) return null;
    let parts: Record<string, PartOverride> | undefined;
    if (o.parts !== undefined) {
      if (!o.parts || typeof o.parts !== "object" || Array.isArray(o.parts)) return null;
      parts = cleanParts(o.parts) ?? undefined;
    }
    return { kind: "item", noun, value, ...(parts ? { parts } : {}) };
  }
  if (o.kind === "items") {
    if (!Array.isArray(o.values) || o.values.length < 1 || o.values.length > CLIP_LIMITS.items) return null;
    const noun = o.noun === "bullet" || o.noun === "figure" || o.noun === "layer" ? o.noun : "item";
    // One budget across all the values: a clip of many items is no larger than one of a few.
    const budget = { n: CLIP_LIMITS.budget };
    const values = o.values.map((v) => plainData(v, 0, budget));
    if (values.some((v) => v === undefined || v === null)) return null;
    let parts: Array<Record<string, PartOverride> | null> | undefined;
    if (o.parts !== undefined) {
      if (!Array.isArray(o.parts) || o.parts.length !== values.length) return null;
      parts = o.parts.map((x) => (x === null ? null : cleanParts(x)));
      if (!parts.some(Boolean)) parts = undefined;
    }
    return { kind: "items", noun, values, ...(parts ? { parts } : {}) };
  }
  if (o.kind === "slide") return typeof o.token === "string" && /^[A-Za-z0-9-]{8,64}$/.test(o.token) ? { kind: "slide", token: o.token } : null;
  return null;
}

/** This tab's own last copy and the plain text it wrote beside it (a slide's: its
 *  title), for a clipboard that kept only the plain text. */
export interface LastCopy {
  clip: Clip;
  plain?: string;
}

/** Line breaks and edge spaces as a clipboard may change them. */
const samePlain = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim();

/** What a paste brought, read: our own form first; then, when the clipboard kept only
 *  the plain text of this tab's last copy (some browsers drop a type of the editor's own,
 *  or show it only to the window that wrote it), that copy; then HTML through the
 *  allowlist, then plain text. Null when nothing usable is on it. */
export function readClip(s: ClipStrings, last?: LastCopy | null): Clip | null {
  if (typeof s.json === "string" && s.json.length > 0 && s.json.length <= CLIP_LIMITS.json) {
    try {
      const c = readClipJson(JSON.parse(s.json));
      if (c) return c;
    } catch {
      // Not ours after all: read as text below.
    }
  }
  if (last && typeof s.plain === "string" && s.plain.length > 0 && s.plain.length <= CLIP_LIMITS.plain) {
    const plain = samePlain(last.plain ?? clipFormats(last.clip).plain);
    if (plain && samePlain(s.plain) === plain) return last.clip;
  }
  if (typeof s.html === "string" && s.html.length > 0 && s.html.length <= CLIP_LIMITS.html) {
    const lines = htmlLines(s.html);
    if (lines.length) return { kind: "text", lines };
  }
  if (typeof s.plain === "string" && s.plain.length > 0 && s.plain.length <= CLIP_LIMITS.plain) {
    const lines = plainLines(s.plain);
    if (lines.length) return { kind: "text", lines };
  }
  return null;
}

/** Plain text as lines of markup: one per line of it, blank lines left out. */
export function plainLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r\n|\r|\n|\u2028|\u2029/)) {
    const line = raw.replace(/\t/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\u00a0/g, " ").trim();
    if (!line) continue;
    const m = cleanMarkup(markupOf(line.slice(0, MAX_RICH)));
    if (m !== null) out.push(m);
    if (out.length >= CLIP_LIMITS.lines) break;
  }
  return out;
}

// ---- HTML, through an allowlist ----

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", bull: "\u2022", middot: "\u00b7", copy: "\u00a9", reg: "\u00ae", euro: "\u20ac", shy: "" };

/** HTML character references as the characters they stand for (unknown ones stay). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});?/gi, (m, ref: string) => {
    if (ref[0] === "#") {
      const n = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
    }
    const v = NAMED[ref.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** An attribute's value from a tag's attribute text. */
function attr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
  const m = re.exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "") : null;
}

const BLOCK = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "blockquote", "pre", "ul", "ol", "table", "section", "article", "header", "footer", "dt", "dd", "figcaption"]);
/** Elements whose content is never text on a slide. */
const SKIP = new Set(["script", "style", "head", "title", "template", "svg", "math", "noscript", "iframe", "object", "xml", "button", "select", "textarea"]);

type Frame = { tag: string; marks: Partial<Record<"bold" | "italic" | "strike" | "underline", boolean>> & { href?: string | null } };
const HTML_MARKS = ["bold", "italic", "strike", "underline"] as const;

/** What a tag and its inline style say about bold, italic, strike, underline and a link. */
function marksOf(tag: string, attrs: string): Frame["marks"] {
  const m: Frame["marks"] = {};
  if (tag === "b" || tag === "strong") m.bold = true;
  if (tag === "i" || tag === "em") m.italic = true;
  if (tag === "s" || tag === "strike" || tag === "del") m.strike = true;
  if (tag === "u" || tag === "ins") m.underline = true;
  if (tag === "a") {
    const href = (attr(attrs, "href") ?? "").replace(/[\u0000- \u007f]/g, "");
    m.href = href.length <= 2000 && SAFE_HREF.test(href) ? href : null;
  }
  const style = (attr(attrs, "style") ?? "").toLowerCase();
  if (style) {
    const fw = /(?:^|;)\s*font-weight\s*:\s*([a-z0-9]+)/.exec(style)?.[1];
    if (fw) m.bold = fw === "bold" || fw === "bolder" || (/^\d+$/.test(fw) && Number(fw) >= 600);
    const fs = /(?:^|;)\s*font-style\s*:\s*([a-z]+)/.exec(style)?.[1];
    if (fs) m.italic = fs === "italic" || fs === "oblique";
    const td = /(?:^|;)\s*text-decoration(?:-line)?\s*:\s*([a-z -]+)/.exec(style)?.[1];
    if (td) {
      m.strike = td.includes("line-through");
      m.underline = td.includes("underline");
    }
  }
  return m;
}

/** HTML from a clipboard as lines of markup: bold, italic, strike, underline and links that pass
 *  the link rule kept, block elements and `<br>` as line breaks, everything else (other
 *  elements, styles, colours, fonts, scripts, comments) dropped, blank lines left out. */
export function htmlLines(html: string): string[] {
  let src = html;
  // A browser's copy marks the part that was selected.
  const start = src.indexOf("<!--StartFragment-->");
  const end = src.indexOf("<!--EndFragment-->");
  if (start >= 0 && end > start) src = src.slice(start + 20, end);
  src = src.replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/<!\[[\s\S]*?\]>/g, "").replace(/<![^>]*>/g, "");
  const lines: RichRun[][] = [[]];
  const stack: Frame[] = [];
  let skip: string | null = null;
  let skipDepth = 0;
  const marks = (): CharMarks => {
    const out: CharMarks = {};
    for (const f of stack) {
      for (const k of HTML_MARKS) if (f.marks[k] !== undefined) out[k] = f.marks[k];
      if (f.marks.href !== undefined) {
        if (f.marks.href) out.href = f.marks.href;
        else delete out.href;
      }
    }
    for (const k of HTML_MARKS) if (!out[k]) delete out[k];
    return out;
  };
  const br = () => {
    if (lines[lines.length - 1]!.length) lines.push([]);
  };
  const text = (t: string) => {
    const s = decodeEntities(t).replace(/[\u0000-\u001f\u007f\s]+/g, " ").replace(/\u00a0/g, " ");
    if (!s) return;
    const line = lines[lines.length - 1]!;
    const m = marks();
    const last = line[line.length - 1];
    if (last && JSON.stringify(last.marks) === JSON.stringify(m)) last.text += s;
    else line.push({ text: s, marks: m });
  };
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[4] !== undefined || m[2] === undefined) {
      if (!skip) text(m[4] ?? "<");
      continue;
    }
    const close = m[1] === "/";
    const tag = m[2].toLowerCase().replace(/^.*:/, "");
    const attrs = m[3] ?? "";
    const selfClosing = /\/\s*$/.test(attrs);
    if (skip) {
      if (tag === skip) skipDepth += close ? -1 : selfClosing ? 0 : 1;
      if (skipDepth <= 0) skip = null;
      continue;
    }
    if (SKIP.has(tag)) {
      if (!close && !selfClosing) {
        skip = tag;
        skipDepth = 1;
      }
      continue;
    }
    if (tag === "br") {
      br();
      continue;
    }
    if (BLOCK.has(tag)) br();
    if (close) {
      const at = stack.map((f) => f.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    if (selfClosing || tag === "img" || tag === "hr" || tag === "meta" || tag === "link" || tag === "input") continue;
    stack.push({ tag, marks: marksOf(tag, attrs) });
    if (stack.length > 200) stack.shift();
  }
  const out: string[] = [];
  for (const runs of lines) {
    // Spaces at the edges of a line are layout, not text.
    const trimmed = runs.map((r) => ({ ...r }));
    while (trimmed.length && !trimmed[0]!.text.trimStart()) trimmed.shift();
    while (trimmed.length && !trimmed[trimmed.length - 1]!.text.trimEnd()) trimmed.pop();
    if (!trimmed.length) continue;
    trimmed[0]!.text = trimmed[0]!.text.trimStart();
    trimmed[trimmed.length - 1]!.text = trimmed[trimmed.length - 1]!.text.trimEnd();
    const markup = cleanMarkup(serialiseRich(trimmed));
    if (markup) out.push(markup);
    if (out.length >= CLIP_LIMITS.lines) break;
  }
  return out;
}

// ---- checking a pasted item against the list it goes into ----

/** A value as the schema's value takes it, cleaned (text written again as markup,
 *  unknown fields dropped); null when it does not fit. */
function cleanValue(f: LayoutValue & { required?: boolean }, v: unknown): unknown {
  switch (f.kind) {
    case "text":
      return cleanMarkup(v);
    case "number":
      return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e15 ? v : null;
    case "number-or-text":
      if (typeof v === "number") return Number.isFinite(v) && Math.abs(v) <= 1e15 ? v : null;
      return typeof v === "string" && v.length <= 200 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v) ? v : null;
    case "boolean":
      return typeof v === "boolean" ? v : null;
    case "enum":
      return typeof v === "string" && f.values.includes(v) ? v : null;
    case "object": {
      if (!v || typeof v !== "object" || Array.isArray(v)) return null;
      const o = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, g] of Object.entries(f.fields)) {
        if (!Object.hasOwn(o, k) || o[k] === undefined) {
          if (g.required) return null;
          continue;
        }
        const c = cleanValue(g, o[k]);
        if (c === null) {
          if (g.required) return null;
          continue;
        }
        out[k] = c;
      }
      return out;
    }
    default:
      // Pictures, lists in items and slots never come from a clipboard.
      return null;
  }
}

/** A pasted item as the list `l` takes it (a bullet's text alone stays a string), or
 *  null when it does not fit there. */
export function cleanItem(l: LayoutList, v: unknown): unknown {
  if (typeof v === "string" && (l.shorthand || l.item.kind === "text")) return cleanMarkup(v);
  if (l.item.kind !== "object") return cleanValue(l.item, v);
  const c = cleanValue(l.item, v) as Record<string, unknown> | null;
  if (!c) return null;
  // An object holding only its text: written as the text, as the assistant does.
  if (l.shorthand && Object.keys(c).length === 1 && typeof c[l.shorthand] === "string") return c[l.shorthand];
  return c;
}
