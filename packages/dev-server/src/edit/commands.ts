// What a person can do by hand in Edit mode, each action once: a command has a
// title, a group, an icon, its keys, whether it applies to what is selected now (and
// why not, in words), its pressed state or current value, and what it runs. The
// edit bars, the slide rail's menu, the keys (keys.ts) and the shortcut sheet all
// take their actions from here, in the dashboard and in the dev shell alike.
// A command that changes the slide returns what it asks for (`edit`: a mark on the
// words being edited, a whole-part change, a list change, a block move, a picture
// change), which the host plans against its own selection and files with one
// function; the others call the host's functions (Undo, a nudge, the rail). Pure and
// browser-safe.

import type { BlockAction } from "./blocks";
import type { Clip, ListOp, ListState } from "./model";
import type { SlideAction } from "./entry";
import { IMAGE_WORDS, type PictureChange, type PictureState } from "./image";
import type { BarAction, BarState, PlaceKind } from "./messages";
import type { PartFigure } from "./parts";
import type { ManyChange, Op, PartChange } from "./model";
import { LAYER_NEW_TEXT, ORDER_LAYER_WORDS, type LayerOrder, type LayerView } from "./model/layer";
import { CHART_WORDS } from "./model/layer-chart";

/** Why a chart on the layer whose import is not one of the deck's registry charts has
 *  no data by hand. */
const FREE_CHART_CODE = "This chart is not one of the deck's registry charts, so its data is changed in code. Ask the assistant.";
import { HIGHLIGHTS, TONES } from "./plan";
import { stepMarks } from "./model/text";
import type { CharMarks } from "@liebstoeckel/components/markup";
import { alignBoxes, distributeBoxes, type AlignKind, type CanvasBox, type PlaceMove } from "./arrange";

export const LINK_WORDS = {
  notAddress: "A link goes to a web address (liebstoeckel.app, https://...) or an email address. Type one of those.",
} as const;

/** A link as a person types it: a bare domain gets https://, a bare email address
 *  mailto:. Null when it is not a web or mail address (`javascript:` and every other
 *  scheme included). */
export function linkHref(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? `mailto:${t}` : `https://${t}`;
  if (!/^(https?:\/\/|mailto:)[^\s()<>"'`\\]+$/.test(withScheme)) return null;
  try {
    if (!withScheme.startsWith("mailto:")) new URL(withScheme);
  } catch {
    return null;
  }
  return withScheme;
}

/** The hand styles a selected layout part has now. */
export interface PartCurrent {
  tone?: string;
  size?: string;
  /** Its size in steps from its own (none: 0). */
  step?: number;
  align?: string;
  bold: boolean;
  italic: boolean;
  hidden: boolean;
  moved: boolean;
  /** Its place in the order of the layout's parts: in front of them (1), behind them
   *  (-1), none (null or left out). */
  z?: 1 | -1 | null;
  /** Why its order among the layout's parts cannot change (null: it can); left out
   *  where the host does not tell. */
  order?: string | null;
}

/** One of several selected parts of a layout slide, as the editor read it from the file. */
export interface ManyItem {
  path: string;
  noun: string;
  /** It has words of its own (text styles go on it). */
  text: boolean;
  current: PartCurrent;
  /** An item of a list (a bullet, a figure): Delete takes it out, Duplicate copies it. */
  item: boolean;
}

/** What the editor knows when a command is drawn or started: what is selected (in
 *  the shapes the editor has for it today) and what its host offers. */
export interface EditState {
  /** Edit mode is on. */
  on: boolean;
  /** A text on the slide is being edited, with what its marks allow. */
  text: BarState | null;
  /** The selected part of a layout slide (a heading, a bullet), in words; `copyWhy`:
   *  why Copy does not take it (nothing: it does). */
  /** `chart`: the part frames the layout's chart (a chart slide's card): no words, so no text tools. */
  part: { noun: string; text: boolean; chart?: boolean; current: PartCurrent; figure: PartFigure | null; copyWhy?: string | null; layer?: LayerView | null; path?: string;
    /** Why it cannot be placed freely (null: it can); left out where the host does not tell. */
    free?: string | null } | null;
  /** The selected part's place among the slide's lists (a bullet, a figure, or the
   *  part around a list): what adding, deleting and moving items may do. */
  list?: ListState | null;
  /** The selected block of an MDX slide, and what can be done with it (null: nothing, `why` says). */
  block: { noun: string; options: { up: boolean; down: boolean; remove: boolean } | null; why: string | null } | null;
  /** A picked chart (a part sized by its props). `data`: whether Properties edits its
   *  data (null: it does; words: why not); left out where the host has no Properties. */
  sized: { why: string | null; data?: string | null } | null;
  /** Two or more parts of a layout slide selected together (`part` is null then);
   *  `deleteWhy`: why Delete takes none of them (a list keeps its minimum). */
  /** `copyWhy`: why they cannot be copied together (null: they can); left out where the
   *  host does not copy several. */
  many?: { items: ManyItem[]; deleteWhy?: string | null; copyWhy?: string | null } | null;
  /** A picked picture the host offers its tools for. */
  picture: PictureState | null;
  /** Something selected on the slide moves with the arrow keys. */
  movable: boolean;
  /** Where the selected parts show on the canvas (canvas pixels, by path), as the slide
   *  last showed them: what Align and Distribute compute from. */
  boxes?: Readonly<Record<string, CanvasBox>> | null;
  canUndo: boolean;
  canRedo: boolean;
  /** A slide of the rail a menu or a key is for. */
  rail: {
    index: number;
    count: number;
    skipped: boolean;
    actionable: boolean;
    off: string | null;
    /** Why this slide's layout cannot be changed by hand (null: it can); left out
     *  where the host does not tell. */
    layoutOff?: string | null;
  } | null;
  /** The editor holds a copied slide, for Paste on the rail. */
  slideCopied?: boolean;
  /** What the host offers at all. */
  /** `modes`: the host has the Look, Point and Edit switch under the stage (the
   *  dashboard); without it an Edit button turns Edit mode on and off (the dev shell). */
  host: { assistant?: boolean; slides?: boolean; nav?: boolean; point?: boolean; modes?: boolean; shortcuts?: boolean; selectAll?: boolean; walk?: boolean; layer?: LayerHost; newSlide?: { off: string | null };
    /** The host places a new item where the person clicks (Insert arms a placing
     *  cursor); `kind`: the one out now, null when none is. */
    place?: { kind: PlaceKind | null };
    /** Change layout for the slide on the stage, or why not. */
    changeLayout?: { off: string | null } };
}

/** Whether the slide on the stage takes text boxes, pictures and shapes on itself:
 *  `true`, or why not in words; `pictures`: the host adds pictures (a file chooser). */
export type LayerHost = { ok: true; pictures?: boolean } | { ok: false; why: string };

/** A change a command asks for on what is selected now: a mark on the words being
 *  edited, a change to all of a layout's selected part (a style, hiding it, its
 *  figure), a change to a list on the slide, a move or removal of the selected MDX
 *  block, a change to the selected picture. */
export type EditAsk =
  | { mark: BarAction }
  | { part: PartChange }
  | { list: ListOp }
  | { block: BlockAction }
  | { picture: PictureChange }
  /** Copy the selected part to the clipboard; `cut` then takes the item out. */
  | { clip: "copy" | "cut" }
  /** Paste what the clipboard held onto the selection (at the caret while typing). */
  | { paste: Clip }
  /** A copy of the selected bullet or figure, right after it. */
  | { duplicate: true }
  /** One change to all of several selected parts, as one change set. */
  | { many: ManyChange }
  /** Ops of the document model on the slide on the stage, as one change: the free
   *  layer's items put on it, ordered, styled, taken out. */
  | { ops: Op[] }
  /** A picture from a file put on the slide's layer (at a point of the canvas, fitted
   *  into `size` when one was drawn). */
  | { layerPicture: { file: File; at?: { x: number; y: number }; size?: { w: number; h: number } } }
  /** A placing cursor for a new item: a click on the slide says where it goes (`file`:
   *  the picture it puts there). `now`: the same entry chosen again, so it goes at the
   *  first free spot beside the content at once. */
  | { placing: { kind: PlaceKind; w: number; h: number; file?: File; now?: boolean } }
  /** Each of the selected parts moved by its own amount (Align, Distribute), as one
   *  change; the selection stays. */
  | { place: PlaceMove[]; done?: string };

/** The host's own functions, which commands call. */
export interface EditActions {
  /** Plan and apply what a command asks for on the host's selection: null once applied
   *  (or handed on, a mark or a block move, whose host says itself how it went), else
   *  why not (also shown by the host). */
  edit(ask: EditAsk): string | null | Promise<string | null>;
  /** Say something under the stage. */
  tell?(text: string): void;
  undo(): void;
  redo(): void;
  nudge(dx: number, dy: number): void;
  /** Stop editing the text (its typing saved first); what is around it stays selected. */
  stopText(): void;
  /** Let go of the selected part, block, chart or picture. */
  unselect(): void;
  /** Put the placing cursor away (Esc while a new item waits for its place). */
  cancelPlace?(): void;
  /** Leave Edit mode. */
  leave(): void;
  /** Hand the selection to the assistant as a pointer for the next message. */
  ask?(): void;
  /** Open the picked chart's data in Properties. */
  chartData?(): void;
  picture?: { replace(file: File): void };
  slide?(action: SlideAction): void;
  /** The editor's own last copy, for Paste from its toolbar and menus. */
  lastClip?(): Clip | null;
  /** The rail: copy this slide (kept by the editor), or paste the copied one after it. */
  slideClip?(what: "copy" | "paste", index: number): void;
  /** Open the gallery of layouts for a new slide after slide `after` (the one on the
   *  stage when null). */
  newSlide?(after: number | null): void;
  /** Open the gallery of layouts to change slide `index`'s layout (the one on the
   *  stage when null). */
  changeLayout?(index: number | null): void;
  askSlide?(index: number): void;
  navigate?(dir: "prev" | "next"): void;
  /** The rail: put the focus on this slide's thumbnail and show the slide. */
  railGo?(index: number): void;
  /** The rail: put the focus on the stage, on the slide shown there. */
  toStage?(): void;
  /** Select every part of the slide on the stage. */
  selectAll?(): void;
  /** Select the next part or item in reading order, the one before, or what is under
   *  the selected one where the menu was opened. */
  walk?(to: "next" | "prev" | "under"): void;
  point?(): void;
  shortcuts?(): void;
}

export type CommandId =
  | "undo"
  | "redo"
  | "bold"
  | "italic"
  | "strike"
  | "underline"
  | "link"
  | "colour"
  | "highlight"
  | "size"
  | "size.up"
  | "size.down"
  | "align"
  | "hide"
  | "reset"
  | "part.free"
  | "layer.putBack"
  | "figure"
  | "item.add"
  | "item.up"
  | "item.down"
  | "item.otherColumn"
  | "item.delete"
  | "copy"
  | "cut"
  | "paste"
  | "duplicate"
  | "block.up"
  | "block.down"
  | "block.delete"
  | "picture.replace"
  | "picture.crop"
  | "picture.fill"
  | "picture.fit"
  | "picture.focus"
  | "picture.description"
  | "chart.data"
  | "layer.forward"
  | "layer.backward"
  | "layer.front"
  | "layer.back"
  | "layer.fill"
  | "layer.outline"
  | "layer.weight"
  | "layer.corners"
  | "insert.text"
  | "insert.picture"
  | "insert.rect"
  | "insert.ellipse"
  | "insert.line"
  | "insert.arrow"
  | "arrange"
  | "nudge.left"
  | "nudge.right"
  | "nudge.up"
  | "nudge.down"
  | "escape"
  | "select.all"
  | "select.next"
  | "select.prev"
  | "select.under"
  | "slide.prev"
  | "slide.next"
  | "mode.point"
  | "mode.leave"
  | "shortcuts"
  | "ask"
  | "slide.new"
  | "slide.layout"
  | "slide.duplicate"
  | "slide.copy"
  | "slide.paste"
  | "slide.skip"
  | "slide.moveUp"
  | "slide.moveDown"
  | "slide.delete"
  | "slide.ask"
  | "rail.prev"
  | "rail.next"
  | "rail.first"
  | "rail.last"
  | "rail.stage";

export type CommandGroup = "history" | "clipboard" | "text" | "part" | "list" | "block" | "picture" | "chart" | "layer" | "insert" | "move" | "select" | "slides" | "mode" | "assistant";

/** The groups in the order the shortcut sheet lists them, with their headings. */
export const GROUPS: ReadonlyArray<{ id: CommandGroup; title: string }> = [
  { id: "history", title: "Undo and redo" },
  { id: "clipboard", title: "Copy and paste" },
  { id: "text", title: "Text" },
  { id: "part", title: "Parts of a layout" },
  { id: "list", title: "Bullets and figures" },
  { id: "block", title: "Blocks" },
  { id: "picture", title: "Pictures" },
  { id: "chart", title: "Charts" },
  { id: "layer", title: "Text boxes, pictures and shapes" },
  { id: "insert", title: "Adding to the slide" },
  { id: "move", title: "Moving" },
  { id: "select", title: "Selection" },
  { id: "slides", title: "Slides" },
  { id: "mode", title: "Edit mode" },
  { id: "assistant", title: "Assistant" },
];

/** Shown; hidden (not for this selection); shown but off for now, with why in words
 *  (Paste with nothing copied, Move up on the first bullet); or `absent`: never for
 *  this kind of selection (Bold on a picture, Copy on a chart), so the toolbar and the
 *  menus leave it out, while its key still says why. */
export type When = "shown" | "hidden" | { disabled: string } | { absent: string };

/** Why a command is off or left out, from what `when` says (null: it is shown). */
export const whyNot = (w: When): string | null => (typeof w === "object" ? ("disabled" in w ? w.disabled : w.absent) : null);

/** What a run asks of its host: input first (a menu, a field, a file), or why it
 *  was not applied; null when it ran. */
export type RunResult = null | { input: "link" | "figure" | "description" | "focus" | "crop" | "picture-file" | "colour" | "highlight" | "size" | "align" | "fill" | "outline" | "weight" | "corners" | "arrange" } | { refused: string };

/** What a run returns: its result, or a change for the host to plan and apply (`done`:
 *  words to say once it is applied). */
export type RunOut = RunResult | Promise<RunResult> | { edit: EditAsk; done?: string };

/** The value a run takes: a menu's choice (null: "as the slide sets it"), a typed
 *  field, a file, a point, or the key that started it. */
export interface RunArg {
  /** What a paste brought, read and checked by the editor. */
  clip?: Clip;
  value?: string | null;
  file?: File;
  point?: { x: number; y: number };
  /** The size drawn for a new item at `point` (a line's other end, as how far it is). */
  size?: { w: number; h: number };
  /** A crop: the point of the picture that stays in view (percent) and its zoom (1 to 4). */
  crop?: { x: number; y: number; zoom: number };
  key?: string;
}

export interface CommandOption {
  value: string | null;
  label: string;
  /** Where a colour sits in a grid of swatches: the text colours, the brand's colours,
   *  their soft tints, their strong shades, the chart colours. */
  group?: "text" | "brand" | "soft" | "strong" | "chart";
}

export interface Command {
  id: CommandId;
  title(s: EditState): string;
  group: CommandGroup;
  /** A lucide icon name; each host draws its own. */
  icon: string;
  /** Key names as keys.ts writes them (`Mod+B`, `Shift+ArrowLeft`). */
  keys: readonly string[];
  /** When its keys work, in the shortcut sheet's words ("with a part selected"). */
  keyWhen?: string;
  when(s: EditState): When;
  /** `mixed`: some of several selected parts have it, some do not. */
  state?(s: EditState): { pressed?: boolean; value?: string | null; mixed?: boolean };
  options?(s: EditState): CommandOption[];
  /** Changes the deck's source: started from the deck's page, it is rate limited. */
  changes?: boolean;
  /** Never started by a key from the deck's page (the rail, the assistant). */
  editorOnly?: boolean;
  /** Its keys work only with the focus on a slide in the rail, and there also
   *  outside Edit mode (the rail's slide actions are there in both). */
  rail?: boolean;
  /** Its key arrives as the browser's paste event, which carries the clipboard: it is
   *  never taken from a keydown (that would stop the paste). */
  pasteKey?: boolean;
  run(s: EditState, a: EditActions, arg?: RunArg): RunOut;
}

/** What a selected block is, in words, from its tag. */
export function blockNoun(tag: string): string {
  if (tag === "li") return "bullet";
  if (/^h[1-6]$/.test(tag)) return "heading";
  if (tag === "p") return "paragraph";
  if (tag === "ul" || tag === "ol") return "list";
  if (tag === "img") return "image";
  if (tag === "blockquote") return "quote";
  if (tag === "table") return "table";
  return "part";
}

/** How far out of the selection Esc is: typing, a part, nothing. */
export function selectionLevel(s: EditState): "text" | "object" | "none" {
  if (s.text) return "text";
  if (s.part || s.block || s.sized || s.picture || s.many) return "object";
  return "none";
}

/** What a further Esc says with nothing selected: Edit mode stays on, and how to leave
 *  it, with the mode switch (the dashboard) or with an Edit button (the dev shell). */
export const STAYS_ON = { modes: "Edit mode stays on. Look or E leaves it.", button: "Edit mode stays on. The Edit button or E leaves it." } as const;

// With a part that has text selected on the slide, a letter typed there goes into
// its text: these keys are shortcuts only with nothing like that selected.
const LETTER_KEYS = "with no text selected on the slide (Esc first: a letter goes into a selected text)";

export const ALIGNS = [
  { value: "start", label: "Left" },
  { value: "center", label: "Centre" },
  { value: "end", label: "Right" },
] as const;

const AS_SET: CommandOption = { value: null, label: "As the slide sets it" };
const NO_TEXT_STYLE = "Colours and sizes go on its words: click a text inside it.";
const NO_TEXT_ALIGN = "Alignment goes on its words: click a text inside it.";
const SLIDE_IN_CODE = "This slide is built in code in the deck's main file. The assistant can change it.";

const refused = (why: string | null | void): RunResult => (why ? { refused: why } : null);

const COUNTS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const counted = (n: number) => COUNTS[n] ?? String(n);
const NO_WORDS_MANY = "None of the selected parts has words to format.";
const MIXED_MANY = "Marks, colours and sizes go on words, and some of the selected parts have none (a picture, a shape). Select only parts with words to format them together.";
const ONE_AT_A_TIME = "Copy, cut and paste take one part at a time: click one part first.";
const NO_WORDS_PICTURE = "A picture has no words to format.";
const NO_WORDS_CHART = "A chart has no words to format. Its data is in Properties when the chart itself is selected.";

/** The selected parts with words of their own, when several are selected. */
const manyText = (s: EditState) => (s.many ? s.many.items.filter((i) => i.text) : []);
/** Text styles for several selected parts: only when every one of them has words (a
 *  mark that silently skipped the picture among them would mislead); else why not. */
function manyWords(s: EditState): When {
  const t = manyText(s);
  if (!s.many || t.length === s.many.items.length) return "shown";
  return { absent: t.length === 0 ? NO_WORDS_MANY : MIXED_MANY };
}
/** A selected part without words that never takes text styles (a shape, a picture):
 *  why, else null (a part whose words are inside it says to click them instead). */
function wordless(s: EditState, shape: string): { absent: string } | null {
  if (s.part?.chart && !s.part.layer) return { absent: NO_WORDS_CHART };
  if (s.part?.layer && !s.part.text) return { absent: s.part.layer.kind === "image" ? NO_WORDS_PICTURE : shape };
  if (s.picture) return { absent: NO_WORDS_PICTURE };
  return null;
}
/** How many of the selected parts a command applies to, in words: "3 parts", "2 of 3 parts". */
export function appliesTo(n: number, total: number): string {
  return n === total ? `${counted(n)} parts` : `${counted(n)} of ${counted(total)} selected parts`;
}
/** One value all of several parts share, else null (they differ, or none sets it). */
function common(items: readonly ManyItem[], key: "tone" | "size" | "align"): string | null {
  const v = items[0]?.current[key] ?? null;
  return items.every((i) => (i.current[key] ?? null) === v) ? v : null;
}
const edit = (ask: EditAsk, done?: string): RunOut => ({ edit: ask, ...(done ? { done } : {}) });

/** Bold, italic, strike, underline: on the words of the text being edited (a toggle),
 *  and bold and italic on all of a selected layout part's text. */
function mark(id: "bold" | "italic" | "strike" | "underline", title: string, icon: string, keys: string[]): Command {
  // Strike and underline go on words only, never on a whole part.
  const words = id === "strike" || id === "underline";
  return {
    id,
    title(s) {
      const t = manyText(s);
      if (!s.text && !words && s.many && t.length) return t.every((i) => i.current[id as "bold" | "italic"]) ? `${title} off: ${appliesTo(t.length, s.many.items.length)}` : `${title}: ${appliesTo(t.length, s.many.items.length)}`;
      return s.text || words || !s.part ? title : s.part.current[id as "bold" | "italic"] ? `${title} off for all of ${s.part.noun}` : `${title}, all of ${s.part.noun}`;
    },
    group: "text",
    icon,
    keys,
    keyWhen: words ? "with words selected" : "with words selected, or a part of a layout",
    changes: true,
    when(s) {
      if (s.text) {
        const on = s.text.active[id];
        if (!s.text.marks || (!s.text.range && !on)) return { disabled: s.text.hint ?? "Select some words first." };
        return "shown";
      }
      if (!words && s.part?.text) return "shown";
      if (!words && s.many) return manyWords(s);
      return "hidden";
    },
    state(s) {
      if (!s.text && !words && s.many) {
        const t = manyText(s);
        const on = t.filter((i) => i.current[id as "bold" | "italic"]).length;
        return { pressed: t.length > 0 && on === t.length, mixed: on > 0 && on < t.length };
      }
      return { pressed: s.text ? s.text.active[id] : !words && !!s.part?.current[id as "bold" | "italic"] };
    },
    run(s) {
      if (s.text) return edit({ mark: s.text.active[id] ? { unwrap: id } : { wrap: { kind: "format", format: id } } });
      if (s.many && !words) {
        const t = manyText(s);
        return edit({ many: { kind: "style", [id]: !t.every((i) => i.current[id as "bold" | "italic"]) } });
      }
      if (s.part && !words) return edit({ part: { kind: "style", [id]: !s.part.current[id as "bold" | "italic"] } });
      return null;
    },
  };
}

const TONE_OPTIONS: CommandOption[] = TONES.map((t) => ({ value: t.value, label: t.label, group: t.group }));
/** The colours words take by hand: not the soft tints, which sit close to the background
 *  and do not read as text there (they are a highlight's and a shape's fill). A file
 *  may still name one. */
const WORD_TONES: CommandOption[] = TONE_OPTIONS.filter((t) => t.group !== "soft");

/** Colour: of the selected words (or the whole text) while typing, of all of a
 *  selected part's text otherwise. "As the slide sets it" takes the colour off (the
 *  words' colour while typing, a part's style otherwise). */
const COLOUR: Command = {
  id: "colour",
  title: (s) => {
    const t = manyText(s);
    return !s.text && s.many && t.length ? `Colour: ${appliesTo(t.length, s.many.items.length)}` : "Colour";
  },
  group: "text",
  icon: "palette",
  keys: [],
  changes: true,
  when(s) {
    if (s.text) return s.text.marks ? "shown" : { disabled: s.text.hint ?? "Only the words of this text change here." };
    if (s.part) return s.part.text ? "shown" : (wordless(s, "Colours of a shape are its Fill and Outline.") ?? { disabled: NO_TEXT_STYLE });
    if (s.many) return manyWords(s);
    return "hidden";
  },
  state: (s) => ({ value: s.text ? s.text.active.tone : s.many ? common(manyText(s), "tone") : (s.part?.current.tone ?? null) }),
  options: (s) => [...WORD_TONES, ...(s.text || s.part || s.many ? [AS_SET] : [])],
  run(s, a, arg) {
    if (!arg || arg.value === undefined) return { input: "colour" };
    const v = arg.value;
    if (s.text) {
      if (v === null) return s.text.active.tone ? edit({ mark: { unwrap: "tone" } }) : null;
      if (!TONES.some((t) => t.value === v)) return null;
      return edit({ mark: { restyle: "tone", value: v } });
    }
    if (s.part) return edit({ part: { kind: "style", tone: v } });
    if (s.many) return edit({ many: { kind: "style", tone: v } });
    return null;
  },
};

// ---- sizes in steps: Smaller, the size shown, Larger ----

const SIZE_WORDS = {
  shape: "A shape has no words to size. Its line is its Weight.",
  largest: "Already as large as a size by hand goes (8 steps up).",
  smallest: "Already as small as a size by hand goes (4 steps down).",
  noSize: "This has no size of its own: it is as the slide sets it.",
} as const;

/** What the size control acts on now: the words being edited, a part (a layout's, a
 *  text box), or several parts; with the size it shows (null: they differ, or the
 *  slide has not said yet) and whether a step up or down is still in the range. */
interface SizeTarget {
  px: number | null;
  /** The sizes differ (the bar shows a dash). */
  mixed: boolean;
  up: boolean;
  down: boolean;
  /** It has a size of its own that "as the slide sets it" takes off. */
  own: boolean;
}

/** Whether a text with this fixed size and step can still go one step `by`. */
function canStep(size: string | null | undefined, step: number | null | undefined, by: 1 | -1, own: number | null | undefined): boolean {
  const m = stepMarks({ ...(size ? { size: size as CharMarks["size"] } : {}), ...(step ? { step: step as CharMarks["step"] } : {}) }, by, own ?? null);
  // Without the text's own size a fixed size cannot be turned into steps yet: the run says so.
  return m !== "limit";
}

type Off = { disabled: string } | { absent: string };
const isOff = (z: SizeTarget | Off): z is Off => "disabled" in z || "absent" in z;

function sizeTarget(s: EditState): SizeTarget | Off | null {
  if (s.text) {
    if (!s.text.marks) return { disabled: s.text.hint ?? "Only the words of this text change here." };
    const a = s.text.active;
    const step = a.step ? Number(a.step) : 0;
    const px = s.text.px ?? null;
    const mixed = px === null && s.text.range;
    // Words of several sizes: each goes from its own, so the run says when none can.
    return { px, mixed, up: mixed || canStep(a.size, step, 1, s.text.own), down: mixed || canStep(a.size, step, -1, s.text.own), own: !!a.size || !!step || s.text.range };
  }
  if (s.part) {
    if (!s.part.text) return wordless(s, SIZE_WORDS.shape) ?? { disabled: NO_TEXT_STYLE };
    const c = s.part.current;
    const box = s.part.path ? s.boxes?.[s.part.path] : undefined;
    const step = s.part.layer ? s.part.layer.step : (c.step ?? 0);
    const size = s.part.layer ? null : c.size;
    return { px: box?.px ?? null, mixed: false, up: canStep(size, step, 1, box?.own), down: canStep(size, step, -1, box?.own), own: !!size || !!step };
  }
  if (s.many) {
    const t = manyText(s);
    const w = manyWords(s);
    if (w !== "shown") return w as Off;
    const sizes = new Set(t.map((i) => s.boxes?.[i.path]?.px ?? null));
    const px = sizes.size === 1 ? [...sizes][0]! : null;
    const can = (by: 1 | -1) => t.some((i) => canStep(i.current.size, i.current.step, by, s.boxes?.[i.path]?.own));
    return { px, mixed: sizes.size > 1, up: can(1), down: can(-1), own: t.some((i) => !!i.current.size || !!i.current.step) };
  }
  return null;
}

/** Larger (A+) and Smaller (A-): one step (12.5 percent) from the size the words or
 *  the part show now, each of several from its own; a fixed size becomes the first step
 *  past it. One change, one Undo, per press. */
function stepCommand(id: "size.up" | "size.down", by: 1 | -1): Command {
  const word = by > 0 ? "Larger" : "Smaller";
  return {
    id,
    title(s) {
      const t = manyText(s);
      if (!s.text && s.many && t.length) return `${word}: ${appliesTo(t.length, s.many.items.length)}, each one step`;
      const z = sizeTarget(s);
      return z && !isOff(z) && z.mixed ? `${word}: each one step ${by > 0 ? "up" : "down"}` : `${word} (one step)`;
    },
    group: "text",
    icon: by > 0 ? "a-arrow-up" : "a-arrow-down",
    keys: [by > 0 ? "Mod+Shift+." : "Mod+Shift+,"],
    keyWhen: "with words selected, or a part with words",
    changes: true,
    when(s) {
      const z = sizeTarget(s);
      if (!z) return "hidden";
      if (isOff(z)) return z;
      if (!(by > 0 ? z.up : z.down)) return { disabled: by > 0 ? SIZE_WORDS.largest : SIZE_WORDS.smallest };
      return "shown";
    },
    run(s) {
      const z = sizeTarget(s);
      if (!z || isOff(z)) return z ? { refused: whyNot(z)! } : null;
      if (!(by > 0 ? z.up : z.down)) return { refused: by > 0 ? SIZE_WORDS.largest : SIZE_WORDS.smallest };
      if (s.text) return edit({ mark: { step: by, own: s.text.own ?? null } });
      if (s.part?.layer && s.part.path) {
        const next = s.part.layer.step + by;
        return edit({ ops: [{ op: "set", path: s.part.path, value: { step: next === 0 ? null : next } }] });
      }
      if (s.part) {
        const own = s.part.path ? s.boxes?.[s.part.path]?.own : undefined;
        return edit({ part: { kind: "step", by, ...(own ? { own } : {}) } });
      }
      if (s.many) {
        const own: Record<string, number> = {};
        for (const i of manyText(s)) {
          const o = s.boxes?.[i.path]?.own;
          if (o) own[i.path] = o;
        }
        return edit({ many: { kind: "step", by, own } });
      }
      return null;
    },
  };
}

/** The size the words or the part show now, in canvas pixels (a dash when they
 *  differ), between Smaller and Larger; its one choice takes the size off. */
const SIZE: Command = {
  id: "size",
  title(s) {
    const z = sizeTarget(s);
    if (!z || isOff(z)) return "Size";
    return z.px !== null ? `Size: ${z.px} (canvas pixels)` : z.mixed ? "Size: the selection has more than one size" : "Size";
  },
  group: "text",
  icon: "a-large-small",
  keys: [],
  changes: true,
  when(s) {
    const z = sizeTarget(s);
    if (!z) return "hidden";
    return isOff(z) ? z : "shown";
  },
  state(s) {
    const z = sizeTarget(s);
    if (!z || isOff(z)) return { value: null };
    return { value: z.px !== null ? String(z.px) : null, mixed: z.mixed };
  },
  options: () => [AS_SET],
  run(s, _a, arg) {
    if (!arg || arg.value === undefined) return { input: "size" };
    if (arg.value !== null) return null;
    const z = sizeTarget(s);
    if (!z || isOff(z)) return z ? { refused: whyNot(z)! } : null;
    if (!z.own) return { refused: SIZE_WORDS.noSize };
    if (s.text) return edit({ mark: { unwrap: "size" } });
    if (s.part) return edit({ part: { kind: "style", size: null } });
    if (s.many) return edit({ many: { kind: "style", size: null } });
    return null;
  },
};

/** Highlight: the selected words (or the whole text) drawn on a brand colour's soft
 *  tint while typing; None takes it off. */
const HIGHLIGHT: Command = {
  id: "highlight",
  title: () => "Highlight",
  group: "text",
  icon: "highlighter",
  keys: [],
  changes: true,
  when(s) {
    // Like strike and underline, on words only: not offered for a whole part.
    if (s.text) return s.text.marks ? "shown" : { disabled: s.text.hint ?? "Only the words of this text change here." };
    return "hidden";
  },
  state: (s) => ({ value: s.text?.active.highlight ?? null }),
  options: () => [...HIGHLIGHTS.map((h) => ({ value: h.value, label: h.label })), { value: null, label: "None" }],
  run(s, _a, arg) {
    if (!arg || arg.value === undefined) return { input: "highlight" };
    if (!s.text) return null;
    const v = arg.value;
    if (v === null) return s.text.active.highlight ? edit({ mark: { unwrap: "highlight" } }) : null;
    if (!HIGHLIGHTS.some((h) => h.value === v)) return null;
    return edit({ mark: { restyle: "highlight", value: v } });
  },
};

// ---- lining parts up: Align and Distribute ----

const ARRANGE_ALIGN: ReadonlyArray<{ value: AlignKind; label: string; many: string; one: string }> = [
  { value: "left", label: "Align left", many: "on their left edges", one: "to the slide's left edge" },
  { value: "centre", label: "Align centre", many: "on their centres, across", one: "to the middle of the slide, across" },
  { value: "right", label: "Align right", many: "on their right edges", one: "to the slide's right edge" },
  { value: "top", label: "Align top", many: "on their top edges", one: "to the slide's top edge" },
  { value: "middle", label: "Align middle", many: "on their middles, down", one: "to the middle of the slide, down" },
  { value: "bottom", label: "Align bottom", many: "on their bottom edges", one: "to the slide's bottom edge" },
];
const ARRANGE_SPREAD = [
  { value: "horizontal", label: "Distribute horizontally", words: "across" },
  { value: "vertical", label: "Distribute vertically", words: "down" },
] as const;
const ARRANGE_WORDS = {
  codeChart: "On a slide built in code a chart resizes but does not move. The assistant can move it.",
  unseen: "The slide has not shown where the selection is yet. Try again in a moment.",
  three: "Distribute spaces three or more parts evenly. Shift+click one more part, then try again.",
  aligned: "Already lined up.",
  spaced: "Already evenly spaced.",
} as const;

/** The selected parts' paths an alignment moves: a part inside another selected one
 *  (a bullet with its list) goes with that one. */
function arrangePaths(s: EditState): string[] {
  const all = s.many ? s.many.items.map((i) => i.path) : s.part?.path ? [s.part.path] : [];
  return all.filter((p) => !all.some((q) => q !== p && p.startsWith(`${q}.`)));
}

/** Align a selection (to the box around it, or one part to the slide) and Distribute
 *  three or more: moves computed from where the slide shows the parts, written as one
 *  change (a layer item's own numbers, a layout part's offset). */
const ARRANGE: Command = {
  id: "arrange",
  title: (s) => (s.many ? "Align and distribute" : "Align on the slide"),
  group: "move",
  icon: "align-start-vertical",
  keys: [],
  changes: true,
  when(s) {
    if (!s.on || s.text) return "hidden";
    if (s.many) return "shown";
    if (s.part) return s.part.path ? "shown" : "hidden";
    // A chart that cannot move at all says why; a block or a chart that is dragged into
    // place (an offset around it) has no Align: nothing to line it up with by hand.
    if (s.sized && !s.movable) return { absent: ARRANGE_WORDS.codeChart };
    return "hidden";
  },
  options(s) {
    const align: CommandOption[] = ARRANGE_ALIGN.map((a) => ({ value: a.value, label: a.label }));
    // One part lines up with the slide; spacing takes several.
    return s.many ? [...align, ...ARRANGE_SPREAD.map((d) => ({ value: d.value, label: d.label }))] : align;
  },
  run(s, _a, arg) {
    if (!arg || arg.value === undefined || arg.value === null) return { input: "arrange" };
    const paths = arrangePaths(s);
    const boxes = paths.map((path) => {
      const b = s.boxes?.[path];
      return b ? { path, x: b.x, y: b.y, w: b.w, h: b.h } : null;
    });
    if (paths.length === 0 || boxes.some((b) => !b)) return { refused: ARRANGE_WORDS.unseen };
    const placed = boxes as Array<NonNullable<(typeof boxes)[number]>>;
    const align = ARRANGE_ALIGN.find((a) => a.value === arg.value);
    const spread = ARRANGE_SPREAD.find((d) => d.value === arg.value);
    let moves: PlaceMove[] | null;
    let done: string;
    if (align) {
      moves = alignBoxes(align.value, placed);
      done = placed.length === 1 ? `${capital(s.part?.noun ?? "the part")} moved ${align.one}.` : `${capital(counted(placed.length))} parts lined up ${align.many}.`;
      if (moves.length === 0) return { refused: ARRANGE_WORDS.aligned };
    } else if (spread && s.many) {
      moves = distributeBoxes(spread.value, placed);
      if (!moves) return { refused: ARRANGE_WORDS.three };
      if (moves.length === 0) return { refused: ARRANGE_WORDS.spaced };
      done = `${capital(counted(placed.length))} parts spaced evenly ${spread.words}.`;
    } else return null;
    // The host says it (or how many of the parts took it).
    return edit({ place: moves, done });
  },
};

function nudge(id: "nudge.left" | "nudge.right" | "nudge.up" | "nudge.down", dx: number, dy: number, base: string, words: string): Command {
  return {
    id,
    title: () => `Nudge ${words} (Shift: 10 px)`,
    group: "move",
    icon: `arrow-${words}`,
    keys: [base, `Shift+${base}`],
    keyWhen: "with a part selected that moves",
    // Only when something moves: with nothing selected the arrows turn slides.
    when: (s) => (s.on && !s.text && s.movable ? "shown" : "hidden"),
    run(_s, a, arg) {
      const step = arg?.key?.startsWith("Shift+") ? 10 : 1;
      a.nudge(dx * step, dy * step);
      return null;
    },
  };
}

/** Tab and Shift+Tab with a part selected (never while typing: Tab stays in the text):
 *  the slide's parts and items in reading order. */
function walkCommand(id: "select.next" | "select.prev", title: string, icon: string, keys: readonly string[], to: "next" | "prev"): Command {
  return {
    id,
    title: () => title,
    group: "select",
    icon,
    keys,
    keyWhen: "with a part selected (not while typing)",
    when: (s) => (s.on && !s.text && !s.many && s.part && s.host.walk ? "shown" : "hidden"),
    run: (_s, a) => (a.walk?.(to), null),
  };
}

const ON_RAIL = "with a slide in the rail focused";
const NEW_AFTER_CODE = "This slide is built in code in the deck's main file, so a new slide cannot go after it by hand. Choose another slide, or ask the assistant.";

function railCommand(id: "slide.duplicate" | "slide.skip" | "slide.moveUp" | "slide.moveDown" | "slide.delete", title: (s: EditState) => string, icon: string, keys: readonly string[], act: (index: number, s: EditState) => SlideAction, edge?: (r: NonNullable<EditState["rail"]>) => string | null): Command {
  return {
    id,
    title,
    group: "slides",
    icon,
    keys,
    ...(keys.length ? { keyWhen: ON_RAIL } : {}),
    changes: true,
    editorOnly: true,
    rail: true,
    when(s) {
      const r = s.rail;
      if (!r || !s.host.slides) return "hidden";
      if (r.off) return { disabled: r.off };
      if (!r.actionable) return { disabled: SLIDE_IN_CODE };
      const e = edge?.(r);
      return e ? { disabled: e } : "shown";
    },
    run(s, a) {
      if (s.rail) a.slide?.(act(s.rail.index, s));
      return null;
    },
  };
}

/** Up, Down, Home and End on the rail: the focus goes to that slide, which shows on
 *  the stage. At either end of the list it stays. */
function railWalk(id: "rail.prev" | "rail.next" | "rail.first" | "rail.last", title: string, icon: string, key: string, to: (r: NonNullable<EditState["rail"]>) => number): Command {
  return {
    id,
    title: () => title,
    group: "slides",
    icon,
    keys: [key],
    keyWhen: ON_RAIL,
    editorOnly: true,
    rail: true,
    when: (s) => (s.rail ? "shown" : "hidden"),
    run(s, a) {
      const r = s.rail;
      if (!r || r.count === 0) return null;
      a.railGo?.(Math.min(r.count - 1, Math.max(0, to(r))));
      return null;
    },
  };
}

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const styledNow = (c: PartCurrent) => c.moved || !!c.tone || !!c.size || !!c.align || c.bold || c.italic || c.hidden;

const LAYER_ITEM = /^layer\.[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const COPY_LAYOUT = "Copy and paste of whole parts work on slides made from a layout. Click into a text to copy its words.";
const COPY_NOT = "Only texts, bullets and figures can be copied by hand.";
/** Copy and Cut on a chart slide's chart frame: the chart stays with its slide. */
const COPY_CHART_FRAME = "A chart slide's chart stays with its slide: copy the whole slide in the slide list, or put a chart of its own on any slide with Insert > Chart.";
const PASTE_KEYS = "Nothing copied here yet. To paste from another app, press Ctrl+V (Cmd+V on a Mac).";

/** Why the selection is never copied, cut or pasted onto by hand (left out of the
 *  toolbar and the menus, said when its key is pressed), null when it is, "hidden"
 *  with nothing selected. */
function clipWhy(s: EditState): { absent: string } | { disabled: string } | null | "hidden" {
  // Several parts: together where the host copies several and they go together.
  if (s.many) return s.many.copyWhy === undefined ? { absent: ONE_AT_A_TIME } : s.many.copyWhy ? { disabled: s.many.copyWhy } : null;
  if (s.part) return null;
  if (s.block) return { absent: COPY_LAYOUT };
  if (s.sized || s.picture) return { absent: COPY_NOT };
  return "hidden";
}

/** The selected bullet or figure, whole (not one of its pieces), or null. */
const wholeItem = (s: EditState) => (s.list && s.list.index !== null && !s.list.piece ? s.list : null);

/** Move the selected item up or down in its list (Alt+Up, Alt+Down). */
function itemMove(id: "item.up" | "item.down", by: -1 | 1): Command {
  return {
    id,
    title: (s) => `Move ${s.list?.noun ?? "the item"} ${by < 0 ? "up" : "down"}`,
    group: "list",
    icon: by < 0 ? "arrow-up" : "arrow-down",
    keys: [by < 0 ? "Alt+ArrowUp" : "Alt+ArrowDown"],
    keyWhen: "with a bullet or a figure selected",
    changes: true,
    when(s) {
      const l = s.list;
      if (!l || l.index === null || s.text) return "hidden";
      if (l.why) return { disabled: l.why };
      if (by < 0 && l.index === 0) return { disabled: `This is the first ${l.noun}.` };
      if (by > 0 && l.index >= l.count - 1) return { disabled: `This is the last ${l.noun}.` };
      return "shown";
    },
    run(s, a) {
      const l = s.list;
      if (!l || l.index === null) return null;
      return edit({ list: { op: "move", path: `${l.list}.${l.index}`, to: { list: l.list, index: l.index + by } } });
    },
  };
}


// ---- the free layer: text boxes, pictures and shapes on the slide ----

/** The selected item of the free layer, and its path. */
const layerOf = (s: EditState): (LayerView & { path: string }) | null => (s.part?.layer && !s.text && !s.many ? { ...s.part.layer, path: `layer.${s.part.layer.id}` } : null);
const ops = (list: Op[], done?: string): RunOut => edit({ ops: list }, done);
const FREE_UNSEEN = "The slide has not shown where this part is yet. Try again in a moment.";
/** What each step does, in words, for its tooltip. */
const ORDER_TITLES: Record<LayerOrder, string> = {
  forward: "one step: from behind the layout's text to in front of it, too",
  backward: "one step: from in front of the layout's text to behind it, too",
  front: "in front of everything on the slide",
  back: "behind the layout's own text and pictures",
};

/** The steps of a layout part's order among the layout's parts: -1, none, 1. */
const Z_STEP: Record<LayerOrder, (z: 1 | -1 | null) => 1 | -1 | null> = {
  forward: (z) => (z === -1 ? null : 1),
  backward: (z) => (z === 1 ? null : -1),
  front: () => 1,
  back: () => -1,
};

/** Bring forward, Send backward, To front, To back: one order per slide, the items
 *  behind the layout's content, the content, the items in front; for a layout part
 *  moved by hand, its order among the layout's parts. */
function order(id: "layer.forward" | "layer.backward" | "layer.front" | "layer.back", title: string, icon: string, to: LayerOrder): Command {
  return {
    id,
    title: (s) => (layerOf(s) ? `${title}: ${ORDER_TITLES[to]}` : `${title}: ${to === "forward" || to === "front" ? "in front of" : "behind"} the layout's other parts`),
    group: "layer",
    icon,
    keys: [],
    changes: true,
    when(s) {
      const v = layerOf(s);
      if (v) {
        const fwd = to === "forward" || to === "front";
        const why = v.order ? v.order[to] : v.count < 2 ? "It is the only text box, picture or shape on this slide." : fwd && v.index >= v.count - 1 ? ORDER_LAYER_WORDS.front : !fwd && v.index === 0 ? ORDER_LAYER_WORDS.back : null;
        return why ? { disabled: why } : "shown";
      }
      // A part of the layout that was moved: its order among the layout's parts.
      const p = s.part;
      if (!s.on || s.text || s.many || !p || p.layer || p.current.order === undefined) return "hidden";
      if (p.current.order) return { disabled: p.current.order };
      const z = p.current.z ?? null;
      if (Z_STEP[to](z) === z) return { disabled: to === "forward" || to === "front" ? `${capital(p.noun)} is in front of the layout's other parts already.` : `${capital(p.noun)} is behind the layout's other parts already.` };
      return "shown";
    },
    run(s) {
      const v = layerOf(s);
      if (v) return ops([{ op: "order", path: v.path, to }]);
      const p = s.part;
      if (!p || p.layer) return null;
      return edit({ part: { kind: "order", z: Z_STEP[to](p.current.z ?? null) } });
    },
  };
}

const WEIGHTS: CommandOption[] = [
  { value: "thin", label: "Thin" },
  { value: "regular", label: "Regular" },
  { value: "bold", label: "Bold" },
];
const CORNERS: CommandOption[] = [
  { value: "none", label: "Square" },
  { value: "soft", label: "Soft" },
  { value: "round", label: "Round" },
];
const toneOptions = (): CommandOption[] => [...TONE_OPTIONS, { value: "none", label: "None" }];

/** What a shape's first fill says under the stage. */
export const BEHIND_HINT = "Filled. If it covers the slide's words, Send to back puts it behind the text.";

/** Fill, Outline, Weight, Corners of a selected shape: from the brand's tones and the
 *  closed sets, never a free value. */
function shapeSetting(id: "layer.fill" | "layer.outline" | "layer.weight" | "layer.corners", title: string, icon: string, key: "fill" | "stroke" | "weight" | "radius", input: "fill" | "outline" | "weight" | "corners", fits: (v: LayerView) => string | null): Command {
  return {
    id,
    title: () => title,
    group: "layer",
    icon,
    keys: [],
    changes: true,
    when(s) {
      const v = layerOf(s);
      if (!v || v.kind !== "shape") return "hidden";
      // A setting the shape has no use for (a line's fill) is left out, with why for a key.
      const why = fits(v);
      return why ? { absent: why } : "shown";
    },
    state: (s) => ({ value: layerOf(s)?.[key] ?? null }),
    options: () => (key === "weight" ? WEIGHTS : key === "radius" ? CORNERS : toneOptions()),
    run(s, _a, arg) {
      const v = layerOf(s);
      if (!v) return null;
      if (!arg || arg.value === undefined) return { input };
      // A shape in front filled for the first time may cover the slide's words: said
      // once, under the stage, how it goes behind them.
      const first = key === "fill" && typeof arg.value === "string" && arg.value !== "none" && (v.fill === null || v.fill === "none") && !v.behind && v.order?.back === null;
      return ops([{ op: "set", path: v.path, value: { [key]: arg.value } }], first ? BEHIND_HINT : undefined);
    },
  };
}

const PLACE_NOUN: Record<PlaceKind, string> = { text: "text box", picture: "picture", chart: "chart", rect: "rectangle", ellipse: "ellipse", line: "line", arrow: "arrow" };

/** What the editor says while a new item waits for its place. */
export function placeWords(kind: PlaceKind): string {
  const line = kind === "line" || kind === "arrow";
  return `Click on the slide where the ${PLACE_NOUN[kind]} goes, or drag ${line ? "from one end to the other" : "to draw it"}. Enter puts it beside what is on the slide; Esc puts it away.`;
}

/** A new item's own size, in canvas pixels (a text box's height follows its words; a
 *  line's is how far down its other end is). */
export function newItemSize(kind: PlaceKind): { w: number; h: number } {
  if (kind === "text") return { w: 320, h: 40 };
  if (kind === "line" || kind === "arrow") return { w: 240, h: 0 };
  if (kind === "picture") return { w: 480, h: 320 };
  if (kind === "chart") return { w: 560, h: 400 };
  return { w: 240, h: 160 };
}

/** A new item: its top-left corner at `at` (canvas pixels: where the person clicked or
 *  the menu was opened), else in the middle of the slide; `size` as the person drew it
 *  (a line's other end, as how far it is from the first), else its own. */
export function newItem(kind: "text" | "rect" | "ellipse" | "line" | "arrow" | "chart", at?: { x: number; y: number }, size?: { w: number; h: number }): Record<string, unknown> {
  const own = newItemSize(kind);
  const line = kind === "line" || kind === "arrow";
  const drawn = size && Number.isFinite(size.w) && Number.isFinite(size.h) && (line ? Math.hypot(size.w, size.h) >= 8 : Math.abs(size.w) >= 8);
  const w = drawn ? Math.round(line ? size!.w : Math.min(1280, Math.max(kind === "text" ? 40 : 8, Math.abs(size!.w)))) : own.w;
  const h = drawn ? Math.round(line ? size!.h : Math.min(720, Math.max(8, Math.abs(size!.h)))) : own.h;
  const x = at ? Math.round(at.x) : Math.round(640 - w / 2);
  const y = at ? Math.round(at.y) : Math.round(360 - (kind === "text" ? 16 : line ? 0 : h / 2));
  if (kind === "text") return { kind: "text", x, y, w, text: LAYER_NEW_TEXT };
  // A chart's own fields (which chart, its rows) are the host's to add.
  if (kind === "chart") return { kind: "chart", x, y, w, h };
  return { kind: "shape", shape: kind, x, y, w, h };
}

const INSERT_WORDS: Record<"text" | "rect" | "ellipse" | "line" | "arrow" | "picture", [string, string]> = {
  text: ["Text box", "type"],
  picture: ["Picture...", "image"],
  rect: ["Rectangle", "square"],
  ellipse: ["Ellipse", "circle"],
  line: ["Line", "minus"],
  arrow: ["Arrow", "move-up-right"],
};

/** Put a text box, a picture or a shape on this slide, selected (a text box ready to
 *  type): where the menu was opened (the slide's menu), or, from the toolbar, where the
 *  person then clicks on the slide (a placing cursor; a drag draws its size, Esc puts it
 *  away, Enter or this entry again puts it at the first free spot beside the content);
 *  in the middle where the host has no placing cursor. */
function insertOn(kind: "text" | "rect" | "ellipse" | "line" | "arrow" | "picture"): Command {
  const [title, icon] = INSERT_WORDS[kind];
  return {
    id: `insert.${kind}` as CommandId,
    title: () => title,
    group: "insert",
    icon,
    keys: [],
    changes: true,
    editorOnly: true,
    when(s) {
      const l = s.host.layer;
      if (!l || !s.on || s.text) return "hidden";
      if (!l.ok) return { disabled: l.why };
      if (kind === "picture" && !l.pictures) return { disabled: "Put the picture in the deck's folder and ask your agent to place it on the slide." };
      return "shown";
    },
    run(s, _a, arg) {
      const place = s.host.place;
      const size = newItemSize(kind);
      // Chosen again while its cursor is out: at the first free spot, now (a picture
      // chosen again: the file chosen this time).
      if (place && place.kind === kind && !arg?.point) return edit({ placing: { kind, ...size, now: true, ...(arg?.file ? { file: arg.file } : {}) } });
      if (kind === "picture") {
        if (!arg?.file) return { input: "picture-file" };
        if (place && !arg.point) return edit({ placing: { kind, ...size, file: arg.file } });
        return edit({ layerPicture: { file: arg.file, ...(arg.point ? { at: arg.point } : {}), ...(arg.size ? { size: arg.size } : {}) } });
      }
      if (place && !arg?.point) return edit({ placing: { kind, ...size } });
      return ops([{ op: "insert", list: "layer", value: newItem(kind, arg?.point, arg?.size) }]);
    },
  };
}

const LAYER_COMMANDS: readonly Command[] = [
  order("layer.forward", "Bring forward", "bring-to-front", "forward"),
  order("layer.backward", "Send backward", "send-to-back", "backward"),
  order("layer.front", "Bring to front", "arrow-up-to-line", "front"),
  order("layer.back", "Send to back", "arrow-down-to-line", "back"),
  shapeSetting("layer.fill", "Fill", "paint-bucket", "fill", "fill", (v) => (v.shape === "line" || v.shape === "arrow" ? "A line has no inside to fill. Use Outline for its colour." : null)),
  shapeSetting("layer.outline", "Outline", "square-dashed", "stroke", "outline", () => null),
  shapeSetting("layer.weight", "Line weight", "minus", "weight", "weight", () => null),
  shapeSetting("layer.corners", "Corners", "square-round-corner", "radius", "corners", (v) => (v.shape === "rect" ? null : "Only a rectangle has corners to round.")),
  insertOn("text"),
  insertOn("picture"),
  insertOn("rect"),
  insertOn("ellipse"),
  insertOn("line"),
  insertOn("arrow"),
];

const CLIPBOARD: readonly Command[] = [
  {
    id: "copy",
    title: (s) => (s.part ? `Copy ${s.part.noun}` : s.many ? "Copy them" : "Copy"),
    group: "clipboard",
    icon: "copy",
    keys: ["Mod+C"],
    keyWhen: "with a part selected (while typing: the words selected)",
    when(s) {
      if (s.text) return "hidden";
      if (s.part?.chart && !s.part.layer && !s.many) return { absent: COPY_CHART_FRAME };
      const why = clipWhy(s);
      if (why) return why;
      return s.part?.copyWhy ? { disabled: s.part.copyWhy } : "shown";
    },
    run: () => edit({ clip: "copy" }),
  },
  {
    id: "cut",
    title: (s) => (s.part ? `Cut ${s.part.noun}` : s.many ? "Cut them" : "Cut"),
    group: "clipboard",
    icon: "scissors",
    keys: ["Mod+X"],
    keyWhen: "with a bullet or a figure selected",
    changes: true,
    when(s) {
      if (s.text) return "hidden";
      if (s.part?.chart && !s.part.layer && !s.many) return { absent: COPY_CHART_FRAME };
      const why = clipWhy(s);
      if (why) return why;
      // Several that copy together leave their lists (or the slide) as Delete takes them.
      if (s.many) return s.many.deleteWhy ? { disabled: s.many.deleteWhy } : "shown";
      if (s.part?.layer) return s.part.copyWhy ? { disabled: s.part.copyWhy } : "shown";
      const l = wholeItem(s);
      if (!l) return { disabled: `${capital(s.part!.noun)} stays on the slide: copy it instead.` };
      return l.why ? { disabled: l.why } : l.last ? { disabled: l.last } : s.part?.copyWhy ? { disabled: s.part.copyWhy } : "shown";
    },
    run: () => edit({ clip: "cut" }),
  },
  {
    id: "paste",
    title: (s) => (s.text ? "Paste at the caret" : s.many ? "Paste" : !s.part && !s.many && !s.block && !s.sized && !s.picture ? "Paste on this slide" : s.list && s.list.index !== null && !s.list.piece ? `Paste after ${s.part?.noun ?? "it"}` : s.part && !s.list ? `Paste over ${s.part.noun}` : "Paste"),
    group: "clipboard",
    icon: "clipboard-paste",
    keys: ["Mod+V"],
    keyWhen: "with a part selected, or while typing",
    changes: true,
    pasteKey: true,
    when(s) {
      if (s.text) return s.text.marks ? "shown" : "hidden";
      const why = clipWhy(s);
      // Nothing selected: a copied text box, picture or shape goes on this slide.
      if (why === "hidden") return s.on && s.host.layer?.ok ? "shown" : "hidden";
      // Several selected: copied items of the free layer go on the slide (the host says
      // so for anything else).
      if (s.many && s.many.copyWhy !== undefined) return "shown";
      return why ?? "shown";
    },
    run(_s, a, arg) {
      // From the toolbar or a menu: the editor's own last copy (the page cannot read the
      // system clipboard without asking the person).
      const clip = arg?.clip ?? a.lastClip?.() ?? null;
      if (!clip) return { refused: PASTE_KEYS };
      return edit({ paste: clip });
    },
  },
  {
    id: "duplicate",
    title: (s) => (s.many ? (s.many.items.some((i) => i.item) ? `Duplicate them: each of the ${counted(s.many.items.filter((i) => i.item).length)} bullets or figures right after itself` : "Duplicate them") : `Duplicate ${s.part?.noun ?? "it"}`),
    group: "clipboard",
    icon: "copy-plus",
    keys: ["Mod+D"],
    keyWhen: "with a bullet or a figure selected",
    changes: true,
    when(s) {
      if (s.many && !s.text) return s.many.items.some((i) => i.item || LAYER_ITEM.test(i.path)) ? "shown" : { absent: "Only bullets, figures, text boxes, pictures and shapes can be duplicated." };
      if (s.text || !s.part) return "hidden";
      if (s.part.layer) return "shown";
      const l = s.list && s.list.index !== null ? s.list : null;
      if (!l) return "hidden";
      return l.why ? { disabled: l.why } : l.full ? { disabled: l.full } : "shown";
    },
    run: (s) => (s.many ? edit({ many: { kind: "duplicate" } }) : edit({ duplicate: true })),
  },
];

export const COMMANDS: readonly Command[] = [
  {
    id: "undo",
    title: () => "Undo your last edit",
    group: "history",
    icon: "undo-2",
    keys: ["Mod+Z"],
    changes: true,
    when: (s) => (s.canUndo ? "shown" : { disabled: "Nothing of yours to undo" }),
    run: (_s, a) => (a.undo(), null),
  },
  {
    id: "redo",
    title: () => "Redo",
    group: "history",
    icon: "redo-2",
    keys: ["Mod+Shift+Z", "Mod+Y"],
    changes: true,
    when: (s) => (s.canRedo ? "shown" : { disabled: "Nothing to redo" }),
    run: (_s, a) => (a.redo(), null),
  },
  ...CLIPBOARD,
  ...LAYER_COMMANDS,
  mark("bold", "Bold", "bold", ["Mod+B"]),
  mark("italic", "Italic", "italic", ["Mod+I"]),
  mark("strike", "Strikethrough", "strikethrough", []),
  mark("underline", "Underline", "underline", ["Mod+U"]),
  {
    id: "link",
    title: (s) => (s.text?.active.link && s.text.marks ? "Remove the link" : "Link"),
    group: "text",
    icon: "link",
    keys: [],
    changes: true,
    when(s) {
      if (!s.text) return "hidden";
      const on = s.text.active.link;
      return !s.text.marks || (!s.text.range && !on) ? { disabled: s.text.hint ?? "Select some words first." } : "shown";
    },
    state: (s) => ({ pressed: !!s.text?.active.link && !!s.text.marks }),
    run(s, a, arg) {
      if (!s.text) return null;
      if (s.text.active.link) return edit({ mark: { unwrap: "link" } });
      if (typeof arg?.value !== "string" || !arg.value.trim()) return { input: "link" };
      // The address as typed, checked here for every host: a web or mail address only.
      const href = linkHref(arg.value);
      if (!href) return { refused: LINK_WORDS.notAddress };
      return edit({ mark: { wrap: { kind: "link", href } } });
    },
  },
  COLOUR,
  HIGHLIGHT,
  stepCommand("size.down", -1),
  SIZE,
  stepCommand("size.up", 1),
  {
    id: "align",
    title: (s) => (s.many && manyText(s).length ? `Align: ${appliesTo(manyText(s).length, s.many.items.length)}` : `Align ${s.part?.noun ?? "the part"}`),
    group: "part",
    icon: "align-left",
    keys: [],
    changes: true,
    when: (s) => (s.many ? manyWords(s) : !s.part || (s.part.layer && !s.part.text) ? "hidden" : s.part.text ? "shown" : s.picture ? { absent: NO_WORDS_PICTURE } : s.part.chart ? { absent: NO_WORDS_CHART } : { disabled: NO_TEXT_ALIGN }),
    state: (s) => ({ value: s.many ? common(manyText(s), "align") : (s.part?.current.align ?? null) }),
    options: () => [...ALIGNS.map((x) => ({ value: x.value as string, label: x.label as string })), AS_SET],
    run(s, a, arg) {
      if (!s.part && !s.many) return null;
      if (!arg || arg.value === undefined) return { input: "align" };
      if (s.many) return edit({ many: { kind: "style", align: arg.value } });
      return edit({ part: { kind: "style", align: arg.value } });
    },
  },
  {
    id: "hide",
    title(s) {
      if (s.many) {
        const n = s.many.items.length;
        return s.many.items.every((i) => i.current.hidden) ? `Show the ${counted(n)} parts on the slide again` : `Hide the ${counted(n)} parts: they stay in the slide and show again with Show, here in Edit mode`;
      }
      return s.part?.current.hidden ? `Show ${s.part.noun} on the slide again` : `Hide ${s.part?.noun ?? "the part"}: it stays in the slide and shows again with Show, here in Edit mode`;
    },
    group: "part",
    icon: "eye-off",
    keys: [],
    changes: true,
    when: (s) => (s.part?.layer ? "hidden" : s.part || s.many ? "shown" : "hidden"),
    state(s) {
      if (s.many) {
        const on = s.many.items.filter((i) => i.current.hidden).length;
        return { pressed: on === s.many.items.length, mixed: on > 0 && on < s.many.items.length };
      }
      return { pressed: !!s.part?.current.hidden };
    },
    run(s) {
      if (s.many) return edit({ many: { kind: "hide", hidden: !s.many.items.every((i) => i.current.hidden) } });
      return s.part ? edit({ part: { kind: "hide", hidden: !s.part.current.hidden } }) : null;
    },
  },
  {
    id: "reset",
    title: (s) => (s.many ? `Put the ${counted(s.many.items.length)} parts back where the slide places them, as they look there` : `Put ${s.part?.noun ?? "the part"} back where the slide places it, as it looks there`),
    group: "part",
    icon: "rotate-ccw",
    keys: [],
    changes: true,
    when(s) {
      if (s.many) return s.many.items.some((i) => styledNow(i.current)) ? "shown" : { disabled: "Nothing to reset: the parts are as the slide places them." };
      const p = s.part;
      if (!p || p.layer) return "hidden";
      const c = p.current;
      const styled = c.moved || !!c.tone || !!c.size || !!c.align || c.bold || c.italic || c.hidden;
      return styled ? "shown" : { disabled: `Nothing to reset: ${p.noun} is as the slide places it.` };
    },
    run: (s) => (s.many ? edit({ many: { kind: "reset" } }) : s.part ? edit({ part: { kind: "reset" } }) : null),
  },
  {
    id: "part.free",
    title: (s) => `Place ${s.part?.noun ?? "the part"} freely: it leaves the layout (the slide is laid out without it, as with Hide) and moves anywhere on the slide`,
    group: "part",
    icon: "move",
    keys: [],
    changes: true,
    when(s) {
      const p = s.part;
      if (s.text || s.many || !p || p.layer || p.free === undefined) return "hidden";
      return p.free === null ? "shown" : { disabled: p.free };
    },
    run(s) {
      const p = s.part;
      const box = p?.path ? s.boxes?.[p.path] : undefined;
      if (!p || !box) return { refused: FREE_UNSEEN };
      return edit({ part: { kind: "free", box: { x: box.x, y: box.y, w: box.w, h: box.h, ...(box.words ? { words: box.words } : {}), ...(box.own ? { own: box.own } : {}) } } }, `${capital(p.noun)} is placed freely now: drag it anywhere. Back into the layout puts it back.`);
    },
  },
  {
    id: "layer.putBack",
    title: (s) => `Put ${s.part?.layer?.freed?.noun ?? "it"} back into the layout: at its place there and in its look there (a colour, size or place set on it here is not kept)`,
    group: "layer",
    icon: "layout-template",
    keys: [],
    changes: true,
    when: (s) => (layerOf(s)?.freed ? "shown" : "hidden"),
    run(s) {
      const f = layerOf(s)?.freed;
      if (!f) return null;
      return edit({ part: { kind: "putBack" } }, `${capital(f.noun)} is back in the layout, in its look there.`);
    },
  },
  {
    id: "figure",
    title: () => "Change the figure",
    group: "part",
    icon: "hash",
    keys: [],
    changes: true,
    when: (s) => (!s.part?.figure ? "hidden" : "why" in s.part.figure ? { disabled: s.part.figure.why } : "shown"),
    state: (s) => ({ value: s.part?.figure && "text" in s.part.figure ? s.part.figure.text : null }),
    run(s, a, arg) {
      if (!s.part?.figure) return null;
      if (typeof arg?.value !== "string") return { input: "figure" };
      return edit({ part: { kind: "figure", text: arg.value } });
    },
  },
  {
    id: "item.add",
    title: (s) => (s.list?.index === null ? `Add a ${s.list.noun}` : `Add a ${s.list?.noun ?? "bullet"} after this one`),
    group: "list",
    icon: "list-plus",
    keys: [],
    changes: true,
    when(s) {
      const l = s.list;
      if (!l || s.text) return "hidden";
      return l.why ? { disabled: l.why } : l.full ? { disabled: l.full } : "shown";
    },
    run(s, a) {
      const l = s.list;
      if (!l) return null;
      return edit({ list: { op: "insert", list: l.list, index: l.index === null ? l.count : l.index + 1 } });
    },
  },
  itemMove("item.up", -1),
  itemMove("item.down", 1),
  {
    id: "item.otherColumn",
    title: (s) => `Move to ${s.list?.other?.words ?? "the other column"}`,
    group: "list",
    icon: "arrow-left-right",
    keys: [],
    changes: true,
    when(s) {
      const l = s.list;
      if (!l || l.index === null || !l.other || s.text) return "hidden";
      return l.why ? { disabled: l.why } : l.other.full ? { disabled: l.other.full } : l.last ? { disabled: l.last } : "shown";
    },
    run(s, a) {
      const l = s.list;
      if (!l || l.index === null || !l.other) return null;
      return edit({ list: { op: "move", path: `${l.list}.${l.index}`, to: { list: l.other.list, index: 0 } } });
    },
  },
  {
    id: "item.delete",
    title: (s) => (s.many ? `Delete the ${counted(s.many.items.length)} parts: bullets, figures, text boxes, pictures and shapes go, other parts are hidden` : s.part?.layer ? `Delete ${s.part.noun}` : s.list && s.list.index !== null && !s.list.piece ? `Delete ${s.list.noun} ${s.list.index + 1}` : `Delete: hides ${s.part?.noun ?? "the part"}, Show brings it back`),
    group: "list",
    icon: "trash-2",
    keys: ["Delete", "Backspace"],
    keyWhen: "with a part selected",
    changes: true,
    when(s) {
      if (s.many && !s.text) return s.many.deleteWhy ? { disabled: s.many.deleteWhy } : "shown";
      // A layout's own chart (a chart slide's) stays: Delete says what to do instead.
      if (!s.text && !s.part && s.sized && !s.picture) return { disabled: CHART_WORDS.layout };
      if (s.text || !s.part) return "hidden";
      if (s.part.layer) return "shown";
      const l = s.list;
      if (l && l.index !== null && !l.piece) return l.why ? { disabled: l.why } : l.last ? { disabled: l.last } : "shown";
      // A fixed part (or a piece of an item) is hidden, as Hide does: it stays in the slide.
      return s.part.current.hidden ? { disabled: `${capital(s.part.noun)} is hidden already. Show brings it back.` } : "shown";
    },
    run(s) {
      if (s.many) return edit({ many: { kind: "delete" } });
      const v = layerOf(s);
      // A text box taken out of the layout goes; the part it came from stays hidden.
      // The part it was taken from stays hidden, and the space it kept closes up, in the
      // same change: one Undo brings back both.
      if (v?.freed) return ops([{ op: "remove", path: v.path }, { op: "override", path: v.freed.part, patch: { kind: "hide", hidden: true } }], `${capital(s.part!.noun)} deleted. ${capital(v.freed.noun)} stays hidden in the slide: select it in Edit mode and Show brings it back.`);
      if (v) return ops([{ op: "remove", path: v.path }]);
      const l = s.list;
      if (l && l.index !== null && !l.piece) return edit({ list: { op: "remove", path: `${l.list}.${l.index}` } });
      if (!s.part) return null;
      return edit({ part: { kind: "hide", hidden: true } }, `${capital(s.part.noun)} is hidden, not deleted. Show brings it back.`);
    },
  },
  {
    id: "block.up",
    title: (s) => `Move the ${s.block?.noun ?? "part"} up`,
    group: "block",
    icon: "arrow-up",
    keys: ["Alt+ArrowUp"],
    keyWhen: "with a block selected",
    changes: true,
    when: (s) => (!s.block ? "hidden" : s.block.options?.up ? "shown" : { disabled: s.block.why ?? `The ${s.block.noun} is at the top` }),
    run: () => edit({ block: "up" }),
  },
  {
    id: "block.down",
    title: (s) => `Move the ${s.block?.noun ?? "part"} down`,
    group: "block",
    icon: "arrow-down",
    keys: ["Alt+ArrowDown"],
    keyWhen: "with a block selected",
    changes: true,
    when: (s) => (!s.block ? "hidden" : s.block.options?.down ? "shown" : { disabled: s.block.why ?? `The ${s.block.noun} is at the bottom` }),
    run: () => edit({ block: "down" }),
  },
  {
    id: "block.delete",
    title: (s) => `Delete the ${s.block?.noun ?? "part"}`,
    group: "block",
    icon: "trash-2",
    keys: ["Delete", "Backspace"],
    keyWhen: "with a block selected",
    changes: true,
    when: (s) => (!s.block ? "hidden" : s.block.options?.remove ? "shown" : { disabled: s.block.why ?? `The ${s.block.noun} cannot be deleted by hand.` }),
    run: () => edit({ block: "delete" }),
  },
  {
    id: "picture.replace",
    title: () => "Replace...",
    group: "picture",
    icon: "image-up",
    keys: [],
    changes: true,
    when: (s) => (!s.picture ? "hidden" : s.picture.path ? "shown" : { absent: IMAGE_WORDS.notOurs }),
    run(s, a, arg) {
      if (!s.picture) return null;
      if (!arg?.file) return { input: "picture-file" };
      a.picture?.replace(arg.file);
      return null;
    },
  },
  {
    // The picture whole and dimmed with its frame as a window over it: dragged to choose
    // what the frame shows, zoomed with a slider or the wheel; Enter applies (fill,
    // focus and zoom as one change), Esc leaves it as it was.
    id: "picture.crop",
    title: () => "Crop: drag the picture and zoom to choose what the frame shows",
    group: "picture",
    icon: "crop",
    keys: [],
    changes: true,
    when: (s) => (!s.picture ? "hidden" : !s.picture.fits ? { absent: IMAGE_WORDS.plain } : s.picture.zoomCode ? { disabled: IMAGE_WORDS.zoomCode } : "shown"),
    state: (s) => ({ pressed: !!s.picture?.fits && s.picture.fit === "cover" && s.picture.zoom > 1 }),
    run(_s, _a, arg) {
      if (!arg?.crop) return { input: "crop" };
      return edit({ picture: { kind: "crop", x: arg.crop.x, y: arg.crop.y, zoom: arg.crop.zoom } });
    },
  },
  {
    id: "picture.fill",
    title: () => "Fill: fill the frame, cropping the edges",
    group: "picture",
    icon: "maximize",
    keys: [],
    changes: true,
    when: (s) => (!s.picture ? "hidden" : s.picture.fits ? "shown" : { absent: IMAGE_WORDS.plain }),
    state: (s) => ({ pressed: !!s.picture?.fits && s.picture.fit === "cover" }),
    run: () => edit({ picture: { kind: "fit", fit: "cover" } }),
  },
  {
    id: "picture.fit",
    title: () => "Fit: show the whole picture",
    group: "picture",
    icon: "shrink",
    keys: [],
    changes: true,
    when: (s) => (!s.picture ? "hidden" : s.picture.fits ? "shown" : { absent: IMAGE_WORDS.plain }),
    state: (s) => ({ pressed: !!s.picture?.fits && s.picture.fit === "contain" }),
    run: () => edit({ picture: { kind: "fit", fit: "contain" } }),
  },
  {
    id: "picture.focus",
    title: () => "Focus: drag to choose what stays in view",
    group: "picture",
    icon: "crosshair",
    keys: [],
    changes: true,
    when: (s) => (!s.picture ? "hidden" : !s.picture.fits ? { absent: IMAGE_WORDS.plain } : s.picture.fit === "contain" ? { disabled: IMAGE_WORDS.focus } : "shown"),
    run(_s, _a, arg) {
      if (!arg?.point) return { input: "focus" };
      return edit({ picture: { kind: "focus", x: arg.point.x, y: arg.point.y } });
    },
  },
  {
    id: "picture.description",
    title: (s) => (s.picture?.alt ? "Description" : "No description: add one"),
    group: "picture",
    icon: "text-quote",
    keys: [],
    changes: true,
    when: (s) => (s.picture ? "shown" : "hidden"),
    state: (s) => ({ value: s.picture?.alt ?? null }),
    run(_s, _a, arg) {
      if (typeof arg?.value !== "string") return { input: "description" };
      return edit({ picture: { kind: "alt", alt: arg.value } });
    },
  },
  {
    // A chart's own command: its data opens in Properties (a click on a chart leaves
    // the side panel as it is). Off, with why, for a chart Properties cannot change.
    id: "chart.data",
    title: () => "Edit data",
    group: "chart",
    icon: "table",
    keys: [],
    editorOnly: true,
    when: (s) => {
      // A chart placed freely: its data is its own item's, from its registry chart.
      const v = layerOf(s);
      if (v && v.kind === "chart") return v.chart ? "shown" : { disabled: FREE_CHART_CODE };
      return !s.sized || s.sized.data === undefined || s.text || s.picture ? "hidden" : s.sized.data ? { disabled: s.sized.data } : "shown";
    },
    run: (_s, a) => (a.chartData?.(), null),
  },
  ARRANGE,
  nudge("nudge.left", -1, 0, "ArrowLeft", "left"),
  nudge("nudge.right", 1, 0, "ArrowRight", "right"),
  nudge("nudge.up", 0, -1, "ArrowUp", "up"),
  nudge("nudge.down", 0, 1, "ArrowDown", "down"),
  {
    // Esc ends at nothing selected: Edit mode is left with Look or E, never by one Esc
    // too many (after closing a dialog or a menu, the next key would go to the deck).
    id: "escape",
    title: (s) => {
      const l = selectionLevel(s);
      if (s.host.place?.kind) return "Put the new item away";
      return l === "text" ? "Stop typing, keep the part selected" : l === "object" ? (s.many ? "Let go of the parts" : "Let go of the part") : "Nothing is selected";
    },
    group: "select",
    icon: "x",
    keys: ["Escape"],
    keyWhen: "Edit mode stays on until you leave it (E, or Look)",
    when: (s) => (!s.on ? "hidden" : s.host.place?.kind ? "shown" : selectionLevel(s) === "none" ? { disabled: s.host.modes ? STAYS_ON.modes : STAYS_ON.button } : "shown"),
    run(s, a) {
      // A new item waiting for its place: Esc puts it away first.
      if (s.host.place?.kind && a.cancelPlace) {
        a.cancelPlace();
        return null;
      }
      const l = selectionLevel(s);
      if (l === "text") a.stopText();
      else if (l === "object") a.unselect();
      return null;
    },
  },
  {
    id: "select.all",
    title: () => "Select every part of the slide",
    group: "select",
    icon: "box-select",
    keys: ["Mod+A"],
    keyWhen: "with no text being typed (while typing: all of its text)",
    when: (s) => (s.on && !s.text && s.host.selectAll ? "shown" : "hidden"),
    run: (_s, a) => (a.selectAll?.(), null),
  },
  walkCommand("select.next", "Select the next part", "arrow-right-to-line", ["Tab"], "next"),
  walkCommand("select.prev", "Select the part before", "arrow-left-to-line", ["Shift+Tab"], "prev"),
  {
    id: "select.under",
    title: () => "Select what is underneath (Alt+click)",
    group: "select",
    icon: "layers",
    keys: [],
    // Only in the slide's menu, where the press was: what lies under the selected part there.
    when: (s) => (s.on && !s.text && !s.many && s.part && s.host.walk ? "shown" : "hidden"),
    run: (_s, a) => (a.walk?.("under"), null),
  },
  {
    id: "slide.prev",
    title: () => "Previous slide",
    group: "slides",
    icon: "chevron-left",
    keys: ["ArrowLeft", "PageUp"],
    keyWhen: "with nothing selected that moves",
    when: (s) => (s.on && s.host.nav && !s.text && !s.movable ? "shown" : "hidden"),
    run: (_s, a) => (a.navigate?.("prev"), null),
  },
  {
    id: "slide.next",
    title: () => "Next slide",
    group: "slides",
    icon: "chevron-right",
    keys: ["ArrowRight", "PageDown"],
    keyWhen: "with nothing selected that moves",
    when: (s) => (s.on && s.host.nav && !s.text && !s.movable ? "shown" : "hidden"),
    run: (_s, a) => (a.navigate?.("next"), null),
  },
  {
    id: "mode.point",
    title: () => "Point at parts for the assistant",
    group: "mode",
    icon: "crosshair",
    keys: ["P"],
    keyWhen: LETTER_KEYS,
    when: (s) => (s.on && s.host.point && !s.text ? "shown" : "hidden"),
    run: (_s, a) => (a.point?.(), null),
  },
  {
    id: "mode.leave",
    title: () => "Leave Edit mode",
    group: "mode",
    icon: "log-out",
    keys: ["E"],
    keyWhen: LETTER_KEYS,
    when: (s) => (s.on && !s.text ? "shown" : "hidden"),
    run: (_s, a) => (a.leave(), null),
  },
  {
    id: "shortcuts",
    title: () => "Keyboard shortcuts",
    group: "mode",
    icon: "keyboard",
    keys: ["?"],
    keyWhen: LETTER_KEYS,
    when: (s) => (s.on && s.host.shortcuts ? "shown" : "hidden"),
    run: (_s, a) => (a.shortcuts?.(), null),
  },
  {
    id: "ask",
    title: () => "Ask the assistant",
    group: "assistant",
    icon: "sparkles",
    keys: [],
    editorOnly: true,
    when: (s) => (s.host.assistant && !s.many && selectionLevel(s) !== "none" ? "shown" : "hidden"),
    run: (_s, a) => (a.ask?.(), null),
  },
  {
    // From a slide in the rail (its menu, its key) or the editor with nothing selected
    // on the slide: the gallery of layouts opens for a new slide after that one. Never
    // from a key of the deck's page, and only where the host offers slide actions.
    id: "slide.new",
    title: (s) => (s.rail ? "New slide after this one..." : "New slide..."),
    group: "slides",
    icon: "plus",
    // Ctrl+M everywhere; Cmd+M too, except on a Mac, which keeps it for minimizing.
    keys: ["Ctrl+M", "Mod+M"],
    keyWhen: "with a slide in the rail focused, or nothing selected and the page around the slide in focus",
    editorOnly: true,
    when(s) {
      if (!s.host.slides || !s.host.newSlide) return "hidden";
      const r = s.rail;
      if (r) {
        if (r.off) return { disabled: r.off };
        return r.actionable ? "shown" : { disabled: NEW_AFTER_CODE };
      }
      if (!s.on || selectionLevel(s) !== "none") return "hidden";
      return s.host.newSlide.off ? { disabled: s.host.newSlide.off } : "shown";
    },
    run(s, a) {
      a.newSlide?.(s.rail ? s.rail.index : null);
      return null;
    },
  },
  {
    // The same places as New slide, and the toolbar with nothing selected; no key, and
    // never from the deck's page: the layout is chosen in the editor's own gallery.
    id: "slide.layout",
    title: () => "Change layout...",
    group: "slides",
    icon: "layout-template",
    keys: [],
    editorOnly: true,
    when(s) {
      if (!s.host.slides || !s.host.changeLayout) return "hidden";
      const r = s.rail;
      if (r) {
        if (r.off) return { disabled: r.off };
        if (r.layoutOff === undefined) return "hidden";
        return r.layoutOff ? { disabled: r.layoutOff } : "shown";
      }
      if (!s.on || selectionLevel(s) !== "none") return "hidden";
      return s.host.changeLayout.off ? { disabled: s.host.changeLayout.off } : "shown";
    },
    run(s, a) {
      a.changeLayout?.(s.rail ? s.rail.index : null);
      return null;
    },
  },
  railCommand("slide.duplicate", () => "Duplicate", "copy", ["Mod+D"], (index) => ({ kind: "duplicate", index })),
  {
    id: "slide.copy",
    title: () => "Copy slide",
    group: "slides",
    icon: "copy",
    keys: ["Mod+C"],
    keyWhen: ON_RAIL,
    editorOnly: true,
    rail: true,
    when(s) {
      const r = s.rail;
      if (!r || !s.host.slides) return "hidden";
      if (r.off) return { disabled: r.off };
      return r.actionable ? "shown" : { disabled: SLIDE_IN_CODE };
    },
    run(s, a) {
      if (s.rail) a.slideClip?.("copy", s.rail.index);
      return null;
    },
  },
  {
    id: "slide.paste",
    title: () => "Paste slide after this one",
    group: "slides",
    icon: "clipboard-paste",
    keys: ["Mod+V"],
    keyWhen: ON_RAIL,
    changes: true,
    editorOnly: true,
    rail: true,
    pasteKey: true,
    when(s) {
      const r = s.rail;
      if (!r || !s.host.slides) return "hidden";
      if (r.off) return { disabled: r.off };
      if (!s.slideCopied) return { disabled: "Copy a slide in this list first." };
      return r.actionable ? "shown" : { disabled: SLIDE_IN_CODE };
    },
    run(s, a) {
      if (s.rail) a.slideClip?.("paste", s.rail.index);
      return null;
    },
  },
  railCommand("slide.skip", (s) => (s.rail?.skipped ? "Show when presenting" : "Skip when presenting"), "eye-off", [], (index, s) => ({ kind: "skip", index, skip: !s.rail?.skipped })),
  railCommand("slide.moveUp", () => "Move up", "arrow-up", ["Alt+ArrowUp"], (index) => ({ kind: "move", from: index, to: index - 1 }), (r) => (r.index === 0 ? "This is the first slide." : null)),
  railCommand("slide.moveDown", () => "Move down", "arrow-down", ["Alt+ArrowDown"], (index) => ({ kind: "move", from: index, to: index + 1 }), (r) => (r.index >= r.count - 1 ? "This is the last slide." : null)),
  railCommand("slide.delete", () => "Delete slide", "trash-2", ["Delete", "Backspace"], (index) => ({ kind: "delete", index })),
  {
    id: "slide.ask",
    title: () => "Ask the assistant",
    group: "slides",
    icon: "sparkles",
    keys: [],
    editorOnly: true,
    // Offered for a slide the rail cannot change by hand.
    when: (s) => (s.rail && s.host.slides && s.host.assistant && !s.rail.actionable && !s.rail.off ? "shown" : "hidden"),
    run: (s, a) => (s.rail ? a.askSlide?.(s.rail.index) : undefined, null),
  },
  railWalk("rail.prev", "Previous slide in the rail", "arrow-up", "ArrowUp", (r) => r.index - 1),
  railWalk("rail.next", "Next slide in the rail", "arrow-down", "ArrowDown", (r) => r.index + 1),
  railWalk("rail.first", "First slide", "arrow-up-to-line", "Home", () => 0),
  railWalk("rail.last", "Last slide", "arrow-down-to-line", "End", (r) => r.count - 1),
  {
    id: "rail.stage",
    title: () => "Go to the slide on the stage",
    group: "slides",
    icon: "corner-down-right",
    keys: ["Enter"],
    keyWhen: ON_RAIL,
    editorOnly: true,
    rail: true,
    when: (s) => (s.rail ? "shown" : "hidden"),
    run(s, a) {
      if (s.rail) a.railGo?.(s.rail.index);
      a.toStage?.();
      return null;
    },
  },
];

const BY_ID = new Map<CommandId, Command>(COMMANDS.map((c) => [c.id, c]));

export function command(id: CommandId): Command {
  return BY_ID.get(id)!;
}

/** A command as a host draws it now: its title, whether it shows, why it is off,
 *  and its pressed state or value. */
export function commandView(id: CommandId, s: EditState): { id: CommandId; title: string; shown: boolean; disabled: string | null; pressed: boolean; mixed: boolean; value: string | null } {
  const c = command(id);
  const w = c.when(s);
  const st = c.state?.(s) ?? {};
  // A command never for this kind of selection is not drawn at all.
  const shown = w !== "hidden" && !(typeof w === "object" && "absent" in w);
  return { id, title: c.title(s), shown, disabled: shown && typeof w === "object" ? whyNot(w) : null, pressed: st.pressed === true, mixed: st.mixed === true, value: st.value ?? null };
}

// ---- what kind of thing is selected, and the commands that come first for it ----

/** The kinds of selection the toolbar and the menus lay out for: a text part (or words
 *  being typed), a bullet or figure whole, a picture, a shape, a text box, a chart, the
 *  frame around a chart slide's chart, an MDX block, several parts (all with words, or a
 *  mix), nothing. */
export type SelectionKind = "none" | "text" | "item" | "picture" | "shape" | "textbox" | "chart" | "free-chart" | "chart-frame" | "block" | "many-text" | "many-mixed";

export function selectionKind(s: EditState): SelectionKind {
  if (s.many && !s.text) return s.many.items.every((i) => i.text) ? "many-text" : "many-mixed";
  const layer = s.part?.layer;
  if (layer) return layer.kind === "text" ? "textbox" : layer.kind === "image" ? "picture" : layer.kind === "chart" ? "free-chart" : s.text ? "textbox" : "shape";
  if (s.picture && !s.text) return "picture";
  if (s.sized) return "chart";
  if (s.part?.chart && !s.text) return "chart-frame";
  if (!s.text && s.part && s.list && s.list.index !== null && !s.list.piece) return "item";
  if (s.text || s.part) return "text";
  if (s.block) return "block";
  return "none";
}

/** Bold to Larger: what a selection with words takes first. */
export const TEXT_COMMANDS: readonly CommandId[] = ["bold", "italic", "underline", "strike", "link", "colour", "highlight", "size.down", "size", "size.up"];
/** A text box's, picture's or shape's place in the order, back to front. */
export const ORDER_COMMANDS: readonly CommandId[] = ["layer.back", "layer.backward", "layer.forward", "layer.front"];

/** Each kind's primary group: the commands that come first in the toolbar (right after
 *  Undo, Redo and Insert, so the last to go under More) and first in the menu of a
 *  right click. The rest follow in their usual order. */
export const PRIMARY: Readonly<Record<SelectionKind, readonly CommandId[]>> = {
  none: ["slide.layout", "slide.new", "paste"],
  text: TEXT_COMMANDS,
  item: ["item.add", "item.up", "item.down", "item.otherColumn", "item.delete"],
  picture: ["picture.replace", "picture.crop", "picture.fill", "picture.fit", "picture.description", ...ORDER_COMMANDS],
  shape: ["layer.fill", "layer.outline", "layer.weight", "layer.corners", ...ORDER_COMMANDS],
  textbox: [...TEXT_COMMANDS, ...ORDER_COMMANDS],
  chart: ["chart.data", "item.delete"],
  "free-chart": ["chart.data", ...ORDER_COMMANDS, "item.delete"],
  // The card around a chart slide's chart: where it sits and in which order (its data is
  // the chart's own, a click on the bars).
  "chart-frame": [...ORDER_COMMANDS, "hide"],
  block: ["block.up", "block.down", "block.delete"],
  "many-text": [...TEXT_COMMANDS, "arrange"],
  "many-mixed": ["arrange"],
};

/** Run a command if it applies now: null when it ran (or was not for this selection),
 *  else what it asks for first or why it was not applied. */
export function runCommand(id: CommandId, s: EditState, a: EditActions, arg?: RunArg): RunResult | Promise<RunResult> {
  const c = command(id);
  const w = c.when(s);
  if (w === "hidden") return null;
  if (typeof w === "object") return { refused: whyNot(w)! };
  const out = c.run(s, a, arg);
  if (!out || out instanceof Promise || !("edit" in out)) return out;
  const told = (why: string | null) => {
    if (!why && out.done) a.tell?.(out.done);
    return refused(why);
  };
  const r = a.edit(out.edit);
  return r instanceof Promise ? r.then(told) : told(r);
}

/** The shortcut sheet: every command with keys, by group, with when its keys work. */
/** The keys a bullet's text takes while it is typed in. The deck's page handles them
 *  itself (they are typing, never routed): listed here for the shortcut sheet. */
export const TYPING_KEYS = {
  group: "While typing in a bullet",
  entries: [
    { id: "typing.split", title: "A new bullet from the caret on", keys: ["Enter"] },
    { id: "typing.join", title: "Join with the bullet before (an empty bullet goes)", keys: ["Backspace"], when: "at the start of a bullet" },
    { id: "typing.joinNext", title: "Join the next bullet to this one", keys: ["Delete"], when: "at the end of a bullet" },
    { id: "typing.move", title: "Go on to the bullet above or below", keys: ["ArrowUp", "ArrowDown"], when: "on its first or last line" },
    { id: "typing.indent", title: "Make it the second line under the bullet above (on an MDX slide: a bullet under it)", keys: ["Tab"] },
    { id: "typing.outdent", title: "Make a second line a bullet of its own (on an MDX slide: bring a bullet back out)", keys: ["Shift+Tab"], when: "in a second line or a bullet under another" },
  ],
} as const;

/** Dragging: the page snaps a part it moves (no key of a command); for the sheet. */
export const DRAG_KEYS = {
  entries: [{ id: "move.free", title: "Drag without snapping to the slide's edges and middle, other parts and the grid (a bullet moves freely instead of to another place in its list)", keys: ["Alt+Drag"] }],
} as const;

/** Selecting several parts: a click with a key held and a box drawn on the slide,
 *  which the deck's page reports (they are no keys of a command); for the sheet. */
export const SELECT_KEYS = {
  entries: [
    { id: "select.add", title: "Add a part to the selection, or take it out", keys: ["Shift+Click", "Mod+Click"] },
    { id: "select.box", title: "Select the parts in a box", keys: ["Drag"], when: "from empty slide" },
    { id: "select.under", title: "Select what is under the selected part there", keys: ["Alt+Click"], when: "with a part selected" },
  ],
} as const;

export type SheetGroup = { group: string; entries: Array<{ id: CommandId | (typeof TYPING_KEYS.entries)[number]["id"] | (typeof SELECT_KEYS.entries)[number]["id"] | (typeof DRAG_KEYS.entries)[number]["id"]; title: string; keys: readonly string[]; when?: string }> };

export function shortcutSheet(): SheetGroup[] {
  // Titles as they read with nothing in particular selected.
  const neutral: EditState = { on: true, text: null, part: null, block: null, sized: null, picture: null, movable: false, canUndo: true, canRedo: true, rail: null, host: {} };
  const titles: Partial<Record<CommandId, string>> = { escape: "Step out: the text, then the part (or all the selected parts), then nothing selected", "select.all": "Select every part of the slide", "mode.leave": "Leave Edit mode", bold: "Bold", italic: "Italic", copy: "Copy", cut: "Cut", paste: "Paste (bold, italic and links come along)", duplicate: "Duplicate a bullet or a figure", "item.delete": "Delete a bullet or a figure (another part is hidden, Show brings it back)" };
  const groups: SheetGroup[] = GROUPS.map((g) => ({
    group: g.title,
    entries: COMMANDS.filter((c) => c.group === g.id && c.keys.length > 0).map((c) => ({ id: c.id, title: titles[c.id] ?? c.title(neutral), keys: c.keys, ...(c.keyWhen ? { when: c.keyWhen } : {}) })),
  })).filter((g) => g.entries.length > 0);
  const sel = groups.find((g) => g.group === GROUPS.find((x) => x.id === "select")!.title);
  sel?.entries.push(...SELECT_KEYS.entries.map((e) => ({ ...e })));
  const mv = groups.find((g) => g.group === GROUPS.find((x) => x.id === "move")!.title);
  mv?.entries.push(...DRAG_KEYS.entries.map((e) => ({ ...e })));
  // Right after the list's own commands.
  const at = groups.findIndex((g) => g.group === GROUPS.find((x) => x.id === "list")!.title);
  groups.splice(at < 0 ? groups.length : at + 1, 0, { group: TYPING_KEYS.group, entries: TYPING_KEYS.entries.map((e) => ({ ...e })) });
  return groups;
}
