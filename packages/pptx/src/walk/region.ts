// The fallback loop's choice of what to turn into a picture next. Pure, so it is tested on
// captured diffs without a browser or DeckCraft.
//
// A diff is a mask of the slide's differing pixels (1280x720). Each differing pixel belongs to
// the front-most leaf node whose frame holds it (in drawing order); a pixel that belongs to a
// picture is the picture's own drawing, which another picture cannot improve, so it is left
// out. The rest is counted per 16 px cell, and touching cells (8 neighbours) with at least a
// few differing pixels form a region. The region with the most differing pixels is the worst.
//
// The node to turn into a picture is the smallest native node (a text box, a shape or a group,
// at any depth) whose frame holds at least half of the worst region's differing pixels; when no
// node holds half, the node holding the most. Ties go to the smaller frame, then to the deeper
// node (a group's own shape before the group of the same size), then to the node drawn first. A region no native node touches (the backdrop) is passed over for the next one.
// When no region is left, the loop has nothing to turn and the slide falls to the floor: the
// whole slide as one picture.
//
// Deterministic: the same diff and the same nodes give the same step.

import type { Box, WalkNode, WalkPicture } from "./types";
import { textFrame } from "./drawingml";

export const W = 1280;
export const H = 720;
export const CELL = 16;
export const COLS = W / CELL;
export const ROWS = H / CELL;
/** A cell takes part in a region from this many differing pixels (a speck of anti-aliasing
 *  pixelmatch did not tolerate is not a region). */
export const MIN_CELL = 4;

/** A node with its place in the tree: the indices from the top-level list down. */
export interface Placed {
  path: number[];
  node: WalkNode;
  /** Its place in drawing order among all nodes (depth first). */
  order: number;
}

/** Every node with its path, depth first (a group before its children). */
export function placed(nodes: readonly WalkNode[]): Placed[] {
  const out: Placed[] = [];
  const visit = (list: readonly WalkNode[], at: number[]) =>
    list.forEach((n, k) => {
      out.push({ path: [...at, k], node: n, order: out.length });
      if (n.kind === "group") visit(n.children, [...at, k]);
    });
  visit(nodes, []);
  return out;
}

export function nodeAt(nodes: readonly WalkNode[], path: readonly number[]): WalkNode {
  let list = nodes;
  let n: WalkNode | undefined;
  for (const k of path) {
    n = list[k];
    if (!n) throw new Error(`no node at ${path.join(".")}`);
    list = n.kind === "group" ? n.children : [];
  }
  if (!n) throw new Error("an empty path");
  return n;
}

/** Where a node draws on the slide: a text box's frame in the file (with its slack), a
 *  shape's with half its stroke, a group's or a picture's frame. */
export function drawnFrame(n: WalkNode): Box {
  if (n.kind === "text") {
    const f = textFrame(n);
    return { x: f.x - 2, y: f.y - 2, w: f.w + 4, h: f.h + 4 };
  }
  if (n.kind === "shape") {
    const d = n.stroke.kind === "none" ? 0 : n.weight / 2;
    return { x: n.frame.x - d, y: n.frame.y - d, w: n.frame.w + 2 * d, h: n.frame.h + 2 * d };
  }
  return n.frame;
}

/** The differing pixels of a pixelmatch diff picture (its diff colour, pure red; masked or
 *  equal pixels are a faded grey, tolerated anti-aliasing yellow). */
export function diffMask(diff: { data: Uint8Array | Buffer; width: number; height: number }): Uint8Array {
  const out = new Uint8Array(W * H);
  const w = Math.min(W, diff.width);
  const h = Math.min(H, diff.height);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = (y * diff.width + x) * 4;
      if (diff.data[at] === 255 && diff.data[at + 1] === 0 && diff.data[at + 2] === 0) out[y * W + x] = 1;
    }
  }
  return out;
}

const clampBox = (b: Box) => {
  const x0 = Math.max(0, Math.min(W, Math.floor(b.x)));
  const y0 = Math.max(0, Math.min(H, Math.floor(b.y)));
  const x1 = Math.max(x0, Math.min(W, Math.ceil(b.x + b.w)));
  const y1 = Math.max(y0, Math.min(H, Math.ceil(b.y + b.h)));
  return { x0, y0, x1, y1 };
};

/** The differing pixels that do not belong to a picture: each pixel goes to the front-most
 *  leaf whose frame holds it. */
export function nativeDiff(mask: Uint8Array, nodes: readonly WalkNode[]): Uint8Array {
  const leaves = placed(nodes).filter((p) => p.node.kind !== "group");
  // Painted in drawing order: 1 where the front-most leaf is a picture, 0 where it is native.
  const pic = new Uint8Array(W * H);
  for (const p of leaves) {
    const { x0, y0, x1, y1 } = clampBox(drawnFrame(p.node));
    const v = p.node.kind === "picture" ? 1 : 0;
    for (let y = y0; y < y1; y++) pic.fill(v, y * W + x0, y * W + x1);
  }
  const out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = mask[i]! && !pic[i] ? 1 : 0;
  return out;
}

/** Differing pixels per cell (COLS x ROWS). */
export function cellCounts(mask: Uint8Array): number[] {
  const out = new Array<number>(COLS * ROWS).fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mask[y * W + x]) out[Math.floor(y / CELL) * COLS + Math.floor(x / CELL)]!++;
  return out;
}

export interface Region {
  /** The cells (indices into the COLS x ROWS grid), ascending. */
  cells: number[];
  /** Differing pixels in them. */
  sum: number;
  box: Box;
}

/** Touching cells with at least MIN_CELL differing pixels, the worst first (ties: the one
 *  that starts higher up, then further left). */
export function regions(cells: readonly number[]): Region[] {
  const seen = new Uint8Array(cells.length);
  const out: Region[] = [];
  for (let start = 0; start < cells.length; start++) {
    if (seen[start] || cells[start]! < MIN_CELL) continue;
    const members: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const at = stack.pop()!;
      members.push(at);
      const cx = at % COLS;
      const cy = Math.floor(at / COLS);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
          const k = ny * COLS + nx;
          if (seen[k] || cells[k]! < MIN_CELL) continue;
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    members.sort((a, b) => a - b);
    const xs = members.map((c) => c % COLS);
    const ys = members.map((c) => Math.floor(c / COLS));
    const x0 = Math.min(...xs) * CELL;
    const y0 = Math.min(...ys) * CELL;
    out.push({ cells: members, sum: members.reduce((s, c) => s + cells[c]!, 0), box: { x: x0, y: y0, w: (Math.max(...xs) + 1) * CELL - x0, h: (Math.max(...ys) + 1) * CELL - y0 } });
  }
  return out.sort((a, b) => b.sum - a.sum || a.cells[0]! - b.cells[0]!);
}

/** Sums of a mask over rectangles in constant time. */
export function integral(mask: Uint8Array): (b: { x0: number; y0: number; x1: number; y1: number }) => number {
  const S = new Uint32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += mask[y * W + x]!;
      S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1]! + row;
    }
  }
  return ({ x0, y0, x1, y1 }) => (x1 <= x0 || y1 <= y0 ? 0 : S[y1 * (W + 1) + x1]! - S[y0 * (W + 1) + x1]! - S[y1 * (W + 1) + x0]! + S[y0 * (W + 1) + x0]!);
}

export interface Step {
  path: number[];
  kind: WalkNode["kind"];
  el: number;
  region: Box;
  /** Differing pixels in the region, and how many of them the node's frame holds. */
  regionPixels: number;
  covered: number;
}

/** The next node to turn into a picture, or null when no native node touches a region. */
export function chooseStep(nodes: readonly WalkNode[], mask: Uint8Array): Step | null {
  const native = nativeDiff(mask, nodes);
  const sum = integral(native);
  const candidates = placed(nodes)
    .filter((p) => p.node.kind !== "picture")
    .map((p) => {
      const f = clampBox(drawnFrame(p.node));
      return { ...p, f, area: (f.x1 - f.x0) * (f.y1 - f.y0) };
    })
    .filter((c) => c.area > 0);
  for (const region of regions(cellCounts(native))) {
    const cover = (f: { x0: number; y0: number; x1: number; y1: number }) => {
      let n = 0;
      for (const c of region.cells) {
        const cx = (c % COLS) * CELL;
        const cy = Math.floor(c / COLS) * CELL;
        n += sum({ x0: Math.max(f.x0, cx), y0: Math.max(f.y0, cy), x1: Math.min(f.x1, cx + CELL), y1: Math.min(f.y1, cy + CELL) });
      }
      return n;
    };
    const scored = candidates.map((c) => ({ ...c, covered: cover(c.f) })).filter((c) => c.covered > 0);
    if (!scored.length) continue;
    const half = scored.filter((c) => 2 * c.covered >= region.sum);
    const finer = (a: (typeof scored)[number], b: (typeof scored)[number]) => a.area - b.area || b.path.length - a.path.length || a.order - b.order;
    const pick = half.length ? half.sort(finer)[0]! : scored.sort((a, b) => b.covered - a.covered || finer(a, b))[0]!;
    return { path: pick.path, kind: pick.node.kind, el: pick.node.el, region: region.box, regionPixels: region.sum, covered: pick.covered };
  }
  return null;
}

/** What a node becomes as a picture: which element the browser draws alone, and how much of
 *  it. `tree`: the element with all below it; `own`: its own box only (its words and children
 *  left out); `text`: its words alone (the element and the inline elements its words flow
 *  through, without their fills, borders or shadows). */
export interface PictureAsk {
  el: number;
  scope: "tree" | "own" | "text";
  frame: Box;
  /** For `text`: the elements its words flow through. */
  flow?: number[];
}

/** The nodes with the one at `path` replaced by `picture`. A shape's siblings drawn by the
 *  same element (a box's border sides, a code pill's lines) go with it: the picture of the
 *  element's own box holds them all. Returns the new tree and the paths' nodes it replaced. */
export function replaceWithPicture(nodes: readonly WalkNode[], path: readonly number[], picture: WalkPicture): { nodes: WalkNode[]; replaced: WalkNode[] } {
  const replaced: WalkNode[] = [];
  const swap = (list: readonly WalkNode[], at: readonly number[]): WalkNode[] => {
    const [k, ...rest] = at as [number, ...number[]];
    if (rest.length) return list.map((n, j) => (j === k && n.kind === "group" ? { ...n, children: swap(n.children, rest) } : n));
    const target = list[k]!;
    const out: WalkNode[] = [];
    list.forEach((n, j) => {
      if (j === k) {
        replaced.push(n);
        out.push(picture);
      } else if (target.kind === "shape" && n.kind === "shape" && n.el === target.el) replaced.push(n);
      else out.push(n);
    });
    return out;
  };
  return { nodes: swap(nodes, path), replaced };
}

/** Grow a box by `d` on every side, clamped to the slide on whole pixels. */
export function pictureFrame(b: Box, d: number): Box {
  const { x0, y0, x1, y1 } = clampBox({ x: b.x - d, y: b.y - d, w: b.w + 2 * d, h: b.h + 2 * d });
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The picture a node at `path` becomes: what to ask the browser to draw. Shapes drawn by the
 *  same element share one picture of its own box (`sameEl`: their frames). */
export function askFor(n: WalkNode, opts: { flow?: (el: number) => number[]; inSvg?: (el: number) => boolean; sameEl?: readonly Box[] } = {}): PictureAsk {
  if (n.kind === "group") return { el: n.el, scope: "tree", frame: pictureFrame(n.frame, 2) };
  if (n.kind === "picture") return { el: n.el, scope: n.scope, frame: n.frame };
  if (n.kind === "text") {
    const f = drawnFrame(n);
    return { el: n.el, scope: "text", frame: pictureFrame(f, Math.ceil(n.size * 0.15)), flow: opts.flow?.(n.el) ?? [] };
  }
  // A shape of an SVG element is that element drawn alone; any other shape is its element's own box.
  const frames = [drawnFrame(n), ...(opts.sameEl ?? [])];
  const x = Math.min(...frames.map((f) => f.x));
  const y = Math.min(...frames.map((f) => f.y));
  const u = { x, y, w: Math.max(...frames.map((f) => f.x + f.w)) - x, h: Math.max(...frames.map((f) => f.y + f.h)) - y };
  return { el: n.el, scope: opts.inSvg?.(n.el) ? "tree" : "own", frame: pictureFrame(u, 1) };
}
