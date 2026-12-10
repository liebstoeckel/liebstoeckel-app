// A slide drawn by its own code, as what the browser drew: the walk's nodes as the slide's
// items (each one an element the writer writes back as it is), its source still carried in
// the manifest beside them, and what the report says about it (the native share, each
// picture and why).

import type { BrandModel, CarriedItem, SlideModel } from "../model";
import type { CarriedEntry, PictureReason, WalkReport } from "../report";
import { walkItems } from "./drawingml";
import { flatten } from "./plan";
import { pictureArea, textWords } from "./check";
import { walkColors } from "./structure";
import type { Capture, WalkNode, WalkPicture } from "./types";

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

/** A picture's reason in the report: every chart is `chart`; a picture the self-check made
 *  is `self-check`; anything else is the rule that sent it to a picture: a kind the file
 *  cannot hold (`rule:filter`), or a kind the rules send to a picture first, by the feature
 *  that decided (`rule:text-italic` for `rule:text/italic`). */
export function pictureReason(why: string): PictureReason {
  if (why === "chart") return "chart";
  if (why === "self-check") return "self-check";
  const kind = why.replace(/^rule:/, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "element";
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
  "self-check": "drew differently from the slide in the export's own check",
};

/** A picture's detail in words. */
function detailOf(why: string): string {
  if (why.startsWith("rule:")) return `a kind of element known to draw differently in other applications (${why.slice(5)})`;
  return DETAIL[why.split(":")[0]!] ?? `an element the file cannot hold (${why})`;
}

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

/** The report of a drawn slide: the share of it that is native and each picture. `initial`:
 *  the walk's plan before the self-check turned anything into a picture (the same as `nodes`
 *  when it turned nothing). Words: words in native text boxes over those of the plan's text
 *  boxes and of what its pictures of whole elements hold (charts left out on both sides).
 *  Shapes: native shapes over the plan's shapes and its pictures of a box's own drawing.
 *  Area: the share of the slide no picture covers. Colours: how many are the brand's tones,
 *  and the ones that stay literal. */
export function walkReport(nodes: readonly WalkNode[], cap: Capture, brand: BrandModel, initial: readonly WalkNode[] = nodes): WalkReport {
  const ids = nodeIds(nodes);
  const pictures: WalkReport["pictures"] = flatten(nodes)
    .filter((n): n is WalkPicture => n.kind === "picture")
    .map((n) => ({ item: ids.get(n) ?? "", reason: pictureReason(n.why), detail: detailOf(n.why) }));
  // What the plan could not set native at all: words under its pictures of whole elements,
  // and boxes drawn as pictures of their own.
  const planned = flatten(initial).filter((n): n is WalkPicture => n.kind === "picture");
  const pictured = planned.reduce((k, n) => k + (n.why !== "chart" && n.scope === "tree" ? wordsUnder(cap, n.el) : 0), 0);
  const pictureShapes = planned.filter((n) => n.scope === "own").length;
  const words = textWords(nodes);
  const wordsTotal = textWords(initial) + pictured;
  const shapes = flatten(nodes).filter((n) => n.kind === "shape").length;
  const shapesTotal = flatten(initial).filter((n) => n.kind === "shape").length + pictureShapes;
  return {
    share: {
      words: wordsTotal ? round2(words / wordsTotal) : 1,
      shapes: shapesTotal ? round2(shapes / shapesTotal) : 1,
      area: round2(1 - pictureArea(nodes)),
    },
    pictures,
    colors: walkColors(nodes, brand),
  };
}

/** The slide as the file holds it once walked: its items in drawing order, no layout of the
 *  deck's (the title-only layout when a text box is its title), its source still carried
 *  (marked as walked). */
export function drawnSlide(slide: SlideModel, nodes: readonly WalkNode[], brand: BrandModel): SlideModel {
  if (!slide.carried) throw new Error(`slide ${slide.id} is not carried`);
  const items: CarriedItem[] = walkItems(nodes, slide.id, brand).map((it) => ({ kind: "carried", id: it.id, frame: it.frame, picture: null, why: "", part: it.part }));
  const titled = nodes.some((n) => n.kind === "text" && n.title);
  return { ...slide, layout: null, parts: [], items, carried: { ...slide.carried, picture: null, walked: true, ...(titled ? { titled: true } : {}) } };
}
