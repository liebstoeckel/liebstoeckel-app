import { describe, expect, test } from "bun:test";
import { boxesOverlap, placeBar } from "./place";
import { readFrameEdit } from "./messages";

const STAGE = { w: 1280, h: 720 };
const BAR = { w: 420, h: 36 };
/** The bar's box as fractions of the stage, for overlap checks. */
const barBox = (p: { left: number; top: number }) => ({ x: p.left / STAGE.w, y: p.top / STAGE.h, w: BAR.w / STAGE.w, h: BAR.h / STAGE.h });
const inside = (p: { left: number; top: number }) => p.left >= 0 && p.top >= 0 && p.left + BAR.w <= STAGE.w && p.top + BAR.h <= STAGE.h;

describe("placeBar", () => {
  test("above the part when there is room, aligned with its left edge", () => {
    const part = { x: 0.1, y: 0.5, w: 0.4, h: 0.1 };
    const p = placeBar(part, BAR, STAGE);
    expect(p.side).toBe("above");
    expect(p.left).toBe(128);
    expect(p.top + BAR.h).toBeLessThanOrEqual(0.5 * 720);
    expect(boxesOverlap(barBox(p), part)).toBe(false);
  });

  test("a heading dragged to the top edge: the bar goes below it", () => {
    const heading = { x: 0.06, y: 0, w: 0.7, h: 0.12 };
    const p = placeBar(heading, BAR, STAGE);
    expect(p.side).toBe("below");
    expect(boxesOverlap(barBox(p), heading)).toBe(false);
    expect(inside(p)).toBe(true);
  });

  test("a part just under the heading: below it rather than over the heading", () => {
    const heading = { x: 0.06, y: 0.08, w: 0.8, h: 0.12 };
    const part = { x: 0.06, y: 0.22, w: 0.5, h: 0.2 };
    const p = placeBar(part, BAR, STAGE, heading);
    expect(p.side).toBe("below");
    expect(boxesOverlap(barBox(p), heading)).toBe(false);
    expect(boxesOverlap(barBox(p), part)).toBe(false);
  });

  test("a chart under the heading down to the bottom: beside it", () => {
    const heading = { x: 0.06, y: 0.08, w: 0.8, h: 0.12 };
    const chart = { x: 0.06, y: 0.22, w: 0.55, h: 0.74 };
    const p = placeBar(chart, BAR, STAGE, heading);
    expect(p.side).toBe("right");
    expect(boxesOverlap(barBox(p), heading)).toBe(false);
    expect(boxesOverlap(barBox(p), chart)).toBe(false);
    expect(inside(p)).toBe(true);
  });

  test("a part at the right edge: the bar stays on the stage", () => {
    const part = { x: 0.85, y: 0.5, w: 0.15, h: 0.1 };
    const p = placeBar(part, BAR, STAGE);
    expect(inside(p)).toBe(true);
    expect(boxesOverlap(barBox(p), part)).toBe(false);
  });

  test("a part as large as the slide: it covers the heading before the part", () => {
    const heading = { x: 0, y: 0, w: 1, h: 0.1 };
    const part = { x: 0, y: 0.1, w: 1, h: 0.9 };
    const p = placeBar(part, BAR, STAGE, heading);
    expect(inside(p)).toBe(true);
    expect(boxesOverlap(barBox(p), part)).toBe(false);
  });

  test("the side it is on is kept while it fits", () => {
    const part = { x: 0.1, y: 0.5, w: 0.4, h: 0.1 };
    expect(placeBar(part, BAR, STAGE, null, "below").side).toBe("below");
    // Below no longer fits: it moves.
    expect(placeBar({ ...part, y: 0.9 }, BAR, STAGE, null, "below").side).toBe("above");
  });

  test("numbers out of range stay numbers", () => {
    const p = placeBar({ x: 0, y: 0, w: 0, h: 0 }, { w: 5000, h: 5000 }, { w: 0, h: 0 });
    expect(Number.isFinite(p.left) && Number.isFinite(p.top)).toBe(true);
  });
});

describe("edit-box", () => {
  test("a box and a heading, both checked and clamped", () => {
    const m = readFrameEdit({ source: "s", type: "edit-box", slide: 2, rect: { x: 10, y: 20, w: 50, h: 10 }, heading: { x: 0, y: -5, w: 100, h: 15 }, vw: 100, vh: 100 }, "s");
    expect(m).toMatchObject({ type: "edit-box", slide: 2, box: { x: 0.1, y: 0.2, w: 0.5 }, heading: { x: 0, y: 0, w: 1, h: 0.1 } });
    expect(m && m.type === "edit-box" ? m.box.h : 0).toBeCloseTo(0.1);
  });
  test("without a heading, or with a broken one: null", () => {
    expect(readFrameEdit({ source: "s", type: "edit-box", slide: 0, rect: { x: 1, y: 1, w: 1, h: 1 }, vw: 10, vh: 10 }, "s")).toMatchObject({ heading: null });
    expect(readFrameEdit({ source: "s", type: "edit-box", slide: 0, rect: { x: 1, y: 1, w: 1, h: 1 }, heading: { x: "a" }, vw: 10, vh: 10 }, "s")).toMatchObject({ heading: null });
  });
  test("a broken box or slide: dropped", () => {
    expect(readFrameEdit({ source: "s", type: "edit-box", slide: 0, rect: { x: NaN, y: 1, w: 1, h: 1 }, vw: 10, vh: 10 }, "s")).toBeNull();
    expect(readFrameEdit({ source: "s", type: "edit-box", slide: -1, rect: { x: 1, y: 1, w: 1, h: 1 }, vw: 10, vh: 10 }, "s")).toBeNull();
    expect(readFrameEdit({ source: "other", type: "edit-box", slide: 0, rect: { x: 1, y: 1, w: 1, h: 1 }, vw: 10, vh: 10 }, "s")).toBeNull();
  });
});
