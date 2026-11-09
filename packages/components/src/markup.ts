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

import type { TextSize, TextTone } from "./text";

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

/** The parts each layout names, for its `parts` prop. */
export const LAYOUT_PARTS: Readonly<Record<string, LayoutPartSpec>> = {
  TitleSlide: { fixed: ["kicker", "title", "subtitle", "byline", "image"], indexed: [], arrays: {}, containers: ["image"] },
  SectionSlide: { fixed: ["index", "title", "subtitle"], indexed: [], arrays: {}, containers: ["index"] },
  BulletsSlide: { fixed: ["kicker", "title", "list"], indexed: ["bullets", "bullets.detail"], arrays: { bullets: "bullets" }, containers: ["list"] },
  TwoColumnSlide: {
    fixed: ["kicker", "title", "left", "right"],
    indexed: ["left.bullets", "left.bullets.detail", "right.bullets", "right.bullets.detail"],
    arrays: { "left.bullets": "left.bullets", "right.bullets": "right.bullets" },
    containers: ["left", "right"],
  },
  QuoteSlide: { fixed: ["quote", "attribution"], indexed: [], arrays: {}, containers: [] },
  BigStatSlide: { fixed: ["kicker", "title", "stats", "aside"], indexed: ["stat", "stat.label", "stat.note"], arrays: { stat: "stats" }, containers: ["stats", "aside"] },
  ChartSlide: { fixed: ["kicker", "title", "insight", "aside", "chart"], indexed: [], arrays: {}, containers: ["aside", "chart"] },
  ClosingSlide: { fixed: ["title", "subtitle", "contact"], indexed: [], arrays: {}, containers: [] },
  ImageSlide: { fixed: ["kicker", "title", "image", "caption"], indexed: [], arrays: {}, containers: ["image"] },
};
