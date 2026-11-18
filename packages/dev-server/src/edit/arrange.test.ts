import { describe, expect, test } from "bun:test";
import { alignBoxes, distributeBoxes, snapBox, type PlacedBox } from "./arrange";

const box = (path: string, x: number, y: number, w: number, h: number): PlacedBox => ({ path, x, y, w, h });

describe("alignBoxes", () => {
  // Mixed sizes: a wide heading, a small shape, a tall picture.
  const mixed = [box("title", 100, 40, 600, 80), box("layer.s1", 400, 300, 120, 60), box("layer.p1", 900, 200, 200, 400)];

  test("several line up on the box around them", () => {
    expect(alignBoxes("left", mixed)).toEqual([
      { path: "layer.s1", dx: -300, dy: 0 },
      { path: "layer.p1", dx: -800, dy: 0 },
    ]);
    expect(alignBoxes("right", mixed)).toEqual([
      { path: "title", dx: 400, dy: 0 },
      { path: "layer.s1", dx: 580, dy: 0 },
    ]);
    // Around them: 100..1100 across, 40..600 down.
    expect(alignBoxes("centre", mixed)).toEqual([
      { path: "title", dx: 200, dy: 0 },
      { path: "layer.s1", dx: 140, dy: 0 },
      { path: "layer.p1", dx: -400, dy: 0 },
    ]);
    expect(alignBoxes("top", mixed)).toEqual([
      { path: "layer.s1", dx: 0, dy: -260 },
      { path: "layer.p1", dx: 0, dy: -160 },
    ]);
    expect(alignBoxes("middle", mixed)).toEqual([
      { path: "title", dx: 0, dy: 240 },
      { path: "layer.s1", dx: 0, dy: -10 },
      { path: "layer.p1", dx: 0, dy: -80 },
    ]);
    expect(alignBoxes("bottom", mixed)).toEqual([
      { path: "title", dx: 0, dy: 480 },
      { path: "layer.s1", dx: 0, dy: 240 },
    ]);
  });

  test("already aligned: nothing moves", () => {
    const tops = [box("layer.a", 10, 50, 100, 20), box("layer.b", 300, 50, 40, 90), box("bullets.0", 600, 50, 300, 30)];
    expect(alignBoxes("top", tops)).toEqual([]);
    expect(alignBoxes("left", [box("layer.a", 10, 50, 100, 20), box("layer.b", 10, 300, 40, 90)])).toEqual([]);
  });

  test("one part goes to the slide", () => {
    expect(alignBoxes("centre", [box("layer.t1", 100, 100, 320, 40)])).toEqual([{ path: "layer.t1", dx: 380, dy: 0 }]);
    expect(alignBoxes("middle", [box("layer.t1", 100, 100, 320, 40)])).toEqual([{ path: "layer.t1", dx: 0, dy: 240 }]);
    expect(alignBoxes("right", [box("layer.t1", 100, 100, 320, 40)])).toEqual([{ path: "layer.t1", dx: 860, dy: 0 }]);
    expect(alignBoxes("bottom", [box("layer.t1", 100, 100, 320, 40)])).toEqual([{ path: "layer.t1", dx: 0, dy: 580 }]);
    expect(alignBoxes("left", [box("layer.t1", 0, 100, 320, 40)])).toEqual([]);
  });

  test("half pixels round to whole ones", () => {
    expect(alignBoxes("centre", [box("layer.t1", 0, 0, 101, 10)])).toEqual([{ path: "layer.t1", dx: 590, dy: 0 }]);
  });

  test("nothing selected: nothing moves", () => {
    expect(alignBoxes("left", [])).toEqual([]);
  });
});

describe("distributeBoxes", () => {
  test("equal gaps between the outer two, mixed sizes", () => {
    // 0..100, 150..200 (50 wide), 400..600: 600 across, 350 of boxes, gaps of 125.
    const moves = distributeBoxes("horizontal", [box("layer.c", 400, 0, 200, 10), box("layer.a", 0, 0, 100, 10), box("layer.b", 150, 30, 50, 10)]);
    expect(moves).toEqual([{ path: "layer.b", dx: 75, dy: 0 }]);
  });

  test("vertically", () => {
    const moves = distributeBoxes("vertical", [box("a", 0, 0, 10, 100), box("b", 0, 110, 10, 100), box("c", 0, 500, 10, 100)]);
    // 0..600 down, 300 of boxes: gaps of 150, b to 250.
    expect(moves).toEqual([{ path: "b", dx: 0, dy: 140 }]);
  });

  test("already distributed: nothing moves", () => {
    expect(distributeBoxes("horizontal", [box("a", 0, 0, 100, 10), box("b", 200, 0, 100, 10), box("c", 400, 0, 100, 10)])).toEqual([]);
  });

  test("four with uneven sizes land on whole pixels", () => {
    const moves = distributeBoxes("horizontal", [box("a", 0, 0, 100, 10), box("b", 120, 0, 33, 10), box("c", 160, 0, 77, 10), box("d", 900, 0, 100, 10)])!;
    // 1000 across, 310 of boxes: three gaps of 230.
    const at = new Map([["a", 0], ["b", 120], ["c", 160], ["d", 900]]);
    for (const m of moves) at.set(m.path, at.get(m.path)! + m.dx);
    expect(at.get("a")).toBe(0);
    expect(at.get("b")).toBe(330);
    expect(at.get("c")).toBe(593);
    expect(at.get("d")).toBe(900);
  });

  test("two are refused", () => {
    expect(distributeBoxes("horizontal", [box("a", 0, 0, 10, 10), box("b", 100, 0, 10, 10)])).toBeNull();
    expect(distributeBoxes("vertical", [box("a", 0, 0, 10, 10)])).toBeNull();
  });
});

describe("snapBox", () => {
  const canvas = { x: [0, 640, 1280], y: [0, 360, 720] };
  const text = { x: 100, y: 100, w: 300, h: 40 };
  const other = { x: 500, y: 300, w: 200, h: 100 };

  test("an edge near another part's edge snaps to it", () => {
    // Dragged 397 right: its left edge at 497, 3 px from the other's left edge at 500.
    const s = snapBox(text, { x: 397, y: 0 }, { x: true, y: false }, [other], { lines: canvas, scale: 1 });
    expect(s.x).toEqual({ d: 400, line: 500 });
    expect(s.y).toBeNull();
  });

  test("centres and far edges count too", () => {
    // Its centre (250 + d) near the other's centre 600.
    const c = snapBox(text, { x: 352, y: 0 }, { x: true, y: false }, [other], { lines: canvas, scale: 1 });
    expect(c.x).toEqual({ d: 350, line: 600 });
    // Its right edge (400 + d) near the other's right edge 700.
    const r = snapBox(text, { x: 297, y: 0 }, { x: true, y: false }, [other], { lines: canvas, scale: 1 });
    expect(r.x).toEqual({ d: 300, line: 700 });
  });

  test("the slide's edges and middle, and its own place", () => {
    const s = snapBox(text, { x: -98, y: 0 }, { x: true, y: false }, [], { lines: canvas, scale: 1 });
    expect(s.x).toEqual({ d: -100, line: 0 });
    const home = snapBox(text, { x: 4, y: 0 }, { x: true, y: false }, [], { lines: canvas, home: { x: 100, y: 100 }, scale: 1 });
    expect(home.x).toEqual({ d: 0, line: 100 });
  });

  test("the nearest line wins", () => {
    const s = snapBox(text, { x: 398, y: 0 }, { x: true, y: false }, [{ x: 495, y: 0, w: 10, h: 10 }, other], { lines: canvas, scale: 1 });
    expect(s.x).toEqual({ d: 400, line: 500 });
  });

  test("the distance is in screen pixels: a small stage snaps from further, a big one from nearer", () => {
    // 10 canvas px off the other's left edge.
    const d = { x: 390, y: 0 };
    const moved = { x: true, y: false };
    // (Its centre would meet the slide's middle here: only the other part's lines count.)
    const none = { x: [], y: [] };
    expect(snapBox(text, d, moved, [other], { lines: none, scale: 1 }).x).toBeNull();
    // At half size 6 screen px are 12 canvas px: it snaps.
    expect(snapBox(text, d, moved, [other], { lines: none, scale: 0.5 }).x).toEqual({ d: 400, line: 500 });
    // At twice the size 6 screen px are 3 canvas px: 2 off snaps, 4 off does not.
    expect(snapBox(text, { x: 398, y: 0 }, moved, [other], { lines: none, scale: 2 }).x).toEqual({ d: 400, line: 500 });
    expect(snapBox(text, { x: 396, y: 0 }, moved, [other], { lines: none, scale: 2 }).x).toBeNull();
  });

  test("an axis the pointer did not go along stays put", () => {
    const s = snapBox(text, { x: 0, y: 198 }, { x: false, y: true }, [other], { lines: canvas, scale: 1 });
    expect(s.x).toBeNull();
    // Its top (100 + d) near the other's top 300.
    expect(s.y).toEqual({ d: 200, line: 300 });
  });

  test("runs on its own (the deck's page inlines its source)", () => {
    const fn = new Function(`return (${snapBox.toString()})`)() as typeof snapBox;
    expect(fn(text, { x: 397, y: 0 }, { x: true, y: false }, [other], { lines: canvas, scale: 1 }).x).toEqual({ d: 400, line: 500 });
  });
});
