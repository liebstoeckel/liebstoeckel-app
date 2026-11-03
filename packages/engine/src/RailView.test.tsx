import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MotionGlobalConfig } from "motion/react";
import { RAIL_FLAG } from "./build/capture-protocol";
import { Present } from "./Present";
import { Step } from "./steps";
import { railSlots } from "./RailView";

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g[RAIL_FLAG];
  MotionGlobalConfig.skipAnimations = false;
});

const One = () => <p>first slide</p>;
const Two = () => (
  <div>
    <p>second slide</p>
    <Step>
      <p>revealed last</p>
    </Step>
  </div>
);
const Three = () => <p>third slide</p>;

describe("the rail view", () => {
  test("draws only the slides it has boxes for, each at its box", () => {
    g[RAIL_FLAG] = { slots: [{ index: 1, x: 0, y: 130, w: 200, h: 112.5 }, { index: 2, x: 0, y: 260, w: 200, h: 112.5 }] };
    const html = renderToStaticMarkup(<Present slides={[One, Two, Three]} />);
    expect(html).not.toContain("first slide");
    expect(html).toContain("second slide");
    expect(html).toContain("third slide");
    expect(html).toContain('data-rail-slot="1"');
    expect(html).toMatch(/data-rail-slot="2" style="position:absolute;left:0;top:260px;width:200px;height:112.5px/);
  });

  test("a slide shows its final step, with animations skipped", () => {
    g[RAIL_FLAG] = { slots: [{ index: 1, x: 0, y: 0, w: 200, h: 112.5 }] };
    const html = renderToStaticMarkup(<Present slides={[One, Two]} />);
    expect(html).toContain("revealed last");
    expect(MotionGlobalConfig.skipAnimations).toBe(true);
  });

  test("a box past the last slide draws nothing", () => {
    g[RAIL_FLAG] = { slots: [{ index: 7, x: 0, y: 0, w: 200, h: 112.5 }] };
    expect(renderToStaticMarkup(<Present slides={[One]} />)).not.toContain("data-rail-slot");
  });
});

describe("the boxes the rail takes", () => {
  test("malformed, duplicate or empty boxes are dropped", () => {
    expect(
      railSlots([
        { index: 0, x: 0, y: 0, w: 10, h: 5 },
        { index: 0, x: 0, y: 9, w: 10, h: 5 },
        { index: 1.5, x: 0, y: 0, w: 10, h: 5 },
        { index: -1, x: 0, y: 0, w: 10, h: 5 },
        { index: 2, x: "0", y: 0, w: 10, h: 5 },
        { index: 3, x: 0, y: 0, w: 0, h: 5 },
        { index: 4, x: 0, y: Number.NaN, w: 10, h: 5 },
        null,
        "x",
      ]),
    ).toEqual([{ index: 0, x: 0, y: 0, w: 10, h: 5 }]);
    expect(railSlots("nope")).toEqual([]);
  });

  test("at most 60 boxes", () => {
    expect(railSlots(Array.from({ length: 80 }, (_, i) => ({ index: i, x: 0, y: i * 10, w: 10, h: 5 })))).toHaveLength(60);
  });
});
