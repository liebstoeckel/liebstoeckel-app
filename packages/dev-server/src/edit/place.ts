// Where an editor puts its bar over the stage: beside the part it edits, never over
// that part or the slide's heading. The page reports both boxes as fractions of
// its viewport (the stage the bar is placed in); the editor measures its bar. Pure
// and browser-safe, shared by the dashboard and the dev shell.

import type { EditBox } from "./messages";

export interface BarPlacement {
  /** Pixels from the stage's left and top edges. */
  left: number;
  top: number;
  /** Which side of the part the bar went to. */
  side: "above" | "below" | "right" | "left";
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Space between the part and the bar, in pixels: the frame's grip sits on the
 *  part's bottom edge, so below keeps more. */
const GAP_ABOVE = 8;
const GAP_BELOW = 16;
const GAP_SIDE = 12;

const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
const px = (b: EditBox, w: number, h: number): Rect => ({ x: b.x * w, y: b.y * h, w: b.w * w, h: b.h * h });

/**
 * The bar's place for a part: above it when there is room, else below, else to its
 * right or left, each kept inside the stage along the other axis, the first that
 * covers neither the part nor the heading. When every side covers one of them (a
 * part as large as the slide), the side that covers least, the part counting more.
 * `prefer`: the side the bar is on now, kept while it still fits, so a nudge does
 * not make it jump from above to below and back.
 */
export function placeBar(part: EditBox, bar: { w: number; h: number }, stage: { w: number; h: number }, heading?: EditBox | null, prefer?: BarPlacement["side"] | null): BarPlacement {
  const W = Math.max(1, stage.w);
  const H = Math.max(1, stage.h);
  const p = px(part, W, H);
  const head = heading ? px(heading, W, H) : null;
  const bw = Math.min(bar.w, W);
  const bh = Math.min(bar.h, H);
  const alongX = clamp(p.x, 0, W - bw);
  const alongY = clamp(p.y, 0, H - bh);
  const sides: Array<{ side: BarPlacement["side"]; x: number; y: number }> = [
    { side: "above", x: alongX, y: p.y - GAP_ABOVE - bh },
    { side: "below", x: alongX, y: p.y + p.h + GAP_BELOW },
    { side: "right", x: p.x + p.w + GAP_SIDE, y: alongY },
    { side: "left", x: p.x - GAP_SIDE - bw, y: alongY },
  ];
  if (prefer) sides.sort((a, b) => Number(b.side === prefer) - Number(a.side === prefer));
  let best: { side: BarPlacement["side"]; x: number; y: number; cost: number } | null = null;
  for (const s of sides) {
    const inside = s.x >= 0 && s.y >= 0 && s.x + bw <= W && s.y + bh <= H;
    // Kept on the stage: what it then covers decides.
    const x = clamp(s.x, 0, W - bw);
    const y = clamp(s.y, 0, H - bh);
    const r = { x, y, w: bw, h: bh };
    const cost = overlap(r, p) * 4 + (head ? overlap(r, head) : 0);
    if (inside && cost === 0) return { left: Math.round(x), top: Math.round(y), side: s.side };
    if (!best || cost < best.cost) best = { side: s.side, x, y, cost };
  }
  return { left: Math.round(best!.x), top: Math.round(best!.y), side: best!.side };
}

/** Whether two boxes (fractions of the stage) overlap at all. */
export function boxesOverlap(a: EditBox, b: EditBox): boolean {
  return overlap(a, b) > 0;
}
