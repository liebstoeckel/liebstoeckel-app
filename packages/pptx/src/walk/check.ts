// The export's self-check, and the loop around it. A walked slide is checked in the page it
// was walked in: what the file is about to hold is drawn back there as HTML and SVG over the
// deck's own backdrop (echo.ts), and compared with the slide as the page draws it. While more
// than the threshold of its pixels differ, the native node covering the worst differing region
// becomes a picture of that node alone (region.ts), and the slide is checked again. With
// nothing native left to turn, or after MAX_STEPS pictures, the slide falls to the floor: the
// whole slide as one picture, as before, so no slide comes out worse than that.
//
// Before the check, the rules (rules.ts) send the kinds known to draw differently in other
// applications to a picture straight away: the self-check sees what the conversion dropped,
// not what only another application's text engine draws differently.
//
// The measure is handed in, so a tool can run the same loop with another one (a render in
// another application); the export's is the self-check.

import pixelmatch from "pixelmatch";
import { readPng, type Raster } from "../import/png";
import type { SlidePage } from "../source/model";
import { echoHtml, putEcho, takeEcho } from "./echo";
import { flatten, flowElements, picturesOf } from "./plan";
import { askFor, chooseStep, drawnFrame, H, placed, replaceWithPicture, W, type PictureAsk } from "./region";
import { features, ruledPictures, type NodeOutcome, type Outcome, type Rules } from "./rules";
import type { Box, Capture, WalkNode, WalkPicture } from "./types";

/** At most this share of a slide's pixels may differ in the self-check. */
export const SELF_CHECK_THRESHOLD = 0.015;
/** Most pictures the loop makes on a slide before it falls to the floor. */
export const MAX_STEPS = 40;
/** Per-pixel colour distance tolerated (0..1), anti-aliased pixels left out. */
export const PIXEL_THRESHOLD = 0.1;

/** A slide's place in the page, as the capture found it: its corner and canvas pixels per
 *  CSS pixel. */
export interface Placement {
  origin: { x: number; y: number };
  k: number;
}

/** One measure of a slide: the share of its pixels that differ, and which (1280x720, 1 where
 *  a pixel differs). */
export interface Measured {
  ratio: number;
  mask: Uint8Array;
}

/** What a measure can ask of the page the slide is shown in. */
export interface CheckPage {
  /** The slide as the page draws it, 1280x720 RGBA. */
  render(): Promise<Raster>;
  /** `html` (canvas pixels, 1280x720) drawn over the deck's backdrop in place of the slide. */
  echo(html: string): Promise<Raster>;
}

/** Measures a slide (0-based) drawn as `nodes`. */
export type SlideMeasure = (index: number, nodes: readonly WalkNode[], page: CheckPage) => Promise<Measured>;

export interface LoopOptions {
  /** The rules that send kinds to a picture first; null for none. */
  rules: Rules | null;
  /** The measure; the export's is `selfCheck()`. */
  measure: SlideMeasure;
  threshold?: number;
  maxSteps?: number;
}

export interface StepLog {
  /** The measure before the step. */
  ratio: number;
  /** The node turned: its place in the tree (`1.0`), kind and element. */
  path: string;
  kind: string;
  el: number;
  region: Box;
  regionPixels: number;
  covered: number;
}

/** How much of a slide stayed native, as counts. */
export interface NativeShare {
  /** Words in native text boxes, of the words the walk set as text. */
  words: number;
  wordsTotal: number;
  shapes: number;
  shapesTotal: number;
  /** Share of the slide no picture covers (16 px cells), three places. */
  area: number;
}

/** What the loop did on one slide. */
export interface LoopLog {
  /** Nodes the rules sent to a picture, with the rule's feature. */
  ruled: Array<{ path: string; kind: string; feature: string }>;
  steps: StepLog[];
  /** The last measure. */
  ratio: number;
  pass: boolean;
  /** Why the slide fell to the floor, or null. */
  floor: null | "no-region" | "steps";
  share: NativeShare;
  /** Each node the walk made native, with its features and what became of it. */
  nodes: NodeOutcome[];
}

// ---- pixels ----

/** A PNG as 8-bit RGBA; throws on one it cannot read. */
export function rgba(png: Uint8Array): Raster {
  const r = readPng(png);
  if (!r) throw new Error("a picture of the slide could not be read");
  if (r.channels === 4) return r;
  const out = new Uint8Array(r.width * r.height * 4);
  for (let i = 0; i < r.width * r.height; i++) {
    const at = i * r.channels;
    const [cr, cg, cb] = r.channels >= 3 ? [r.data[at]!, r.data[at + 1]!, r.data[at + 2]!] : [r.data[at]!, r.data[at]!, r.data[at]!];
    out.set([cr, cg, cb, r.channels === 2 || r.channels === 4 ? r.data[at + r.channels - 1]! : 255], i * 4);
  }
  return { width: r.width, height: r.height, channels: 4, data: out };
}

/** An RGBA picture drawn at w x h, each new pixel the area average of the pixels it covers
 *  (a 2x picture halved is the 2x2 average). */
export function resize(src: Raster, w: number, h: number): Raster {
  if (src.width === w && src.height === h) return src;
  const out = new Uint8Array(w * h * 4);
  const sx = src.width / w;
  const sy = src.height / h;
  const acc = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    const y0 = y * sy;
    const y1 = y0 + sy;
    for (let x = 0; x < w; x++) {
      const x0 = x * sx;
      const x1 = x0 + sx;
      acc.fill(0);
      let total = 0;
      for (let yy = Math.floor(y0); yy < Math.min(src.height, Math.ceil(y1)); yy++) {
        const wy = Math.min(y1, yy + 1) - Math.max(y0, yy);
        for (let xx = Math.floor(x0); xx < Math.min(src.width, Math.ceil(x1)); xx++) {
          const wgt = wy * (Math.min(x1, xx + 1) - Math.max(x0, xx));
          const at = (yy * src.width + xx) * 4;
          for (let c = 0; c < 4; c++) acc[c]! += src.data[at + c]! * wgt;
          total += wgt;
        }
      }
      const at = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) out[at + c] = Math.round(acc[c]! / (total || 1));
    }
  }
  return { width: w, height: h, channels: 4, data: out };
}

/** Two 1280x720 RGBA pictures compared: the share of pixels that differ beyond the colour
 *  tolerance (anti-aliased pixels tolerated), and which. */
export function compare(a: Raster, b: Raster): Measured {
  if (a.width !== W || a.height !== H || b.width !== W || b.height !== H) throw new Error(`the self-check compares ${W}x${H} pictures, not ${a.width}x${a.height} and ${b.width}x${b.height}`);
  const out = new Uint8Array(W * H * 4);
  const n = pixelmatch(a.data, b.data, out, W, H, { threshold: PIXEL_THRESHOLD, includeAA: false, alpha: 0.2, diffColor: [255, 0, 0], aaColor: [255, 255, 0] });
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) if (out[i * 4] === 255 && out[i * 4 + 1] === 0 && out[i * 4 + 2] === 0) mask[i] = 1;
  return { ratio: n / (W * H), mask };
}

/** The export's measure: the nodes drawn back in the page against the slide's own render
 *  (taken once per slide). */
export function selfCheck(): SlideMeasure {
  const refs = new Map<number, Raster>();
  return async (index, nodes, page) => {
    const ref = refs.get(index) ?? (await page.render());
    refs.set(index, ref);
    return compare(ref, await page.echo(echoHtml(nodes)));
  };
}

// ---- the share ----

const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** Words in a tree's text boxes. */
export const textWords = (nodes: readonly WalkNode[]): number => flatten(nodes).reduce((n, x) => n + (x.kind === "text" ? x.paragraphs.reduce((m, p) => m + wordCount(p.runs.map((r) => r.text).join("")), 0) : 0), 0);

/** The share of the slide pictures cover, on a 16 px grid. */
export function pictureArea(nodes: readonly WalkNode[]): number {
  const cells = new Set<number>();
  for (const n of flatten(nodes)) {
    if (n.kind !== "picture") continue;
    for (let y = Math.max(0, Math.floor(n.frame.y / 16)); y < Math.min(45, Math.ceil((n.frame.y + n.frame.h) / 16)); y++) {
      for (let x = Math.max(0, Math.floor(n.frame.x / 16)); x < Math.min(80, Math.ceil((n.frame.x + n.frame.w) / 16)); x++) cells.add(y * 80 + x);
    }
  }
  return cells.size / (80 * 45);
}

/** How much stayed native of what the walk made (`initial`); `final` null is the floor. */
export function nativeShare(initial: readonly WalkNode[], final: readonly WalkNode[] | null): NativeShare {
  const shapes = (nodes: readonly WalkNode[]) => flatten(nodes).filter((n) => n.kind === "shape").length;
  const wordsTotal = textWords(initial);
  const shapesTotal = shapes(initial);
  if (!final) return { words: 0, wordsTotal, shapes: 0, shapesTotal, area: 0 };
  return { words: textWords(final), wordsTotal, shapes: shapes(final), shapesTotal, area: Math.round((1 - pictureArea(final)) * 1000) / 1000 };
}

// ---- the loop ----

/** The outcome of each node the walk made native. */
class Outcomes {
  readonly of = new Map<WalkNode, Outcome>();
  constructor(readonly initial: readonly WalkNode[]) {}
  turned(replaced: readonly WalkNode[]): void {
    for (const r of replaced) {
      if (!this.of.has(r) && r.kind !== "picture") this.of.set(r, "picture");
      if (r.kind === "group") for (const d of flatten(r.children)) if (!this.of.has(d) && d.kind !== "picture") this.of.set(d, "absorbed");
    }
  }
  list(floor: boolean): NodeOutcome[] {
    return flatten(this.initial)
      .filter((n) => n.kind !== "picture")
      .map((n) => ({ features: features(n), outcome: floor ? "floor" : (this.of.get(n) ?? "native") }));
  }
}

/** Whether an element sits inside an SVG. */
function inSvg(cap: Capture, el: number): boolean {
  for (let at = cap.els[el]?.parent ?? null; at !== null; at = cap.els[at]!.parent) if (cap.els[at]!.tag === "svg") return true;
  return false;
}

/** The list a node sits in. */
function parentList(nodes: readonly WalkNode[], path: readonly number[]): readonly WalkNode[] {
  let list = nodes;
  for (const k of path.slice(0, -1)) {
    const n = list[k]!;
    list = n.kind === "group" ? n.children : [];
  }
  return list;
}

/** Draws one element alone, as a PNG at the page's device scale. */
export type DrawPicture = (ask: PictureAsk) => Promise<Uint8Array>;

/** The nodes with the one at `path` turned into a picture of it. */
async function turn(draw: DrawPicture, cap: Capture, nodes: readonly WalkNode[], path: readonly number[], why: string): Promise<{ nodes: WalkNode[]; replaced: WalkNode[] }> {
  const list = parentList(nodes, path);
  const n = list[path[path.length - 1]!]!;
  const sameEl = n.kind === "shape" ? list.filter((m) => m !== n && m.kind === "shape" && m.el === n.el).map(drawnFrame) : [];
  const ask = askFor(n, { flow: (el) => flowElements(cap, el), inSvg: (el) => inSvg(cap, el), sameEl });
  // A picture of words is of the words alone: it holds no shape of its own.
  const picture: WalkPicture = { kind: "picture", el: n.el, frame: ask.frame, scope: ask.scope === "tree" ? "tree" : "own", why };
  if (ask.frame.w <= 0 || ask.frame.h <= 0) {
    // Nothing of it on the slide: it goes, and draws nothing either way.
    const r = replaceWithPicture(nodes, path, picture);
    const strip = (l: readonly WalkNode[]): WalkNode[] => l.filter((m) => m !== picture).map((m) => (m.kind === "group" ? { ...m, children: strip(m.children) } : m));
    return { nodes: strip(r.nodes), replaced: r.replaced };
  }
  picture.png = await draw(ask);
  return replaceWithPicture(nodes, path, picture);
}

/** Where a node object sits in the tree now, or null when it is gone. */
const pathOf = (nodes: readonly WalkNode[], n: WalkNode): number[] | null => placed(nodes).find((p) => p.node === n)?.path ?? null;

/** The loop over one walked slide: the rules first, then the measure until the slide passes.
 *  Gives the nodes to write (null: the floor) and its log. Every picture the plan asked for
 *  must be drawn already. */
export async function checkSlide(index: number, cap: Capture, initial: readonly WalkNode[], page: { draw: DrawPicture; check: CheckPage }, opts: LoopOptions): Promise<{ nodes: WalkNode[] | null; log: LoopLog }> {
  const threshold = opts.threshold ?? SELF_CHECK_THRESHOLD;
  const outcomes = new Outcomes(initial);
  let nodes = [...initial];
  const ruled: LoopLog["ruled"] = [];
  if (opts.rules) {
    for (const r of ruledPictures(initial, opts.rules)) {
      const target = placed(initial).find((p) => p.path.join(".") === r.path.join("."))!.node;
      const at = pathOf(nodes, target);
      if (!at) continue;
      const t = await turn(page.draw, cap, nodes, at, `rule:${r.feature}`);
      nodes = t.nodes;
      outcomes.turned(t.replaced);
      ruled.push({ path: r.path.join("."), kind: target.kind, feature: r.feature });
    }
  }
  const steps: StepLog[] = [];
  let floor: LoopLog["floor"] = null;
  let m = await opts.measure(index, nodes, page.check);
  while (m.ratio > threshold) {
    if (steps.length >= (opts.maxSteps ?? MAX_STEPS)) {
      floor = "steps";
      break;
    }
    const step = chooseStep(nodes, m.mask);
    if (!step) {
      floor = "no-region";
      break;
    }
    steps.push({ ratio: Math.round(m.ratio * 1e5) / 1e5, path: step.path.join("."), kind: step.kind, el: step.el, region: step.region, regionPixels: step.regionPixels, covered: step.covered });
    const t = await turn(page.draw, cap, nodes, step.path, "self-check");
    nodes = t.nodes;
    outcomes.turned(t.replaced);
    m = await opts.measure(index, nodes, page.check);
  }
  const log: LoopLog = { ruled, steps, ratio: Math.round(m.ratio * 1e5) / 1e5, pass: !floor, floor, share: nativeShare(initial, floor ? null : nodes), nodes: outcomes.list(!!floor) };
  return { nodes: floor ? null : nodes, log };
}

/** The page's side of the loop: element pictures, the slide's render and the echo. */
export function checkPage(page: SlidePage, at: Placement): { draw: DrawPicture; check: CheckPage } {
  const slideClip = { x: at.origin.x, y: at.origin.y, width: W / at.k, height: H / at.k };
  const shot = async (): Promise<Raster> => resize(rgba(await page.screenshot({ clip: slideClip })), W, H);
  return {
    async draw(ask) {
      await page.evaluate(isolate, { i: ask.el, scope: ask.scope, flow: ask.flow ?? [] });
      try {
        return await page.screenshot({ transparent: true, clip: { x: at.origin.x + ask.frame.x / at.k, y: at.origin.y + ask.frame.y / at.k, width: ask.frame.w / at.k, height: ask.frame.h / at.k } });
      } finally {
        await page.evaluate(unisolate);
      }
    },
    check: {
      render: shot,
      async echo(html) {
        await page.evaluate(putEcho, { html, x: at.origin.x, y: at.origin.y, k: at.k });
        try {
          return await shot();
        } finally {
          await page.evaluate(takeEcho);
        }
      },
    },
  };
}

/** Show one element alone on a transparent ground: with all below it (`tree`), its own box
 *  only (`own`), or its words alone (`text`: the element and the inline elements its words
 *  flow through, without their fills, borders or shadows). Runs in the page: self-contained. */
export function isolate(arg: { i: number; scope: "tree" | "own" | "text"; flow: number[] }): void {
  document.getElementById("walk-isolate")?.remove();
  const style = document.createElement("style");
  style.id = "walk-isolate";
  const sel = (i: number) => `[data-walk="${i}"]`;
  const s = sel(arg.i);
  let css = "html,body{background:transparent!important}*,*::before,*::after{visibility:hidden!important;transition:none!important}";
  if (arg.scope === "tree") css += `${s},${s} *,${s}::before,${s}::after,${s} *::before,${s} *::after{visibility:visible!important}`;
  else if (arg.scope === "own") css += `${s}{visibility:visible!important;color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}`;
  else css += `${[arg.i, ...arg.flow].map(sel).join(",")}{visibility:visible!important;background:transparent!important;border-color:transparent!important;box-shadow:none!important;outline-color:transparent!important}`;
  style.textContent = css;
  document.head.appendChild(style);
}

export function unisolate(): void {
  document.getElementById("walk-isolate")?.remove();
}

/** Every picture the plan asks for, drawn. */
export async function drawPlanned(nodes: readonly WalkNode[], draw: DrawPicture): Promise<void> {
  for (const pic of picturesOf(nodes)) if (pic.frame.w > 0 && pic.frame.h > 0) pic.png = await draw({ el: pic.el, scope: pic.scope, frame: pic.frame });
}
