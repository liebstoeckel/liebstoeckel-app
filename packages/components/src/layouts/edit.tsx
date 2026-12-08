import { Fragment, type CSSProperties, type ReactNode } from "react";
import { parseRich, partHidden, partZ, stepOf, stepPx, TEXT_SIZE_PX, TONE_VAR, type PartOverride, type Parts, type RichRun } from "../markup";
import { Text } from "../text";

export { TONE_VAR };

// What the layouts share for hand edits: their text props render the bar's inline
// markup, and their `parts` prop moves, sizes and styles a part. While an editor's
// preview asks for it (the build core sets the flag for a preview that edits),
// every part carries `data-lst-part="<name>"`, every element holding a text prop
// carries `data-lst-rich` and a big-number figure's count `data-lst-figure`, so the
// editor can tell which part and which text a click was on. A built deck never sets the flag, so it carries neither.

/** An editor's preview asked for edit markers. Read at render time. */
export function editMarks(): boolean {
  return (globalThis as { __lstEditMarks?: unknown }).__lstEditMarks === true;
}

/** The marker on a big-number figure's count: drawn by the layout, so a click on
 *  it selects its part rather than typing into it. */
export function figureMark(on: boolean): { "data-lst-figure"?: string } {
  return on ? { "data-lst-figure": "" } : {};
}

/** The marker on an element that holds exactly one text prop. */
export function richMark(on: boolean): { "data-lst-rich"?: string } {
  return on ? { "data-lst-rich": "" } : {};
}

/** A line break inside a paragraph (U+2028, LINE SEPARATOR): what a soft return in a
 *  presentation file comes in as, so it stays a break in its paragraph and not a new one. */
export const LINE_BREAK = "\u2028";

/** A run's words with each line break drawn as one. */
function withBreaks(text: string): ReactNode {
  if (!text.includes(LINE_BREAK)) return text;
  return text.split(LINE_BREAK).map((t, i) => (
    <Fragment key={i}>
      {i > 0 ? <br /> : null}
      {t}
    </Fragment>
  ));
}

function renderRun(r: RichRun): ReactNode {
  let node: ReactNode = withBreaks(r.text);
  const m = r.marks;
  if (m.strike) node = <s>{node}</s>;
  if (m.italic) node = <em>{node}</em>;
  // Bold looks as it does in MDX slides (the MDX map's strong): in the accent colour,
  // unless the words have a colour of their own.
  if (m.bold) node = <strong className={m.tone ? "font-semibold" : "font-semibold text-accent"}>{node}</strong>;
  if (m.underline) node = <u className="underline-offset-4">{node}</u>;
  if (m.tone || m.size || m.highlight || m.step) node = <Text tone={m.tone} size={m.size} step={m.step} highlight={m.highlight}>{node}</Text>;
  if (m.href) node = <a href={m.href} className="text-accent underline decoration-accent underline-offset-4">{node}</a>;
  return node;
}

/**
 * A string with the layouts' inline markup, rendered as elements:
 * `**bold**`, `*italic*`, `~~strike~~`, `[text](https://...)`,
 * `[text]{tone=accent size=lg}`, `[text]{step=2}` (a size in steps from the text's
 * own), `[text]{u}` (underline) and `[text]{hl=accent}` (highlight), a backslash before a marker to keep it as it is.
 * A U+2028 (LINE SEPARATOR) breaks the line inside its paragraph.
 * A string without markup renders as the string itself. Links other than http,
 * https and mailto show as their text.
 */
export function RichText({ text }: { text: string | undefined | null }): ReactNode {
  if (typeof text !== "string") return null;
  const runs = parseRich(text);
  if (runs.length === 0) return text;
  if (runs.length === 1 && Object.keys(runs[0]!.marks).length === 0) return withBreaks(runs[0]!.text);
  return runs.map((r, i) => <Fragment key={i}>{renderRun(r)}</Fragment>);
}

// ---- parts ----

const SIZE_PX = TEXT_SIZE_PX;
// Tailwind's named text sizes in canvas pixels (a rem is 16 px on the canvas).
const NAMED_PX: Readonly<Record<string, number>> = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, "2xl": 24, "3xl": 30, "4xl": 36, "5xl": 48 };

/** The text size a class list sets, in canvas pixels (`text-[52px]`, `text-2xl`);
 *  null when it sets none. What a part's step multiplies: CSS cannot scale an
 *  element's own size from its class, so each layout names the class it sizes the
 *  part's text with. */
export function classPx(cls: string | undefined): number | null {
  if (!cls) return null;
  for (const c of cls.split(/\s+/)) {
    const px = /^text-\[(\d+(?:\.\d+)?)px\]$/.exec(c);
    if (px) return Number(px[1]);
    const named = /^text-([a-z0-9]+)$/.exec(c);
    if (named && Object.hasOwn(NAMED_PX, named[1]!)) return NAMED_PX[named[1]!]!;
  }
  return null;
}
const JUSTIFY = { start: "flex-start", center: "center", end: "flex-end" } as const;

const LIMIT = 2560;
/** A finite number clamped to the range a hand edit may write; null for anything else. */
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.max(-LIMIT, Math.min(LIMIT, v)) : null);

/** A part's override, split into its place (offset, size) and its text styles. */
export interface PartLook {
  /** On the part's own element: its marker (and, for an editor, the size its text has
   *  without a size set by hand, `data-lst-size`), its place, hidden. */
  place: { "data-lst-part"?: string; "data-lst-hidden"?: string; "data-lst-kept"?: string; "data-lst-size"?: string; "aria-hidden"?: true; style?: CSSProperties; hidden?: boolean };
  /** On the element that holds its text. */
  text: CSSProperties | undefined;
}

function overrideOf(parts: Parts | undefined, name: string): PartOverride | null {
  if (!parts || typeof parts !== "object" || !Object.hasOwn(parts, name)) return null;
  const o = (parts as Record<string, unknown>)[name];
  return o && typeof o === "object" && !Array.isArray(o) ? (o as PartOverride) : null;
}

/** Whether part `name` has a width or a height set by hand. */
export function partSized(parts: Parts | undefined, name: string): boolean {
  const o = overrideOf(parts, name);
  return !!o && (num(o.w) !== null || num(o.h) !== null);
}

/** The look of part `name`: nothing at all when it has no override and no marker
 *  is asked for, so a slide without hand edits renders as it always did. `sizeClass`:
 *  the classes the layout sizes the part's text with, which a `step` multiplies. */
export function partLook(parts: Parts | undefined, name: string, marks: boolean, sizeClass?: string): PartLook {
  const o = overrideOf(parts, name);
  const base = classPx(sizeClass);
  const place: PartLook["place"] = marks ? { "data-lst-part": name } : {};
  // For an editor: the size the part's text has without a size set by hand.
  const sized = (): PartLook["place"] => (marks && base ? { ...place, "data-lst-size": String(base) } : place);
  if (!o) return { place: sized(), text: undefined };
  const style: CSSProperties = {};
  const x = num(o.x) ?? 0;
  const y = num(o.y) ?? 0;
  if (x || y) style.translate = `${x}px ${y}px`;
  const w = num(o.w);
  const h = num(o.h);
  if (w !== null) {
    // A width set by hand holds also where the layout lets the part grow with the row
    // (a chart frame beside the heading column takes the room that is left): it grows
    // no wider than that. Where the room is less, the part keeps to the room.
    const ww = Math.max(8, w);
    style.width = ww;
    style.maxWidth = ww;
  }
  if (h !== null) {
    // A height set by hand holds also where the layout lets the part grow or
    // shrink with the room (a picture filling a column).
    const hh = Math.max(8, h);
    style.height = hh;
    style.minHeight = hh;
    style.maxHeight = hh;
  }
  // A moved part's order among the layout's parts: positioned, so its z-index takes
  // effect, inside the content's own stacking context (the layout draws one when a
  // part has an order), so it never reaches the layer's items or the slide's background.
  const z = partZ(o.z);
  if (z !== null) {
    style.position = "relative";
    style.zIndex = z;
  }
  const hidden = partHidden(o.hidden);
  if (hidden === "keep-space") {
    // Laid out but not drawn: the rest of the slide stays where it was. Never the
    // `hidden` attribute, which takes the box away.
    style.visibility = "hidden";
    place["aria-hidden"] = true;
    if (marks) place["data-lst-kept"] = "";
  }
  if (Object.keys(style).length) place.style = style;
  if (hidden === true) {
    place.hidden = true;
    // An editor shows a hidden part (dimmed) while editing, so it can be shown again.
    if (marks) place["data-lst-hidden"] = "";
  }
  const text: CSSProperties = {};
  if (typeof o.tone === "string" && Object.hasOwn(TONE_VAR, o.tone)) text.color = TONE_VAR[o.tone];
  const step = stepOf(o.step) || null;
  if (typeof o.size === "string" && Object.hasOwn(SIZE_PX, o.size)) {
    // A step on a fixed size goes from that size.
    text.fontSize = step ? stepPx(SIZE_PX[o.size], step) : SIZE_PX[o.size];
    text.lineHeight = 1.15;
  } else if (step && base) {
    // From the size the layout gives the text (its own line height keeps its ratio).
    text.fontSize = stepPx(base, step);
  }
  if (o.align === "start" || o.align === "center" || o.align === "end") {
    text.textAlign = o.align;
    text.justifyContent = JUSTIFY[o.align];
  }
  if (o.bold === true) text.fontWeight = 700;
  if (o.italic === true) text.fontStyle = "italic";
  return { place: sized(), text: Object.keys(text).length ? text : undefined };
}

/** A part whose own element holds its text: place and text styles on one element. */
export function partAll(parts: Parts | undefined, name: string, marks: boolean, sizeClass?: string): PartLook["place"] {
  const { place, text } = partLook(parts, name, marks, sizeClass);
  if (!text) return place;
  return { ...place, style: { ...place.style, ...text } };
}

/** A part that holds other content (a list, a column): its place only. */
export function partPlace(parts: Parts | undefined, name: string, marks: boolean): PartLook["place"] {
  return partLook(parts, name, marks).place;
}
