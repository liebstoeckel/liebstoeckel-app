import { describe, expect, test } from "bun:test";
import { CANVAS_EMU, emuToPx, pxToEmu, pxToSz, szToPx } from "./emu";

describe("units", () => {
  test("the canvas is exactly the 16:9 slide", () => {
    expect(CANVAS_EMU).toEqual({ w: 12192000, h: 6858000 });
  });

  test("whole pixels go to EMU and back without rounding", () => {
    for (const px of [0, 1, 7, 96, 640, 1279, 1280, -300]) expect(emuToPx(pxToEmu(px))).toBe(px);
    expect(pxToEmu(1)).toBe(9525);
  });

  test("a move of 10 pt is 127000 EMU", () => {
    expect(emuToPx(127000)).toBeCloseTo(13.333, 3);
  });

  test("type sizes in hundredths of a point", () => {
    expect(pxToSz(24)).toBe(1800);
    expect(szToPx(1800)).toBe(24);
    for (const px of [14, 18, 24, 26, 56, 140]) expect(szToPx(pxToSz(px))).toBe(px);
  });
});
