// The deck model: one intermediate shape both directions go through. Export builds it from
// a deck (the slide readers of the editing model, the entry, the brand) and writes it as a
// .pptx; import reads a .pptx into it and writes deck source from it. It is public API:
// the bench, the CLI's commands and agents reading `--json` all see these types, so a
// change here is a change of the package's contract.
//
// Every structure that exists on both sides is first class here, so neither direction has
// to rediscover it per slide (concept maps to concept, never flattened into copies):
//
//   the brand        -> the theme (colour scheme, font scheme)
//   the type scale   -> the master's text styles
//   the backdrop     -> the slide master's background
//   a layout         -> one slide layout, placeholders named after its parts
//   a layout's parts -> placeholders the slides inherit from (overrides only where stated)
//   a slide's own background -> the slide's background override
//   a section        -> a section of slides (and the section-header slide that starts it)
//   a skipped slide  -> a hidden slide
//   notes            -> the notes slide
//
// Geometry is in EMU (see emu.ts: a canvas pixel is 9525 EMU), text sizes in canvas pixels.
// Text is runs with the inline markup's marks (`CharMarks` of the components' markup), so
// the closed set of marks is the one the layouts draw.

import type { CharMarks, HighlightTone, PartAlign, TableVAlign, TextTone } from "@liebstoeckel/components/markup";
import type { SlideTrace } from "./trace/format";

/** A rectangle in EMU. A line keeps its direction in the signs of `w` and `h` (it starts at
 *  `x, y` and ends at `x + w, y + h`); everything else has `w, h >= 0`. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A colour: a brand tone by name (resolved through the brand's table), or a plain
 *  `RRGGBB` (upper case, no `#`) a foreign file used that matches no tone. Every colour in
 *  the model is written that way. */
export type Color = ({ tone: TextTone } | { rgb: string }) & {
  /** Opacity from 0 to 1 (unset: opaque). */
  alpha?: number;
};

/** A picture's bytes. */
export interface Picture {
  contentType: "image/png" | "image/jpeg" | "image/gif";
  data: Uint8Array;
}

// ---- the brand ----

/** The brand as the theme carries it. Source: the brand's theme tokens
 *  (`@liebstoeckel/theme`: colours and fonts) and the tones the components derive from them
 *  (`TEXT_TONES` in the components' markup: the soft tints, deep shades and chart colours);
 *  `tones` holds every tone resolved to a colour, so both directions name a colour by tone. */
export interface BrandModel {
  /** The brand's id (`liebstoeckel`, `acme`). */
  name: string;
  /** Every tone the components know, as `RRGGBB`. */
  tones: Record<TextTone, string>;
  /** The slide's ground and raised panels, as `RRGGBB`. */
  bg: string;
  surface: string;
  /** Font family names, without the CSS fallbacks (`Schibsted Grotesk Variable`). */
  fonts: { heading: string; body: string; mono: string };
  /** The type scale the master's text styles carry. Source: the layouts' looks and the
   *  markup's sizes (`TEXT_SIZE_PX`, `stepPx` in the components' markup); the theme tokens
   *  hold no type scale. */
  typeScale: TypeScale;
  /** The theme's hyperlink colours (`hlink`, `folHlink`) as `RRGGBB`, when a file gave them
   *  others than the accent the deck draws links in: no tone of the deck, so an imported
   *  deck keeps them beside its brand (`.liebstoeckel/pptx/deck.json`) for the export. */
  links?: { hlink: string; folHlink: string };
}

/** The type sizes the master's styles carry, in canvas pixels. */
export interface TypeScale {
  /** A slide title. */
  title: number;
  /** Body text, and the size a text box draws without a look. */
  body: number;
  /** The second level of body text (a bullet's detail line). */
  detail: number;
  /** The small line above a title. */
  kicker: number;
}

// ---- text ----

/** How a text draws by default: what a placeholder or a text box states once, so its runs
 *  carry only their own marks. */
export interface TextStyle {
  /** Size in canvas pixels. */
  size: number;
  /** The theme font it uses: the heading (major) or body (minor) face, or the mono face. */
  font: "heading" | "body" | "mono";
  bold?: boolean;
  italic?: boolean;
  /** Drawn in capitals (a kicker). */
  caps?: boolean;
  color?: Color;
  align?: PartAlign;
  /** A bullet before each paragraph. */
  bullet?: boolean;
  /** The height of a line as a multiple of the size (CSS `line-height`); unset: the
   *  application's own single spacing. */
  lineHeight?: number;
  /** Space between letters as a fraction of the size (CSS `letter-spacing` in em). */
  tracking?: number;
  /** Space above each paragraph but the first, in canvas pixels. */
  spaceBefore?: number;
  /** Where the level's text starts, in canvas pixels from the box's left edge: a bullet
   *  hangs in that space, a level without one is indented by it on its second level. Unset:
   *  1.25 times the size. */
  indent?: number;
}

/** One run of equally marked text. `\n` in `text` is a line break inside the paragraph. */
export interface Run {
  text: string;
  marks: CharMarks;
}

export interface Paragraph {
  /** 0 for a text or a point, 1 for a point's detail line. */
  level: 0 | 1;
  runs: Run[];
  align?: PartAlign;
}

// ---- charts ----

/** The chart kinds. A sparkline is a line without axes, and a line without axes reads back
 *  as one; a donut has no axes. */
export type ChartKind = "bar" | "horizontal-bar" | "line" | "area" | "donut" | "sparkline";

/** A native chart with its rows; the writer embeds them as the chart's workbook. */
export interface ChartModel {
  kind: ChartKind;
  /** The category labels (a bar's labels, a line's x values as text). */
  categories: string[];
  /** One series per line, or one for bars, areas and a donut. A missing value is null. */
  series: Array<{ name: string; values: Array<number | null>; color?: Color }>;
  /** A donut's segment colours, or a bar chart's bar colours, by category. */
  pointColors?: Color[];
  /** Axes and a legend are drawn (a sparkline has neither). */
  axes: boolean;
  legend: boolean;
}

// ---- items ----

interface ItemBase {
  /** The item's id on its slide: a layer item's `layer.<id>`, or a part name for a part
   *  placed freely. */
  id: string;
  frame: Rect;
  /** Drawn under the layout's parts (the free layer's `behind`), not in front of them. */
  behind?: boolean;
  /** Turned about its middle, in degrees clockwise (-180 to 180; never a line's: its ends
   *  say where it points). */
  rotate?: number;
  /** The element the item came from in another application's file, written back as it was
   *  while the item is still what the import made of it (its look beyond the core, such as
   *  a theme style, kept). On a group's members: the group, on the first one only. */
  source?: CarriedPart;
  /** A later member of a group the first member's `source` writes: nothing of its own. */
  sourceOf?: string;
  /** While reading: the group the item was flattened out of (the group's element, kept
   *  whole), shared by its members. */
  group?: { key: number; part: CarriedPart };
  /** The step of the slide it shows on (the free layer's `reveal`, counted by order: 1 is
   *  the first press of next); the file's on-click entrance build of that place in the
   *  slide's sequence, fading in. Unset: shown with the slide. */
  reveal?: number;
}

export interface TextItem extends ItemBase {
  kind: "text";
  style: TextStyle;
  paragraphs: Paragraph[];
}

export interface PictureItem extends ItemBase {
  kind: "picture";
  picture: Picture;
  /** What it shows; `""` marks it decorative. */
  alt: string;
  /** The part of the picture shown, in thousandths of a percent cut from each side. */
  crop?: { l: number; t: number; r: number; b: number };
}

/** The free layer's shapes: block arrows and curly braces beside the rectangle, the
 *  ellipse, the line and the arrow (a line with a head). */
export type ShapeKind = "rect" | "ellipse" | "line" | "arrow" | "right-arrow" | "left-arrow" | "left-brace" | "right-brace";

export interface ShapeItem extends ItemBase {
  kind: "shape";
  shape: ShapeKind;
  /** Words inside a rectangle, an ellipse or a block arrow, centred top to bottom. */
  text?: { style: TextStyle; paragraphs: Paragraph[] };
  fill: Color | null;
  stroke: Color | null;
  /** Stroke width in canvas pixels. */
  weight: number;
  /** A rectangle's corner radius in canvas pixels. */
  radius: number;
}

export interface ChartItem extends ItemBase {
  kind: "chart";
  chart: ChartModel;
}

/** A table's cell, resolved: its paragraphs (their runs' marks over the cell's own text),
 *  how far it spans, its fill and what it sets for its words. */
export interface TableCellModel {
  paragraphs: Paragraph[];
  /** Columns and rows it spans (1 when unset). */
  span?: number;
  down?: number;
  /** Its fill, resolved (the header's, a band's, the body's or its own); null: none. */
  fill: Color | null;
  /** Its words' colour, where it is not the table's. */
  color?: Color;
  /** Its words' side, where it is not the table's. */
  align?: PartAlign;
  /** Where its words sit from its top to its bottom, where it is not the table's. */
  valign?: TableVAlign;
}

/** A native table. Its fills are resolved per cell; `fills` are what most cells of the
 *  header, the body and the bands take (see `normalizeTable` in table.ts), so a deck's
 *  table and its file's read back the same. */
export interface TableModel {
  /** The columns' widths in EMU, summing to the frame's width. */
  cols: number[];
  /** The rows: the height each takes at least (in EMU; a row grows to its words) and its
   *  cells, `null` where a spanning cell covers the place. */
  rows: Array<{ h: number; cells: Array<TableCellModel | null> }>;
  /** The first row is the header (its words bold). */
  header: boolean;
  /** Every second body row, from the first, is banded. */
  band: boolean;
  fills: { head: Color | null; body: Color | null; band: Color | null };
  /** The lines between and around every cell: a colour (null: none) and a width in canvas
   *  pixels. */
  lines: { color: Color | null; weight: number };
  /** The words' type: size, face, colour, side, line height. */
  style: TextStyle;
  /** Where most cells' words sit from top to bottom; unset: at the top. */
  valign?: TableVAlign;
}

export interface TableItem extends ItemBase {
  kind: "table";
  table: TableModel;
}

/** Something outside the core, carried instead of converted: a picture that shows it, and
 *  what brings it back unchanged when nobody touched it. */
export interface CarriedItem extends ItemBase {
  kind: "carried";
  picture: Picture | null;
  /** Why it is carried, in words (for the report). */
  why: string;
  /** A foreign element: its XML and the parts it reaches. */
  part?: CarriedPart;
}

export type Item = TextItem | PictureItem | ShapeItem | ChartItem | TableItem | CarriedItem;

/** A foreign element outside the core with its relationship closure: the element's XML
 *  (with the namespace declarations it needs), the relationships it uses by id, and every
 *  part it reaches through them, transitively, with their own relationships. The writer
 *  gives the parts fresh names and renumbers the relationship ids; the XML is otherwise
 *  written back byte for byte. */
export interface CarriedPart {
  xml: string;
  rels: CarriedRel[];
}

export interface CarriedRel {
  /** The id the XML uses (`rId7`). */
  id: string;
  type: string;
  /** A part of the closure, an outside address (`external`, never followed), or another
   *  slide of the deck by its id (a slide link: an action button, an agenda entry), which
   *  the writer points at that slide's part, or leaves out when the deck has no such slide. */
  target: { part: CarriedFile } | { external: string } | { slide: string };
}

export interface CarriedFile {
  /** The part's name in the file it came from, for a readable new name. */
  name: string;
  contentType: string;
  data: Uint8Array;
  rels: CarriedRel[];
}

// ---- layouts and slides ----

/** A placeholder of a slide layout, named after the layout's part it stands for. */
export interface PlaceholderModel {
  /** The part name (`title`, `bullets`, `stat.0.label`). */
  part: string;
  /** Its placeholder type: the slide title, body text, a subtitle, a picture, a chart. */
  type: "title" | "ctrTitle" | "subTitle" | "body" | "pic" | "chart";
  /** Its index on the layout (unique per layout; the title has none in the file). */
  idx: number;
  frame: Rect;
  /** The style of each level (the second is a point's detail line). */
  levels: [TextStyle] | [TextStyle, TextStyle];
  /** The words an empty placeholder shows while editing. */
  prompt?: string;
  /** Where its text sits in its box: at the top (unset), the middle or the bottom. A layout
   *  that centres its column of parts anchors them at the middle, so a part with more or
   *  fewer lines than the layout's typical slide grows both ways, as it does in the column. */
  anchor?: "t" | "ctr" | "b";
}

export const LAYOUT_TYPES = ["title", "secHead", "obj", "twoObj", "picTx", "cust", "blank", "titleOnly"] as const;
export type LayoutType = (typeof LAYOUT_TYPES)[number];

/** One layout: a component of the components package (`BulletsSlide`) and its parts. */
export interface LayoutModel {
  /** The component's name; the slide layout carries it as its name. */
  name: string;
  /** The slide layout type the other application knows it by: only the types that survive
   *  a save there (others come back as `obj` or `cust`). */
  type: LayoutType;
  placeholders: PlaceholderModel[];
  /** The layout's own drawing, under its placeholders on every slide that uses it (a
   *  section's rule, a chart's card). Written, not read back: the layout draws it anew. */
  graphics?: ShapeItem[];
  /** The background the layout draws, read from another application's file: its own, else
   *  its master's (never written: our layouts take the master's). */
  background?: Background;
  /** What the layout draws under its placeholders on every slide that uses it, read from
   *  another application's file: its master's drawing first (unless the layout hides it),
   *  then its own, in the file's own EMU. Never written: an import draws it in the deck's
   *  backdrop, once for all the slides on the layout. */
  drawing?: Item[];
  /** Where the layout's slide number sits and how it draws, read from another application's
   *  file: its slide-number place, and its date, footer and header places (a slide may put
   *  its number in one of those). A slide that shows it (`SlideModel.number`) fills it with
   *  its own number. Never written: an import draws it in the deck's backdrop. */
  number?: Partial<Record<NumberPlace, SlideNumber>>;
}

/** A layout's places a slide number may fill: the slide number's own, the date's, the
 *  footer's and the header's. */
export type NumberPlace = "sldNum" | "dt" | "ftr" | "hdr";

/** A slide number a layout places and styles: a field every slide that shows it fills with
 *  its own place in the deck. */
export interface SlideNumber {
  /** Where its text sits (the box less its insets), in the file's own EMU. */
  frame: Rect;
  style: TextStyle;
  /** Where its text sits in its box: at the top (unset), the middle or the bottom. */
  anchor?: "ctr" | "b";
  /** The number of the deck's first slide (the file's `firstSlideNum`, usually 1). */
  start: number;
}

/** A part's value on a slide: its text, picture or chart, and what the slide overrides. */
export interface PartValue {
  part: string;
  content: { paragraphs: Paragraph[] } | { picture: Picture; alt: string } | { chart: ChartModel };
  /** The part moved or sized by hand on this slide (the slide's `parts` override). */
  frame?: Rect;
  /** Style overrides of the first level. */
  style?: Partial<TextStyle>;
  /** How far, in canvas pixels, the part's text sits below its inherited place on this
   *  slide (above it when negative). The layouts centre their column of parts, so a slide
   *  with more or less text than the typical one draws its parts a little higher or lower;
   *  the slide states that shift and keeps the layout's place (its frame is not restated). */
  offset?: number;
}

/** A slide's own background, over the deck's backdrop. */
export interface Background {
  color?: Color;
  picture?: Picture;
}

/** How a slide comes in: the deck's fade or its sideways push (`slide`), as the file's
 *  fade and push. A slide without one cuts in. */
export interface SlideTransitionModel {
  kind: "fade" | "push";
}

export interface SlideModel {
  /** The slide's id: its file's stem (`03-bullets`), a sanitised id (see ids.ts). */
  id: string;
  /** A layout's name, or null for a slide drawn only from its free layer (on the blank layout). */
  layout: string | null;
  parts: PartValue[];
  /** The free layer and the parts placed freely, in drawing order (later is in front). */
  items: Item[];
  /** Skipped in the deck (source: the entry), hidden in the file. */
  hidden: boolean;
  background?: Background;
  /** The slide hides its layout's and master's drawing (read from another application's
   *  file, where a slide can turn off its master's shapes). */
  hidesDrawing?: boolean;
  /** The slide shows its number in a place of its layout's (read from another
   *  application's file), with the words around it ("Page 3"); the element itself is
   *  `slideXml.number`. */
  number?: { place: NumberPlace; before: string; after: string };
  notes: string;
  /** How the slide comes in. Source: its own `transition` export, else the deck's
   *  `<Present transition>`, else the engine's default fade; unset for a cut (`none`) and
   *  for a transition the file cannot hold (it is reported). */
  transition?: SlideTransitionModel;
  /** Slide-level XML outside the core (a background the core does not draw, a transition,
   *  animation timing), carried with its relationship closure and written back in place;
   *  and `number`, the slide's own slide-number field of another application's file (it
   *  shows its layout's slide number there), kept as it was so it goes back as it came. */
  slideXml?: { bg?: CarriedPart; transition?: CarriedPart; timing?: CarriedPart; number?: CarriedPart };
  /** A slide outside the core: shown as its picture, its source carried in the manifest.
   *  `walked`: a slide drawn by its own code that left as what the browser draws (its items
   *  are that, there is no picture of the whole slide); the source is carried all the same. */
  carried?: {
    picture: Picture | null;
    why: string;
    source?: CarriedSource;
    walked?: boolean;
    /** Where the picture of the whole slide sits, when a file moved or resized it (read only:
     *  an export draws it over the whole slide). */
    frame?: Rect;
    /** A walked slide: where its words come from in its source and its items as written
     *  (see trace/format.ts). Read from a file: untrusted until checked against the deck. */
    trace?: SlideTrace;
    /** A walked slide whose file holds a trace this package does not read, and why. */
    traceProblem?: string;
    /** A walked slide whose title is the title placeholder: it sits on the title-only layout. */
    titled?: boolean;
    /** The whole slide's picture's alternative text, when not its reason: the title's words
     *  of a slide drawn by its own code that is one picture. */
    alt?: string;
  };
}

/** A carried slide's source as the manifest keeps it. Untrusted on the way in: see
 *  `restoreCarried` in ids.ts. */
export interface CarriedSource {
  /** The deck-relative file it was read from, for the report only; never used as a path. */
  file: string;
  /** SHA-256 of the file's text, hex. */
  sha256: string;
  text: string;
}

/** A section of the talk. Source: the entry (a section slide starts one); the file's
 *  section list carries it. */
export interface SectionModel {
  name: string;
  /** The ids of its slides, in order. */
  slides: string[];
}

/** The deck. */
export interface DeckModel {
  /** The deck's id (its folder name), sanitised. */
  id: string;
  title: string;
  brand: BrandModel;
  /** The slot behind every slide. Source: the engine's backdrop, rendered once as a still
   *  picture (it may animate in the deck); a backdrop that varies per slide is a slide
   *  background where it can be one, and carried where it cannot. */
  backdrop: { color: Color; picture?: Picture };
  layouts: LayoutModel[];
  slides: SlideModel[];
  sections: SectionModel[];
  /** The file's own table styles that its kept and carried tables name (each an
   *  `a:tblStyle` element standing on its own): written back into `tableStyles.xml`, so
   *  those tables keep their look. A deck's own tables state every cell's look instead. */
  tableStyles?: string[];
}

/** The slide layout a slide without a layout (a free layer slide) uses: no placeholders. */
export const BLANK_LAYOUT = "Blank";
/** The layout a walked slide with a title sits on: the master's title placeholder alone.
 *  Like the blank layout, the writer's own, never one of the deck's. */
export const TITLE_ONLY_LAYOUT = "Title Only";

export type { CharMarks, HighlightTone, TextTone };
