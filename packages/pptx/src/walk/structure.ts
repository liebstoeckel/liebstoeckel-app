// A walked slide read as a slide, not only drawn like one: its title in the title placeholder
// (so the application's outline and screen readers find it), and its colours as the brand's
// tones where they are within a small distance of one (so the file follows its theme).
//
// The title is found by what the slide's markup says, never by look: the first native text
// box, in document order, whose words sit in an `h1` (or an element with role `heading` and
// `aria-level` 1, or `data-lst-part="title"`), else in an `h2` (or a heading of level 2), and
// whose top is in the upper half of the slide. A slide without one has no placeholder
// (`no-title`); a title drawn inside a picture (a rule, the self-check, or the whole slide as
// one picture) has none either, and the picture's alternative text carries its words
// (`title-pictured`).

import type { BrandModel, Color } from "../model";
import type { TitleCode } from "../report";
import { hex6, schemeOf, TONE_SLOT, type SchemeSlot } from "../colors";
import { TEXT_TONES, type TextTone } from "@liebstoeckel/components/markup";
import { parseColor } from "./css";
import { flatten, SLIDE } from "./plan";
import type { Box, Capture, Paint, WalkNode, WalkPicture, WalkText } from "./types";

// ---- the title ----

/** A heading's rank by what the markup says: 1 for the slide's title (`h1`, a heading of
 *  level 1, `data-lst-part="title"`), 2 for `h2` or a heading of level 2, else 0. */
export function headingRank(el: { tag: string; role?: string; level?: number; part?: string }): 0 | 1 | 2 {
  if (el.part === "title" || el.tag === "h1" || (el.role === "heading" && el.level === 1)) return 1;
  if (el.tag === "h2" || (el.role === "heading" && el.level === 2)) return 2;
  return 0;
}

const words = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The words of the capture's text nodes at or below an element, in document order. */
export function wordsUnder(cap: Capture, el: number): string {
  const inside = (i: number): boolean => {
    for (let at: number | null = i; at !== null; at = cap.els[at]?.parent ?? null) if (at === el) return true;
    return false;
  };
  let out = "";
  for (const t of cap.inline) {
    if (!inside(t.el)) continue;
    out += t.kind === "br" ? " " : t.segs.map((s) => s.text).join("");
  }
  return words(out);
}

/** Whether `el` is `at` or below it. */
function within(cap: Capture, el: number, at: number): boolean {
  for (let k: number | null = el; k !== null; k = cap.els[k]?.parent ?? null) if (k === at) return true;
  return false;
}

/** Whether `el` flows inline in the block `block` (every element from it up to the block is
 *  inline), so the block's text box holds its words. */
function flowsIn(cap: Capture, el: number, block: number): boolean {
  if (el === block) return true;
  for (let k: number | null = el; k !== null && k !== block; k = cap.els[k]?.parent ?? null) if (!/^(inline|contents)/.test(cap.els[k]?.display ?? "")) return false;
  return within(cap, el, block);
}

/** What the walk made of a slide's title. */
export type TitleOf =
  /** `nodes`: the slide's nodes with the title's text box marked (and lifted out of the
   *  group it sat in, right after it); `item`: its item id. */
  | { code: "placeholder"; nodes: WalkNode[]; title: WalkText; item: string }
  | { code: "title-pictured"; nodes: readonly WalkNode[]; picture: WalkPicture; words: string }
  | { code: "no-title"; nodes: readonly WalkNode[] };

const LETTER = { text: "t", shape: "s", picture: "p", group: "g" } as const;

/** The slide's title elements: the first of rank 1 with words and its top in the upper half,
 *  else the first of rank 2, in document order. */
export function titleElement(cap: Capture): number | null {
  for (const rank of [1, 2] as const) {
    for (const el of cap.els) {
      if (headingRank(el) !== rank || !el.visible || el.box.y >= SLIDE.h / 2) continue;
      if (wordsUnder(cap, el.i)) return el.i;
    }
  }
  return null;
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The slide's title, by the markup's headings: its text box (marked as the title and at the
 *  slide's top level), the picture its words are drawn in, or none. A title inside a group
 *  comes out of the group, placed right after it, unless something the group draws after it
 *  overlaps it (then it stays, and the slide has no placeholder). */
export function titleOf(nodes: readonly WalkNode[], cap: Capture): TitleOf {
  const el = titleElement(cap);
  if (el === null) return { code: "no-title", nodes };
  // The first native text box whose words are the heading's (it, or a block inside it, or the
  // block it flows in).
  const all = flatten(nodes);
  // A picture holding the heading's words: of an element with all below it, or of the words
  // themselves (the self-check's picture of a text box keeps the box's element).
  const picture = all.find((n): n is WalkPicture => n.kind === "picture" && n.why !== "chart" && ((n.scope === "tree" && within(cap, el, n.el)) || within(cap, n.el, el) || flowsIn(cap, el, n.el)));
  const text = all.find((n): n is WalkText => n.kind === "text" && (within(cap, n.el, el) || flowsIn(cap, el, n.el)));
  if (!text) return picture ? { code: "title-pictured", nodes, picture, words: wordsUnder(cap, el) } : { code: "no-title", nodes };
  const marked: WalkText = { ...text, title: true };
  const top = nodes.indexOf(text);
  if (top >= 0) {
    const out = nodes.slice();
    out[top] = marked;
    return { code: "placeholder", nodes: out, title: marked, item: `walk.t${top + 1}` };
  }
  // Inside a group: out of it, right after it, when nothing drawn after it in the group lies over it.
  const g = nodes.findIndex((n) => n.kind === "group" && flatten(n.children).includes(text));
  if (g < 0) return { code: "no-title", nodes };
  const group = nodes[g] as Extract<WalkNode, { kind: "group" }>;
  const lifted = lift(group, text);
  if (!lifted) return { code: "no-title", nodes };
  const out = [...nodes.slice(0, g), ...(lifted.children.length ? [lifted] : []), marked, ...nodes.slice(g + 1)];
  return { code: "placeholder", nodes: out, title: marked, item: `walk.t${out.indexOf(marked) + 1}` };
}

/** A group without one of its text boxes, or null when something it draws after the box
 *  overlaps it (taking the box out would draw it over that). */
function lift(group: Extract<WalkNode, { kind: "group" }>, text: WalkText): Extract<WalkNode, { kind: "group" }> | null {
  const order = flatten(group.children);
  const at = order.indexOf(text);
  if (order.slice(at + 1).some((n) => n.kind !== "group" && overlaps(n.frame, text.frame))) return null;
  const drop = (kids: readonly WalkNode[]): WalkNode[] =>
    kids.flatMap((n): WalkNode[] => {
      if (n === text) return [];
      if (n.kind !== "group") return [n];
      const children = drop(n.children);
      return children.length ? [{ ...n, children }] : [];
    });
  return { ...group, children: drop(group.children) };
}

/** Each top-level node's item id (`walk.t3`), as the writer names them. */
export const topIds = (nodes: readonly WalkNode[]): string[] => nodes.map((n, k) => `walk.${LETTER[n.kind]}${k + 1}`);

/** The slide's nodes with the picture that draws its title described by the title's words. */
export function describeTitle(nodes: readonly WalkNode[], picture: WalkPicture, text: string): WalkNode[] {
  const swap = (n: WalkNode): WalkNode => (n === picture ? { ...picture, alt: text } : n.kind === "group" ? { ...n, children: n.children.map(swap) } : n);
  return nodes.map(swap);
}

// ---- brand tones ----

/** How far a colour may be from a brand tone and still be written as it: a distance in CIE
 *  L*a*b* (1976) of 3, about what a careful eye tells apart side by side. */
export const TONE_TOLERANCE = 3;

/** An `RRGGBB` in CIE L*a*b* (D65). */
export function lab(hex: string): [number, number, number] {
  const lin = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const [r, g, b] = lin as [number, number, number];
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27) * t / 116 + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** The distance of two colours (`RRGGBB`) in L*a*b*. */
export function deltaE(a: string, b: string): number {
  const p = lab(a);
  const q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** What a colour of a walked slide is written as: a slot of the theme's colour scheme, a
 *  brand tone without a slot (written as the tone's own colour, which a reader reads back as
 *  the tone), or a literal colour. */
export type ToneMatch = { kind: "slot"; slot: SchemeSlot | "bg1" | "bg2"; hex: string } | { kind: "tone"; tone: TextTone; hex: string } | { kind: "literal"; hex: string };

/** The tones a walked colour is matched against, slotted ones first: the text and accent
 *  tones, the chart colours the scheme holds (viz-3 to viz-5 as accent4 to accent6), the
 *  ground and the raised surface. Then the tones without a slot (tints, shades, the other
 *  chart colours). */
function candidates(brand: BrandModel): Array<{ slot?: SchemeSlot | "bg1" | "bg2"; tone?: TextTone; hex: string }> {
  const s = schemeOf(brand);
  const out: Array<{ slot?: SchemeSlot | "bg1" | "bg2"; tone?: TextTone; hex: string }> = [];
  for (const [tone, slot] of Object.entries(TONE_SLOT) as Array<[TextTone, SchemeSlot]>) out.push({ slot, hex: hex6(brand.tones[tone]) ?? "" });
  out.push({ slot: "accent4", hex: hex6(s.accent4) ?? "" }, { slot: "accent5", hex: hex6(s.accent5) ?? "" }, { slot: "accent6", hex: hex6(s.accent6) ?? "" });
  out.push({ slot: "bg1", hex: hex6(brand.bg) ?? "" }, { slot: "bg2", hex: hex6(brand.surface) ?? "" });
  for (const t of TEXT_TONES) if (!TONE_SLOT[t]) out.push({ tone: t, hex: hex6(brand.tones[t]) ?? "" });
  return out.filter((c) => c.hex);
}

const cache = new WeakMap<BrandModel, ReturnType<typeof candidates>>();

/** A colour (`RRGGBB`) as the brand tone it is within the tolerance (the nearest; an exact
 *  match first), else literal. */
export function matchTone(hex: string, brand: BrandModel, tolerance = TONE_TOLERANCE): ToneMatch {
  const h = hex6(hex);
  if (!h) return { kind: "literal", hex: hex.toUpperCase() };
  let list = cache.get(brand);
  if (!list) cache.set(brand, (list = candidates(brand)));
  let best: (typeof list)[number] | null = null;
  let dist = Infinity;
  for (const c of list) {
    const d = c.hex === h ? 0 : deltaE(h, c.hex);
    if (d < dist - 1e-9) {
      best = c;
      dist = d;
    }
    if (d === 0) break;
  }
  if (!best || dist > tolerance) return { kind: "literal", hex: h };
  return best.slot ? { kind: "slot", slot: best.slot, hex: best.hex } : { kind: "tone", tone: best.tone!, hex: best.hex };
}

/** A tone match as the model's colour, for the colour writer (`colorXml`). */
export const matchColor = (m: ToneMatch): Color => (m.kind === "tone" ? { tone: m.tone } : { rgb: m.hex });

/** What a walked slide's colours came out as: how many of its colours (each run's, fill's,
 *  stroke's, gradient stop's and bullet's) are written as the brand's tones, and the
 *  colours that stay literal (`#RRGGBB`, each once, sorted). Pictures hold none. */
export function walkColors(nodes: readonly WalkNode[], brand: BrandModel): { theme: number; literal: string[] } {
  let theme = 0;
  const literal = new Set<string>();
  const count = (css: string) => {
    const hex = hex6(css) ?? parseColor(css)?.hex ?? null;
    if (!hex) return;
    const m = matchTone(hex, brand);
    if (m.kind === "literal") literal.add(`#${m.hex}`);
    else theme++;
  };
  const paint = (p: Paint) => {
    if (p.kind === "solid") count(p.color);
    else if (p.kind === "linear" || p.kind === "radial") for (const s of p.stops) count(s.color);
  };
  for (const n of flatten(nodes)) {
    if (n.kind === "text")
      for (const p of n.paragraphs) {
        if (p.bullet) count(p.bullet.color);
        for (const r of p.runs) count(r.color);
      }
    else if (n.kind === "shape") {
      paint(n.fill);
      if (n.weight > 0) paint(n.stroke);
    }
  }
  return { theme, literal: [...literal].sort() };
}

export type { TitleCode };
