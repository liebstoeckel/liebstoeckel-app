// The small inline markup the layouts' text props read, and the parts a layout
// takes overrides for. Pure and React-free, so an editor that turns a click on a
// slide into a change to its file parses a string exactly as the layout renders it.
//
// Markup, the same marks the formatting bar writes into MDX:
//
//   **bold**   *italic*   ~~strike~~   [text](https://...)   [text]{tone=accent size=lg}
//
// A backslash keeps a marker character literal (`\*`, `\[`). Markers follow
// CommonMark's flanking rule (an opener is followed by a non-space, a closer is
// preceded by one), so "5 * 3 * 2" stays as it is. Links only for http(s) and
// mailto; anything else shows as its text. A string without markup shows exactly
// as it is written.

import { LAYOUT_SCHEMA } from "./layout-schema";
import type { TextSize, TextTone } from "./text";

export { LAYOUT_SCHEMA };

export type Mark = "bold" | "italic" | "strike";

/** The marks on one character of the rendered text. */
export interface CharMarks {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  href?: string;
  tone?: TextTone;
  size?: TextSize;
}

/** A run of equally marked text. */
export interface RichRun {
  text: string;
  marks: CharMarks;
}

/** The brand colours and the type scale a mark or a part may take. */
export const TEXT_TONES: readonly TextTone[] = ["text", "muted", "primary", "accent", "accent2"];
export const TEXT_SIZES: readonly TextSize[] = ["sm", "md", "lg", "xl", "2xl"];

/** Links a string may hold: web and mail addresses only. */
const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s()<>"'`\\]+$/;
const MAX_HREF = 2000;
const ESCAPABLE = /[\\*~[\]{}()]/;
const MAX_DEPTH = 6;

const same = (a: CharMarks, b: CharMarks) => a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.href === b.href && a.tone === b.tone && a.size === b.size;

function push(runs: RichRun[], text: string, marks: CharMarks): void {
  if (!text) return;
  const last = runs[runs.length - 1];
  if (last && same(last.marks, marks)) last.text += text;
  else runs.push({ text, marks: { ...marks } });
}

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

/** A string's markup as runs of equally marked text. Never throws: anything it
 *  cannot read as markup is text. */
export function parseRich(src: string): RichRun[] {
  return parseAt(typeof src === "string" ? src : "", {}, 0);
}

function parseAt(src: string, outer: CharMarks, depth: number): RichRun[] {
  const runs: RichRun[] = [];
  let i = 0;
  let plain = "";
  const flush = () => {
    push(runs, plain, outer);
    plain = "";
  };
  const inner = (from: number, to: number, marks: CharMarks) => {
    flush();
    for (const r of parseAt(src.slice(from, to), marks, depth + 1)) push(runs, r.text, r.marks);
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\\" && ESCAPABLE.test(src[i + 1] ?? "")) {
      plain += src[i + 1];
      i += 2;
      continue;
    }
    if (depth < MAX_DEPTH) {
      const two = src.slice(i, i + 2);
      const marker = two === "**" ? "**" : two === "~~" ? "~~" : c === "*" ? "*" : null;
      if (marker && !isSpace(src[i + marker.length])) {
        const close = findCloser(src, i + marker.length, marker);
        if (close > i + marker.length) {
          const mark: Mark = marker === "**" ? "bold" : marker === "~~" ? "strike" : "italic";
          inner(i + marker.length, close, { ...outer, [mark]: true });
          i = close + marker.length;
          continue;
        }
      }
      if (c === "[") {
        const end = findBracket(src, i);
        if (end > i + 1) {
          const after = src[end + 1];
          if (after === "(") {
            const close = src.indexOf(")", end + 2);
            const href = close > 0 ? src.slice(end + 2, close) : "";
            if (close > 0 && href.length <= MAX_HREF && SAFE_HREF.test(href)) {
              inner(i + 1, end, { ...outer, href });
              i = close + 1;
              continue;
            }
          } else if (after === "{") {
            const close = src.indexOf("}", end + 2);
            const attrs = close > 0 ? parseAttrs(src.slice(end + 2, close)) : null;
            if (attrs) {
              inner(i + 1, end, { ...outer, ...attrs });
              i = close + 1;
              continue;
            }
          }
        }
      }
    }
    plain += c;
    i++;
  }
  flush();
  return runs;
}

function findCloser(src: string, from: number, marker: string): number {
  for (let j = from; j < src.length; j++) {
    if (src[j] === "\\") {
      j++;
      continue;
    }
    if (src.startsWith(marker, j) && !isSpace(src[j - 1])) {
      // `***` closing `**`: the inner `*` closes first (`**bold *and italic***`).
      if (marker === "**" && src[j + 2] === "*") return j + 1;
      // A `*` is not the first star of a `**`.
      if (marker === "*" && (src[j + 1] === "*" || src[j - 1] === "*")) continue;
      return j;
    }
  }
  return -1;
}

function findBracket(src: string, open: number): number {
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "\\") {
      j++;
      continue;
    }
    if (src[j] === "[") depth++;
    else if (src[j] === "]" && --depth === 0) return j;
  }
  return -1;
}

function parseAttrs(s: string): Pick<CharMarks, "tone" | "size"> | null {
  const out: Pick<CharMarks, "tone" | "size"> = {};
  const parts = s.trim().split(/\s+/);
  if (parts.length === 0 || parts.length > 2) return null;
  for (const p of parts) {
    const m = /^(tone|size)=([\w-]+)$/.exec(p);
    if (!m) return null;
    if (m[1] === "tone" && (TEXT_TONES as readonly string[]).includes(m[2]!) && !out.tone) out.tone = m[2] as TextTone;
    else if (m[1] === "size" && (TEXT_SIZES as readonly string[]).includes(m[2]!) && !out.size) out.size = m[2] as TextSize;
    else return null;
  }
  return out;
}

/** The text a string shows, without its markup (what the layouts' auto-sizing
 *  measures). */
export function plainText(src: string | undefined | null): string {
  if (typeof src !== "string") return "";
  return parseRich(src)
    .map((r) => r.text)
    .join("");
}

/** Text written back as markup: characters that would start markup get a backslash. */
function escapeRich(text: string): string {
  return text.replace(/[\\*~[\]]/g, (m) => `\\${m}`);
}

/** Runs written back as markup. Marks nest in a fixed order (link, tone and size,
 *  bold, italic, strike); neighbouring runs that share an outer mark share its
 *  markers. Characters that would start markup are escaped. */
export function serialiseRich(runs: readonly RichRun[]): string {
  const layers: { of: (m: CharMarks) => string | undefined; open: string; close: (m: CharMarks) => string }[] = [
    { of: (m) => m.href, open: "[", close: (m) => `](${m.href})` },
    {
      of: (m) => (m.tone || m.size ? `${m.tone ?? ""}|${m.size ?? ""}` : undefined),
      open: "[",
      close: (m) => `]{${[m.tone ? `tone=${m.tone}` : "", m.size ? `size=${m.size}` : ""].filter(Boolean).join(" ")}}`,
    },
    { of: (m) => (m.bold ? "1" : undefined), open: "**", close: () => "**" },
    { of: (m) => (m.italic ? "1" : undefined), open: "*", close: () => "*" },
    { of: (m) => (m.strike ? "1" : undefined), open: "~~", close: () => "~~" },
  ];
  const write = (rs: readonly RichRun[], level: number): string => {
    if (level >= layers.length) return rs.map((r) => escapeRich(r.text)).join("");
    const L = layers[level]!;
    let out = "";
    let i = 0;
    while (i < rs.length) {
      const v = L.of(rs[i]!.marks);
      let j = i + 1;
      while (j < rs.length && L.of(rs[j]!.marks) === v) j++;
      const group = rs.slice(i, j);
      out += v === undefined ? write(group, level + 1) : L.open + write(group, level + 1) + L.close(group[0]!.marks);
      i = j;
    }
    return out;
  };
  return write(runs, 0);
}

// ---- parts ----

export type PartAlign = "start" | "center" | "end";

/** A hand edit of one part of a layout: `x`/`y` shift it from the place the layout
 *  gives it and `w`/`h` size it, in canvas pixels (the slide is 1280x720), as `Box`
 *  does; `tone`, `size`, `align`, `bold` and `italic` style its text; `hidden`
 *  takes it off the slide. */
export interface PartOverride {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  tone?: TextTone;
  size?: TextSize;
  align?: PartAlign;
  bold?: boolean;
  italic?: boolean;
  hidden?: boolean;
}

/** Per-part overrides, keyed by the part names the layout documents. */
export type Parts<Name extends string = string> = Partial<Record<Name, PartOverride>>;

export type TitleSlidePart = "kicker" | "title" | "subtitle" | "byline" | "image";
export type SectionSlidePart = "index" | "title" | "subtitle";
export type BulletsSlidePart = "kicker" | "title" | "list" | `bullets.${number}` | `bullets.${number}.detail`;
export type TwoColumnSlidePart = "kicker" | "title" | "left" | "right" | `${"left" | "right"}.bullets.${number}` | `${"left" | "right"}.bullets.${number}.detail`;
export type QuoteSlidePart = "quote" | "attribution";
export type BigStatSlidePart = "kicker" | "title" | "stats" | "aside" | `stat.${number}` | `stat.${number}.label` | `stat.${number}.note`;
export type ChartSlidePart = "kicker" | "title" | "insight" | "aside" | "chart";
export type ClosingSlidePart = "title" | "subtitle" | "contact";
export type ImageSlidePart = "kicker" | "title" | "image" | "caption";

// ---- the layout schema ----

/** What a prop of a layout is for, so an editor can fill a new slide or move content
 *  from one layout to another: its heading, the line above it, the sentence under it,
 *  its list of items, its picture, its figure. */
export type LayoutRole = "title" | "kicker" | "lede" | "items" | "picture" | "figure";

/** A value a layout prop (or a field of one of its items) takes. */
export type LayoutValue =
  /** Text with the inline markup. */
  | { kind: "text" }
  | { kind: "number" }
  /** A number that counts up, or a string shown as it is (`"24/7"`). */
  | { kind: "number-or-text" }
  | { kind: "boolean" }
  | { kind: "enum"; values: readonly string[] }
  /** A picture: `{ src, alt, fit?, focus? }` (and a placement where the layout takes one). */
  | { kind: "picture"; placements?: readonly string[] }
  /** A plain object with fields of its own (a column). */
  | { kind: "object"; fields: Readonly<Record<string, LayoutField>> }
  /** A list. `part` names its items (`bullets` for `bullets.2`), relative to the prop
   *  holding the list; `container` is the part around all of them. `min` and `max`
   *  bound it for editing by hand; `newItem` is what a new item starts as. An item
   *  given as a string stands for an object whose `shorthand` field holds it. */
  | {
      kind: "list";
      item: LayoutValue;
      part: string;
      container?: string;
      min: number;
      max: number;
      newItem: unknown;
      shorthand?: string;
    }
  /** Content a deck writes as JSX (a chart, a legend). */
  | { kind: "slot" }
  /** The per-part overrides. */
  | { kind: "parts" }
  /** The free layer: text boxes, pictures and shapes placed by numbers on the canvas
   *  (`{ id, kind, x, y, w, h?, ... }`, kinds `text`, `image` and `shape`). */
  | { kind: "layer" };

/** The fields of the free layer's items, by kind, as editors read and write them: the
 *  closed sets the renderer draws from (anything else is not drawn). Geometry is in
 *  canvas pixels (the slide is 1280x720); `id` is a short name unique on the slide. */
export const LAYER_ITEM_FIELDS = {
  /** Every item. */
  common: { id: { kind: "id", max: 32 }, x: { kind: "number" }, y: { kind: "number" }, w: { kind: "number" }, h: { kind: "number" } },
  text: { text: { kind: "text" }, tone: { kind: "enum", values: TEXT_TONES }, align: { kind: "enum", values: ["start", "center", "end"] }, bold: { kind: "boolean" }, italic: { kind: "boolean" } },
  /** `src`: the binding of an imported picture of the deck. */
  image: { src: { kind: "picture" }, alt: { kind: "text" }, fit: { kind: "enum", values: ["cover", "contain"] }, focus: { kind: "focus" } },
  shape: {
    shape: { kind: "enum", values: ["rect", "ellipse", "line", "arrow"] },
    fill: { kind: "enum", values: [...TEXT_TONES, "none"] },
    stroke: { kind: "enum", values: [...TEXT_TONES, "none"] },
    weight: { kind: "enum", values: ["thin", "regular", "bold"] },
    radius: { kind: "enum", values: ["none", "soft", "round"] },
  },
} as const;

/** The kinds of the free layer's items. */
export type LayerKind = "text" | "image" | "shape";

/** A prop of a layout, or a field of an object or an item: its value, whether it must
 *  be there, the part it renders as (relative to what holds it) and its role. */
export type LayoutField = LayoutValue & { required: boolean; part?: string; role?: LayoutRole };

/** One layout as an editor reads it: its props, by name. */
export interface LayoutSchema {
  props: Readonly<Record<string, LayoutField>>;
}

/** A list of a layout as editors address it: the part name its items take (`bullets`,
 *  `left.bullets`, `stat`), the prop path that holds it (`bullets`, `left.bullets`,
 *  `stats`), the part around its items, its bounds, a new item, and the sub-parts of
 *  an item (`detail`, `label`, `note`). */
export interface LayoutList {
  part: string;
  path: string;
  container: string | null;
  min: number;
  max: number;
  newItem: unknown;
  shorthand: string | null;
  item: LayoutValue;
  pieces: readonly string[];
}

/** The lists of a layout, from the schema (a list in an object prop, such as a
 *  column's bullets, too). */
export function layoutLists(layout: string): LayoutList[] {
  if (!Object.hasOwn(LAYOUT_SCHEMA, layout)) return [];
  const out: LayoutList[] = [];
  const visit = (fields: Readonly<Record<string, LayoutField>>, path: string, part: string) => {
    for (const [key, f] of Object.entries(fields)) {
      const p = path ? `${path}.${key}` : key;
      const named = f.part ? (part ? `${part}.${f.part}` : f.part) : null;
      if (f.kind === "object" && named) visit(f.fields, p, named);
      if (f.kind !== "list") continue;
      const item = f.item;
      const pieces = item.kind === "object" ? Object.values(item.fields).flatMap((x) => (x.part ? [x.part] : [])) : [];
      const listPart = part ? `${part}.${f.part}` : f.part;
      out.push({ part: listPart, path: p, container: f.container ?? (part || null), min: f.min, max: f.max, newItem: f.newItem, shorthand: f.shorthand ?? null, item, pieces });
    }
  };
  visit(LAYOUT_SCHEMA[layout]!.props, "", "");
  return out;
}

export interface LayoutPartSpec {
  /** Parts named as they are: `title`, `kicker`. */
  fixed: readonly string[];
  /** Indexed parts by their name without the index: `bullets` for `bullets.2`,
   *  `bullets.detail` for `bullets.2.detail`. */
  indexed: readonly string[];
  /** The array an index counts in, by the name's words before the index (`stat` counts
   *  in the prop `stats`, `left.bullets` in the `bullets` of the prop `left`). */
  arrays: Readonly<Record<string, string>>;
  /** Parts that hold other parts or content (a list, a column, the chart): they
   *  move and resize, and their text is styled through its own parts. */
  containers: readonly string[];
}

/** A layout's part names, from its schema. */
function partSpec(schema: LayoutSchema, layout: string): LayoutPartSpec {
  const fixed: string[] = [];
  const containers: string[] = [];
  const box = (k: LayoutValue["kind"]) => k === "picture" || k === "slot" || k === "object" || k === "number";
  for (const f of Object.values(schema.props)) {
    if (f.kind === "list") {
      if (f.container && !fixed.includes(f.container)) {
        fixed.push(f.container);
        containers.push(f.container);
      }
    } else if (f.part && !fixed.includes(f.part)) {
      fixed.push(f.part);
      if (box(f.kind)) containers.push(f.part);
    }
  }
  const indexed: string[] = [];
  const arrays: Record<string, string> = {};
  for (const l of layoutLists(layout)) {
    indexed.push(l.part, ...l.pieces.map((p) => `${l.part}.${p}`));
    arrays[l.part] = l.path;
  }
  return { fixed, indexed, arrays, containers };
}

/**
 * The parts each layout names, for its `parts` prop.
 * @deprecated Read `LAYOUT_SCHEMA` (or `layoutLists`): this table is derived from it
 * and stays for code written against it.
 */
export const LAYOUT_PARTS: Readonly<Record<string, LayoutPartSpec>> = Object.fromEntries(Object.entries(LAYOUT_SCHEMA).map(([name, schema]) => [name, partSpec(schema, name)]));
