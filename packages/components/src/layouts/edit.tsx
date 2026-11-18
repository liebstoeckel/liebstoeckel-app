import { Fragment, type CSSProperties, type ReactNode } from "react";
import { parseRich, type PartOverride, type Parts, type RichRun } from "../markup";
import { Text, type TextSize, type TextTone } from "../text";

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

function renderRun(r: RichRun): ReactNode {
  let node: ReactNode = r.text;
  const m = r.marks;
  if (m.strike) node = <s>{node}</s>;
  if (m.italic) node = <em>{node}</em>;
  // Bold looks as it does in MDX slides (the MDX map's strong).
  if (m.bold) node = <strong className="font-semibold text-accent">{node}</strong>;
  if (m.tone || m.size) node = <Text tone={m.tone} size={m.size}>{node}</Text>;
  if (m.href) node = <a href={m.href} className="underline decoration-accent underline-offset-4">{node}</a>;
  return node;
}

/**
 * A string with the layouts' inline markup, rendered as elements:
 * `**bold**`, `*italic*`, `~~strike~~`, `[text](https://...)` and
 * `[text]{tone=accent size=lg}`, a backslash before a marker to keep it as it is.
 * A string without markup renders as the string itself. Links other than http,
 * https and mailto show as their text.
 */
export function RichText({ text }: { text: string | undefined | null }): ReactNode {
  if (typeof text !== "string") return null;
  const runs = parseRich(text);
  if (runs.length === 0) return text;
  if (runs.length === 1 && Object.keys(runs[0]!.marks).length === 0) return runs[0]!.text;
  return runs.map((r, i) => <Fragment key={i}>{renderRun(r)}</Fragment>);
}

// ---- parts ----

const SIZE_PX: Record<TextSize, number> = { sm: 18, md: 24, lg: 32, xl: 44, "2xl": 60 };
/** A brand tone as the CSS colour it stands for. Only these values reach a style. */
export const TONE_VAR: Record<TextTone, string> = {
  text: "var(--brand-text)",
  muted: "var(--brand-muted)",
  primary: "var(--brand-primary)",
  accent: "var(--brand-accent)",
  accent2: "var(--brand-accent2, var(--brand-accent))",
};
const JUSTIFY = { start: "flex-start", center: "center", end: "flex-end" } as const;

const LIMIT = 2560;
/** A finite number clamped to the range a hand edit may write; null for anything else. */
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.max(-LIMIT, Math.min(LIMIT, v)) : null);

/** A part's override, split into its place (offset, size) and its text styles. */
export interface PartLook {
  /** On the part's own element: its marker, its place, hidden. */
  place: { "data-lst-part"?: string; "data-lst-hidden"?: string; style?: CSSProperties; hidden?: boolean };
  /** On the element that holds its text. */
  text: CSSProperties | undefined;
}

function overrideOf(parts: Parts | undefined, name: string): PartOverride | null {
  if (!parts || typeof parts !== "object" || !Object.hasOwn(parts, name)) return null;
  const o = (parts as Record<string, unknown>)[name];
  return o && typeof o === "object" && !Array.isArray(o) ? (o as PartOverride) : null;
}

/** The look of part `name`: nothing at all when it has no override and no marker
 *  is asked for, so a slide without hand edits renders as it always did. */
export function partLook(parts: Parts | undefined, name: string, marks: boolean): PartLook {
  const o = overrideOf(parts, name);
  const place: PartLook["place"] = marks ? { "data-lst-part": name } : {};
  if (!o) return { place, text: undefined };
  const style: CSSProperties = {};
  const x = num(o.x) ?? 0;
  const y = num(o.y) ?? 0;
  if (x || y) style.translate = `${x}px ${y}px`;
  const w = num(o.w);
  const h = num(o.h);
  if (w !== null) style.width = Math.max(8, w);
  if (h !== null) {
    // A height set by hand holds also where the layout lets the part grow or
    // shrink with the room (a picture filling a column).
    const hh = Math.max(8, h);
    style.height = hh;
    style.minHeight = hh;
    style.maxHeight = hh;
  }
  if (Object.keys(style).length) place.style = style;
  if (o.hidden === true) {
    place.hidden = true;
    // An editor shows a hidden part (dimmed) while editing, so it can be shown again.
    if (marks) place["data-lst-hidden"] = "";
  }
  const text: CSSProperties = {};
  if (typeof o.tone === "string" && Object.hasOwn(TONE_VAR, o.tone)) text.color = TONE_VAR[o.tone];
  if (typeof o.size === "string" && Object.hasOwn(SIZE_PX, o.size)) {
    text.fontSize = SIZE_PX[o.size];
    text.lineHeight = 1.15;
  }
  if (o.align === "start" || o.align === "center" || o.align === "end") {
    text.textAlign = o.align;
    text.justifyContent = JUSTIFY[o.align];
  }
  if (o.bold === true) text.fontWeight = 700;
  if (o.italic === true) text.fontStyle = "italic";
  return { place, text: Object.keys(text).length ? text : undefined };
}

/** A part whose own element holds its text: place and text styles on one element. */
export function partAll(parts: Parts | undefined, name: string, marks: boolean): PartLook["place"] {
  const { place, text } = partLook(parts, name, marks);
  if (!text) return place;
  return { ...place, style: { ...place.style, ...text } };
}

/** A part that holds other content (a list, a column): its place only. */
export function partPlace(parts: Parts | undefined, name: string, marks: boolean): PartLook["place"] {
  return partLook(parts, name, marks).place;
}
