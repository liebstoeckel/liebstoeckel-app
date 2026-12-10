// What the walk reads from a rendered slide (a capture: plain data, so the pure parts are
// tested from captured fixtures without a browser), and what it makes of it (walk nodes, in
// drawing order, which the DrawingML writer turns into the slide's items).
//
// Every place and size is in canvas pixels (the slide is 1280x720), relative to the slide's
// frame.

import type { Cmd } from "./svg";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One side of an element's border, as the browser computed it. */
export interface CapBorder {
  /** Width in canvas pixels. */
  w: number;
  style: string;
  color: string;
}

/** One element of the slide as the browser laid it out and styled it. */
export interface CapEl {
  /** Its place in document order (0 is the slide's frame). */
  i: number;
  parent: number | null;
  tag: string;
  /** Lower-cased class attribute (an SVG's too), for the chart rule. */
  cls: string;
  /** The border box. */
  box: Box;
  /** The content box (the border box less borders and padding). */
  content: Box;
  /** Each fragment of an inline element (one per line it spans), else empty. */
  rects: Box[];
  display: string;
  position: string;
  zIndex: string;
  /** Drawn at all (visibility, display, opacity of 0 anywhere above). */
  visible: boolean;
  /** Its own opacity, 0 to 1. */
  opacity: number;
  bg: string;
  bgImage: string;
  /** background-clip (`text` draws a gradient through the words). */
  bgClip: string;
  border: [CapBorder, CapBorder, CapBorder, CapBorder];
  /** Corner radii (top left, top right, bottom right, bottom left) as computed (`16px`, `50%`, `8px 4px`). */
  radius: [string, string, string, string];
  shadow: string;
  filter: string;
  backdrop: string;
  blend: string;
  mask: string;
  clip: string;
  /** The computed transform (`none` or a matrix). */
  transform: string;
  overflow: string;
  textShadow: string;
  /** list-style-type, for list items. */
  listStyle: string;
  /** The ::marker's colour, for list items. */
  markerColor: string;
  /** What ::before and ::after draw (`none` when nothing). */
  before: string;
  after: string;
  href?: string;
  /** Its `role` attribute (lower case), its `aria-level` and its `data-lst-part`, when set:
   *  what the slide says the element is (a heading, the title). */
  role?: string;
  level?: number;
  part?: string;
  /** img, canvas, video, iframe and the like: drawn content the format cannot hold. */
  replaced?: boolean;
  /** Within an SVG: the element's own geometry and paint. */
  svg?: CapSvg;
}

export interface CapSvg {
  /** The element's attributes that give its geometry (`d`, `x`, `r`, `points`). */
  attrs: Record<string, string>;
  /** The element's transform to canvas pixels (a, b, c, d, e, f). */
  ctm: [number, number, number, number, number, number];
  fill: string;
  stroke: string;
  strokeWidth: number;
  fillOpacity: number;
  strokeOpacity: number;
  /** Attributes that make it more than a plain primitive (filter, mask, clip-path, marker). */
  extras: string[];
  /** A gradient its fill names, resolved. */
  gradient?: CapGradient;
}

export interface CapGradient {
  kind: "linear" | "radial";
  /** objectBoundingBox or userSpaceOnUse. */
  units: string;
  attrs: Record<string, string>;
  stops: Array<{ offset: number; color: string; opacity: number }>;
  /** A gradient transform makes it more than the format's gradient. */
  transformed: boolean;
}

/** A run of a text node's characters that sit on one line, with how they are set. */
export interface CapTextSeg {
  /** The characters as the DOM holds them (whitespace not yet collapsed). */
  text: string;
  /** The line's box of these characters; null for characters the browser collapsed away. */
  box: Box | null;
}

/** One text node: the element it sits in, its pieces by line, and its type. */
export interface CapText {
  /** The element it is a child of. */
  el: number;
  segs: CapTextSeg[];
  style: CapTextStyle;
  /** In a page built with edit stamps only: where the text node sits in its MDX file, as
   *  `<file>|<from>,<to>,<exact>` (or `<file>|-` for a text node the compiler made up). */
  stamp?: string;
}

/** The kind of face a font stack asks for (its CSS generic keyword's). */
export type Generic = "mono" | "serif" | "sans";

export interface CapTextStyle {
  /** The face the file names: the first family of the stack the page can draw (see font.ts). */
  family: string;
  /** The computed font-family as the browser gave it (absent in older captures). */
  stack?: string;
  /** The kind of face the stack asks for, when it says. */
  generic?: Generic;
  /** Font size in canvas pixels. */
  size: number;
  weight: number;
  italic: boolean;
  color: string;
  /** text-transform. */
  transform: string;
  /** Letter spacing in canvas pixels (0 for normal). */
  letterSpacing: number;
  /** Line height in canvas pixels, or 0 for normal. */
  lineHeight: number;
  decoration: string;
  align: string;
  whiteSpace: string;
  /** The product of every opacity from the text's element up to the frame. */
  opacity: number;
  /** font-variation-settings (`normal`, or axes the file cannot state, such as `"opsz" 144`). */
  variation: string;
}

/** A `<br>`: a line break inside the paragraph it sits in. */
export interface CapBreak {
  el: number;
}

/** A slide as the walk reads it. Text nodes and breaks are in document order, interleaved
 *  by `order`. */
export interface Capture {
  els: CapEl[];
  inline: Array<({ kind: "text" } & CapText) | ({ kind: "br" } & CapBreak)>;
  /** The named families of the slide's font stacks the page can draw (a loaded web font or a
   *  face installed where it was drawn); absent in older captures. */
  faces?: string[];
}

// ---- what the walk makes ----

export interface WalkRun {
  text: string;
  family: string;
  /** The kind of face, written beside the name so a missing face is replaced in kind. */
  generic?: Generic;
  size: number;
  bold: boolean;
  italic: boolean;
  caps: boolean;
  /** CSS colour, opacity applied in `alpha`. */
  color: string;
  alpha: number;
  /** Letter spacing in canvas pixels. */
  spacing: number;
  underline: boolean;
  strike: boolean;
  href?: string;
  /** The font's variation axes as the browser drew them (`"opsz" 144`). The file cannot state
   *  them: the application draws the font's own face. Kept so the self-check draws the words
   *  in the face the slide shows, and judges their place, not the font's axes. */
  variation?: string;
}

export interface WalkParagraph {
  runs: WalkRun[];
  /** A bullet before the paragraph: its character and colour, and where the text starts
   *  and the bullet hangs (canvas pixels from the box's left edge). */
  bullet?: { char: string; color: string; size: number; family: string; generic?: Generic; marL: number; indent: number };
  /** Space above the paragraph, in canvas pixels. */
  spaceBefore?: number;
}

export interface WalkText {
  kind: "text";
  el: number;
  frame: Box;
  paragraphs: WalkParagraph[];
  align: "l" | "ctr" | "r" | "just";
  /** Line pitch in canvas pixels (0: the application's single spacing). */
  lineHeight: number;
  /** The size and family the first line is set in (for the baseline shift). */
  size: number;
  family: string;
  generic?: Generic;
  /** The slide's title: written as the title placeholder. */
  title?: boolean;
}

export type Paint =
  | { kind: "none" }
  | { kind: "solid"; color: string; alpha: number }
  | { kind: "linear"; angle: number; stops: Array<{ pos: number; color: string; alpha: number }> }
  | { kind: "radial"; cx: number; cy: number; stops: Array<{ pos: number; color: string; alpha: number }> };

export interface WalkShape {
  kind: "shape";
  el: number;
  frame: Box;
  /** A path's commands are in canvas pixels relative to the frame's corner. */
  geom: { kind: "rect" } | { kind: "roundRect"; radius: number } | { kind: "ellipse" } | { kind: "path"; cmds: Cmd[] };
  fill: Paint;
  stroke: Paint;
  /** Stroke width in canvas pixels. */
  weight: number;
}

export interface WalkPicture {
  kind: "picture";
  el: number;
  /** Where the picture sits (the element and what it draws beyond its box). */
  frame: Box;
  /** The element with everything below it (`tree`), or its own box only (`own`). */
  scope: "tree" | "own";
  /** Why it is a picture (a rule's name). */
  why: string;
  /** Filled in by the capture: the PNG. */
  png?: Uint8Array;
  /** Its alternative text when it draws the slide's title: the title's words (else its
   *  reason). */
  alt?: string;
}

export interface WalkGroup {
  kind: "group";
  el: number;
  frame: Box;
  children: WalkNode[];
}

export type WalkNode = WalkText | WalkShape | WalkPicture | WalkGroup;
