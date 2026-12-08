// Units. The slide is 1280x720 canvas pixels; a .pptx measures in English Metric Units
// (914400 per inch, 12700 per point). At 96 pixels per inch one pixel is 9525 EMU, so the
// canvas is exactly 12192000x6858000 EMU, the 16:9 slide size, and whole pixels convert
// both ways without rounding. Type sizes are in hundredths of a point (a pixel is 0.75 pt).

export const EMU_PER_PX = 9525;
export const EMU_PER_PT = 12700;
export const CANVAS_PX = { w: 1280, h: 720 } as const;
export const CANVAS_EMU = { w: CANVAS_PX.w * EMU_PER_PX, h: CANVAS_PX.h * EMU_PER_PX } as const;
/** The notes page, portrait 7.5x10 in. */
export const NOTES_EMU = { w: 6858000, h: 9144000 } as const;

/** Pixels to EMU, rounded to a whole EMU (exact for whole and most fractional pixels). */
export const pxToEmu = (px: number): number => Math.round(px * EMU_PER_PX);
/** EMU to pixels, as exact as the EMU allow (a whole pixel comes back whole). */
export const emuToPx = (emu: number): number => {
  const px = emu / EMU_PER_PX;
  const whole = Math.round(px);
  return Math.abs(px - whole) < 1e-9 ? whole : Math.round(px * 1000) / 1000;
};
/** A type size in pixels as hundredths of a point (`sz`). */
export const pxToSz = (px: number): number => Math.round(px * 75);
/** A type size in hundredths of a point as pixels. */
export const szToPx = (sz: number): number => {
  const px = sz / 75;
  const whole = Math.round(px);
  return Math.abs(px - whole) < 1e-9 ? whole : Math.round(px * 100) / 100;
};
/** A line width in pixels as EMU. */
export const strokeEmu = (px: number): number => pxToEmu(px);
