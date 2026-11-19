// Lining parts up: Align and Distribute for a selection, and the guides a drag snaps
// to. Everything here is geometry on boxes in canvas pixels (the 1280x720 slide, top
// left at 0,0); what a result writes into the source is the model's (a `set` on a
// layer item, an `override` offset on a layout part), and the numbers are clamped
// there as always.
//
// `snapBox` also runs in the deck's page as it is (its source is inlined into it,
// beside the key functions), so it uses nothing from around it.
// The rest is the editor's. Pure and browser-safe; imports nothing.

/** A part's box on the canvas, in canvas pixels. */
export interface CanvasBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** The size its words show at, and the size the layout gives them, in whole canvas
   *  pixels, as the page reported them (for the size control only). */
  px?: number;
  own?: number;
  /** Where its words are, when they sit inside it apart from the rest (a kicker's after
   *  its rule): where a text placed freely goes. */
  words?: { x: number; y: number; w: number; h: number };
}

/** A selected part and where it shows now. */
export interface PlacedBox extends CanvasBox {
  path: string;
}

/** How far a part moves, in whole canvas pixels. */
export interface PlaceMove {
  path: string;
  dx: number;
  dy: number;
}

export type AlignKind = "left" | "centre" | "right" | "top" | "middle" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

export const ARRANGE_CANVAS = { w: 1280, h: 720 } as const;

/**
 * Align the boxes: several to the box around all of them, one to the slide. The moves
 * that change nothing are left out (an empty list: everything is aligned already).
 */
export function alignBoxes(kind: AlignKind, boxes: readonly PlacedBox[], canvas: { w: number; h: number } = ARRANGE_CANVAS): PlaceMove[] {
  if (boxes.length === 0) return [];
  const one = boxes.length === 1;
  const left = one ? 0 : Math.min(...boxes.map((b) => b.x));
  const right = one ? canvas.w : Math.max(...boxes.map((b) => b.x + b.w));
  const top = one ? 0 : Math.min(...boxes.map((b) => b.y));
  const bottom = one ? canvas.h : Math.max(...boxes.map((b) => b.y + b.h));
  const out: PlaceMove[] = [];
  for (const b of boxes) {
    let dx = 0;
    let dy = 0;
    if (kind === "left") dx = left - b.x;
    else if (kind === "centre") dx = (left + right) / 2 - (b.x + b.w / 2);
    else if (kind === "right") dx = right - (b.x + b.w);
    else if (kind === "top") dy = top - b.y;
    else if (kind === "middle") dy = (top + bottom) / 2 - (b.y + b.h / 2);
    else dy = bottom - (b.y + b.h);
    const m = { path: b.path, dx: Math.round(dx), dy: Math.round(dy) };
    if (m.dx !== 0 || m.dy !== 0) out.push(m);
  }
  return out;
}

/**
 * Distribute three or more boxes along an axis: the first and the last (by where they
 * start) stay, the ones between get equal gaps. Null for fewer than three. The moves
 * that change nothing are left out.
 */
export function distributeBoxes(axis: DistributeAxis, boxes: readonly PlacedBox[]): PlaceMove[] | null {
  if (boxes.length < 3) return null;
  const h = axis === "horizontal";
  const start = (b: CanvasBox) => (h ? b.x : b.y);
  const size = (b: CanvasBox) => (h ? b.w : b.h);
  const sorted = [...boxes].sort((a, b) => start(a) - start(b) || start(a) + size(a) / 2 - (start(b) + size(b) / 2));
  const first = start(sorted[0]!);
  const end = Math.max(...sorted.map((b) => start(b) + size(b)));
  const total = sorted.reduce((n, b) => n + size(b), 0);
  const gap = (end - first - total) / (sorted.length - 1);
  const out: PlaceMove[] = [];
  let at = first;
  for (const b of sorted) {
    const d = Math.round(at) - Math.round(start(b));
    if (d !== 0) out.push({ path: b.path, dx: h ? d : 0, dy: h ? 0 : d });
    at += size(b) + gap;
  }
  return out;
}

/** Where a dragged box snaps on one axis: its offset, and the line it met (an edge or
 *  a centre of the slide or of another part, or its own place). */
export interface AxisSnap {
  d: number;
  line: number;
}

/**
 * Where a dragged box snaps, axis by axis, or null on an axis where nothing is near.
 * `box` is where it was when the drag began, `d` how far the pointer has taken it, and
 * `moved` which axes the pointer has gone along (an axis it has not stays put).
 * `others` are the boxes of the slide's other parts: the box's edges and centre snap to
 * theirs and to `lines` (the canvas's edges and middle), its top-left corner to `home`
 * (its own place in the layout), whichever is nearest. The distance is `px` screen
 * pixels at the stage's `scale`, in canvas pixels that is `px / scale`. Self-contained:
 * the deck's page runs it too.
 */
export function snapBox(
  box: { x: number; y: number; w: number; h: number },
  d: { x: number; y: number },
  moved: { x: boolean; y: boolean },
  others: ReadonlyArray<{ x: number; y: number; w: number; h: number }>,
  o: { lines: { x: number[]; y: number[] }; home?: { x: number; y: number }; scale: number; px?: number },
): { x: AxisSnap | null; y: AxisSnap | null } {
  const tol = (o.px ?? 6) / (o.scale > 0 ? o.scale : 1);
  const axis = (h: boolean): AxisSnap | null => {
    if (!(h ? moved.x : moved.y)) return null;
    const by = h ? d.x : d.y;
    const start = (h ? box.x : box.y) + by;
    const size = h ? box.w : box.h;
    const lines: number[] = (h ? o.lines.x : o.lines.y).slice();
    for (const b of others) {
      const s = h ? b.x : b.y;
      const z = h ? b.w : b.h;
      lines.push(s, s + z / 2, s + z);
    }
    let best: { d: number; dist: number; line: number } | null = null;
    for (const e of [start, start + size / 2, start + size]) {
      for (const l of lines) {
        const dist = Math.abs(e - l);
        if (dist <= tol && (!best || dist < best.dist)) best = { d: by + (l - e), dist, line: l };
      }
    }
    const home = o.home ? (h ? o.home.x : o.home.y) : null;
    if (home !== null) {
      const dist = Math.abs(start - home);
      if (dist <= tol && (!best || dist < best.dist)) best = { d: by + (home - start), dist, line: home };
    }
    return best ? { d: Math.round(best.d), line: best.line } : null;
  };
  return { x: axis(true), y: axis(false) };
}
