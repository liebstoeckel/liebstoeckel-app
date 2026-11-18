// The tones a brand gives text beyond the ones it states: for `primary`, `accent`
// and `accent2` a `soft` tint (mixed toward the background, for a highlight behind
// words) and a `deep` shade (mixed toward the text colour, for words). Computed at
// generation time in OKLCH and written as plain colour values, so the CSS holds no
// `color-mix()` and every brand gets them with nothing new to state. Each is mixed
// until it reads: the text colour on `soft`, and `deep` on the background, meet the
// 4.5:1 contrast of WCAG AA where the brand's own colours allow it. Pure.

import type { Theme } from "./tokens";

/** The brand colours that get a tint and a shade. */
export const TINTED = ["primary", "accent", "accent2"] as const;
export type Tinted = (typeof TINTED)[number];

/** A colour in OKLCH: lightness 0..1, chroma, hue in degrees. */
interface Oklch {
  l: number;
  c: number;
  h: number;
  alpha: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** sRGB 0..1 channels and alpha from the forms a brand writes colours in: `#rgb`,
 *  `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` and `oklch()`. Null for anything
 *  else (a name, a `var()`), which then gets no derived tones. */
function parse(input: string): Oklch | null {
  if (typeof input !== "string" || input.length > 100) return null;
  const s = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    const hex = m[1]!;
    if (hex.length !== 3 && hex.length !== 4 && hex.length !== 6 && hex.length !== 8) return null;
    const short = hex.length <= 4;
    const at = (i: number) => (short ? parseInt(hex[i]! + hex[i]!, 16) : parseInt(hex.slice(i * 2, i * 2 + 2), 16)) / 255;
    const alpha = hex.length === 4 || hex.length === 8 ? at(3) : 1;
    return toOklch(at(0), at(1), at(2), alpha);
  }
  m = /^rgba?\(\s*([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length !== 3 && parts.length !== 4) return null;
    const ch = (p: string) => (p.endsWith("%") ? Number(p.slice(0, -1)) / 100 : Number(p) / 255);
    const [r, g, b] = parts.slice(0, 3).map(ch) as [number, number, number];
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3]);
    if (![r, g, b, alpha].every(Number.isFinite)) return null;
    return toOklch(clamp01(r), clamp01(g), clamp01(b), clamp01(alpha));
  }
  m = /^oklch\(\s*([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1]!.split(/[\s/]+/).filter(Boolean);
    if (parts.length !== 3 && parts.length !== 4) return null;
    const l = parts[0]!.endsWith("%") ? Number(parts[0]!.slice(0, -1)) / 100 : Number(parts[0]);
    const c = Number(parts[1]);
    const h = parts[2] === "none" ? 0 : Number(parts[2]!.replace(/deg$/, ""));
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3]);
    if (![l, c, h, alpha].every(Number.isFinite)) return null;
    return { l: clamp01(l), c: Math.max(0, c), h: ((h % 360) + 360) % 360, alpha: clamp01(alpha) };
  }
  return null;
}

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function toOklch(r: number, g: number, b: number, alpha: number): Oklch {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.hypot(A, B);
  const h = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return { l: L, c, h, alpha };
}

/** Linear sRGB of an OKLCH colour (may be out of gamut). */
function linearOf(o: Oklch): [number, number, number] {
  const A = o.c * Math.cos((o.h * Math.PI) / 180);
  const B = o.c * Math.sin((o.h * Math.PI) / 180);
  const l = (o.l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (o.l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (o.l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const inGamut = (rgb: [number, number, number]) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** sRGB 0..1 of an OKLCH colour, its chroma lowered until it fits (the hue and the
 *  lightness kept, as CSS gamut mapping does). */
function toSrgb(o: Oklch): [number, number, number] {
  let rgb = linearOf(o);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = o.c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linearOf({ ...o, c: mid }))) lo = mid;
      else hi = mid;
    }
    rgb = linearOf({ ...o, c: lo });
  }
  return rgb.map((v) => clamp01(fromLinear(clamp01(v)))) as [number, number, number];
}

function hexOf(o: Oklch): string {
  const two = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0");
  const [r, g, b] = toSrgb(o);
  return `#${two(r)}${two(g)}${two(b)}`;
}

/** `a` mixed toward `b` by `t` (0: a, 1: b) in OKLCH, the shorter way round the hue.
 *  A near-grey (a dark background, an off-white text colour) lends no hue: the mix
 *  keeps the other colour's, so a tint of a green stays green. */
function mix(a: Oklch, b: Oklch, t: number): Oklch {
  const grey = 0.04;
  let ha = a.h;
  let hb = b.h;
  if (a.c < grey) ha = hb;
  if (b.c < grey) hb = ha;
  let d = hb - ha;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return { l: a.l + (b.l - a.l) * t, c: a.c + (b.c - a.c) * t, h: (((ha + d * t) % 360) + 360) % 360, alpha: 1 };
}

/** WCAG relative luminance of an sRGB colour. */
function luminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map(toLinear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two colours (1 to 21); null when either is not a
 *  colour this reads. */
export function contrastRatio(a: string, b: string): number | null {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  const la = luminance(toSrgb(x));
  const lb = luminance(toSrgb(y));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The contrast text needs on a tint and a shade needs on the background. */
export const MIN_CONTRAST = 4.5;
/** How far each starts toward the colour it is mixed with, and the step it takes
 *  further while it does not read yet. */
const SOFT_START = 0.72;
const DEEP_START = 0.35;
const STEP = 0.04;

/** The `soft` tint and the `deep` shade of one brand colour, as `#rrggbb`: `soft`
 *  mixed toward `bg` until `text` on it reads, `deep` mixed toward `text` until it
 *  reads on `bg`. Null when a colour is not one this reads. */
export function tintsOf(base: string, bg: string, text: string): { soft: string; deep: string } | null {
  const b = parse(base);
  const ground = parse(bg);
  const ink = parse(text);
  if (!b || !ground || !ink) return null;
  let soft = hexOf(mix(b, ground, SOFT_START));
  for (let t = SOFT_START + STEP; t <= 1 && (contrastRatio(text, soft) ?? 0) < MIN_CONTRAST; t += STEP) soft = hexOf(mix(b, ground, Math.min(1, t)));
  let deep = hexOf(mix(b, ink, DEEP_START));
  for (let t = DEEP_START + STEP; t <= 1 && (contrastRatio(deep, bg) ?? 0) < MIN_CONTRAST; t += STEP) deep = hexOf(mix(b, ink, Math.min(1, t)));
  return { soft, deep };
}

/** A brand's derived tones by CSS name (`primary-soft`, `accent-deep`, ...): for each
 *  of primary, accent and accent2 the brand states in a form this reads. */
export function derivedTones(t: Theme): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of TINTED) {
    const base = t.colors[name];
    if (!base) continue;
    const tints = tintsOf(base, t.colors.bg, t.colors.text);
    if (!tints) continue;
    out[`${name}-soft`] = tints.soft;
    out[`${name}-deep`] = tints.deep;
  }
  return out;
}

/** A brand's colours by tone name, as an editor shows them in swatches: the text
 *  colours, the brand colours and their tints, and the chart colours (`viz-0` to
 *  `viz-5`), only those the brand has (no `accent2` tones for a brand without one). */
export function brandPalette(t: Theme): Record<string, string> {
  const c = t.colors;
  const out: Record<string, string> = { text: c.text, muted: c.muted, primary: c.primary, accent: c.accent };
  if (c.accent2) out.accent2 = c.accent2;
  Object.assign(out, derivedTones(t));
  (t.viz ?? []).slice(0, 6).forEach((v, i) => (out[`viz-${i}`] = v));
  return out;
}
