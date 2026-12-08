// Where a line of text sits in its line, on both sides. A browser centres the font's ascent
// and descent in the line box (CSS half-leading); with exact line spacing (`a:spcPts`) the
// other application puts the baseline at 80% of the line's pitch from its top. So the same
// line height draws a line higher or lower there, by an amount that depends on the font's
// vertical metrics: a heading set tight (0.98) sits about 6 px higher at 88 px, a lede set
// loose (1.625) about 3 px lower at 24 px. The writer moves the text by that amount inside
// its box (its top and bottom insets), so the box keeps its place and the text lands where
// the deck draws it.
//
// The metrics are those of the fonts the theme ships (their `OS/2` typographic ascent and
// descent, which these fonts also use as their line metrics), in em; another family takes
// typical values.

import type { BrandModel, TextStyle } from "./model";

export interface VerticalMetrics {
  /** Ascent above the baseline, in em. */
  ascent: number;
  /** Descent below the baseline, in em (positive). */
  descent: number;
}

const METRICS: Record<string, VerticalMetrics> = {
  "schibsted grotesk": { ascent: 0.9766, descent: 0.2578 },
  "hanken grotesk": { ascent: 1, descent: 0.303 },
  fraunces: { ascent: 0.978, descent: 0.255 },
  "jetbrains mono": { ascent: 1.02, descent: 0.3 },
  inter: { ascent: 0.9688, descent: 0.2412 },
};

const TYPICAL: VerticalMetrics = { ascent: 0.95, descent: 0.25 };

/** A family's vertical metrics (a fontsource " Variable" suffix ignored). */
export function verticalMetrics(family: string): VerticalMetrics {
  return METRICS[family.toLowerCase().replace(/\s+variable$/, "").trim()] ?? TYPICAL;
}

/** How far down, in pixels, text set at `size` px with a line height of `lineHeight` (a
 *  multiple of the size) must move for its first baseline to sit where a browser puts it. */
export function baselineShift(size: number, lineHeight: number, family: string): number {
  const m = verticalMetrics(family);
  const pitch = size * lineHeight;
  return (pitch + (m.ascent - m.descent) * size) / 2 - 0.8 * pitch;
}

/** How far a style's text moves down in its box, in pixels to a quarter; 0 without a line
 *  height (single spacing places the line as a browser does). */
export function textShift(s: Partial<TextStyle> | undefined, brand: BrandModel): number {
  return s?.size && s.lineHeight && s.font ? Math.round(baselineShift(s.size, s.lineHeight, brand.fonts[s.font]) * 4) / 4 : 0;
}
