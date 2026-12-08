import { describe, expect, test } from "bun:test";
import type { ChartModel, PartValue } from "../model";
import { partOffsets } from "../source/layouts";
import { tickStep, valueScale } from "./chart";

const chart = (kind: ChartModel["kind"], values: number[]): ChartModel => ({
  kind,
  categories: values.map((_, i) => `c${i}`),
  series: [{ name: "value", values, color: { tone: "viz-0" } }],
  axes: kind !== "donut" && kind !== "sparkline",
  legend: false,
});

describe("the value axis as the registry charts scale it", () => {
  test("tick steps as d3 picks them", () => {
    expect(tickStep(0, 232.1, 5)).toBe(50);
    expect(tickStep(0, 2.2, 5)).toBe(0.5);
    expect(tickStep(0, 19.8, 5)).toBe(5);
    expect(tickStep(0, 0, 5)).toBe(0);
  });

  test("columns run to a tenth above the top, lines and areas to a nice top, bars to a twentieth, a sparkline over its range", () => {
    expect(valueScale(chart("bar", [128, 174, 96, 211]))).toEqual({ min: 0, max: 232.1, step: 50 });
    expect(valueScale(chart("area", [120, 340, 610]))).toEqual({ min: 0, max: 700, step: 100 });
    expect(valueScale(chart("horizontal-bar", [94, 71, 63, 39]))).toEqual({ min: 0, max: 98.7, step: 20 });
    expect(valueScale(chart("sparkline", [3, 9, 5]))).toEqual({ min: 3, max: 9, step: 1 });
    expect(valueScale(chart("donut", [1, 2]))).toBeNull();
  });
});

describe("parts placed by the layouts' centred column", () => {
  test("a middle-anchored part shifts by its middle, a part placed by hand keeps its place, noise is left out", () => {
    const parts: PartValue[] = [
      { part: "title", content: { paragraphs: [] } },
      { part: "kicker", content: { paragraphs: [] } },
      { part: "subtitle", content: { paragraphs: [] }, frame: { x: 0, y: 0, w: 10, h: 10 } },
    ];
    // TitleSlide: kicker at 224 (20 high), title at 263 (86 high), both middle-anchored.
    partOffsets("TitleSlide", parts, { title: { y: 240, h: 172 }, kicker: { y: 224.4, h: 20 }, subtitle: { y: 500, h: 30 } });
    expect(parts.map((p) => p.offset)).toEqual([20, undefined, undefined]);
  });

  test("a list longer than the typical one is placed by its middle, so it does not ride up over the title", () => {
    const parts: PartValue[] = [{ part: "bullets", content: { paragraphs: [] } }];
    // BulletsSlide: the list's placeholder is at 356, 143 high, middle-anchored. Drawn, a
    // four-point list with details starts at 310 and is 270 high.
    partOffsets("BulletsSlide", parts, { list: { y: 310, h: 270 } });
    expect(parts[0]!.offset).toBe(17.5);
    // Where the file draws its top: the middle (356 + 71.5 + 17.5) less half its height.
    expect(356 + 143 / 2 + parts[0]!.offset! - 270 / 2).toBe(310);
  });
});
