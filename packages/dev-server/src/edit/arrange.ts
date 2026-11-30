// Lining parts up: Align and Distribute for a selection, and the guides a drag snaps
// to. Everything here is geometry on boxes in canvas pixels (the 1280x720 slide, top
// left at 0,0); what a result writes into the source is the model's (a `set` on a
// layer item, an `override` offset on a layout part), and the numbers are clamped
// there as always.
//
// `snapBox`, `snapEdges` and `freeSpot` also run in the deck's page as they are (their
// source is inlined into it, beside the key functions), so they use nothing from around
// them.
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
 *  a centre of the slide or of another part, or its own place). `gaps`: it met an equal
 *  gap instead, and these are the gaps that are equal now (from, to along the axis, at
 *  `across` on the other axis), for the page to mark. */
export interface AxisSnap {
  d: number;
  line: number;
  gaps?: Array<{ from: number; to: number; across: number }>;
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
    // Equal gaps: the parts beside it in its row (or column) and the gaps between them;
    // the box lands where its gap to a neighbour is one of those, or halfway between two.
    const cs = (h ? box.y + d.y : box.x + d.x);
    const cz = h ? box.h : box.w;
    const row = others.filter((b) => {
      const s = h ? b.y : b.x;
      const z = h ? b.h : b.w;
      return s < cs + cz && s + z > cs;
    }).map((b) => ({ s: h ? b.x : b.y, e: (h ? b.x : b.y) + (h ? b.w : b.h), c0: h ? b.y : b.x, c1: (h ? b.y : b.x) + (h ? b.h : b.w) })).sort((a, b) => a.s - b.s);
    let gapBest: { d: number; dist: number; line: number; gaps: Array<{ from: number; to: number; across: number }> } | null = null;
    if (row.length >= 1) {
      const across = (a: { c0: number; c1: number }) => (Math.max(a.c0, cs) + Math.min(a.c1, cs + cz)) / 2;
      const pairs: Array<{ from: number; to: number; across: number }> = [];
      for (let i = 0; i + 1 < row.length; i++) {
        const a = row[i]!;
        const b = row[i + 1]!;
        if (b.s - a.e >= 1) pairs.push({ from: a.e, to: b.s, across: (across(a) + across(b)) / 2 });
      }
      const prev = row.filter((b) => b.e <= start + tol).sort((a, b) => b.e - a.e)[0];
      const next = row.filter((b) => b.s >= start + size - tol).sort((a, b) => a.s - b.s)[0];
      const consider = (at: number, mine: Array<{ from: number; to: number; across: number }>) => {
        const dist = Math.abs(at - start);
        if (dist <= tol && (!gapBest || dist < gapBest.dist)) gapBest = { d: by + (at - start), dist, line: at, gaps: mine };
      };
      for (const g of pairs) {
        const len = g.to - g.from;
        if (prev) consider(prev.e + len, [g, { from: prev.e, to: prev.e + len, across: across(prev) }]);
        if (next) consider(next.s - len - size, [g, { from: next.s - len, to: next.s, across: across(next) }]);
      }
      if (prev && next && next.s - prev.e > size + 2) {
        const at = (prev.e + next.s - size) / 2;
        const len = at - prev.e;
        consider(at, [{ from: prev.e, to: at, across: across(prev) }, { from: at + size, to: at + size + len, across: across(next) }]);
      }
    }
    const g = gapBest as { d: number; dist: number; line: number; gaps: Array<{ from: number; to: number; across: number }> } | null;
    if (g && (!best || g.dist < best.dist)) return { d: Math.round(g.d), line: g.line, gaps: g.gaps.map((x) => ({ from: Math.round(x.from), to: Math.round(x.to), across: Math.round(x.across) })) };
    return best ? { d: Math.round(best.d), line: best.line } : null;
  };
  return { x: axis(true), y: axis(false) };
}

/**
 * Where the edges a resize pulls snap: `edges` are where the pulled vertical edge (`x`)
 * and horizontal edge (`y`) are now, in canvas pixels (left out: that axis is not
 * pulled). Each snaps to the nearest edge or centre of `others` or of `lines` (the
 * canvas's edges and middle) within `px` screen pixels at `scale`. Returns how far each
 * edge moves and the line it met, or null where nothing is near. Self-contained: the
 * deck's page runs it too.
 */
export function snapEdges(
  edges: { x?: number; y?: number },
  others: ReadonlyArray<{ x: number; y: number; w: number; h: number }>,
  o: { lines: { x: number[]; y: number[] }; scale: number; px?: number },
): { x: AxisSnap | null; y: AxisSnap | null } {
  const tol = (o.px ?? 6) / (o.scale > 0 ? o.scale : 1);
  const axis = (h: boolean): AxisSnap | null => {
    const e = h ? edges.x : edges.y;
    if (typeof e !== "number" || !Number.isFinite(e)) return null;
    const lines: number[] = (h ? o.lines.x : o.lines.y).slice();
    for (const b of others) {
      const s = h ? b.x : b.y;
      const z = h ? b.w : b.h;
      lines.push(s, s + z / 2, s + z);
    }
    let best: { d: number; dist: number; line: number } | null = null;
    for (const l of lines) {
      const dist = Math.abs(e - l);
      if (dist <= tol && (!best || dist < best.dist)) best = { d: l - e, dist, line: l };
    }
    return best ? { d: Math.round(best.d), line: best.line } : null;
  };
  return { x: axis(true), y: axis(false) };
}

/**
 * Where a new item of `size` goes when nothing says where: the first free spot beside
 * the slide's content (`boxes`, canvas pixels), reading from the top left, at least
 * `gap` from every box and `margin` from the canvas's edges, on a grid of `step`; the
 * spot nearest to the content wins, then the one higher up, then the one further left.
 * The middle of the slide when nothing is on it or nothing is free. Self-contained: the
 * deck's page runs it too.
 */
export function freeSpot(
  size: { w: number; h: number },
  boxes: ReadonlyArray<{ x: number; y: number; w: number; h: number }>,
  o: { canvas?: { w: number; h: number }; margin?: number; gap?: number; step?: number } = {},
): { x: number; y: number } {
  const cw = o.canvas?.w ?? 1280;
  const ch = o.canvas?.h ?? 720;
  const margin = o.margin ?? 40;
  const gap = o.gap ?? 24;
  const step = o.step ?? 8;
  const w = Math.max(1, Math.round(size.w));
  const h = Math.max(1, Math.round(size.h));
  const centre = { x: Math.round((cw - w) / 2), y: Math.round((ch - h) / 2) };
  const shown = boxes.filter((b) => b.w >= 1 && b.h >= 1 && b.x < cw && b.y < ch && b.x + b.w > 0 && b.y + b.h > 0).slice(0, 200);
  if (shown.length === 0) return centre;
  let best: { x: number; y: number; dist: number } | null = null;
  for (let y = margin; y + h <= ch - margin; y += step) {
    for (let x = margin; x + w <= cw - margin; x += step) {
      let dist = Infinity;
      let free = true;
      for (const b of shown) {
        // How far apart the two boxes are (0 where they touch or overlap).
        const dx = Math.max(b.x - (x + w), x - (b.x + b.w), 0);
        const dy = Math.max(b.y - (y + h), y - (b.y + b.h), 0);
        const d = Math.hypot(dx, dy);
        if (d < gap) {
          free = false;
          break;
        }
        if (d < dist) dist = d;
      }
      if (!free) continue;
      // Rounded to the grid, so a spot a pixel nearer does not beat one higher up.
      const near = Math.round(dist / step);
      if (!best || near < best.dist) best = { x, y, dist: near };
    }
  }
  return best ? { x: best.x, y: best.y } : centre;
}

/**
 * Where a new item placed with the placing cursor goes, kept whole on the canvas. A
 * click puts the item's top-left corner at the point, moved in just as far as its own
 * size needs to fit on the slide; a box drawn past the slide's edges is cut back to
 * them (one drawn wholly off the slide goes as a click would); a line keeps both ends
 * on the slide. `drawn`: the size the person drew (a line's: how far its other end
 * is), null for a click. Self-contained: the deck's page runs it too.
 */
export function placeOnCanvas(
  at: { x: number; y: number },
  own: { w: number; h: number },
  drawn: { w: number; h: number } | null,
  line: boolean,
  canvas: { w: number; h: number } = { w: 1280, h: 720 },
): { at: { x: number; y: number }; size?: { w: number; h: number } } {
  const cw = canvas.w;
  const ch = canvas.h;
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(Math.max(v, lo), Math.max(lo, hi)));
  if (drawn && line) {
    const x = clamp(at.x, 0, cw);
    const y = clamp(at.y, 0, ch);
    return { at: { x, y }, size: { w: clamp(at.x + drawn.w, 0, cw) - x, h: clamp(at.y + drawn.h, 0, ch) - y } };
  }
  if (drawn) {
    const x = clamp(at.x, 0, cw);
    const y = clamp(at.y, 0, ch);
    const w = clamp(at.x + drawn.w, 0, cw) - x;
    const h = clamp(at.y + drawn.h, 0, ch) - y;
    if (w >= 8 && h >= 8) return { at: { x, y }, size: { w, h } };
  }
  // A line placed by a click runs to the right of the point at its own length.
  const w = Math.min(Math.max(0, own.w), cw);
  const h = line ? 0 : Math.min(Math.max(0, own.h), ch);
  return { at: { x: clamp(at.x, 0, cw - w), y: clamp(at.y, 0, ch - h) } };
}
