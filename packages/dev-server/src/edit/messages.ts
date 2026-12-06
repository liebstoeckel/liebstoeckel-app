// The messages between the edit code in a deck's page (frame.ts) and the editor
// around it (the dashboard hosted, the dev shell locally), over postMessage. The
// page runs deck code, so everything it sends is read here as untrusted input:
// known types and shapes only, numbers checked, text capped. Pure and browser-safe.

import { MAX_CHANGES, MAX_TEXT, HIGHLIGHTS, SIZES, textAttrOk, TONES, typedText, type EditCommit, type EditOp, type EditTarget, type Format, type RefusalCode, type TextAttr, type TextChange, type Unwrap, type Wrap } from "./plan";
import type { BlockTarget } from "./blocks";
import type { Pick } from "./selection";
import { CANVAS_H, CANVAS_W, MIN_SIZE, type LayoutChange, type LayoutTarget } from "./layout";
import { PART_NAME } from "./parts";
import { LAYER_PATH, type LayerHandles } from "./model/layer";
import type { PartChange } from "./model";
import { figureTextOk } from "./figure";
import { CLIP_LIMITS, LIST_KEYS, cleanMarkup, clipFormats, type Clip, type ClipStrings, type ListKey, type ListText } from "./model";
import { SELECT_MAX } from "./selection";
import { SURVEY_MAX, type LockKey } from "./lock-words";

/** A box in the page's viewport, as fractions of it (clamped). */
export interface EditBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Marks on the selection, for the bar's pressed buttons. */
export interface ActiveMarks {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  underline: boolean;
  link: boolean;
  tone: string | null;
  size: string | null;
  highlight: string | null;
  /** Its size in steps from its own, as written (`"2"`, `"-1"`), or null. */
  step?: string | null;
}

/** The modifier keys held with a click (Ctrl or Cmd as `mod`). */
export interface HitMods {
  shift: boolean;
  alt: boolean;
  mod: boolean;
}

/** What a click on the slide names, in the page's own words: a text to type in (by its
 *  edit stamp or its value), a part of the slide's layout by its name, an MDX block or
 *  list item by its stamp (with its tag in lower case, `li` for an item), or a part
 *  sized by its props (a chart) by its size and its place among the parts of that size.
 *  The editor turns each into a path where it checks it against the file. */
export type HitWhat =
  | { kind: "text"; target: EditTarget }
  | { kind: "part"; part: string }
  | (BlockTarget & { tag: string })
  | Extract<LayoutTarget, { kind: "sized" }>;

/** The selection in the text being edited, sent with a save that answers the
 *  editor's `edit-stop` with `keep`: the selected characters [a, b) of the text the save
 *  carries first (a layout's text: all of it), and the run of the text the caret is in. */
export interface TextSnapshot {
  /** The `keep` this save answers. */
  for: number;
  a: number;
  b: number;
  run?: { a: number; b: number };
}

/** Page to editor: what the person did (`edit-hit`, `edit-key`, `edit-text`,
 *  `edit-drag`, `edit-file`), and two announcements that only draw (`edit-ready`: the
 *  brand's colours for the swatches; `edit-box`: where the selection shows now). */
export type FrameEditMessage =
  | { type: "edit-ready"; tones: Record<string, string> }
  /** A click picked something (`pick`; the editor answers edit-select with its seq for a
   *  text, a part or a chart), let go of what was picked (`none`), or a right click at
   *  this point after the page picked what is under it as a click would (`context`: the
   *  editor opens its own menu there, drawn from what it accepted as selected). */
  | { type: "edit-hit"; how: "pick"; seq: number; slide: number; what: HitWhat; box: EditBox; mods: HitMods }
  | { type: "edit-hit"; how: "none"; seq: number; slide: number; of: "part" | "block" }
  | { type: "edit-hit"; how: "context"; slide: number; at: { x: number; y: number }; mods: HitMods; canvas?: { x: number; y: number } }
  /** A double click on the picked chart: the person asks for its data (Properties). */
  | { type: "edit-hit"; how: "open"; seq: number; slide: number }
  /** A box drawn over the slide from empty slide (or the page's answer to Select all,
   *  over all of it): where it is, and the names of the layout's parts it touches. The
   *  editor decides what of it is selected (marqueeItems) and checks each against the
   *  slide's file. */
  | { type: "edit-hit"; how: "marquee"; seq: number; slide: number; box: EditBox; parts: string[]; mods: HitMods }
  /** A key the page did not keep for the text being edited, for the editor's key
   *  router. `typing`: it went to that text; `unsaved`: its typing is not saved yet.
   *  The page is deck code's window, so this can only start what a key of the
   *  editor's own could, and those flags only ever hold a key back as typing. `clip`:
   *  the key was a paste, with the strings the browser's paste event handed the page
   *  (capped): the editor reads them as untrusted, as the system clipboard, and pastes
   *  onto its own selection. */
  | { type: "edit-key"; key: string; code: string; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean; typing: boolean; unsaved: boolean; clip?: ClipStrings }
  /** The text being edited: where its caret or selected words are now, their marks and
   *  (when the page can say) where they are in the text, in characters as shown, only
   *  for the editor to select them again (`caret`); what is typed, to be saved
   *  (`save`, never with a mark: marks are the editor's); it is let go (`end`); or why it
   *  cannot be changed or saved (`miss`: built by code, typing that crossed formatting,
   *  someone else's change to it, or the text gone from the slide, with what the person
   *  had typed, so it is not lost). */
  | { type: "edit-text"; phase: "caret"; session: number; box: EditBox; marks: ActiveMarks; range: boolean; whole: boolean; from?: number; to?: number; px?: number; own?: number }
  | { type: "edit-text"; phase: "save"; seq: number; session: number; slide: number; commit: EditCommit; sel?: TextSnapshot }
  | { type: "edit-text"; phase: "end"; session: number }
  /** `changed`: another editor changed the text while the person had unsaved typing in
   *  it. `theirs` is the text the slide shows now (what nothing is written over until the
   *  person chooses), `text` the person's, `session` the text it is about. */
  | { type: "edit-text"; phase: "miss"; slide: number; box: EditBox; why: MissReason; text?: string; theirs?: string; session?: number }
  /** The page cannot answer the editor's request for the text and its selection (`for`,
   *  the request's `keep`): the text changed elsewhere and the person has not chosen yet,
   *  the text is gone, or the selection could not be read. The editor drops the request
   *  and says why, so a mark asked for never silently does nothing. */
  | { type: "edit-text"; phase: "skip"; session: number; for: number; why: SkipReason }
  /** Whether the text being typed in is saved: all of it (`saved`), typing on its way
   *  (`saving`), or typing the page holds that is not saved and waits (`held`: the slide
   *  is catching up with a change from elsewhere, another editor's change waits for the
   *  person's choice, or the save was refused). Said when it changes, so the editor never
   *  shows everything saved while the page holds other text. */
  | { type: "edit-text"; phase: "state"; session: number; state: TextSaveState }
  /** The person selected the words [a, b) of a layout's text they type in, with nothing
   *  of their typing unsaved: the editor answers with `edit-clip` for those words (their
   *  marks as the file has them), which the page writes if they are copied. The target
   *  only names the text, as a save does; the words are the file's. */
  | { type: "edit-text"; phase: "words"; session: number; slide: number; target: Extract<EditTarget, { kind: "rich" }>; a: number; b: number }
  /** The page wrote the editor's clip `id` (its last `edit-clip`) to the clipboard in its
   *  own copy or cut event: the editor says so, keeps it as its last copy, and for a cut
   *  takes the part out (as a key of its own would). Only ever what the editor handed it. */
  | { type: "edit-copy"; id: number; cut: boolean }
  /** A drag or resize started (`start`: the editor's bars let the pointer through) or
   *  ended (`end`, where the part shows now); the person moved or resized the selected
   *  part (`drop`: only numbers); or dragged the selected item of a list within its own
   *  part and let go where it should go (`order`: its place in its list, counted
   *  without it). The editor checks the part against its selection and the file. */
  | { type: "edit-drag"; phase: "start" }
  /** `capped`: a resize's height stopped at the room the layout leaves the part (a
   *  picture over its caption), so the editor says why it is not taller. */
  | { type: "edit-drag"; phase: "end"; box?: EditBox; capped?: true }
  | { type: "edit-drag"; phase: "drop"; seq: number; slide: number; target: LayoutTarget; change: LayoutChange }
  | { type: "edit-drag"; phase: "order"; seq: number; slide: number; part: string; to: number }
  /** Several selected parts moved by the same amount (the arrow keys, or a drag of any
   *  of them): the parts the editor selected, by name, and how far, in whole canvas
   *  pixels. */
  | { type: "edit-drag"; phase: "group"; seq: number; slide: number; parts: string[]; change: { dx: number; dy: number } }
  /** Where a new item goes, while the editor has a placing cursor out (`edit-place` with
   *  `arm`): the point the person clicked (canvas pixels), with the size they drew (a
   *  line's or an arrow's other end, as how far it is from the first), or the first free
   *  spot beside the content the editor asked for (`spot`). `cancel`: Esc on the page.
   *  Only ever numbers; the editor puts in what it armed, and only once. */
  | { type: "edit-place"; phase: "at"; slide: number; at: { x: number; y: number }; size?: { w: number; h: number } }
  | { type: "edit-place"; phase: "cancel" }
  /** Files are dragged over the page (the editor raises its own drop zone over the stage,
   *  so the drop lands outside deck code's window), or a picture was pasted on it while no
   *  text was being edited: only an offer, the editor asks the person before it adds it. */
  | { type: "edit-file"; drag: true }
  | { type: "edit-file"; name: string; mime: string; data: ArrayBuffer }
  /** Where the selected part (or picked chart, or block) shows now, and the slide's
   *  heading when it is another part: only for placing the editor's bar beside it.
   *  It never selects anything. `parts`: where the selected parts of a layout (one, or
   *  all of a group) show on the canvas, in canvas pixels, which Align and Distribute
   *  compute their moves from (the editor takes them only for the parts it selected). */
  | { type: "edit-box"; slide: number; box: EditBox; heading: EditBox | null; parts?: PartBox[] }
  /** The parts slide `slide` shows, each named as a click on it would name it, once per
   *  render of the slide in Edit mode (at most SURVEY_MAX): the editor answers with
   *  `edit-locks` for this `seq`, so the page knows what is locked while the pointer
   *  moves without asking. A part named in a shape the editor does not read is null. */
  | { type: "edit-survey"; seq: number; slide: number; targets: Array<HitWhat | null> };

/** Where a selected part shows on the canvas, in canvas pixels (whole or not). */
export interface PartBox {
  part: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The size its words show at, and the size the layout gives them without a size by
   *  hand, in whole canvas pixels: only for the bar to show and for turning a fixed size
   *  into steps (never what is written). */
  px?: number;
  own?: number;
  /** Where its words are, when they sit inside it apart from the rest (a kicker's
   *  after its rule). */
  words?: { x: number; y: number; w: number; h: number };
}

/** A part's box as the editor keeps it, from what the page reported. */
export function canvasBoxOf(b: PartBox): { x: number; y: number; w: number; h: number; px?: number; own?: number; words?: { x: number; y: number; w: number; h: number } } {
  return { x: b.x, y: b.y, w: b.w, h: b.h, ...(b.px ? { px: b.px } : {}), ...(b.own ? { own: b.own } : {}), ...(b.words ? { words: b.words } : {}) };
}

/** `unsaved`: the person's typing is held and not saved (the slide did not catch up with a
 *  change from elsewhere in time, or the save was refused), with what they typed. `key`:
 *  a list key refused because another editor's change arrived first was not pressed
 *  again, the caret having been inside words that change replaced; `again`: such a key
 *  is never pressed again, the person presses it once more. */
export type MissReason = "code" | "mixed" | "changed" | "lost" | "break" | "unsaved" | "key" | "again";
const MISS = new Set<string>(["code", "mixed", "changed", "lost", "break", "unsaved", "key", "again"]);
/** What the hosts say for the page's held typing and a refused list key. */
export const HELD_WORDS = {
  unsaved: "Your typing here is not saved yet: the slide has not caught up with a change from elsewhere. It is saved once it has. Here is what you typed:",
  key: "Someone else changed the words where you pressed the key, so it did nothing. Press it again where you want it.",
  again: "The slide changed just as you pressed the key, so it did nothing. Press it again.",
} as const;
/** Whether the text being typed in is saved (`edit-text` `state`). */
export type TextSaveState = "saved" | "saving" | "held";
const STATES = new Set<string>(["saved", "saving", "held"]);
/** What the hosts say when Shift+Enter is pressed in a text (`break`): a text on a slide
 *  takes no line break, and the edit goes on. */
export const BREAK_WORDS = "A text on a slide takes no line break. Enter finishes the text; in a list it starts a new bullet.";
/** Why the page did not send the text for a mark: the text changed elsewhere (the
 *  person chooses first), it could not be kept, its selection could not be read, or the
 *  save before it was refused. */
export type SkipReason = "changed" | "lost" | "selection" | "refused";
const SKIP = new Set<string>(["changed", "lost", "selection", "refused"]);

/** A mark the editor puts on the selection in the text being edited; `step`: one step
 *  larger (1) or smaller (-1), with the text's own size as the page showed it. */
export type BarAction = { wrap: Wrap } | { unwrap: Unwrap } | { restyle: TextAttr; value: string } | { step: 1 | -1; own: number | null };

/** Editor to page. */
export type EditorEditMessage =
  /** `blocks`: the editor moves and deletes blocks too, so the page selects them.
   *  `layout`: the editor takes drags and resizes, so the page offers them.
   *  `keys`: the key names its commands take, which the page holds back from the browser. */
  | { type: "edit-mode"; on: boolean; blocks?: boolean; layout?: boolean; keys?: readonly string[] }
  /** The answer to a hit (its seq): a text may be typed in (`marks`: it takes marks;
   *  `list`: it is a bullet's text or its second line, so the page sends the list keys
   *  pressed in it; `code` "stale": the slide is behind its file, the page asks again
   *  once it caught up), a part or a chart may be moved or resized (nothing: let go). */
  | { type: "edit-select"; seq: number; ok: boolean; marks?: boolean; code?: RefusalCode; list?: ListText; move?: boolean; resize?: boolean; handles?: LayerHandles }
  /** Select this on the slide (as a click would, so the page reports it and the editor
   *  checks it again), and with `text` edit its text with those characters selected;
   *  held until the slide shows it, for a few seconds. `expect`: the text the part shows
   *  once the slide is rebuilt (a new item's), so the page does not open the part that
   *  had that name before. */
  | { type: "edit-select"; slide: number; pick: Pick; text?: { from: number; to: number }; expect?: string }
  /** Several parts selected (two or more, by name): the page draws a frame on each it
   *  finds and lets go of what it had selected. `every`: the page answers with a box
   *  over all of the slide (Select all). */
  | { type: "edit-select"; slide: number; items: string[] }
  | { type: "edit-select"; slide: number; every: true }
  /** Tab and Shift+Tab with a part selected: the next or the one before in reading
   *  order; `under`: what is under the selected one where the menu was opened. */
  | { type: "edit-select"; slide: number; walk: "next" | "prev" | "under" }
  /** Select the block at [from, to) once the slide shows it (after a move). */
  | { type: "edit-select"; follow: { file: string; from: number; to: number; kind: "block" | "item" } }
  /** Let go of the selected block and part; `all`: the picked chart too (Esc). */
  | { type: "edit-select"; pick: null; all?: boolean }
  /** The answer to a save or a drag (its seq). A save: `shifts` move what follows in the
   *  file, `list` "done": the list key sent with it was applied and the text is done
   *  (the editor selects what comes next), `mark`: it carried the editor's mark, so the
   *  slide is rebuilt with it. A drag: the part to select again (a block by its new
   *  range, a sized part by its new size). A save refused as behind its file (`stale`):
   *  `text`, what the text says in the file now (as the slide shows it), when the editor
   *  can say, so the page knows when the slide caught up. */
  | { type: "edit-result"; seq: number; ok: boolean; code?: RefusalCode; shifts?: Array<[number, number, number]>; list?: "done"; mark?: boolean; select?: { file: string; from: number; to: number }; size?: { width: number; height: number }; text?: string }
  /** Show a change at once while it is made: a nudge of the selected part (arrow keys
   *  pressed outside the page). */
  | { type: "edit-preview"; nudge: { dx: number; dy: number } }
  /** The texts of slide `slide` that still hold their layout's words (a part's name
   *  and the words; none: it holds none now): the page dims them in Edit mode while
   *  they still say exactly that, and never outside it. One message per slide. */
  | { type: "edit-marks"; slide: number; placeholders: ReadonlyArray<{ part: string; text: string }> }
  /** The answer to the page's `edit-survey` (its seq and slide): the parts of it that
   *  cannot be changed by hand, by their place in the survey, and why, as a closed key
   *  whose words the page takes from its own table. A part not named here is not locked
   *  (or not known to be). `keep`: parts the editor cannot judge now (it answers again
   *  after a change of the files, and the slide may be behind them): the page keeps what
   *  it had for those. */
  | { type: "edit-locks"; slide: number; seq: number; locks: ReadonlyArray<{ i: number; why: LockKey }>; keep?: readonly number[] }
  /** Stop editing the text (its typing saved first). `keep`: save it now with where its
   *  selection is (a save with `sel.for` = this number) and go on editing: the editor
   *  puts a mark on it. */
  | { type: "edit-stop"; keep?: number }
  /** The person chose, for a text another editor changed while they typed (`session`):
   *  `mine` writes their text over the other text the notice showed (`theirs`; the page
   *  does it only while the slide still shows that text), `theirs` puts their typing away
   *  and shows the other text. */
  | { type: "edit-conflict"; session: number; use: "mine" | "theirs"; theirs: string }
  /** What the page writes to the clipboard in its own copy or cut event (the one place
   *  every browser lets a page write it on a key): the editor's clip for the part it
   *  selected (`part` on `slide`) or for the words selected in the text being typed
   *  (`words`), as the clipboard's two strings. `clip` null: nothing of the editor's to
   *  write for this (a copy then goes to the editor as a key). The page writes it only
   *  while it still has that part or those words selected, and says so with
   *  `edit-copy`. */
  | { type: "edit-clip"; id: number; slide: number; part?: string; items?: string[]; words?: { session: number; a: number; b: number }; clip: { json: string; plain: string } | null }
  /** A placing cursor for a new item (`arm`: what it is and its size, in canvas pixels; a
   *  line's `h` is 0): a click on the slide puts it there, a drag draws its size, Esc
   *  cancels. `arm` null: the cursor goes. `spot`: answer at once with the first free spot
   *  beside the slide's content for an item of that size. */
  | { type: "edit-place"; arm: { kind: PlaceKind; w: number; h: number } | null }
  | { type: "edit-place"; spot: { w: number; h: number } };

/** What a placing cursor puts on the slide. */
export type PlaceKind = "text" | "rect" | "ellipse" | "line" | "arrow" | "picture" | "chart";

/** The message that hands the page a clip to write on its next copy (null: nothing for
 *  this selection), with its strings within the clipboard's caps. */
export function clipMessage(id: number, slide: number, bound: { part: string } | { items: string[] } | { words: { session: number; a: number; b: number } }, clip: Clip | null): Extract<EditorEditMessage, { type: "edit-clip" }> {
  const f = clip ? clipFormats(clip) : null;
  const fits = !!f && f.json.length <= CLIP_LIMITS.json && f.plain.length <= CLIP_LIMITS.plain;
  return { type: "edit-clip", id, slide, ...bound, clip: fits ? { json: f.json, plain: f.plain } : null };
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const int = (v: unknown, max = 1e9): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max = MAX_TEXT): string | null => (typeof v === "string" && v.length <= max ? v : null);
const FILE = /^[A-Za-z0-9._@-]+(\/[A-Za-z0-9._@-]+)*$/;
const isFile = (f: unknown): f is string => typeof f === "string" && f.length <= 300 && FILE.test(f) && !f.split("/").some((s) => s === "." || s === "..");
const FORMATS = new Set(["bold", "italic", "strike", "underline"]);
const TONE_SET = new Set<string>(TONES.map((t) => t.value));
const SIZE_SET = new Set<string>(SIZES.map((s) => s.value));
const HIGHLIGHT_SET = new Set<string>(HIGHLIGHTS.map((h) => h.value));
const UNWRAPS = new Set(["bold", "italic", "strike", "underline", "link", "tone", "highlight", "size"]);
const isAttr = (v: unknown): v is TextAttr => v === "tone" || v === "size" || v === "highlight" || v === "step";

/** A box from the page (viewport px and the viewport's size) as clamped fractions. */
export function readBox(rect: unknown, vw: unknown, vh: unknown): EditBox | null {
  const r = obj(rect);
  const w0 = num(vw);
  const h0 = num(vh);
  if (!r || !w0 || !h0 || w0 <= 0 || h0 <= 0) return null;
  const x = num(r.x);
  const y = num(r.y);
  const w = num(r.w);
  const h = num(r.h);
  if (x === null || y === null || w === null || h === null || w < 0 || h < 0) return null;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const left = clamp(x / w0);
  const top = clamp(y / h0);
  return { x: left, y: top, w: clamp((x + w) / w0) - left, h: clamp((y + h) / h0) - top };
}

export function readTarget(v: unknown): EditTarget | null {
  const t = obj(v);
  if (!t) return null;
  const original = text(t.original);
  if (original === null) return null;
  if (t.kind === "stamp") {
    const from = int(t.from);
    const to = int(t.to);
    if (!isFile(t.file) || from === null || to === null || to < from || typeof t.exact !== "boolean") return null;
    return { kind: "stamp", file: t.file, from, to, exact: t.exact, original };
  }
  if (t.kind === "literal" || t.kind === "rich") {
    const nth = int(t.nth, 1000);
    const of = int(t.of, 1000);
    if (nth === null || of === null) return null;
    if (t.kind === "rich" && t.part !== undefined) {
      // Only a name as a layout writes it; whether the slide has it is the file's to say.
      const part = readPartName(t.part);
      return part ? { kind: "rich", original, nth, of, part } : null;
    }
    return { kind: t.kind, original, nth, of };
  }
  return null;
}

/** A part name as a page may send it (`bullets.2.detail`, `left.bullets.1`).
 *  Whether the slide's layout has it is the editor's to check. */
export const readPartName = (v: unknown): string | null => (typeof v === "string" && v.length <= 40 && (PART_NAME.test(v) || LAYER_PATH.test(v)) ? v : null);

export function readBlockTarget(v: unknown): BlockTarget | null {
  const t = obj(v);
  if (!t || (t.kind !== "block" && t.kind !== "item")) return null;
  const from = int(t.from);
  const to = int(t.to);
  if (!isFile(t.file) || from === null || to === null || to <= from) return null;
  return { kind: t.kind, file: t.file, from, to };
}

/** Largest move in one request, and the largest size a part reports. */
const MAX_MOVE = 2 * CANVAS_W;
const MAX_REPORTED = 10_000;
const whole = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null);

/** A part's size as the page reports it (attribute values: whole or with decimals). */
const sizeOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_REPORTED ? v : null);

export function readLayoutTarget(v: unknown): LayoutTarget | null {
  const t = obj(v);
  if (!t) return null;
  if (t.kind === "block") {
    const b = readBlockTarget(t);
    return b && b.kind === "block" ? { kind: "block", file: b.file, from: b.from, to: b.to } : null;
  }
  if (t.kind === "part") {
    const part = readPartName(t.part);
    return part ? { kind: "part", part } : null;
  }
  if (t.kind === "sized") {
    const width = sizeOf(t.width);
    const height = sizeOf(t.height);
    const nth = int(t.nth, 200);
    const of = int(t.of, 200);
    return width !== null && height !== null && nth !== null && of !== null && of > 0 && nth < of ? { kind: "sized", width, height, nth, of } : null;
  }
  return null;
}

/** A move and/or resize: whole canvas pixels, a move within twice the canvas, a
 *  size within the canvas and at least MIN_SIZE. */
export function readLayoutChange(v: unknown): LayoutChange | null {
  const c = obj(v);
  if (!c) return null;
  const dx = whole(c.dx, -MAX_MOVE, MAX_MOVE);
  const dy = whole(c.dy, -MAX_MOVE, MAX_MOVE);
  if (dx === null || dy === null) return null;
  const w = c.w === undefined ? undefined : whole(c.w, MIN_SIZE, CANVAS_W);
  const h = c.h === undefined ? undefined : whole(c.h, MIN_SIZE, CANVAS_H);
  if (w === null || h === null) return null;
  // One end of a line or an arrow moved (its other end stays): numbers only, no size.
  if (c.end !== undefined) return (c.end === "start" || c.end === "end") && w === undefined && h === undefined ? { dx, dy, end: c.end } : null;
  return { dx, dy, ...(w !== undefined ? { w } : {}), ...(h !== undefined ? { h } : {}) };
}

export function readWrap(v: unknown): Wrap | null {
  const w = obj(v);
  if (!w) return null;
  if (w.kind === "format" && typeof w.format === "string" && FORMATS.has(w.format)) return { kind: "format", format: w.format as Format };
  if (w.kind === "link" && typeof w.href === "string" && w.href.length <= 2000) return { kind: "link", href: w.href };
  if (w.kind === "text" && isAttr(w.attr) && textAttrOk(w.attr, w.value)) return { kind: "text", attr: w.attr, value: w.value as string };
  return null;
}

function readOp(v: unknown): EditOp | null | undefined {
  if (v === undefined) return undefined;
  const o = obj(v);
  if (!o) return null;
  if (o.op === "wrap") {
    const a = int(o.a);
    const b = int(o.b);
    const w = readWrap(o.with);
    return a !== null && b !== null && w ? { op: "wrap", a, b, with: w, ...(o.toggle === true && w.kind === "format" ? { toggle: true as const } : {}) } : null;
  }
  if (o.op === "paste") {
    const a = int(o.a, MAX_TEXT);
    const b = int(o.b, MAX_TEXT);
    if (a === null || b === null || b < a || !Array.isArray(o.lines) || o.lines.length === 0 || o.lines.length > CLIP_LIMITS.lines) return null;
    // Every line read again as markup, as any paste is.
    const lines = o.lines.map(cleanMarkup);
    return lines.every((l): l is string => l !== null) ? { op: "paste", a, b, lines } : null;
  }
  // A range on removing or restyling: both ends or neither.
  const a = o.a === undefined ? undefined : int(o.a);
  const b = o.b === undefined ? undefined : int(o.b);
  if (a === null || b === null || (a === undefined) !== (b === undefined)) return null;
  const range = a !== undefined && b !== undefined ? { a, b } : {};
  if (o.op === "unwrap" && typeof o.mark === "string" && UNWRAPS.has(o.mark)) return { op: "unwrap", mark: o.mark as Unwrap, ...range, ...(o.toggle === true && FORMATS.has(o.mark) ? { toggle: true as const } : {}) };
  if (o.op === "restyle" && isAttr(o.attr) && textAttrOk(o.attr, o.value)) return { op: "restyle", attr: o.attr, value: o.value as string, ...range };
  if (o.op === "step" && (o.by === 1 || o.by === -1) && a !== undefined && b !== undefined && b > a) {
    const own = o.own === undefined ? undefined : sizeOf(o.own);
    return own === null ? null : { op: "step", by: o.by, a, b, ...(own !== undefined ? { own } : {}) };
  }
  return null;
}

/** A commit's texts and list key, checked. `marks`: a mark may come with it, which only
 *  the editor's own requests carry (a page's save never does: marks are the editor's). */
export function readCommit(v: unknown, marks = false): EditCommit | null {
  const c = obj(v);
  if (!c || !Array.isArray(c.changes) || c.changes.length === 0 || c.changes.length > MAX_CHANGES) return null;
  const changes: TextChange[] = [];
  for (const raw of c.changes) {
    const ch = obj(raw);
    const target = readTarget(ch?.target);
    const now = text(ch?.now);
    if (!target || now === null) return null;
    // The stretch the person replaced, a layout text's only: whole and in order; one
    // that does not fit the texts is left out (the editor then guesses it).
    const r = target.kind === "rich" ? obj(ch?.range) : null;
    const from = r ? int(r.from, MAX_TEXT) : null;
    const to = r ? int(r.to, MAX_TEXT) : null;
    const range = from !== null && to !== null && from <= to && to <= target.original.length ? { from, to } : null;
    changes.push({ target, now, ...(range ? { range } : {}) });
  }
  const op = readOp(c.op);
  if (op === null || (op && !marks)) return null;
  let list: EditCommit["list"];
  if (c.list !== undefined) {
    const l = obj(c.list);
    const at = int(l?.at, MAX_TEXT);
    if (!l || typeof l.key !== "string" || !(LIST_KEYS as readonly string[]).includes(l.key) || at === null || op) return null;
    list = { key: l.key as ListKey, at };
  }
  return { changes, ...(op ? { op } : {}), ...(list ? { list } : {}) };
}

const COLOR = /^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\([0-9a-zA-Z.,%\s/+-]{1,80}\))$/;

/** A colour as the page reported it, only when it is plain colour syntax. */
export function readColor(v: unknown): string | null {
  return typeof v === "string" && v.length <= 100 && COLOR.test(v.trim()) ? v.trim() : null;
}

function readMarks(v: unknown): ActiveMarks {
  const m = obj(v) ?? {};
  return {
    bold: m.bold === true,
    italic: m.italic === true,
    strike: m.strike === true,
    underline: m.underline === true,
    link: m.link === true,
    tone: typeof m.tone === "string" && TONE_SET.has(m.tone) ? m.tone : null,
    size: typeof m.size === "string" && SIZE_SET.has(m.size) ? m.size : null,
    highlight: typeof m.highlight === "string" && HIGHLIGHT_SET.has(m.highlight) ? m.highlight : null,
    step: typeof m.step === "string" && /^-?[1-8]$/.test(m.step) && Number(m.step) >= -4 ? m.step : null,
  };
}

const MOD_KEYS = (v: unknown): HitMods => {
  const m = obj(v) ?? {};
  return { shift: m.shift === true, alt: m.alt === true, mod: m.mod === true };
};

/** What a hit names, checked (also as the shell sends it on to the dev server). */
export function readHitWhat(v: unknown): HitWhat | null {
  const w = obj(v);
  if (!w) return null;
  if (w.kind === "text") {
    const target = readTarget(w.target);
    return target ? { kind: "text", target } : null;
  }
  if (w.kind === "part") {
    const part = readPartName(w.part);
    return part ? { kind: "part", part } : null;
  }
  if (w.kind === "block" || w.kind === "item") {
    const block = readBlockTarget(w);
    const tag = typeof w.tag === "string" && /^[a-z][a-z0-9-]{0,40}$/.test(w.tag) ? w.tag : null;
    return block && tag ? { ...block, tag } : null;
  }
  if (w.kind === "sized") {
    const t = readLayoutTarget(w);
    return t?.kind === "sized" ? t : null;
  }
  return null;
}

/** The selection a save carries for the editor's mark: whole, in order, within the
 *  text it names (the editor checks it against its own `keep` and the text again). */
function readSnapshot(v: unknown, commit: EditCommit): TextSnapshot | null | undefined {
  if (v === undefined) return undefined;
  const t = obj(v);
  const first = commit.changes[0];
  if (!t || !first) return null;
  const len = typedText(first.target.original, first.now).length;
  const at = int(t.for);
  const a = int(t.a, len);
  const b = int(t.b, len);
  if (at === null || a === null || b === null || a > b) return null;
  let run: TextSnapshot["run"];
  if (t.run !== undefined) {
    const r = obj(t.run);
    const ra = int(r?.a, len);
    const rb = int(r?.b, len);
    if (ra === null || rb === null || ra > rb) return null;
    run = { a: ra, b: rb };
  }
  return { for: at, a, b, ...(run ? { run } : {}) };
}

/** An edit message from the page, checked; null for anything else (and for the
 *  page's other messages). `source` is the page's message source name. */
export function readFrameEdit(data: unknown, source: string): FrameEditMessage | null {
  const d = obj(data);
  if (!d || d.source !== source || typeof d.type !== "string" || !d.type.startsWith("edit-")) return null;
  switch (d.type) {
    case "edit-ready": {
      const tones: Record<string, string> = {};
      const raw = obj(d.tones) ?? {};
      for (const t of TONES) {
        const c = readColor(raw[t.value]);
        if (c) tones[t.value] = c;
      }
      return { type: "edit-ready", tones };
    }
    case "edit-hit": {
      const slide = int(d.slide, 10_000);
      if (slide === null) return null;
      if (d.how === "context") {
        const box = readBox(d.rect, d.vw, d.vh);
        // Where on the canvas (whole pixels on the slide's reach): where "Add here" places.
        const c = obj(d.canvas);
        const cx = c ? whole(c.x, -CANVAS_W, 2 * CANVAS_W) : null;
        const cy = c ? whole(c.y, -CANVAS_H, 2 * CANVAS_H) : null;
        return box ? { type: "edit-hit", how: "context", slide, at: { x: box.x, y: box.y }, mods: MOD_KEYS(d.mods), ...(cx !== null && cy !== null ? { canvas: { x: cx, y: cy } } : {}) } : null;
      }
      const seq = int(d.seq);
      if (seq === null) return null;
      if (d.how === "marquee") {
        const box = readBox(d.rect, d.vw, d.vh);
        // Names only as a layout writes them, at most a box's worth; the rest is the editor's.
        const parts = Array.isArray(d.parts) && d.parts.length <= MARQUEE_NAMES ? d.parts.map(readPartName) : null;
        return box && parts && parts.every((p): p is string => p !== null) ? { type: "edit-hit", how: "marquee", seq, slide, box, parts, mods: MOD_KEYS(d.mods) } : null;
      }
      if (d.how === "none") return d.of === "part" || d.of === "block" ? { type: "edit-hit", how: "none", seq, slide, of: d.of } : null;
      if (d.how === "open") return { type: "edit-hit", how: "open", seq, slide };
      if (d.how !== "pick") return null;
      const what = readHitWhat(d.what);
      const box = readBox(d.rect, d.vw, d.vh);
      return what && box ? { type: "edit-hit", how: "pick", seq, slide, what, box, mods: MOD_KEYS(d.mods) } : null;
    }
    case "edit-key": {
      // A key as the browser names it (a character, or a name such as ArrowLeft).
      const key = typeof d.key === "string" && d.key.length > 0 && d.key.length <= 24 && !/[\u0000-\u001f\u007f]/.test(d.key) ? d.key : null;
      const code = d.code === undefined || d.code === "" ? "" : typeof d.code === "string" && /^[A-Za-z0-9]{1,24}$/.test(d.code) ? d.code : null;
      if (key === null || code === null) return null;
      const c = obj(d.clip);
      const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
      const clip: ClipStrings | null = c ? { plain: str(c.plain, CLIP_LIMITS.plain), html: str(c.html, CLIP_LIMITS.html), json: str(c.json, CLIP_LIMITS.json) } : null;
      return { type: "edit-key", key, code, ctrl: d.ctrl === true, meta: d.meta === true, alt: d.alt === true, shift: d.shift === true, typing: d.typing === true, unsaved: d.unsaved === true, ...(clip ? { clip } : {}) };
    }
    case "edit-text": {
      if (d.phase === "caret") {
        const session = int(d.session);
        const box = readBox(d.rect, d.vw, d.vh);
        if (session === null || !box) return null;
        // Where the selection is, only as a place to select again: whole, in order, capped.
        const from = int(d.from, MAX_TEXT);
        const to = int(d.to, MAX_TEXT);
        const at = from !== null && to !== null && from <= to ? { from, to } : {};
        return { type: "edit-text", phase: "caret", session, box, marks: readMarks(d.marks), range: d.range === true, whole: d.whole === true, ...at, ...readSizes(d) };
      }
      if (d.phase === "save") {
        const seq = int(d.seq);
        const session = int(d.session);
        const slide = int(d.slide, 10_000);
        const commit = readCommit(d.commit);
        if (seq === null || session === null || slide === null || !commit) return null;
        const sel = readSnapshot(d.sel, commit);
        if (sel === null || (sel && commit.list)) return null;
        return { type: "edit-text", phase: "save", seq, session, slide, commit, ...(sel ? { sel } : {}) };
      }
      if (d.phase === "words") {
        const session = int(d.session);
        const slide = int(d.slide, 10_000);
        const target = readTarget(d.target);
        const a = int(d.a, MAX_TEXT);
        const b = int(d.b, MAX_TEXT);
        if (session === null || slide === null || !target || target.kind !== "rich" || a === null || b === null || b <= a || b > target.original.length) return null;
        return { type: "edit-text", phase: "words", session, slide, target, a, b };
      }
      if (d.phase === "end") {
        const session = int(d.session);
        return session !== null ? { type: "edit-text", phase: "end", session } : null;
      }
      if (d.phase === "miss") {
        const slide = int(d.slide, 10_000);
        const box = readBox(d.rect, d.vw, d.vh);
        if (slide === null || !box || typeof d.why !== "string" || !MISS.has(d.why)) return null;
        const t = typeof d.text === "string" ? d.text.slice(0, MAX_TEXT) : undefined;
        // The other text, only with the text it is about.
        const session = int(d.session);
        const theirs = d.why === "changed" && session !== null ? text(d.theirs) : null;
        return { type: "edit-text", phase: "miss", slide, box, why: d.why as MissReason, ...(t ? { text: t } : {}), ...(theirs !== null ? { theirs, session: session! } : {}) };
      }
      if (d.phase === "state") {
        const session = int(d.session);
        if (session === null || typeof d.state !== "string" || !STATES.has(d.state)) return null;
        return { type: "edit-text", phase: "state", session, state: d.state as TextSaveState };
      }
      if (d.phase === "skip") {
        const session = int(d.session);
        const at = int(d.for);
        if (session === null || at === null || typeof d.why !== "string" || !SKIP.has(d.why)) return null;
        return { type: "edit-text", phase: "skip", session, for: at, why: d.why as SkipReason };
      }
      return null;
    }
    case "edit-copy": {
      const id = int(d.id);
      return id !== null && id > 0 && typeof d.cut === "boolean" ? { type: "edit-copy", id, cut: d.cut } : null;
    }
    case "edit-drag": {
      if (d.phase === "start") return { type: "edit-drag", phase: "start" };
      if (d.phase === "end") {
        const box = readBox(d.rect, d.vw, d.vh);
        return { type: "edit-drag", phase: "end", ...(box ? { box } : {}), ...(d.capped === true ? { capped: true as const } : {}) };
      }
      const seq = int(d.seq);
      const slide = int(d.slide, 10_000);
      if (seq === null || slide === null) return null;
      if (d.phase === "drop") {
        const target = readLayoutTarget(d.target);
        const change = readLayoutChange(d.change);
        return target && change ? { type: "edit-drag", phase: "drop", seq, slide, target, change } : null;
      }
      if (d.phase === "order") {
        const part = readPartName(d.part);
        const to = int(d.to, 99);
        return part && to !== null ? { type: "edit-drag", phase: "order", seq, slide, part, to } : null;
      }
      if (d.phase === "group") {
        const parts = Array.isArray(d.parts) && d.parts.length > 0 && d.parts.length <= SELECT_MAX ? d.parts.map(readPartName) : null;
        const c = readLayoutChange(d.change);
        // A move only: a group is never resized.
        return parts && parts.every((p): p is string => p !== null) && c && c.w === undefined && c.h === undefined ? { type: "edit-drag", phase: "group", seq, slide, parts, change: { dx: c.dx, dy: c.dy } } : null;
      }
      return null;
    }
    case "edit-place": {
      if (d.phase === "cancel") return { type: "edit-place", phase: "cancel" };
      if (d.phase !== "at") return null;
      const slide = int(d.slide, 10_000);
      const at = obj(d.at);
      const x = at ? whole(at.x, -MAX_MOVE, MAX_MOVE) : null;
      const y = at ? whole(at.y, -MAX_MOVE, MAX_MOVE) : null;
      if (slide === null || x === null || y === null) return null;
      if (d.size === undefined) return { type: "edit-place", phase: "at", slide, at: { x, y } };
      const z = obj(d.size);
      // Signed for a line's other end; a box's size is checked again where it is made.
      const w = z ? whole(z.w, -CANVAS_W, CANVAS_W) : null;
      const h = z ? whole(z.h, -CANVAS_H, CANVAS_H) : null;
      return w !== null && h !== null ? { type: "edit-place", phase: "at", slide, at: { x, y }, size: { w, h } } : null;
    }
    case "edit-file": {
      if (d.drag === true) return { type: "edit-file", drag: true };
      const data = d.data;
      if (!(data instanceof ArrayBuffer) || data.byteLength === 0 || data.byteLength > MAX_PASTE_BYTES) return null;
      const name = typeof d.name === "string" ? d.name.replace(/[\u0000-\u001f/\\]/g, "").slice(0, 120) : "";
      const mime = typeof d.mime === "string" && /^image\/[a-z0-9.+-]{1,40}$/.test(d.mime) ? d.mime : "";
      return { type: "edit-file", name: name || "pasted picture", mime, data };
    }
    case "edit-survey": {
      const seq = int(d.seq);
      const slide = int(d.slide, 10_000);
      if (seq === null || slide === null || !Array.isArray(d.targets) || d.targets.length > SURVEY_MAX) return null;
      return { type: "edit-survey", seq, slide, targets: d.targets.map(readHitWhat) };
    }
    case "edit-box": {
      const slide = int(d.slide, 10_000);
      const box = readBox(d.rect, d.vw, d.vh);
      if (slide === null || !box) return null;
      const heading = d.heading === undefined ? null : readBox(d.heading, d.vw, d.vh);
      const parts = d.parts === undefined ? undefined : readPartBoxes(d.parts);
      if (parts === null) return null;
      return { type: "edit-box", slide, box, heading, ...(parts ? { parts } : {}) };
    }
    default:
      return null;
  }
}

/** A text size the page reports: whole canvas pixels, 1 to 2000. */
const textPx = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 2000 ? v : null);
/** The sizes a page reports with a selection, each left out unless it is one. */
function readSizes(d: Record<string, unknown> | null): { px?: number; own?: number } {
  const px = textPx(d?.px);
  const own = textPx(d?.own);
  return { ...(px !== null ? { px } : {}), ...(own !== null ? { own } : {}) };
}

/** The selected parts' boxes on the canvas as the page reports them: names as a layout
 *  writes them, each once, at most a selection's worth, finite numbers within twice the
 *  canvas (a part may stick out of it); null for anything else. */
export function readPartBoxes(v: unknown): PartBox[] | null {
  if (!Array.isArray(v) || v.length > SELECT_MAX) return null;
  const out: PartBox[] = [];
  const num = (n: unknown, lo: number, hi: number): number | null => (typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 100) / 100 : null);
  for (const raw of v) {
    const b = obj(raw);
    const part = b ? readPartName(b.part) : null;
    const x = b ? num(b.x, -CANVAS_W, 2 * CANVAS_W) : null;
    const y = b ? num(b.y, -CANVAS_H, 2 * CANVAS_H) : null;
    const w = b ? num(b.w, 0, 2 * CANVAS_W) : null;
    const h = b ? num(b.h, 0, 2 * CANVAS_H) : null;
    if (!part || x === null || y === null || w === null || h === null || out.some((o) => o.part === part)) return null;
    // Its words' box, inside the same bounds; left out when it is none.
    const t = obj(b!.words);
    const tx = t ? num(t.x, -CANVAS_W, 2 * CANVAS_W) : null;
    const ty = t ? num(t.y, -CANVAS_H, 2 * CANVAS_H) : null;
    const tw = t ? num(t.w, 0, 2 * CANVAS_W) : null;
    const th = t ? num(t.h, 0, 2 * CANVAS_H) : null;
    const words = tx !== null && ty !== null && tw !== null && th !== null ? { words: { x: tx, y: ty, w: tw, h: th } } : {};
    out.push({ part, x, y, w, h, ...readSizes(b), ...words });
  }
  return out;
}

/** At most this many part names in a box the page reports (the parts around and inside
 *  the ones it selects count too). */
export const MARQUEE_NAMES = 64;

/** The largest picture a page may offer from a paste (what an upload takes). */
export const MAX_PASTE_BYTES = 25 * 1024 * 1024;

/** What the bar offers for the current selection, and why something is off. */
export interface BarState {
  /** Marks can go on this text at all (MDX prose). */
  marks: boolean;
  /** A stretch of text is selected (a mark needs one, or the whole node). */
  range: boolean;
  active: ActiveMarks;
  /** Why the marks are off, in words for a tooltip. */
  hint: string | null;
  /** The size the selected words show at (none: they differ, or the page has not said),
   *  and the text's size without a size of its own, in whole canvas pixels. */
  px?: number | null;
  own?: number | null;
}

export function barState(allowedMarks: boolean, select: { marks: ActiveMarks; range: boolean; whole: boolean; px?: number; own?: number } | null): BarState {
  const active = select?.marks ?? { bold: false, italic: false, strike: false, underline: false, link: false, tone: null, size: null, highlight: null };
  const sizes = { px: select?.px ?? null, own: select?.own ?? null };
  if (!allowedMarks) return { marks: false, range: false, active, hint: "Only the words of this text change here. For bold, underline, links, colours, highlights or sizes, ask the assistant.", ...sizes };
  const range = !!select && (select.range || select.whole);
  return { marks: true, range, active, hint: range ? null : "Select some words first.", ...sizes };
}

/** A whole-part change as an editor's bar sends it (restyle, hide, reset, a typed figure); the
 *  values are checked against their closed sets when it is planned. */
export function readPartChange(v: unknown): PartChange | null {
  const c = obj(v);
  if (!c) return null;
  if (c.kind === "reset") return { kind: "reset" };
  if (c.kind === "putBack") return { kind: "putBack" };
  if (c.kind === "free") {
    // Where the page showed the part: numbers within the canvas' bounds, checked again
    // when it is planned.
    const boxes = readPartBoxes([{ part: "title", ...(obj(c.box) ?? {}) }]);
    const b = boxes?.[0];
    if (!b) return null;
    const own = textPx(obj(c.box)?.own);
    return { kind: "free", box: { x: b.x, y: b.y, w: b.w, h: b.h, ...(b.words ? { words: b.words } : {}), ...(own !== null ? { own } : {}) } };
  }
  if (c.kind === "hide") return typeof c.hidden === "boolean" ? { kind: "hide", hidden: c.hidden } : null;
  if (c.kind === "order") return c.z === 1 || c.z === -1 || c.z === null ? { kind: "order", z: c.z } : null;
  // Free text, so checked here as well as when it is planned: short, one line, no
  // control characters or direction overrides.
  if (c.kind === "figure") return typeof c.text === "string" && figureTextOk(c.text) ? { kind: "figure", text: c.text } : null;
  // One step: the size the page showed only picks which step a fixed size becomes.
  if (c.kind === "step") {
    if (c.by !== 1 && c.by !== -1) return null;
    const own = c.own === undefined ? undefined : textPx(c.own);
    return own === null ? null : { kind: "step", by: c.by, ...(own !== undefined ? { own } : {}) };
  }
  if (c.kind !== "style") return null;
  const out: Extract<PartChange, { kind: "style" }> = { kind: "style" };
  for (const k of ["tone", "size", "align"] as const) {
    const x = c[k];
    if (x === undefined) continue;
    if (x !== null && (typeof x !== "string" || x.length > 20)) return null;
    out[k] = x as string | null;
  }
  for (const k of ["bold", "italic"] as const) {
    const x = c[k];
    if (x === undefined) continue;
    if (typeof x !== "boolean") return null;
    out[k] = x;
  }
  return out;
}
