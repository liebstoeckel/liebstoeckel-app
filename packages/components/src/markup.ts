// The small inline markup the layouts' text props read, and the parts a layout
// takes overrides for. Pure and React-free, so an editor that turns a click on a
// slide into a change to its file parses a string exactly as the layout renders it.
//
// Markup, the same marks the formatting bar writes into MDX:
//
//   **bold**   *italic*   ~~strike~~   [text](https://...)   [text]{tone=accent size=lg}
//   [text]{u} (underline)   [text]{hl=accent} (highlight in the tone's soft tint)
//   [text]{step=2} (a size in steps from the text's own size, -4 to 8)
//
// A backslash keeps a marker character literal (`\*`, `\[`). Markers follow
// CommonMark's flanking rule (an opener is followed by a non-space, a closer is
// preceded by one), so "5 * 3 * 2" stays as it is. Links only for http(s) and
// mailto; anything else shows as its text. A string without markup shows exactly
// as it is written.

import { LAYOUT_SCHEMA } from "./layout-schema";

export { LAYOUT_SCHEMA };

/** The brand colours text, parts and layer items may take, by name: the brand's
 *  text and brand colours, the soft tint and deep shade of each brand colour (the
 *  theme derives them), and the chart colours. Never a free colour. */
export const TEXT_TONES = [
  "text",
  "muted",
  "primary",
  "accent",
  "accent2",
  "primary-soft",
  "accent-soft",
  "accent2-soft",
  "primary-deep",
  "accent-deep",
  "accent2-deep",
  "viz-0",
  "viz-1",
  "viz-2",
  "viz-3",
  "viz-4",
  "viz-5",
] as const;
export type TextTone = (typeof TEXT_TONES)[number];

/** A small fixed type scale, in canvas pixels (the slide is 1280x720). */
export type TextSize = "sm" | "md" | "lg" | "xl" | "2xl";
/** Each size of the scale in canvas pixels. */
export const TEXT_SIZE_PX: Readonly<Record<TextSize, number>> = { sm: 18, md: 24, lg: 32, xl: 44, "2xl": 60 };

/** A size in steps from a text's own size: a whole number from -4 to 8, each step
 *  1.125 times the one below (0.62 to 2.57 times the size the layout gives it). */
export const TEXT_STEPS = [-4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8] as const;
export type TextStep = (typeof TEXT_STEPS)[number];
/** How much larger one step is than the one below. */
const STEP_RATIO = 1.125;
/** A step when it is one: a whole number in the range; null for anything else. */
export const stepOf = (v: unknown): TextStep | null => (typeof v === "number" && Number.isInteger(v) && v >= -4 && v <= 8 ? (v as TextStep) : null);
/** What a step multiplies a size by. */
export const stepScale = (step: number): number => STEP_RATIO ** step;
/** A size `step` steps from `base`, in whole canvas pixels. */
export const stepPx = (base: number, step: number): number => Math.round(base * stepScale(step));

/** The tones a highlight takes: drawn behind the words in that colour's soft tint. */
export const HIGHLIGHT_TONES = ["primary", "accent", "accent2"] as const;
export type HighlightTone = (typeof HIGHLIGHT_TONES)[number];

// What a brand lacks shows as what it has: a second accent as the first, a tint the
// theme could not work out as a mix done by the browser, a chart colour as the accent.
const SOFT_MIX = (base: string) => `color-mix(in oklch, var(--brand-${base}) 28%, var(--brand-bg))`;
const DEEP_MIX = (base: string) => `color-mix(in oklch, var(--brand-${base}) 60%, var(--brand-text))`;
const ACCENT2 = "var(--brand-accent2, var(--brand-accent))";

/** Each tone as the CSS colour it stands for. Only these values reach a style. */
export const TONE_VAR: Readonly<Record<TextTone, string>> = {
  text: "var(--brand-text)",
  muted: "var(--brand-muted)",
  primary: "var(--brand-primary)",
  accent: "var(--brand-accent)",
  accent2: ACCENT2,
  "primary-soft": `var(--brand-primary-soft, ${SOFT_MIX("primary")})`,
  "accent-soft": `var(--brand-accent-soft, ${SOFT_MIX("accent")})`,
  "accent2-soft": "var(--brand-accent2-soft, var(--brand-accent-soft, color-mix(in oklch, var(--brand-accent) 28%, var(--brand-bg))))",
  "primary-deep": `var(--brand-primary-deep, ${DEEP_MIX("primary")})`,
  "accent-deep": `var(--brand-accent-deep, ${DEEP_MIX("accent")})`,
  "accent2-deep": "var(--brand-accent2-deep, var(--brand-accent-deep, color-mix(in oklch, var(--brand-accent) 60%, var(--brand-text))))",
  "viz-0": "var(--brand-viz-0, var(--brand-accent))",
  "viz-1": "var(--brand-viz-1, var(--brand-accent))",
  "viz-2": "var(--brand-viz-2, var(--brand-accent))",
  "viz-3": "var(--brand-viz-3, var(--brand-accent))",
  "viz-4": "var(--brand-viz-4, var(--brand-accent))",
  "viz-5": "var(--brand-viz-5, var(--brand-accent))",
};

/** A tone's name when it is one; null for anything else. */
export const toneOf = (v: unknown): TextTone | null => (typeof v === "string" && Object.hasOwn(TONE_VAR, v) ? (v as TextTone) : null);
/** A highlight's tone when it is one; null for anything else. */
export const highlightOf = (v: unknown): HighlightTone | null => (typeof v === "string" && (HIGHLIGHT_TONES as readonly string[]).includes(v) ? (v as HighlightTone) : null);
/** The colour a highlight in `tone` draws behind the words: the tone's soft tint. */
export const highlightVar = (tone: HighlightTone): string => TONE_VAR[`${tone}-soft`];

export type Mark = "bold" | "italic" | "strike" | "underline";

/** The marks on one character of the rendered text. */
export interface CharMarks {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  underline?: boolean;
  href?: string;
  tone?: TextTone;
  size?: TextSize;
  highlight?: HighlightTone;
  /** A size in steps from the size around the words (applied to `size` when both). */
  step?: TextStep;
}

/** A run of equally marked text. */
export interface RichRun {
  text: string;
  marks: CharMarks;
}

/** The type scale a mark or a part may take. */
export const TEXT_SIZES: readonly TextSize[] = ["sm", "md", "lg", "xl", "2xl"];

/** Links a string may hold: web and mail addresses only. */
const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s()<>"'`\\]+$/;
const MAX_HREF = 2000;
const ESCAPABLE = /[\\*~[\]{}()]/;
const MAX_DEPTH = 6;

const same = (a: CharMarks, b: CharMarks) =>
  a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.underline === b.underline && a.href === b.href && a.tone === b.tone && a.size === b.size && a.highlight === b.highlight && a.step === b.step;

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
  // The character a backslash made text: an escaped `\*` is a star of the words, never one
  // of a marker's (`*a \**` is italic words ending in a star).
  let escaped = -1;
  for (let j = from; j < src.length; j++) {
    if (src[j] === "\\") {
      escaped = ++j;
      continue;
    }
    if (src.startsWith(marker, j) && !isSpace(src[j - 1])) {
      // `***` closing `**`: the inner `*` closes first (`**bold *and italic***`).
      if (marker === "**" && src[j + 2] === "*") return j + 1;
      // A `*` is not the first star of a `**`.
      if (marker === "*" && (src[j + 1] === "*" || (src[j - 1] === "*" && escaped !== j - 1))) continue;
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

type Attrs = Pick<CharMarks, "tone" | "size" | "underline" | "highlight" | "step">;

/** `{tone=accent size=lg u hl=primary step=2}`: each at most once, in any order.
 *  Anything else (an unknown tone, a step out of range, a word it does not know) and
 *  the brackets are text. */
function parseAttrs(s: string): Attrs | null {
  const out: Attrs = {};
  const parts = s.trim().split(/\s+/);
  if (parts.length === 0 || parts.length > 5) return null;
  for (const p of parts) {
    if (p === "u" && !out.underline) {
      out.underline = true;
      continue;
    }
    const st = /^step=(-?\d{1,2})$/.exec(p);
    if (st) {
      const v = stepOf(Number(st[1]));
      // `step=0` and `step=-0` say nothing: they stay text, as any word it does not know.
      if (v === null || v === 0 || out.step !== undefined || st[1] === "-0") return null;
      out.step = v;
      continue;
    }
    const m = /^(tone|size|hl)=([\w-]+)$/.exec(p);
    if (!m) return null;
    if (m[1] === "tone" && toneOf(m[2]) && !out.tone) out.tone = m[2] as TextTone;
    else if (m[1] === "size" && (TEXT_SIZES as readonly string[]).includes(m[2]!) && !out.size) out.size = m[2] as TextSize;
    else if (m[1] === "hl" && highlightOf(m[2]) && !out.highlight) out.highlight = m[2] as HighlightTone;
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

/** Runs written back as markup. Marks nest in a fixed order (link; tone, size,
 *  underline, highlight and step in one `{...}`; bold, italic, strike); neighbouring runs
 *  that share an outer mark share its markers. Characters that would start markup are
 *  escaped. */
export function serialiseRich(runs: readonly RichRun[]): string {
  const attrs = (m: CharMarks) => [m.tone ? `tone=${m.tone}` : "", m.size ? `size=${m.size}` : "", m.underline ? "u" : "", m.highlight ? `hl=${m.highlight}` : "", m.step ? `step=${m.step}` : ""].filter(Boolean).join(" ");
  const layers: { of: (m: CharMarks) => string | undefined; open: string; close: (m: CharMarks) => string }[] = [
    { of: (m) => m.href, open: "[", close: (m) => `](${m.href})` },
    { of: (m) => attrs(m) || undefined, open: "[", close: (m) => `]{${attrs(m)}}` },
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

/** How a part is hidden by hand: `true` takes it off the slide and the layout closes up;
 *  `"keep-space"` keeps its place laid out but not drawn, so nothing else moves (a part
 *  placed freely as a text box or picture of the layer is hidden so). */
export type PartHidden = true | "keep-space";

/** A hand edit of one part of a layout: `x`/`y` shift it from the place the layout
 *  gives it and `w`/`h` size it, in canvas pixels (the slide is 1280x720), as `Box`
 *  does; `tone`, `size`, `step`, `align`, `bold` and `italic` style its text; `hidden`
 *  takes it off the slide (`true`: the layout closes up; `"keep-space"`: its space
 *  stays); `z` puts a moved part in front of (`1`) or behind (`-1`) the layout's other
 *  parts. */
export interface PartOverride {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  tone?: TextTone;
  size?: TextSize;
  /** A size in steps from the part's own size (from `size` when both): -4 to 8. */
  step?: TextStep;
  align?: PartAlign;
  bold?: boolean;
  italic?: boolean;
  hidden?: boolean | "keep-space";
  /** A moved part's place in the order of the layout's parts: `1` in front of them,
   *  `-1` behind them (under their text too). Only among the layout's own parts: the
   *  layer's items stay behind or in front of all of them. */
  z?: 1 | -1;
}

/** The fields of a part's override, as editors and agents read and write them: the
 *  closed sets the layouts draw from (anything else is not drawn). Offsets and sizes in
 *  canvas pixels; `step` a whole number from -4 to 8. */
export const PART_FIELDS = {
  x: { kind: "number" },
  y: { kind: "number" },
  w: { kind: "number" },
  h: { kind: "number" },
  tone: { kind: "enum", values: TEXT_TONES },
  size: { kind: "enum", values: ["sm", "md", "lg", "xl", "2xl"] },
  step: { kind: "step", min: -4, max: 8 },
  align: { kind: "enum", values: ["start", "center", "end"] },
  bold: { kind: "boolean" },
  italic: { kind: "boolean" },
  /** `true`: off the slide, the layout closes up. `"keep-space"`: laid out, not drawn. */
  hidden: { kind: "enum", values: [true, "keep-space"] },
  /** Only on a part moved by hand: in front of (1) or behind (-1) the layout's other parts. */
  z: { kind: "enum", values: [1, -1] },
} as const;

/** The two ways a part is hidden, read from whatever a deck wrote: null for none. */
export const partHidden = (v: unknown): PartHidden | null => (v === true ? true : v === "keep-space" ? "keep-space" : null);
/** A part's order among the layout's parts, read from whatever a deck wrote: null for none. */
export const partZ = (v: unknown): 1 | -1 | null => (v === 1 || v === -1 ? v : null);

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
  /** A picture: `{ src, alt, fit?, focus?, zoom? }` (and a placement where the layout takes one). */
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

/** The looks a text box takes from the layout it is on: the type of the layout's text
 *  of that name (its face, size, weight, spacing and colour), so a heading placed
 *  freely still looks like the heading. A layout without such a text (and an MDX
 *  slide) draws a look in the type the layouts give it most. Each of these names is
 *  also a part of the layouts that can be placed freely by hand. */
export const LAYER_LOOKS = ["kicker", "title", "subtitle", "insight", "caption", "quote"] as const;
export type LayerLook = (typeof LAYER_LOOKS)[number];

/** The shapes of the free layer: a rectangle, an ellipse, a line and an arrow (a line with
 *  a head), block arrows pointing right and left, and curly braces opening right and left. */
export const LAYER_SHAPES = ["rect", "ellipse", "line", "arrow", "right-arrow", "left-arrow", "left-brace", "right-brace"] as const;
export type LayerShapeKind = (typeof LAYER_SHAPES)[number];

/** The shapes that hold words (`text`): a rectangle, an ellipse and the block arrows. */
export const TEXT_SHAPES: readonly LayerShapeKind[] = ["rect", "ellipse", "right-arrow", "left-arrow"];

/** A rotation as an item holds it: degrees clockwise from -180 to 180, to two places
 *  (a whole turn more or less is the same turn); null for anything else or none. */
export function rotateOf(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1e6) return null;
  let d = v % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  d = Math.round(d * 100) / 100;
  return d === 0 ? null : d;
}

/** The most reveals a slide's free layer counts: an item's `reveal` is a whole number from
 *  1 to this. */
export const REVEAL_MAX = 20;

/** An item's reveal as it holds it: a whole number from 1 to `REVEAL_MAX`; null for
 *  anything else or none. */
export function revealOf(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= REVEAL_MAX ? v : null;
}

/** The reveals of a slide's items in the order they come: each distinct number's place
 *  among them (1 for the smallest), so `[2, 5, 5]` reveal in two steps. */
export function revealRanks(values: ReadonlyArray<number | null | undefined>): Map<number, number> {
  const distinct = [...new Set(values.filter((v): v is number => typeof v === "number"))].sort((a, b) => a - b);
  return new Map(distinct.map((v, i) => [v, i + 1]));
}

/** The most rows and columns a table holds, and the most characters of one cell. */
export const TABLE_MAX = { rows: 30, cols: 12, text: 2000 } as const;

/** A table's line weights: `hair` one point (4/3 px, the format's usual table line), `thin`
 *  2 px and `regular` 4 px. */
export const TABLE_WEIGHTS = ["hair", "thin", "regular"] as const;
export type TableWeight = (typeof TABLE_WEIGHTS)[number];
export const TABLE_WEIGHT_PX: Readonly<Record<TableWeight, number>> = { hair: 4 / 3, thin: 2, regular: 4 };

/** Where a table cell's words sit between its top and bottom. */
export const TABLE_VALIGNS = ["top", "middle", "bottom"] as const;
export type TableVAlign = (typeof TABLE_VALIGNS)[number];

/** The fields of the free layer's items, by kind, as editors read and write them: the
 *  closed sets the renderer draws from (anything else is not drawn). Geometry is in
 *  canvas pixels (the slide is 1280x720); `id` is a short name unique on the slide. */
export const LAYER_ITEM_FIELDS = {
  /** Every item. */
  /** `behind`: drawn under the layout's content (above the slide's background) instead of
   *  in front of it. The list puts such items first, so a later item is in front.
   *  `rotate`: turned about its middle, in degrees clockwise from -180 to 180 (not a line or
   *  an arrow, whose ends say where they point).
   *  `reveal`: hidden until the slide's steps reach it, a whole number from 1 to 20: the
   *  items with the smallest number show on the first press of next, those with the next
   *  number on the second, and so on (items of one number together). Without it, shown
   *  with the slide. */
  common: { id: { kind: "id", max: 32 }, x: { kind: "number" }, y: { kind: "number" }, w: { kind: "number" }, h: { kind: "number" }, behind: { kind: "boolean" }, rotate: { kind: "angle", min: -180, max: 180 }, reveal: { kind: "reveal", min: 1, max: 20 } },
  /** `step`: a size in steps from the text box's own, a whole number from -4 to 8.
   *  `look`: the type of one of the layout's texts (a text placed freely from the
   *  layout keeps the look it had there); without it, body text. */
  text: { text: { kind: "text" }, look: { kind: "enum", values: LAYER_LOOKS }, tone: { kind: "enum", values: TEXT_TONES }, step: { kind: "step", min: -4, max: 8 }, align: { kind: "enum", values: ["start", "center", "end"] }, bold: { kind: "boolean" }, italic: { kind: "boolean" } },
  /** `src`: the binding of an imported picture of the deck. `zoom`: how far the picture
   *  is enlarged in its frame around `focus`, from 1 to 4 (with `fit: "cover"`). */
  image: { src: { kind: "picture" }, alt: { kind: "text" }, fit: { kind: "enum", values: ["cover", "contain"] }, focus: { kind: "focus" }, zoom: { kind: "zoom", min: 1, max: 4 } },
  /** `right-arrow` and `left-arrow` are block arrows (a filled shape), `left-brace` and
   *  `right-brace` curly braces; `arrow` is a line with a head. `text`: words inside a
   *  rectangle, an ellipse or a block arrow, centred in it, in body text of `tone`, `step`
   *  and `align` (default centred). */
  shape: {
    shape: { kind: "enum", values: LAYER_SHAPES },
    fill: { kind: "enum", values: [...TEXT_TONES, "none"] },
    stroke: { kind: "enum", values: [...TEXT_TONES, "none"] },
    weight: { kind: "enum", values: ["thin", "regular", "bold"] },
    radius: { kind: "enum", values: ["none", "soft", "round"] },
    text: { kind: "text" },
    tone: { kind: "enum", values: TEXT_TONES },
    step: { kind: "step", min: -4, max: 8 },
    align: { kind: "enum", values: ["start", "center", "end"] },
  },
  /** `chart`: the binding of a named import of one of the deck's registry charts
   *  (`import { BarChart } from "../charts/BarChart"`, then `chart: BarChart`). `data`: its
   *  rows, in the registry chart's own row schema (`{ label: "Q1", value: 12 }`), at most
   *  `max` rows of plain strings, numbers and booleans. */
  chart: { chart: { kind: "chart" }, data: { kind: "rows", max: 100 } },
  /** `rows`: the table's rows, each a list of cells, the first the header when `header` is
   *  set (its words bold). A cell is its words (the inline markup), or an object `{ text,
   *  span?, down?, fill?, tone?, align?, valign? }` that spans `span` columns and `down` rows
   *  and colours or aligns itself; `null` where a spanning cell covers the place. `cols` and
   *  `heights`: the columns' widths and the rows' heights as shares of `w` and `h` (a row
   *  grows to its words). `head`, `fill` and `band` fill the header row, the body and every
   *  second body row (from the first); `stroke` and `weight` draw the lines between and
   *  around the cells. Words are body text of `tone`, `step` and `align`, at the top, the
   *  middle or the bottom of each cell by `valign` (default top). */
  table: {
    rows: { kind: "cells", rows: TABLE_MAX.rows, cols: TABLE_MAX.cols },
    cols: { kind: "shares" },
    heights: { kind: "shares" },
    header: { kind: "boolean" },
    head: { kind: "enum", values: [...TEXT_TONES, "none"] },
    fill: { kind: "enum", values: [...TEXT_TONES, "none"] },
    band: { kind: "enum", values: [...TEXT_TONES, "none"] },
    stroke: { kind: "enum", values: [...TEXT_TONES, "none"] },
    weight: { kind: "enum", values: TABLE_WEIGHTS },
    tone: { kind: "enum", values: TEXT_TONES },
    step: { kind: "step", min: -4, max: 8 },
    align: { kind: "enum", values: ["start", "center", "end"] },
    valign: { kind: "enum", values: TABLE_VALIGNS },
  },
} as const;

/** The kinds of the free layer's items. */
export type LayerKind = "text" | "image" | "shape" | "chart" | "table";

// ---- tables ----

/** A cell's insets, as the format insets a table cell's words (0.1 in at the sides, 0.05
 *  in above and below), in canvas pixels. */
export const TABLE_INSET = { x: 9.6, y: 4.8 } as const;

/** A table row's height when the table states none: one line of its words (24 px body text
 *  `step` steps larger, at a line height of 1.3) and the cell's insets above and below. */
export const tableRowPx = (step: number): number => Math.round(stepPx(24, step) * 1.3 + 2 * TABLE_INSET.y);

/** A table's cell as it reads: its words and how far it spans, and what it sets itself. */
export interface TableCellValue {
  text: string;
  span: number;
  down: number;
  fill?: TextTone | "none";
  tone?: TextTone;
  align?: PartAlign;
  valign?: TableVAlign;
}

/** A table as it reads from whatever a deck wrote, through the closed sets: every row as
 *  long as the widest, a covered place `null`, spans kept inside the table, the shares of
 *  every column and row (each above zero). Null when it holds no cell. */
export interface TableValue {
  rows: Array<Array<TableCellValue | null>>;
  cols: number[];
  heights: number[];
}

const share = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e7 ? v : null);
const toneOrNone = (v: unknown): TextTone | "none" | null => (v === "none" ? "none" : toneOf(v));
const TABLE_TEXT = (v: string) => v.slice(0, TABLE_MAX.text).replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g, "");

/** The table's rows, columns' and rows' shares, read through its closed sets. */
export function tableOf(rowsIn: unknown, colsIn?: unknown, heightsIn?: unknown): TableValue | null {
  if (!Array.isArray(rowsIn) || rowsIn.length === 0) return null;
  const raw = rowsIn.slice(0, TABLE_MAX.rows).map((r) => (Array.isArray(r) ? r.slice(0, TABLE_MAX.cols) : []));
  const ncols = Math.max(0, ...raw.map((r) => r.length));
  if (ncols === 0) return null;
  const nrows = raw.length;
  // Places a spanning cell covers, filled as the cells are read top to bottom, left to right.
  const covered: boolean[][] = raw.map(() => new Array<boolean>(ncols).fill(false));
  const rows: Array<Array<TableCellValue | null>> = raw.map(() => new Array<TableCellValue | null>(ncols).fill(null));
  for (let r = 0; r < nrows; r++) {
    for (let c = 0; c < ncols; c++) {
      if (covered[r]![c]) continue;
      const v = raw[r]![c];
      const cell: TableCellValue = { text: "", span: 1, down: 1 };
      if (typeof v === "string") cell.text = TABLE_TEXT(v);
      else if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        if (typeof o.text === "string") cell.text = TABLE_TEXT(o.text);
        const span = typeof o.span === "number" && Number.isInteger(o.span) && o.span > 1 ? o.span : 1;
        const down = typeof o.down === "number" && Number.isInteger(o.down) && o.down > 1 ? o.down : 1;
        // A span stops at the table's edge and at a place another cell already covers.
        let s = 1;
        while (s < span && c + s < ncols && !covered[r]![c + s]) s++;
        let d = 1;
        while (d < down && r + d < nrows && !covered[r + d]!.slice(c, c + s).some(Boolean)) d++;
        cell.span = s;
        cell.down = d;
        const fill = toneOrNone(o.fill);
        if (fill) cell.fill = fill;
        const tone = toneOf(o.tone);
        if (tone) cell.tone = tone;
        if (o.align === "start" || o.align === "center" || o.align === "end") cell.align = o.align;
        if (typeof o.valign === "string" && (TABLE_VALIGNS as readonly string[]).includes(o.valign)) cell.valign = o.valign as TableVAlign;
      }
      for (let dr = 0; dr < cell.down; dr++) for (let dc = 0; dc < cell.span; dc++) covered[r + dr]![c + dc] = true;
      rows[r]![c] = cell;
    }
  }
  const shares = (v: unknown, n: number): number[] => {
    const list = Array.isArray(v) ? v.slice(0, n).map(share) : [];
    return Array.from({ length: n }, (_, i) => list[i] ?? 1);
  };
  return { rows, cols: shares(colsIn, ncols), heights: shares(heightsIn, nrows) };
}

/** A table's cells as a deck writes them: a cell's words alone, or an object where it
 *  spans or sets its own fill, tone or side; a place another cell covers as null. */
export function tableRowsOut(t: TableValue): Array<Array<string | { text: string; span?: number; down?: number; fill?: string; tone?: string; align?: string; valign?: string } | null>> {
  return t.rows.map((row) =>
    row.map((c) => {
      if (!c) return null;
      const o: { text: string; span?: number; down?: number; fill?: string; tone?: string; align?: string; valign?: string } = { text: c.text };
      if (c.span > 1) o.span = c.span;
      if (c.down > 1) o.down = c.down;
      if (c.fill) o.fill = c.fill;
      if (c.tone) o.tone = c.tone;
      if (c.align) o.align = c.align;
      if (c.valign) o.valign = c.valign;
      return Object.keys(o).length === 1 ? c.text : o;
    }),
  );
}

/** A prop of a layout, or a field of an object or an item: its value, whether it must
 *  be there, the part it renders as (relative to what holds it), its role, and what a
 *  new slide made from the layout writes for it (`placeholder`: words a person replaces). */
export type LayoutField = LayoutValue & { required: boolean; part?: string; role?: LayoutRole; placeholder?: unknown };

/** One layout as an editor reads it: its name and what it is for (a gallery of
 *  layouts shows them), and its props, by name. */
export interface LayoutSchema {
  name: string;
  summary: string;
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
