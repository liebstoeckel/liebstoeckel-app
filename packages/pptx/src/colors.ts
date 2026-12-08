// The brand's tones in the theme's colour scheme, the one table both directions read.
//
//   dk1 / lt1   the brand's text and ground (the darker one is dk1); the master's colour map
//               makes tx1 the text and bg1 the ground either way
//   dk2 / lt2   the muted text and the raised surface, the same way round (tx2 is muted)
//   accent1-3   primary, accent, accent2
//   accent4-6   the chart colours viz-3 to viz-5
//   hlink       accent (and folHlink), unless the brand keeps a file's own link colours
//
// A tone with a slot is written as that scheme colour, so changing the theme changes every
// text in it. The other tones (soft tints, deep shades, chart colours) are written as
// their colour, and read back by matching it: first among those tones, then the slotted
// ones, else it stays a plain colour.

import { TEXT_TONES, type TextTone } from "@liebstoeckel/components/markup";
import type { BrandModel, Color } from "./model";

export type SchemeSlot = "tx1" | "tx2" | "bg1" | "bg2" | "accent1" | "accent2" | "accent3" | "accent4" | "accent5" | "accent6" | "hlink" | "folHlink";

/** The tones written as a scheme colour, and the slot each takes. */
export const TONE_SLOT: Readonly<Partial<Record<TextTone, SchemeSlot>>> = {
  text: "tx1",
  muted: "tx2",
  primary: "accent1",
  accent: "accent2",
  accent2: "accent3",
};
const SLOT_TONE = new Map<string, TextTone>(Object.entries(TONE_SLOT).map(([t, s]) => [s!, t as TextTone]));

/** Relative luminance of an `RRGGBB`, 0 to 1. */
export function luminance(hex: string): number {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

/** A colour as `RRGGBB`, upper case; null when it is none. */
export function hex6(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(v.trim()) ?? /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(v.trim());
  if (!m) return null;
  return (m.length === 4 ? m.slice(1).map((d) => d! + d!).join("") : m[1]!).toUpperCase();
}

/** The colour scheme a brand writes, and whether its ground is the dark one. */
export function schemeOf(brand: BrandModel) {
  const t = brand.tones;
  const dark = luminance(brand.bg) < luminance(t.text);
  return {
    dark,
    dk1: dark ? brand.bg : t.text,
    lt1: dark ? t.text : brand.bg,
    dk2: dark ? brand.surface : t.muted,
    lt2: dark ? t.muted : brand.surface,
    accent1: t.primary,
    accent2: t.accent,
    accent3: t.accent2,
    accent4: t["viz-3"],
    accent5: t["viz-4"],
    accent6: t["viz-5"],
    hlink: brand.links?.hlink ?? t.accent,
    folHlink: brand.links?.folHlink ?? t.accent,
  };
}

/** The master's colour map: the text and ground slots onto the scheme's dark and light. */
export const clrMapAttrs = (dark: boolean): string =>
  dark
    ? 'bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"'
    : 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

/** A colour as DrawingML (`a:schemeClr` for a slotted tone, else `a:srgbClr`). */
export function colorXml(c: Color, brand: BrandModel): string {
  // Opacity as a colour transform, in thousandths of a percent.
  const a = c.alpha !== undefined && c.alpha >= 0 && c.alpha < 1 ? Math.round(c.alpha * 100000) : null;
  const el = (name: string, val: string) => (a === null ? `<a:${name} val="${val}"/>` : `<a:${name} val="${val}"><a:alpha val="${a}"/></a:${name}>`);
  if ("tone" in c) {
    const slot = TONE_SLOT[c.tone];
    if (slot) return el("schemeClr", slot);
    return el("srgbClr", hex6(brand.tones[c.tone]) ?? "000000");
  }
  if (hex6(c.rgb) === hex6(brand.bg)) return el("schemeClr", "bg1");
  return el("srgbClr", hex6(c.rgb) ?? "000000");
}

/** A colour element's opacity (`a:alpha`), from 0 to 1; undefined when opaque. */
export function alphaOf(val: string | undefined): number | undefined {
  const n = Number(val);
  return val !== undefined && Number.isFinite(n) && n >= 0 && n < 100000 ? Math.round(n / 100) / 1000 : undefined;
}

const UNSLOTTED = TEXT_TONES.filter((t) => !TONE_SLOT[t]);
const SLOTTED = TEXT_TONES.filter((t) => TONE_SLOT[t]);

/** A plain colour read back as the tone it is, when it is one. */
export function toneOfHex(hex: string, brand: BrandModel): Color {
  const h = hex6(hex);
  if (!h) return { rgb: hex };
  for (const t of [...UNSLOTTED, ...SLOTTED]) if (hex6(brand.tones[t]) === h) return { tone: t };
  return { rgb: h };
}

/** A scheme colour read back (`tx1`, `accent2`, or a raw `dk1`), through the colour map. */
export function toneOfSlot(val: string, brand: BrandModel, clrMap: Record<string, string>): Color {
  const s = schemeOf(brand);
  // A raw dark/light name goes back through the map to the role it plays.
  const role = Object.entries(clrMap).find(([, v]) => v === val)?.[0] ?? val;
  const tone = SLOT_TONE.get(role);
  if (tone) return { tone };
  if (role === "bg1") return { rgb: hex6(brand.bg)! };
  if (role === "bg2") return { rgb: hex6(brand.surface)! };
  const raw = (s as Record<string, unknown>)[clrMap[val] ?? val];
  return typeof raw === "string" ? toneOfHex(raw, brand) : { rgb: "000000" };
}
