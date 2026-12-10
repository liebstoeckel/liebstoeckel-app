// A slide drawn by its own code, as what the browser drew: the walk's nodes as the slide's
// items (each one an element the writer writes back as it is), its source still carried in
// the manifest beside them, and what the report says about it (the native share, each
// picture and why).

import type { BrandModel, CarriedItem, SlideModel } from "../model";
import type { CarriedEntry, PictureReason, WalkReport } from "../report";
import { walkItems } from "./drawingml";
import { flatten } from "./plan";
import type { Capture, WalkNode } from "./types";

/** The reasons whose slides are walked: code that draws the slide (a component of the
 *  deck's own, an MDX slide, motion). Plugins and animated code keep their pictures. */
export const WALKED_REASONS: ReadonlySet<string> = new Set(["custom-component", "motion"]);

/** Whether a carried slide is one the walk takes: every reason it is carried for is code
 *  that draws it. */
export const walkable = (carried: readonly CarriedEntry[]): boolean => carried.length > 0 && carried.every((c) => WALKED_REASONS.has(c.reason));

const LETTER = { text: "t", shape: "s", picture: "p", group: "g" } as const;

/** Each node's item id as the writer names it: `walk.<kind><n>` at the top, a group's
 *  children `<group id>.<kind><n>`. */
export function nodeIds(nodes: readonly WalkNode[], prefix = "walk."): Map<WalkNode, string> {
  const out = new Map<WalkNode, string>();
  nodes.forEach((n, k) => {
    const id = `${prefix}${LETTER[n.kind]}${k + 1}`;
    out.set(n, id);
    if (n.kind === "group") for (const [c, cid] of nodeIds(n.children, `${id}.`)) out.set(c, cid);
  });
  return out;
}

/** A picture's reason in the report: every chart is `chart`; anything else the format
 *  cannot hold is the rule that sent it to a picture. */
export function pictureReason(why: string): PictureReason {
  if (why === "chart") return "chart";
  if (why === "self-check") return "self-check";
  const kind = why.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "element";
  return `rule:${kind}`;
}

const DETAIL: Record<string, string> = {
  chart: "a chart, kept as one picture",
  "svg-paint": "a drawing with paint the file cannot state",
  "svg-geometry": "a drawing with shapes the file cannot state",
  filter: "an element with a filter",
  blend: "an element with a blend mode",
  mask: "a masked element",
  "clip-path": "a clipped element",
  "gradient-text": "words painted with a gradient",
  transform: "a turned or scaled element",
  "text-shadow": "words with a shadow",
  shadow: "a box with a shadow",
  border: "a box with a border the file cannot state",
  "background-image": "a box with a picture or layered background",
  radius: "a box with uneven corners",
  replaced: "a picture, canvas or video element",
};

const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** The words of the capture's text nodes inside an element, outside any SVG. */
function wordsUnder(cap: Capture, el: number): number {
  const inside = (i: number): boolean => {
    for (let at: number | null = i; at !== null; at = cap.els[at]?.parent ?? null) if (at === el) return true;
    return false;
  };
  let n = 0;
  for (const t of cap.inline) if (t.kind === "text" && inside(t.el)) n += wordCount(t.segs.map((s) => s.text).join(""));
  return n;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** The report of a drawn slide: the share of it that is native and each picture. */
export function walkReport(nodes: readonly WalkNode[], cap: Capture): WalkReport {
  const all = flatten(nodes);
  const ids = nodeIds(nodes);
  const native = all.reduce((n, x) => n + (x.kind === "text" ? wordCount(x.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ")) : 0), 0);
  let pictured = 0;
  let pictureShapes = 0;
  const pictures: WalkReport["pictures"] = [];
  const cells = new Set<number>();
  for (const n of all) {
    if (n.kind !== "picture") continue;
    const reason = pictureReason(n.why);
    pictures.push({ item: ids.get(n) ?? "", reason, detail: DETAIL[n.why.split(":")[0]!] ?? `an element the file cannot hold (${n.why})` });
    // Words inside a chart are the chart's; they are not counted on either side.
    if (n.why !== "chart" && n.scope === "tree") pictured += wordsUnder(cap, n.el);
    if (n.scope === "own") pictureShapes++;
    for (let y = Math.max(0, Math.floor(n.frame.y / 16)); y < Math.min(45, Math.ceil((n.frame.y + n.frame.h) / 16)); y++) {
      for (let x = Math.max(0, Math.floor(n.frame.x / 16)); x < Math.min(80, Math.ceil((n.frame.x + n.frame.w) / 16)); x++) cells.add(y * 80 + x);
    }
  }
  const shapes = all.filter((n) => n.kind === "shape").length;
  return {
    share: {
      words: native + pictured ? round2(native / (native + pictured)) : 1,
      shapes: shapes + pictureShapes ? round2(shapes / (shapes + pictureShapes)) : 1,
      area: round2(1 - cells.size / (80 * 45)),
    },
    pictures,
  };
}

/** The slide as the file holds it once walked: its items in drawing order, no layout of its
 *  own, its source still carried (marked as walked). */
export function drawnSlide(slide: SlideModel, nodes: readonly WalkNode[], brand: BrandModel): SlideModel {
  if (!slide.carried) throw new Error(`slide ${slide.id} is not carried`);
  const items: CarriedItem[] = walkItems(nodes, slide.id, brand).map((it) => ({ kind: "carried", id: it.id, frame: it.frame, picture: null, why: "", part: it.part }));
  return { ...slide, layout: null, parts: [], items, carried: { ...slide.carried, picture: null, walked: true } };
}
