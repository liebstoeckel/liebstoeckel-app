// The brand as the theme carries it, from the brand's theme tokens: every tone the
// components know resolved to a colour (the tints and shades the theme derives, and the
// fallbacks the components draw where a brand states less: a second accent as the first, a
// chart colour as the accent), the fonts without their CSS fallbacks, and the type scale the
// layouts draw (the theme tokens hold none, so it comes from the components' own sizes).

import { TEXT_TONES, type TextTone } from "@liebstoeckel/components/markup";
import { brandPalette, type Theme } from "@liebstoeckel/theme";
import type { BrandModel, TypeScale } from "../model";
import { hex6 } from "../colors";

/** The sizes the layouts draw, in canvas pixels: a slide title (the free layer's title
 *  look), body text (a text box without a look), a point's detail line and the kicker. */
export const TYPE_SCALE: TypeScale = { title: 56, body: 24, detail: 18, kicker: 13 };

/** The tone a tone falls back to when the brand does not state it (the components' own
 *  fallbacks, `TONE_VAR` in their markup). */
const FALLBACK: Partial<Record<TextTone, TextTone>> = {
  accent2: "accent",
  "accent2-soft": "accent-soft",
  "accent2-deep": "accent-deep",
  "viz-0": "accent",
  "viz-1": "accent",
  "viz-2": "accent",
  "viz-3": "accent",
  "viz-4": "accent",
  "viz-5": "accent",
};

/** A CSS font list's first family, without quotes; a fontsource "Variable" family under
 *  the name the font is published and installed by. */
export function fontFamily(css: string): string {
  const first = (css.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "").trim();
  return first.replace(/\s+Variable$/i, "") || "Arial";
}

/** Fonts every desktop has, for the report's `available`. */
const COMMON_FONTS = new Set(["arial", "helvetica", "times new roman", "georgia", "verdana", "courier new", "calibri", "cambria", "segoe ui", "tahoma", "trebuchet ms"]);
export const fontIsCommon = (family: string): boolean => COMMON_FONTS.has(family.toLowerCase());

/** The brand model of a theme. */
export function brandModel(theme: Theme): BrandModel {
  const palette = brandPalette(theme);
  const tones = {} as Record<TextTone, string>;
  for (const t of TEXT_TONES) {
    const own = hex6(palette[t]);
    if (own) tones[t] = own;
  }
  // Fallbacks after every stated tone is in, so a fallback reads a stated value.
  for (const t of TEXT_TONES) {
    if (tones[t]) continue;
    const f = FALLBACK[t];
    tones[t] = (f && tones[f]) || tones.accent || hex6(theme.colors.accent) || "888888";
  }
  return {
    name: theme.name,
    tones,
    bg: hex6(theme.colors.bg) ?? "000000",
    surface: hex6(theme.colors.surface) ?? hex6(theme.colors.bg) ?? "000000",
    fonts: { heading: fontFamily(theme.fonts.heading), body: fontFamily(theme.fonts.body), mono: fontFamily(theme.fonts.mono) },
    typeScale: { ...TYPE_SCALE },
  };
}
