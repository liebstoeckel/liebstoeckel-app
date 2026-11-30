import { describe, expect, test } from "bun:test";
import { fitScale } from "./fit";

describe("fitScale", () => {
  test("a chart wider than its frame is scaled down to the frame's width", () => {
    // The report's frame: 496 wide less the card's padding, around a 620 wide chart.
    expect(fitScale({ w: 620, h: 360 }, { w: 446, h: null })).toBe(0.719);
    expect(fitScale({ w: 620, h: 360 }, { w: 310, h: null })).toBe(0.5);
  });
  test("never up, and not for the layout's rounding", () => {
    expect(fitScale({ w: 620, h: 360 }, { w: 900, h: null })).toBe(1);
    expect(fitScale({ w: 620, h: 360 }, { w: 619, h: null })).toBe(1);
  });
  test("a frame with a height of its own bounds the chart's height too", () => {
    expect(fitScale({ w: 620, h: 420 }, { w: 900, h: 210 })).toBe(0.5);
    expect(fitScale({ w: 620, h: 420 }, { w: 310, h: 360 })).toBe(0.5);
  });
  test("nothing measured yet, or no room at all: as it is", () => {
    expect(fitScale({ w: 0, h: 0 }, { w: 300, h: null })).toBe(1);
    expect(fitScale({ w: 620, h: 360 }, { w: 0, h: null })).toBe(1);
    expect(fitScale({ w: 620, h: 360 }, { w: 1, h: null })).toBe(0.05);
  });
});
