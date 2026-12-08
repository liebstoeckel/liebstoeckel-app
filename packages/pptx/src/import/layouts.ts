// A file's slide layouts onto ours. A layout this package wrote (named after one of ours,
// its placeholders named after that layout's parts) maps onto itself, part for part. Any
// other layout maps by the types of its placeholders and their places: a title with a
// subtitle is a title slide, a section header a section slide, a title over one body the
// bullets, over two bodies side by side the two columns, a title with a picture the
// picture slide, with a chart the chart slide. A layout with no title placeholder (a
// blank one, a layout of free drawing) maps onto none: its slides become free layer slides.

import type { LayoutModel, PlaceholderModel } from "../model";
import { LAYOUTS } from "../source/layouts";

/** Where a file's layout lands: our layout, and per placeholder of the file (by its part
 *  name there) the part of ours it fills. Placeholders left out of `parts` are drawn on
 *  the slide's free layer. */
export interface LayoutMap {
  layout: string;
  /** The file's layout is one of ours, written by this package: its slides keep their
   *  overrides (a part moved, a title's size), since the places are the same. */
  own: boolean;
  parts: Map<string, string>;
}

const isTitle = (p: PlaceholderModel) => p.type === "title" || p.type === "ctrTitle";
const byPlace = (a: PlaceholderModel, b: PlaceholderModel) => a.frame.y - b.frame.y || a.frame.x - b.frame.x;

/** Our layout for a file's layout, or null when it has none (free layer slides). */
export function mapLayout(l: LayoutModel): LayoutMap | null {
  const ours = LAYOUTS[l.name];
  if (ours && l.placeholders.length && l.placeholders.every((p) => ours.placeholders.some((q) => q.part === p.part))) {
    return { layout: l.name, own: true, parts: new Map(l.placeholders.map((p) => [p.part, p.part])) };
  }
  const title = l.placeholders.find(isTitle);
  if (!title) return null;
  const subs = l.placeholders.filter((p) => p.type === "subTitle").sort(byPlace);
  const bodies = l.placeholders.filter((p) => p.type === "body").sort(byPlace);
  const pics = l.placeholders.filter((p) => p.type === "pic").sort(byPlace);
  const charts = l.placeholders.filter((p) => p.type === "chart").sort(byPlace);
  const parts = new Map<string, string>([[title.part, "title"]]);
  const put = (p: PlaceholderModel | undefined, ours: string) => {
    if (p) parts.set(p.part, ours);
  };
  const text = [...subs, ...bodies];

  if (l.type === "secHead" || /section/i.test(l.name)) {
    put(text[0], "subtitle");
    return { layout: "SectionSlide", own: false, parts };
  }
  // A title slide: its layout says so, or it has a centred title and no room for content
  // (some files put a centred title on their content layouts too).
  const content = ["obj", "twoObj", "picTx"].includes(l.type) || /content|text|bullet|list|inhalt/i.test(l.name);
  if (l.type === "title" || (title.type === "ctrTitle" && !content)) {
    put(text[0], "subtitle");
    return { layout: "TitleSlide", own: false, parts };
  }
  if (pics.length) {
    put(pics[0], "image");
    put(text[0], "caption");
    return { layout: "ImageSlide", own: false, parts };
  }
  if (charts.length) {
    put(charts[0], "chart");
    put(text[0], "insight");
    return { layout: "ChartSlide", own: false, parts };
  }
  if (text.length >= 2) {
    const cols = columns(text);
    if (cols) {
      for (const side of ["left", "right"] as const) {
        put(cols[side].heading, `${side}.heading`);
        put(cols[side].body, side);
      }
      return { layout: "TwoColumnSlide", own: false, parts };
    }
  }
  put(text[0], "bullets");
  return { layout: "BulletsSlide", own: false, parts };
}

/** Two bodies side by side (a comparison: a heading and a body on each side). */
function columns(text: PlaceholderModel[]): Record<"left" | "right", { heading?: PlaceholderModel; body: PlaceholderModel }> | null {
  const mid = (p: PlaceholderModel) => p.frame.x + p.frame.w / 2;
  const centre = (Math.min(...text.map((p) => p.frame.x)) + Math.max(...text.map((p) => p.frame.x + p.frame.w))) / 2;
  const left = text.filter((p) => mid(p) < centre).sort(byPlace);
  const right = text.filter((p) => mid(p) >= centre).sort(byPlace);
  if (!left.length || !right.length || left.length > 2 || right.length > 2 || left.length !== right.length) return null;
  const side = (ps: PlaceholderModel[]) => (ps.length === 2 ? { heading: ps[0]!, body: ps[1]! } : { body: ps[0]! });
  return { left: side(left), right: side(right) };
}
