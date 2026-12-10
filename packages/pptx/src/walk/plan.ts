// The walk's plan: a captured slide as walk nodes in drawing order. Pure, so it is tested
// from captured fixtures.
//
//   text      one text box per block (an element laid out as a box whose inline content
//             holds words), paragraphs and runs from its text nodes; a list whose items are
//             plain rows is one box with a paragraph per item and its bullet
//   shapes    an element's own box (fill, gradient, border, corners) as a rectangle, a
//             rounded rectangle or an ellipse; an inline element's fill (a code pill) as a
//             shape per line; a simple SVG's primitives as custom geometry, one group
//   pictures  what the format cannot hold, as a picture of that element alone at its place:
//             every chart, an SVG beyond the simple set, img/canvas/video, filters, blend
//             modes, masks, clipping, gradient text, text shadows and turned or scaled
//             elements (with all below them), shadows, picture backgrounds, uneven corners
//             and dashed borders (the element's own box only)
//   groups    an element with a shape of its own and something drawn inside it (a card and
//             its words) is one group
//
// What the walk leaves to the browser's own picture: `backdrop-filter` is drawn as the
// element's fill alone (the blur of what lies behind is not in the file).

import type { Box, CapEl, Capture, Generic, Paint, WalkGroup, WalkNode, WalkParagraph, WalkPicture, WalkShape, WalkText } from "./types";
import { bleedOf, borderOf, parseColor, parseGradient, radiusPx, translatesOnly } from "./css";
import { alignOf, runsOf, sameLine, type InlinePiece } from "./text";
import { bounds, primitive, scaleOf, transform, type Cmd } from "./svg";

export const SLIDE = { w: 1280, h: 720 } as const;

/** Classes that mark an SVG as a chart (a chart library's own, or a chart's parts). */
const CHART_CLASS = /\b(visx-|recharts|chart|axis|tick|plot|series|legend|grid|bar|line-?path|area)/;
/** SVG elements the walk draws as shapes, and those that draw nothing themselves. */
const SVG_DRAWN = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path"]);
const SVG_QUIET = new Set(["g", "defs", "lineargradient", "radialgradient", "stop", "title", "desc"]);
/** List markers the format draws as a bullet character. */
const LIST_CHAR: Record<string, string> = { disc: "•", circle: "◦", square: "▪" };

interface Ctx {
  cap: Capture;
  kids: number[][];
  /** The product of every opacity from the element up to the frame. */
  alpha: number[];
  /** Whether an element lays out as a box (else it is part of its block's inline flow). */
  box: boolean[];
  /** Inline pieces by the block they flow in. */
  flow: Map<number, InlinePiece[]>;
  /** Inline elements with a fill, by the block they flow in. */
  inlineFills: Map<number, number[]>;
  inSvg: boolean[];
}

const round = (v: number) => Math.round(v * 100) / 100;
const union = (boxes: readonly Box[]): Box => {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
};
const grow = (b: Box, d: number): Box => ({ x: b.x - d, y: b.y - d, w: b.w + 2 * d, h: b.h + 2 * d });
/** A box clamped to the slide, its edges on whole pixels (outward). */
export function onSlide(b: Box): Box {
  const x0 = Math.max(0, Math.floor(b.x));
  const y0 = Math.max(0, Math.floor(b.y));
  const x1 = Math.min(SLIDE.w, Math.ceil(b.x + b.w));
  const y1 = Math.min(SLIDE.h, Math.ceil(b.y + b.h));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

function context(cap: Capture): Ctx {
  const n = cap.els.length;
  const kids: number[][] = Array.from({ length: n }, () => []);
  for (const el of cap.els) if (el.parent !== null) kids[el.parent]!.push(el.i);
  const alpha = new Array<number>(n).fill(1);
  const inSvg = new Array<boolean>(n).fill(false);
  for (const el of cap.els) {
    alpha[el.i] = (el.parent !== null ? alpha[el.parent]! : 1) * el.opacity;
    inSvg[el.i] = el.parent !== null && (inSvg[el.parent]! || cap.els[el.parent]!.tag === "svg");
  }
  // Boxes: anything not inline. An inline-block holding only inline content (a key cap, a
  // badge) flows with its words.
  const box = new Array<boolean>(n).fill(false);
  const hasBoxBelow = new Array<boolean>(n).fill(false);
  for (let i = n - 1; i >= 0; i--) {
    const el = cap.els[i]!;
    const inline = el.display === "inline" || el.display === "contents" || (/^inline-(block|flex|grid)$/.test(el.display) && !hasBoxBelow[i] && el.tag !== "svg" && !el.replaced);
    box[i] = i === 0 || el.tag === "svg" || !!el.replaced || inSvg[i]! || !inline;
    if (el.parent !== null && (box[i] || hasBoxBelow[i])) hasBoxBelow[el.parent] = true;
  }
  const blockOf = (i: number): number => {
    let at = i;
    while (!box[at]) at = cap.els[at]!.parent!;
    return at;
  };
  const hrefOf = (i: number, block: number): string | undefined => {
    for (let at: number | null = i; at !== null && at !== block; at = cap.els[at]!.parent) if (cap.els[at]!.href) return cap.els[at]!.href;
    return undefined;
  };
  const flow = new Map<number, InlinePiece[]>();
  for (const item of cap.inline) {
    if (inSvg[item.el] || cap.els[item.el]!.tag === "svg") continue;
    const block = blockOf(item.el);
    const list = flow.get(block) ?? [];
    if (item.kind === "br") list.push({ kind: "br" });
    else {
      const href = hrefOf(item.el, block);
      list.push({ kind: "text", segs: item.segs, style: item.style, ...(href ? { href } : {}) });
    }
    flow.set(block, list);
  }
  const inlineFills = new Map<number, number[]>();
  for (const el of cap.els) {
    if (box[el.i] || !el.visible) continue;
    const fill = parseColor(el.bg);
    if (!fill || fill.alpha === 0 || !el.rects.length) continue;
    const block = blockOf(el.i);
    inlineFills.set(block, [...(inlineFills.get(block) ?? []), el.i]);
  }
  return { cap, kids, alpha, box, flow, inlineFills, inSvg };
}

/** Every element below `i` (not `i` itself). */
function below(c: Ctx, i: number): number[] {
  const out: number[] = [];
  const stack = [...c.kids[i]!];
  while (stack.length) {
    const at = stack.pop()!;
    out.push(at);
    stack.push(...c.kids[at]!);
  }
  return out.sort((a, b) => a - b);
}

/** The reason an SVG is a chart, or null. */
export function chartReason(c: Ctx, i: number): string | null {
  const all = [i, ...below(c, i)].map((k) => c.cap.els[k]!);
  if (all.some((e) => CHART_CLASS.test(e.cls))) return "chart";
  for (let at = c.cap.els[i]!.parent; at !== null && at !== 0; at = c.cap.els[at]!.parent) if (/\bchart\b/.test(c.cap.els[at]!.cls)) return "chart";
  const texts = all.filter((e) => e.tag === "text").length;
  const marks = all.filter((e) => SVG_DRAWN.has(e.tag)).length;
  if (texts >= 2 && marks >= 3) return "chart";
  return null;
}

/** Why an SVG is more than simple primitives, or null when every element is one. */
function svgBeyond(c: Ctx, i: number): string | null {
  for (const k of below(c, i)) {
    const e = c.cap.els[k]!;
    if (!SVG_DRAWN.has(e.tag) && !SVG_QUIET.has(e.tag)) return `svg-${e.tag}`;
    if (e.svg?.extras.length) return `svg-${e.svg.extras[0]}`;
    if (SVG_DRAWN.has(e.tag) && e.svg) {
      if (svgPaint(e, e.svg.fill, e.svg.fillOpacity, 1) === null || svgPaint(e, e.svg.stroke, e.svg.strokeOpacity, 1) === null) return "svg-paint";
      if (!primitive(e.tag, e.svg.attrs)) return "svg-geometry";
    }
  }
  return null;
}

/** An SVG paint (`none`, a colour, `url(#gradient)`) as the format's; null when beyond it. */
function svgPaint(e: CapEl, paint: string, opacity: number, alpha: number): Paint | null {
  if (!paint || paint === "none") return { kind: "none" };
  if (paint.startsWith("url(")) {
    const g = e.svg?.gradient;
    if (!g || g.transformed || g.units !== "objectBoundingBox" || g.stops.length < 2) return null;
    const stops = g.stops.map((s) => {
      const col = parseColor(s.color);
      return col ? { pos: Math.min(1, Math.max(0, s.offset)), color: col.hex, alpha: round(col.alpha * s.opacity * opacity * alpha) } : null;
    });
    if (stops.some((s) => !s)) return null;
    const st = stops as Array<{ pos: number; color: string; alpha: number }>;
    if (g.kind === "linear") {
      const n = (k: string, d: number) => (g.attrs[k] === undefined ? d : g.attrs[k]!.endsWith("%") ? parseFloat(g.attrs[k]!) / 100 : parseFloat(g.attrs[k]!));
      const angle = (Math.atan2(n("y2", 0) - n("y1", 0), n("x2", 1) - n("x1", 0)) * 180) / Math.PI;
      return { kind: "linear", angle: round(((angle % 360) + 360) % 360), stops: st };
    }
    const n = (k: string) => (g.attrs[k] === undefined ? 0.5 : g.attrs[k]!.endsWith("%") ? parseFloat(g.attrs[k]!) / 100 : parseFloat(g.attrs[k]!));
    return { kind: "radial", cx: n("cx"), cy: n("cy"), stops: st };
  }
  const col = parseColor(paint);
  if (!col) return null;
  if (col.alpha * opacity * alpha === 0) return { kind: "none" };
  return { kind: "solid", color: col.hex, alpha: round(col.alpha * opacity * alpha) };
}

/** A simple SVG's drawn primitives as shapes, in drawing order. */
function svgShapes(c: Ctx, i: number): WalkShape[] {
  const out: WalkShape[] = [];
  for (const k of below(c, i)) {
    const e = c.cap.els[k]!;
    if (!SVG_DRAWN.has(e.tag) || !e.svg || !e.visible) continue;
    const local = primitive(e.tag, e.svg.attrs)!;
    const cmds = transform(local, e.svg.ctm);
    const b = bounds(cmds);
    const frame = { x: round(b.x), y: round(b.y), w: round(Math.max(b.w, 0.01)), h: round(Math.max(b.h, 0.01)) };
    const rel: Cmd[] = cmds.map((m) => (m.op === "Z" ? m : { op: m.op, p: m.p.map((v, j) => round(v - (j % 2 ? frame.y : frame.x))) } as Cmd));
    const fill = e.tag === "line" || e.tag === "polyline" ? { kind: "none" as const } : svgPaint(e, e.svg.fill, e.svg.fillOpacity, c.alpha[k]!)!;
    const stroke = svgPaint(e, e.svg.stroke, e.svg.strokeOpacity, c.alpha[k]!)!;
    if (fill.kind === "none" && stroke.kind === "none") continue;
    out.push({ kind: "shape", el: k, frame, geom: { kind: "path", cmds: rel }, fill, stroke, weight: round(e.svg.strokeWidth * scaleOf(e.svg.ctm)) });
  }
  return out;
}

/** Why an element is drawn as a picture with everything below it, or null. */
function treeReason(c: Ctx, el: CapEl): string | null {
  if (el.replaced) return `replaced:${el.tag}`;
  if (el.filter !== "none") return "filter";
  if (el.blend !== "normal") return "blend";
  if (el.mask !== "none") return "mask";
  if (el.clip !== "none") return "clip-path";
  if (el.bgClip === "text") return "gradient-text";
  if (!translatesOnly(el.transform)) return "transform";
  if (el.textShadow !== "none" && c.flow.has(el.i)) return "text-shadow";
  return null;
}

/** An element's whole drawing as a picture: its box, all below it, and what draws beyond. */
function treePicture(c: Ctx, i: number, why: string): WalkPicture {
  const all = [i, ...below(c, i)].map((k) => c.cap.els[k]!).filter((e) => e.visible && e.box.w > 0 && e.box.h > 0);
  const bleed = Math.max(0, ...all.map((e) => bleedOf(e.shadow, e.filter)));
  const el = c.cap.els[i]!;
  // An element that clips what overflows it draws nothing beyond its box (but its shadow).
  const extent = /hidden|clip/.test(el.overflow) ? el.box : union(all.length ? all.map((e) => e.box) : [el.box]);
  return { kind: "picture", el: i, frame: onSlide(grow(extent, bleed)), scope: "tree", why };
}

/** An element's own box as shapes; an own picture when its box is beyond them; [] for none. */
function ownNodes(c: Ctx, i: number): Array<WalkShape | WalkPicture> {
  const el = c.cap.els[i]!;
  if (el.box.w <= 0 || el.box.h <= 0) return [];
  const a = c.alpha[i]!;
  const bg = parseColor(el.bg);
  const hasBg = !!bg && bg.alpha * a > 0;
  const image = el.bgImage && el.bgImage !== "none" ? el.bgImage : null;
  const border = borderOf(el.border);
  const shadow = el.shadow && el.shadow !== "none";
  if (!hasBg && !image && border === "none" && !shadow) return [];
  const own = (why: string): WalkPicture[] => [{ kind: "picture", el: i, frame: onSlide(grow(el.box, bleedOf(el.shadow, "none"))), scope: "own", why }];
  if (shadow) return own("shadow");
  if (border === null) return own("border");
  let fill: Paint = hasBg ? { kind: "solid", color: bg!.hex, alpha: round(bg!.alpha * a) } : { kind: "none" };
  if (image) {
    const g = parseGradient(image, el.box.w, el.box.h);
    if (!g || hasBg) return own("background-image");
    fill = g.kind === "linear" || g.kind === "radial" ? { ...g, stops: g.stops.map((s) => ({ ...s, alpha: round(s.alpha * a) })) } : g;
  }
  const radii = el.radius.map((r) => radiusPx(r, el.box.w, el.box.h));
  if (radii.some((r) => r === null) || radii.some((r) => Math.abs(r! - radii[0]!) > 0.5)) return own("radius");
  const r = Math.min(radii[0]!, Math.min(el.box.w, el.box.h) / 2);
  if (border === "sides") {
    if (r > 0.5) return own("border");
    const out: WalkShape[] = [];
    if (fill.kind !== "none") out.push({ kind: "shape", el: i, frame: el.box, geom: { kind: "rect" }, fill, stroke: { kind: "none" }, weight: 0 });
    const [t, rt, b, l] = el.border;
    const bar = (s: typeof t, frame: Box) => {
      const col = parseColor(s.color);
      if (s.w > 0 && col && col.alpha > 0 && s.style === "solid") out.push({ kind: "shape", el: i, frame, geom: { kind: "rect" }, fill: { kind: "solid", color: col.hex, alpha: round(col.alpha * a) }, stroke: { kind: "none" }, weight: 0 });
    };
    const bx = el.box;
    bar(t, { x: bx.x, y: bx.y, w: bx.w, h: t.w });
    bar(rt, { x: bx.x + bx.w - rt.w, y: bx.y, w: rt.w, h: bx.h });
    bar(b, { x: bx.x, y: bx.y + bx.h - b.w, w: bx.w, h: b.w });
    bar(l, { x: bx.x, y: bx.y, w: l.w, h: bx.h });
    return out;
  }
  // A stroke is drawn on the outline's middle; CSS draws a border inside the box.
  const bw = border === "none" ? 0 : border.w;
  const frame = { x: round(el.box.x + bw / 2), y: round(el.box.y + bw / 2), w: round(el.box.w - bw), h: round(el.box.h - bw) };
  const rr = Math.max(0, r - bw / 2);
  const geom: WalkShape["geom"] = rr >= Math.min(frame.w, frame.h) / 2 - 0.5 && Math.abs(frame.w - frame.h) < 1 ? { kind: "ellipse" } : rr > 0.25 ? { kind: "roundRect", radius: round(rr) } : { kind: "rect" };
  const stroke: Paint = border === "none" ? { kind: "none" } : { kind: "solid", color: border.color.hex, alpha: round(border.color.alpha * a) };
  return [{ kind: "shape", el: i, frame, geom, fill, stroke, weight: bw }];
}

/** The fills of inline elements flowing in a block (a code pill), one shape per line. */
function inlineFillShapes(c: Ctx, block: number): WalkShape[] {
  const out: WalkShape[] = [];
  for (const k of c.inlineFills.get(block) ?? []) {
    const el = c.cap.els[k]!;
    const bg = parseColor(el.bg)!;
    const r = radiusPx(el.radius[0], el.rects[0]!.w, el.rects[0]!.h) ?? 0;
    for (const rect of el.rects) {
      const rr = Math.min(r, rect.w / 2, rect.h / 2);
      out.push({ kind: "shape", el: k, frame: rect, geom: rr > 0.25 ? { kind: "roundRect", radius: round(rr) } : { kind: "rect" }, fill: { kind: "solid", color: bg.hex, alpha: round(bg.alpha * c.alpha[k]!) }, stroke: { kind: "none" }, weight: 0 });
    }
  }
  return out;
}

/** The boxes of the lines the pieces sit on, top to bottom (each the union of its pieces). */
export function lineBoxes(pieces: readonly InlinePiece[]): Box[] {
  const out: Box[] = [];
  for (const p of pieces) {
    if (p.kind !== "text") continue;
    for (const s of p.segs) {
      if (!s.box || !s.text.trim()) continue;
      const last = out[out.length - 1];
      if (last && sameLine(last, s.box)) out[out.length - 1] = union([last, s.box]);
      else out.push(s.box);
    }
  }
  return out;
}

/** Where a block's words sit: across its lines, from the first line box's top to the last
 *  one's bottom (a line box is the line height, centred on the glyphs' box). */
export function wordsFrame(lines: readonly Box[], lineHeight: number): Box {
  const u = union(lines);
  const first = lines[0]!;
  const last = lines[lines.length - 1]!;
  const lead = (b: Box) => (lineHeight > 0 ? (lineHeight - b.h) / 2 : 0);
  const top = first.y - lead(first);
  const bottom = last.y + last.h + lead(last);
  return { x: round(u.x), y: round(top), w: round(u.w), h: round(bottom - top) };
}

/** A block's words as one text box, or null when it holds none. */
function textBox(c: Ctx, block: number): WalkText | null {
  const pieces = c.flow.get(block);
  if (!pieces) return null;
  const runs = runsOf(pieces);
  if (!runs.length || !runs.some((r) => r.text.trim())) return null;
  const first = pieces.find((p) => p.kind === "text") as Extract<InlinePiece, { kind: "text" }>;
  const lines = lineBoxes(pieces);
  if (!lines.length) return null;
  return { kind: "text", el: block, frame: wordsFrame(lines, first.style.lineHeight), paragraphs: [{ runs }], align: alignOf(first.style.align), lineHeight: first.style.lineHeight, size: first.style.size, family: first.style.family, ...(first.style.generic ? { generic: first.style.generic } : {}) };
}

/** A list whose items are plain rows (words only, or a marker and words) as one text box. */
function listBox(c: Ctx, i: number): WalkText | null {
  const el = c.cap.els[i]!;
  if (el.tag !== "ul" && el.tag !== "ol") return null;
  const items = c.kids[i]!.filter((k) => c.cap.els[k]!.visible);
  if (!items.length || items.some((k) => c.cap.els[k]!.tag !== "li")) return null;
  const paras: WalkParagraph[] = [];
  let prevBottom: number | null = null;
  let style: { lineHeight: number; size: number; family: string; generic?: Generic; align: string } | null = null;
  for (const k of items) {
    const li = c.cap.els[k]!;
    if (ownNodes(c, k).length || treeReason(c, li)) return null;
    const boxes = c.kids[k]!.filter((j) => c.box[j] && c.cap.els[j]!.visible);
    let words: number;
    let bullet: WalkParagraph["bullet"];
    if (!boxes.length) {
      words = k;
      const ch = LIST_CHAR[li.listStyle];
      if (ch) {
        const t = c.flow.get(k)?.find((p) => p.kind === "text") as Extract<InlinePiece, { kind: "text" }> | undefined;
        if (!t) return null;
        bullet = { char: ch, color: li.markerColor, size: t.style.size, family: t.style.family, ...(t.style.generic ? { generic: t.style.generic } : {}), marL: round(li.content.x - el.box.x), indent: -round(li.content.x - el.box.x) };
      }
    } else if (boxes.length === 2 && !c.flow.has(k)) {
      // A marker and the words beside it (the MDX list's row).
      const [m, w] = boxes as [number, number];
      const mr = runsOf(c.flow.get(m) ?? []);
      if (below(c, m).some((j) => c.box[j]) || below(c, w).some((j) => c.box[j]) || ownNodes(c, m).length || ownNodes(c, w).length) return null;
      const marker = mr.map((r) => r.text).join("").trim();
      if (!marker || marker.length > 2 || mr.length !== 1) return null;
      words = w;
      const mEl = c.cap.els[m]!;
      const wEl = c.cap.els[w]!;
      bullet = { char: marker, color: mr[0]!.color, size: mr[0]!.size, family: mr[0]!.family, ...(mr[0]!.generic ? { generic: mr[0]!.generic } : {}), marL: round(wEl.content.x - el.box.x), indent: round(mEl.content.x - wEl.content.x) };
    } else return null;
    const pieces = c.flow.get(words);
    if (!pieces) return null;
    const runs = runsOf(pieces);
    if (!runs.length) return null;
    const first = pieces.find((p) => p.kind === "text") as Extract<InlinePiece, { kind: "text" }>;
    style ??= { lineHeight: first.style.lineHeight, size: first.style.size, family: first.style.family, ...(first.style.generic ? { generic: first.style.generic } : {}), align: first.style.align };
    if (first.style.lineHeight !== style.lineHeight) return null;
    paras.push({ runs, ...(bullet ? { bullet } : {}), ...(prevBottom !== null ? { spaceBefore: round(Math.max(0, li.box.y - prevBottom)) } : {}) });
    prevBottom = li.box.y + li.box.h;
  }
  if (!style) return null;
  return { kind: "text", el: i, frame: { x: round(el.box.x), y: round(el.content.y), w: round(el.box.w), h: round(el.content.h) }, paragraphs: paras, align: alignOf(style.align), lineHeight: style.lineHeight, size: style.size, family: style.family, ...(style.generic ? { generic: style.generic } : {}) };
}

/** Where a box child falls in its parent's painting: behind (negative z-index), in flow,
 *  positioned, or above (positive z-index). */
function layer(el: CapEl): number {
  const z = parseInt(el.zIndex, 10);
  if (el.position === "static") return 1;
  if (Number.isFinite(z) && z < 0) return 0;
  if (Number.isFinite(z) && z > 0) return 3 + z;
  return 2;
}

/** The boxes inside `i` that its drawing visits directly (through inline elements). */
function boxChildren(c: Ctx, i: number): number[] {
  const out: number[] = [];
  const visit = (k: number) => {
    for (const j of c.kids[k]!) {
      if (c.box[j]) out.push(j);
      else visit(j);
    }
  };
  visit(i);
  return out.map((k, order) => ({ k, order, layer: layer(c.cap.els[k]!) })).sort((a, b) => a.layer - b.layer || a.order - b.order).map((x) => x.k);
}

function visit(c: Ctx, i: number): WalkNode[] {
  const el = c.cap.els[i]!;
  if (!el.visible) return [];
  if (el.tag === "svg") {
    const chart = chartReason(c, i);
    if (chart) return [treePicture(c, i, chart)];
    const beyond = svgBeyond(c, i) ?? treeReason(c, el);
    if (beyond) return [treePicture(c, i, beyond)];
    const shapes = svgShapes(c, i);
    if (shapes.length > 1) return [{ kind: "group", el: i, frame: union(shapes.map((s) => s.frame)), children: shapes }];
    return shapes;
  }
  const tree = treeReason(c, el);
  if (tree) return [treePicture(c, i, tree)];
  const own = i === 0 ? ownNodes(c, i).filter((n) => n.kind === "shape") : ownNodes(c, i);
  const list = listBox(c, i);
  // A list's words come from blocks below it (each item's): their inline fills go first.
  const inner: WalkNode[] = list ? [...[i, ...below(c, i)].flatMap((k) => inlineFillShapes(c, k)), list] : [...inlineFillShapes(c, i), ...(textBox(c, i) ? [textBox(c, i)!] : []), ...boxChildren(c, i).flatMap((k) => visit(c, k))];
  if (own.length && inner.length) return [{ kind: "group", el: i, frame: union([...own, ...inner].map((n) => n.frame)), children: [...own, ...inner] } satisfies WalkGroup];
  return [...own, ...inner];
}

/** The slide's walk: its nodes in drawing order (later in front). */
export function planSlide(cap: Capture): WalkNode[] {
  if (!cap.els.length) return [];
  return visit(context(cap), 0);
}

/** Every node, groups' children included, depth first. */
export function flatten(nodes: readonly WalkNode[]): WalkNode[] {
  return nodes.flatMap((n) => (n.kind === "group" ? [n, ...flatten(n.children)] : [n]));
}

/** The pictures the plan asks the browser for. */
export const picturesOf = (nodes: readonly WalkNode[]): WalkPicture[] => flatten(nodes).filter((n): n is WalkPicture => n.kind === "picture");

/** The elements a block's words flow through: the block and the inline elements below it, not
 *  the boxes inside it (a list's words: every element below it). What a picture of the words
 *  alone shows. */
export function flowElements(cap: Capture, el: number): number[] {
  const c = context(cap);
  if (!c.flow.has(el)) return [el, ...below(c, el)];
  const out = [el];
  const walkIn = (k: number) => {
    for (const j of c.kids[k]!) {
      if (c.box[j]) continue;
      out.push(j);
      walkIn(j);
    }
  };
  walkIn(el);
  return out;
}
