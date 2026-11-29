// A layout slide changed to another layout by hand: its content carried over by role
// from the layout schema (`title`, `kicker`, `lede`, `items`, `picture`; the quote of
// a quote slide is its title), its `parts` overrides renamed with the content they
// style, its free layer kept as it is, and what has no place in the new layout listed
// in words before anything is written. Bullets split evenly into two columns and join
// back in order; bullets and a big-number slide's figures exchange as items (a
// bullet's text is a figure's label, its second line the note under it). Every value
// is printed again for its new place by the same printers the other changes use
// (strings never become code); only the picture and the layer, which `readSlide` and
// the layer's reader check, are moved as the file writes them. The change is the
// `set` of the slide's root element (`{ op: "set", path: "layout", value }`): the
// element written again with the new tag, the layout's import changed, and a removed
// chart's own import taken out, as one change set. A chart layout from a slide without a
// chart takes the chart the person chose (its sample rows written out, its import
// added; its registry files are the caller's, in the same change set). A slide that is
// no layout slide, or whose content is code, refuses with the way to the assistant.
// Pure and browser-safe.

import { LAYOUT_SCHEMA, layoutLists, partHidden, plainText, type LayoutField, type LayoutList, type PartOverride } from "@liebstoeckel/components/markup";
import { namedImports, wordCount } from "../components";
import { attrString, locatePicture } from "../image";
import { attrOf, flatten, scanCode } from "../jsx-scan";
import { literalText, readLiteral, type Lit } from "../literal-value";
import { diffSplices, type Splice } from "../splice";
import { partNoun } from "../parts";
import { readLayer } from "./layer";
import { freedPart } from "./free";
import { readSlide, type SlideDoc } from "./read";
import { finish, OP_WORDS, type OpPlanned, type OpRefusal, type OpSelection } from "./result";
import { chartBinding, chartImport } from "./layer-chart";
import { chartElement } from "../insert";
import type { CatalogEntry } from "../components";

/** The path a layout change is a `set` of. */
export const LAYOUT_PATH = "layout";

const LAYOUT_PACKAGE = "@liebstoeckel/components";

/** Why a slide's layout cannot be changed by hand, in words for the person. */
export const MAP_WORDS = {
  notLayout: "Only a slide made from a layout can change its layout by hand. Ask the assistant to rework this one.",
  code: "Part of this slide is worked out in code, so its layout cannot be changed by hand. Ask the assistant to change it.",
  same: "The slide already has this layout.",
  chart: "A chart slide needs a chart: choose which one.",
  unknown: "There is no such layout.",
  taken: "This slide's file already uses the new layout's name for something else. Ask the assistant to change the layout.",
} as const;

/** A change of layout as planned: the splices, and what the new layout has no place
 *  for, in words (empty: nothing is lost). */
export type LayoutChangePlanned = { ok: true; splices: Splice[]; selection: OpSelection | null; lost: string[]; layout: string; from: string } | { ok: false; code: OpRefusal; words: string };

type Role = NonNullable<LayoutField["role"]>;

/** A text carried by its role, with the part it showed as. */
interface Carried {
  text: string;
  part: string | null;
}

/** An item of a list (a bullet, a figure), read as content. */
interface Item {
  text: string;
  detail: string | null;
  /** A big-number figure (value and how it is shown), when the item is one. */
  stat: { value: unknown; prefix?: unknown; suffix?: unknown; decimals?: unknown } | null;
  /** The item's part (`bullets.3`, `left.bullets.1`, `stat.2`). */
  part: string;
  /** The piece of the item its second line showed as (`detail`, `note`). */
  detailPiece: string | null;
}

/** What a slide holds, read by role. */
interface Content {
  layout: string;
  title: Carried | null;
  kicker: Carried | null;
  lede: Carried | null;
  items: Item[];
  /** The containers of the slide's lists (`list`, `stats`, `left`, `right`). */
  containers: string[];
  picture: { text: string; part: string } | null;
  /** A chart and what it is made of: the element names in it. */
  figure: { names: string[]; part: string } | null;
  /** Content with no role: lost in any other layout. */
  rest: Array<{ part: string; words: string }>;
  /** The free layer's attribute as the file writes it. */
  layer: string | null;
  overrides: Record<string, PartOverride>;
  quote: '"' | "'";
}

const NOUNS: Record<string, string> = {
  kicker: "the line above the heading",
  title: "the heading",
  quote: "the quote",
  subtitle: "the subtitle",
  insight: "the sentence under the heading",
  caption: "the caption",
  attribution: "who said it",
  role: "the speaker's role",
  byline: "the line with the speaker's name",
  date: "the date",
  contact: "the contact line",
  url: "the web address",
  index: "the section number",
  image: "the picture",
  chart: "the chart",
  aside: "the side part",
  list: "the list",
  stats: "the figures",
  left: "the left column",
  right: "the right column",
};

const noun = (part: string): string => NOUNS[part] ?? "a setting of the slide";

/** A short quote of what a text shows, for the list of what goes. */
function excerpt(text: string): string {
  const t = plainText(text).replace(/\s+/g, " ").trim();
  return `"${t.length > 40 ? `${t.slice(0, 37)}...` : t}"`;
}

/** Quotes of texts in words: `"A", "B" and "C"`, `"A", "B", "C" and 2 more`. */
function quotes(texts: readonly string[]): string {
  const q = texts.slice(0, 3).map(excerpt);
  const more = texts.length - q.length;
  if (more > 0) return `${q.join(", ")} and ${more} more`;
  return q.length <= 1 ? (q[0] ?? "") : `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
}

/** A chart's element name in words: `BarChart` is "the bar chart". */
function chartWords(names: readonly string[]): string {
  if (names.length !== 1) return "the chart";
  const words = names[0]!.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return /chart$/.test(words) ? `the ${words}` : `the chart (${words})`;
}

const itemWord = (layout: string, n: number) => (layout === "BigStatSlide" ? (n === 1 ? "figure" : "figures") : n === 1 ? "bullet" : "bullets");

/** The prop of a layout with a role, at the top level. */
function roleProp(layout: string, role: Role): { key: string; f: LayoutField } | null {
  for (const [key, f] of Object.entries(LAYOUT_SCHEMA[layout]!.props)) if (f.role === role) return { key, f };
  return null;
}

/** The lists of a layout that hold its items, in order (one, or a column's each). */
function itemLists(layout: string): LayoutList[] {
  const roles = new Set<string>();
  const visit = (fields: Readonly<Record<string, LayoutField>>, path: string) => {
    for (const [k, f] of Object.entries(fields)) {
      const p = path ? `${path}.${k}` : k;
      if (f.kind === "list" && f.role === "items") roles.add(p);
      else if (f.kind === "object") visit(f.fields, p);
    }
  };
  visit(LAYOUT_SCHEMA[layout]!.props, "");
  return layoutLists(layout).filter((l) => roles.has(l.path));
}

/** The keys of an item's fields: its text, its second line, its figure. */
function itemKeys(l: LayoutList): { text: string; detail: string | null; figure: string | null; detailPiece: string | null } {
  if (l.item.kind !== "object") return { text: "text", detail: null, figure: null, detailPiece: null };
  const fields = Object.entries(l.item.fields);
  const figure = fields.find(([, f]) => f.role === "figure")?.[0] ?? null;
  const text = l.shorthand ?? fields.find(([k, f]) => k !== figure && f.kind === "text" && f.required)?.[0] ?? "text";
  const d = fields.find(([k, f]) => k !== text && f.kind === "text" && !!f.part);
  return { text, detail: d?.[0] ?? null, figure, detailPiece: d?.[1].part ?? null };
}

type Refused = { refused: OpRefusal; words: string };

/** Read what a layout slide holds, by role; why not when it cannot be carried. */
function readContent(doc: SlideDoc, src: string): Content | Refused {
  const layout = doc.layout;
  const schema = LAYOUT_SCHEMA[layout]!;
  if (doc.element.attrs.some((a) => a.name === null)) return { refused: "code", words: MAP_WORDS.code };
  if ("why" in doc.parts) return { refused: "code", words: MAP_WORDS.code };
  const node = (path: string) => doc.nodes.find((n) => n.path === path);
  const out: Content = { layout, title: null, kicker: null, lede: null, items: [], containers: [], picture: null, figure: null, rest: [], layer: null, overrides: doc.parts.overrides, quote: '"' };
  const known = new Set(Object.keys(schema.props));
  for (const a of doc.element.attrs) {
    if (a.name !== null && !known.has(a.name) && a.name !== "key") out.rest.push({ part: a.name, words: `the setting "${a.name}"` });
  }
  const lists = itemLists(layout);
  const listPaths = new Set(lists.map((l) => l.path.split(".")[0]!));

  for (const [key, f] of Object.entries(schema.props)) {
    if (f.kind === "parts") continue;
    if (f.kind === "layer") {
      const a = attrOf(doc.element, key);
      if (!a) continue;
      const layer = readLayer(doc.file, src);
      if (!layer || "why" in layer) return { refused: "code", words: MAP_WORDS.code };
      out.layer = src.slice(a.from, a.to);
      continue;
    }
    const path = f.kind === "list" ? f.part : (f.part ?? key);
    if (f.role === "picture") {
      const a = attrOf(doc.element, key);
      if (!a) continue;
      const at = locatePicture(doc.file, src, { kind: "part", part: path });
      if (!a.value || "ok" in at) return { refused: "code", words: MAP_WORDS.code };
      out.picture = { text: src.slice(a.value.from, a.value.to), part: path };
      continue;
    }
    if (f.kind === "slot") {
      const n = node(path);
      if (!n?.range) continue;
      const inner = src.slice(n.range.from, n.range.to);
      const els = flatten(scanCode(`<>${inner}</>`) ?? []).filter((e) => /^[A-Z]/.test(e.name));
      if (f.role === "figure") out.figure = { names: [...new Set(els.map((e) => e.name))], part: path };
      else out.rest.push({ part: path, words: noun(path) });
      continue;
    }
    if (listPaths.has(key)) {
      // A list of items, or an object holding one (a column).
      const n = node(path);
      if (n?.why) return { refused: "code", words: MAP_WORDS.code };
      if (f.kind === "object" && n?.range) {
        for (const [k, g] of Object.entries(f.fields)) {
          if (g.kind === "list" && g.role === "items") continue;
          const child = node(`${path}.${g.part ?? k}`);
          if (!child?.range) continue;
          if (child.why) return { refused: "code", words: MAP_WORDS.code };
          const v = child.value;
          if (typeof v === "string" && v.trim()) out.rest.push({ part: `${path}.${k}`, words: `${k === "heading" ? "the heading" : "the text"} of ${noun(path)}: ${excerpt(v)}` });
          else if (g.kind === "slot") out.rest.push({ part: `${path}.${k}`, words: `the content of ${noun(path)}` });
        }
      }
      continue;
    }
    const n = node(path);
    if (!n || n.range === null) continue;
    if (n.why) {
      if (f.role) return { refused: "code", words: MAP_WORDS.code };
      out.rest.push({ part: path, words: noun(path) });
      continue;
    }
    const v = n.value;
    if (f.role === "title" || f.role === "kicker" || f.role === "lede") {
      if (typeof v !== "string") return { refused: "code", words: MAP_WORDS.code };
      out[f.role] = { text: v, part: f.part ?? null };
      continue;
    }
    if (v === undefined || v === null || v === "" || v === false) continue;
    out.rest.push({ part: path, words: typeof v === "string" ? `${noun(path)}: ${excerpt(v)}` : noun(path) });
  }

  for (const l of lists) {
    const ln = node(l.part);
    if (ln?.why) return { refused: "code", words: MAP_WORDS.code };
    if (l.container && !out.containers.includes(l.container)) out.containers.push(l.container);
    const keys = itemKeys(l);
    const count = ln?.list?.count ?? 0;
    for (let i = 0; i < count; i++) {
      const it = node(`${l.part}.${i}`);
      if (!it || it.why) return { refused: "code", words: MAP_WORDS.code };
      const v = it.value;
      if (typeof v === "string") {
        out.items.push({ text: v, detail: null, stat: null, part: `${l.part}.${i}`, detailPiece: null });
        continue;
      }
      if (!v || typeof v !== "object") return { refused: "code", words: MAP_WORDS.code };
      const o = v as Record<string, unknown>;
      const text = o[keys.text];
      const detail = keys.detail ? o[keys.detail] : undefined;
      if (typeof text !== "string" || (detail !== undefined && typeof detail !== "string")) return { refused: "code", words: MAP_WORDS.code };
      const stat = keys.figure ? { value: o[keys.figure], ...(o.prefix !== undefined ? { prefix: o.prefix } : {}), ...(o.suffix !== undefined ? { suffix: o.suffix } : {}), ...(o.decimals !== undefined ? { decimals: o.decimals } : {}) } : null;
      out.items.push({ text, detail: typeof detail === "string" && detail ? detail : null, stat, part: `${l.part}.${i}`, detailPiece: keys.detailPiece });
    }
  }

  // The file's own quote for new strings.
  for (const a of doc.element.attrs) {
    if (!a.value || src[a.value.from] !== "{") continue;
    const lit = readLiteral(src, a.value.from + 1, a.value.to - 1);
    const q = lit ? firstQuote(lit) : null;
    if (q) {
      out.quote = q;
      break;
    }
  }
  return out;
}

function firstQuote(lit: Lit): '"' | "'" | null {
  if (lit.kind === "string") return lit.quote === "'" ? "'" : lit.quote === '"' ? '"' : null;
  const kids = lit.kind === "array" ? lit.items : lit.kind === "object" ? lit.entries.map((e) => e.value) : [];
  for (const k of kids) {
    const q = firstQuote(k);
    if (q) return q;
  }
  return null;
}

/** Why the slide in `file` cannot change its layout by hand, or null when it can. */
export function changeLayoutWhy(file: string, src: string): string | null {
  const doc = file.endsWith(".mdx") ? null : readSlide(file, src);
  if (!doc) return MAP_WORDS.notLayout;
  const c = readContent(doc, src);
  return "refused" in c ? c.words : null;
}

/** The layout a slide file is made from, or null. */
export function slideLayout(file: string, src: string): string | null {
  return readSlide(file, src)?.layout ?? null;
}

/** An item written for a list of the new layout. */
function itemValue(it: Item, l: LayoutList): unknown {
  const keys = itemKeys(l);
  if (keys.figure) {
    const fresh = (l.newItem && typeof l.newItem === "object" ? l.newItem : {}) as Record<string, unknown>;
    const stat = it.stat ?? { value: fresh[keys.figure] ?? 0 };
    const out: Record<string, unknown> = { [keys.figure]: stat.value };
    for (const k of ["prefix", "suffix", "decimals"] as const) if (stat[k] !== undefined && l.item.kind === "object" && Object.hasOwn(l.item.fields, k)) out[k] = stat[k];
    out[keys.text] = it.text;
    if (it.detail && keys.detail) out[keys.detail] = it.detail;
    return out;
  }
  if (it.detail && keys.detail) return { [keys.text]: it.text, [keys.detail]: it.detail };
  return l.shorthand || l.item.kind === "text" ? it.text : { [keys.text]: it.text };
}

/** How items are dealt out to the new layout's lists: evenly, the first ones getting
 *  one more, each list taking at most its maximum. */
function dealItems(n: number, lists: readonly LayoutList[]): number[] {
  if (lists.length === 0) return [];
  const base = Math.floor(n / lists.length);
  const counts = lists.map((_, i) => base + (i < n % lists.length ? 1 : 0));
  return counts.map((c, i) => Math.min(c, lists[i]!.max));
}

/** A value printed for a JSX attribute: a string as an attribute string, else a
 *  literal in braces, a list's items one per line. Null when it is not plain data. */
function attrValueText(v: unknown, indent: string, quote: '"' | "'"): string | null {
  if (typeof v === "string") return attrString(v);
  const t = valueText(v, indent, quote);
  return t === null ? null : `{${t}}`;
}

function valueText(v: unknown, indent: string, quote: '"' | "'"): string | null {
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    const rows = v.map((x) => literalText(x, quote));
    if (rows.some((r) => r === null)) return null;
    return `[\n${rows.map((r) => `${indent}  ${r},`).join("\n")}\n${indent}]`;
  }
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const rows: string[] = [];
    for (const [k, x] of entries) {
      // A list goes one item per line; anything else on its own line.
      const t = Array.isArray(x) ? valueText(x, `${indent}  `, quote) : literalText(x, quote);
      if (t === null) return null;
      rows.push(`${indent}  ${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${t},`);
    }
    return `{\n${rows.join("\n")}\n${indent}}`;
  }
  return literalText(v, quote);
}

/** The line indentation where `at` is. */
function indentAt(src: string, at: number): string {
  const line = src.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(src.slice(line, at))![0];
}

/** Take `name` out of the import that binds it (the whole statement when it is the
 *  only name there). */
function dropImport(text: string, name: string, spec?: string): string {
  const b = namedImports(text).find((x) => x.local === name && (spec === undefined || x.spec === spec));
  if (!b) return text;
  if (b.names === 1) return text.slice(0, b.from) + text.slice(b.to);
  const stmt = text.slice(b.from, b.to);
  const next = stmt.replace(/\{([^}]*)\}/, (_m, inner: string) => {
    const kept = inner
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p && !new RegExp(`^(?:type\\s+)?(?:[A-Za-z_$][\\w$]*\\s+as\\s+)?${name.replace(/\$/g, "\\$")}$`).test(p));
    return `{ ${kept.join(", ")} }`;
  });
  return text.slice(0, b.from) + next + text.slice(b.to);
}

/** Add `name` to the file's import from the layouts' package, after `after`. */
function addImport(text: string, name: string, after: string): string {
  const b = namedImports(text).find((x) => x.spec === LAYOUT_PACKAGE && x.local === after);
  if (!b) return text;
  const stmt = text.slice(b.from, b.to);
  const next = stmt.replace(/\{([^}]*)\}/, (_m, inner: string) => {
    const parts = inner.split(",").map((p) => p.trim()).filter(Boolean);
    return `{ ${[...parts, name].join(", ")} }`;
  });
  return text.slice(0, b.from) + next + text.slice(b.to);
}

/** Whether a name is used in the code of a file outside its imports. */
function usedOutsideImports(file: string, text: string, name: string): boolean {
  let code = text;
  for (const b of [...namedImports(text)].sort((x, y) => y.from - x.from)) code = code.slice(0, b.from) + code.slice(b.to);
  code = code.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
  if (file.endsWith(".mdx")) return wordCount(code, name) > 0;
  return new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(code);
}

/**
 * Change a layout slide to the layout `to`: the content carried by role, what has no
 * place listed in words (`lost`), the element, its import and a removed chart's own
 * import written again, as splices on the file.
 */
export function mapLayout(doc: SlideDoc, src: string, to: string, opts: LayoutChangeOptions = {}): LayoutChangePlanned {
  if (typeof to !== "string" || !Object.hasOwn(LAYOUT_SCHEMA, to)) return { ok: false, code: "unknown", words: MAP_WORDS.unknown };
  if (to === doc.layout) return { ok: false, code: "invalid", words: MAP_WORDS.same };
  const c = readContent(doc, src);
  if ("refused" in c) return { ok: false, code: c.refused, words: c.words };
  const T = LAYOUT_SCHEMA[to]!;
  const lost: string[] = [];
  /** Source part name to the new layout's, or null: no place there. */
  const parts = new Map<string, string | null>();
  const ind = indentAt(src, doc.element.from);
  const pin = `${ind}  `;
  const attrs: string[] = [];
  const put = (key: string, v: unknown): boolean => {
    const t = attrValueText(v, pin, c.quote);
    if (t === null) return false;
    attrs.push(`${key}=${t}`);
    return true;
  };
  const used = new Set<string>();
  /** The chart a chart layout gets: the one the person chose, as an element. */
  let newChart: { element: string; item: CatalogEntry; imported: boolean } | null = null;

  // Items: dealt out to the new layout's lists.
  const tLists = itemLists(to);
  const counts = dealItems(c.items.length, tLists);
  const placed = counts.reduce((a, b) => a + b, 0);
  const dealt = new Map<string, unknown[]>();
  let k = 0;
  tLists.forEach((l, li) => {
    const values: unknown[] = [];
    for (let j = 0; j < counts[li]!; j++, k++) {
      const it = c.items[k]!;
      values.push(itemValue(it, l));
      parts.set(it.part, `${l.part}.${j}`);
      if (it.detailPiece) {
        const keys = itemKeys(l);
        parts.set(`${it.part}.${it.detailPiece}`, it.detail && keys.detailPiece ? `${l.part}.${j}.${keys.detailPiece}` : null);
      }
    }
    dealt.set(l.path, values);
  });
  if (c.items.length > placed) {
    const gone = c.items.slice(placed);
    const word = itemWord(c.layout, c.items.length);
    lost.push(placed === 0 ? `${c.items.length === 1 ? "the" : `the ${c.items.length}`} ${word}: ${quotes(gone.map((i) => i.text))}` : `the last ${gone.length} of ${c.items.length} ${word}: ${quotes(gone.map((i) => i.text))}`);
  }
  // A figure's number has no place in a bullet.
  const figuresGone = c.items.slice(0, placed).filter((it) => it.stat !== null);
  if (figuresGone.length > 0 && tLists.length > 0 && !itemKeys(tLists[0]!).figure) {
    const shown = figuresGone.map((it) => `${String(it.stat!.prefix ?? "")}${String(it.stat!.value ?? "")}${String(it.stat!.suffix ?? "")}`);
    lost.push(`${figuresGone.length === 1 ? "the figure" : "the figures"} ${shown.length <= 3 ? joinWords(shown) : `${shown.slice(0, 3).join(", ")} and ${shown.length - 3} more`}`);
  }
  // Second lines that have no place (a figure's note into a list without them).
  for (const it of c.items.slice(0, placed)) {
    if (it.detail && it.detailPiece && parts.get(`${it.part}.${it.detailPiece}`) === null) {
      lost.push(`the second lines of the ${itemWord(c.layout, 2)}`);
      break;
    }
  }
  // A list's container: to the new one's, when both have one list.
  if (c.containers.length === 1 && tLists.length === 1 && tLists[0]!.container) parts.set(c.containers[0]!, tLists[0]!.container);

  for (const [key, f] of Object.entries(T.props)) {
    if (f.kind === "parts" || f.kind === "layer") continue;
    if (f.role === "title" || f.role === "kicker" || f.role === "lede") {
      const got = c[f.role];
      if (got) {
        used.add(f.role);
        if (got.part) parts.set(got.part, f.part ?? null);
        if (!put(key, got.text)) return { ok: false, code: "code", words: MAP_WORDS.code };
      } else if (f.required && f.placeholder !== undefined && !put(key, f.placeholder)) return { ok: false, code: "invalid", words: OP_WORDS.invalid };
      continue;
    }
    if (f.role === "picture") {
      if (c.picture) {
        used.add("picture");
        parts.set(c.picture.part, f.part ?? null);
        attrs.push(`${key}=${c.picture.text}`);
      }
      continue;
    }
    if (f.kind === "slot" && f.role === "figure") {
      if (!c.figure) {
        if (!opts.chart) return { ok: false, code: "invalid", words: MAP_WORDS.chart };
        const element = chartElement(opts.chart.item, pin, opts.chart.size);
        if (!element) return { ok: false, code: "invalid", words: MAP_WORDS.unknown };
        // The element uses the export's own name: free in the file, or its import there.
        const b = chartBinding(doc.file, src, opts.chart.item);
        if (!b || b.name !== (opts.chart.item.exports ?? "").split(",")[0]!.trim()) return { ok: false, code: "code", words: MAP_WORDS.taken };
        newChart = { element, item: opts.chart.item, imported: !b.splice };
      }
      continue;
    }
    if (f.kind === "list" && f.role === "items") {
      const values = dealt.get(key) ?? [];
      if (values.length > 0) put(key, values);
      else if ((f.required || f.min > 0) && f.placeholder !== undefined) put(key, f.placeholder);
      continue;
    }
    if (f.kind === "object" && tLists.some((l) => l.path.startsWith(`${key}.`))) {
      if (c.items.length === 0 && f.placeholder !== undefined) {
        put(key, f.placeholder);
        continue;
      }
      const obj: Record<string, unknown> = {};
      for (const l of tLists) if (l.path.startsWith(`${key}.`)) obj[l.path.slice(key.length + 1)] = dealt.get(l.path) ?? [];
      put(key, obj);
      continue;
    }
    if (f.required && f.placeholder !== undefined) put(key, f.placeholder);
  }

  // What the slide held that the new layout has no place for.
  if (c.title && !used.has("title")) lost.push(`${noun(c.title.part ?? "title")}: ${excerpt(c.title.text)}`);
  if (c.kicker && !used.has("kicker")) lost.push(`${noun(c.kicker.part ?? "kicker")}: ${excerpt(c.kicker.text)}`);
  if (c.lede && !used.has("lede")) lost.push(`${noun(c.lede.part ?? "subtitle")}: ${excerpt(c.lede.text)}`);
  if (c.picture && !used.has("picture")) lost.push("the picture");
  if (c.figure) lost.push(chartWords(c.figure.names));
  for (const r of c.rest) lost.push(r.words);

  // The overrides, renamed with what they style; the ones whose part stays but has no
  // counterpart are listed (a part whose content goes takes its look with it).
  const goneParts = new Set<string>([...(c.figure ? [c.figure.part] : []), ...c.rest.map((r) => r.part), ...(c.picture && !used.has("picture") ? [c.picture.part] : [])]);
  for (const role of ["title", "kicker", "lede"] as const) if (c[role] && !used.has(role) && c[role]!.part) goneParts.add(c[role]!.part!);
  for (const it of c.items.slice(placed)) goneParts.add(it.part);
  if (placed === 0) for (const box of c.containers) goneParts.add(box);
  const nextParts: Record<string, PartOverride> = {};
  const looks: string[] = [];
  for (const [key, o] of Object.entries(c.overrides)) {
    const base = key.replace(/\.(0|[1-9]\d?)(\.[a-z]+)?$/, "");
    const itemKey = /^(.+\.(?:0|[1-9]\d?))(?:\.[a-z]+)?$/.exec(key)?.[1];
    if (goneParts.has(key) || goneParts.has(base) || (itemKey && goneParts.has(itemKey))) continue;
    const next = parts.get(key);
    if (next) nextParts[next] = o;
    else looks.push(key);
  }
  // A part placed freely whose original has no place of its own name in the new layout:
  // its text box or picture stays where it is, but no longer as that part.
  const layerDoc = readLayer(doc.file, src);
  if (layerDoc && !("why" in layerDoc)) {
    for (const item of layerDoc.items) {
      const key = freedPart(doc.file, src, item, layerDoc);
      if (!key || partHidden(c.overrides[key]?.hidden) === null) continue;
      if (parts.get(key) === key && !goneParts.has(key)) continue;
      lost.push(`the link of ${partWords(key)} you placed freely: its ${item.kind === "image" ? "picture" : "text box"} stays where it is, but cannot go back into the layout`);
    }
  }
  if (looks.length > 0) lost.push(looks.length === 1 ? `the look you gave ${partWords(looks[0]!)}` : `the look you gave ${looks.length} parts (${looks.slice(0, 3).map(partWords).join(", ")}${looks.length > 3 ? ", ..." : ""})`);
  if (Object.keys(nextParts).length > 0 && !put("parts", nextParts)) return { ok: false, code: "code", words: MAP_WORDS.code };
  if (c.layer) attrs.push(c.layer);

  // The new element, in the old one's place.
  const imports = namedImports(src);
  const own = imports.find((b) => b.spec === LAYOUT_PACKAGE && b.imported === to);
  const tag = own ? own.local : to;
  if (!own && usedOutsideImports(doc.file, src, to)) return { ok: false, code: "code", words: MAP_WORDS.taken };
  const open = `<${tag}${attrs.map((a) => `\n${pin}${a}`).join("")}`;
  const element = newChart ? `${open}\n${ind}>\n${pin}${newChart.element}\n${ind}</${tag}>` : `${open}\n${ind}/>`;
  let text = src.slice(0, doc.element.from) + element + src.slice(doc.element.to);
  // The layout's import: the new one in, the old one out once nothing uses it.
  const was = doc.element.name;
  if (!own) text = addImport(text, to, was);
  if (!usedOutsideImports(doc.file, text, was)) text = dropImport(text, was, LAYOUT_PACKAGE);
  // A removed chart's own import, once nothing uses it.
  if (c.figure) for (const name of c.figure.names) if (!usedOutsideImports(doc.file, text, name)) text = dropImport(text, name);
  if (!namedImports(text).some((b) => b.spec === LAYOUT_PACKAGE && b.local === tag)) return { ok: false, code: "code", words: MAP_WORDS.code };
  if (newChart && !newChart.imported) {
    // The chart's import, by the export's own name the element uses.
    const sp = chartImport(doc.file, text, newChart.item);
    text = text.slice(0, sp.from) + sp.insert + text.slice(sp.to);
  }

  const planned = finish(src, diffSplices(src, text), null);
  if (!planned.ok) return planned;
  return { ok: true, splices: planned.splices, selection: null, lost, layout: to, from: c.layout };
}

function joinWords(xs: readonly string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/** A part's name in words for the list of looks that go. */
function partWords(key: string): string {
  return /\.\d/.test(key) ? partNoun(key) : noun(key);
}

/** What a change of layout may bring: the chart a chart layout gets on a slide without
 *  one (a registry chart, at the size that fits the layout's frame). */
export interface LayoutChangeOptions {
  chart?: { item: CatalogEntry; size?: { width: number; height: number } };
}

/** Plan a change of the slide in `file` to the layout `to`. */
export function planLayoutChange(file: string, src: string, to: string, opts: LayoutChangeOptions = {}): LayoutChangePlanned {
  // An MDX slide is prose with its own blocks, never one layout's element.
  const doc = file.endsWith(".mdx") ? null : readSlide(file, src);
  if (!doc) return { ok: false, code: "not-layout", words: MAP_WORDS.notLayout };
  return mapLayout(doc, src, to, opts);
}

/** The layout change as an op of the document model (`set` of `layout`). */
export function planLayoutSet(file: string, src: string, value: unknown): OpPlanned {
  const p = planLayoutChange(file, src, value as string);
  return p.ok ? { ok: true, splices: p.splices, selection: p.selection } : p;
}

