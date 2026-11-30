// One selection in Edit mode, owned by the editor (the dashboard hosted, the dev
// shell locally) and mirrored by the deck's page: what is selected on which slide,
// and the stretch of text being edited, if any. The page tells the editor what the
// person picked; the editor checks it against the file, keeps the value, stores it
// with each undo step and sends it back after a change, so a marked range stays
// selected and Undo puts the person back where they were.
//
// Until the slide's source has a model of its own, an item is named by what the page
// reported and the editor accepted (it checks each pick against the slide's file
// first): a layout's part by its name (`title`, `bullets.2`), an MDX block or list
// item by its range in the file, a part sized by its props (a chart) by its size and
// place among the parts of that size. Those names start with `@`, so they never meet
// a part's name; they are keys, never read back.
//
// Pure and browser-safe. `pressIntent` and `wordAt` run in the deck's page as they
// are (their source is inlined into it), so this module imports nothing.

/** An item on a slide, as the editor names it. */
export type Path = string;

/** A stretch of the text in an item, in characters as the slide shows them. */
export interface TextRange {
  path: Path;
  from: number;
  to: number;
}

export interface Selection {
  slide: number;
  items: Path[];
  /** The text being edited, with the caret (from = to) or the words selected. */
  text?: TextRange;
}

/** The selection on the slide rail: slides by index (one for now). Slide actions
 *  plan against it and leave the slide acted on, the copy, or the one that took a
 *  deleted slide's place selected. */
export interface RailSelection {
  where: "rail";
  slides: number[];
}

/** What the page picks today, as it names it. */
export type Pick =
  | { kind: "part"; part: string }
  | { kind: "block" | "item"; file: string; from: number; to: number }
  | { kind: "sized"; width: number; height: number; nth: number; of: number };

/** Text on a slide that is in no part (text a code slide states by value). */
export const LOOSE_TEXT: Path = "@text";

/** At most this many parts are selected at once, and changed in one change set. */
export const SELECT_MAX = 16;

// A part name as the editor reads it (parts.ts PART_NAME; a test keeps them equal),
// and a piece of an item (`bullets.2.detail`).
export const SELECT_PART = /^[a-z]{1,20}(\.[a-z]{1,20})?(\.\d{1,2}(\.[a-z]{1,20})?)?$/;
const PIECE = /\.\d{1,2}\.[a-z]{1,20}$/;
// An item of the free layer (`layer.t1`; model/layer.ts LAYER_PATH, a test keeps them equal).
export const SELECT_LAYER = /^layer\.([A-Za-z0-9][A-Za-z0-9-]{0,31})$/;
/** Whether a name is one a selection holds: a part, or an item of the free layer. */
export const selectable = (p: string): boolean => SELECT_PART.test(p) || SELECT_LAYER.test(p);

/** What a box drawn over the slide (or Select all) selects of the part names the page
 *  found in it, decided here: each name once, only names as a layout writes them; a
 *  piece of an item is left out (the item around it is in the box too, and is what a
 *  box takes), and a part around other parts in the box (the list around its bullets,
 *  a column) gives way to them. At most SELECT_MAX, in the page's order. Whether the
 *  slide's file has each one is the host's to check. */
export function marqueeItems(names: readonly unknown[]): Path[] {
  const all = [...new Set(names.filter((n): n is string => typeof n === "string" && n.length <= 60 && selectable(n)))].slice(0, 64);
  const kept = all.filter((p) => !PIECE.test(p) && !all.some((q) => q !== p && !PIECE.test(q) && q.startsWith(`${p}.`)));
  return kept.slice(0, SELECT_MAX);
}

export function pickPath(p: Pick): Path {
  if (p.kind === "part") return p.part;
  if (p.kind === "sized") return `@s:${p.width}x${p.height}:${p.nth}:${p.of}`;
  return `@${p.kind === "item" ? "i" : "b"}:${p.file}#${p.from}-${p.to}`;
}

/** What a click does, object first: the first click on a part selects it; a click on
 *  the selected part's text puts the caret there; a double click edits with the word
 *  selected, a triple click with the whole text. A click on text that is in no part
 *  (a code slide's text) goes straight into it: there is nothing around it to select.
 *  Self-contained: the deck's page runs it. */
export function pressIntent(p: { inObject: boolean; selected: boolean; onText: boolean; clicks: number }): "select" | "caret" | "word" | "all" | "none" {
  if (!p.inObject && !p.onText) return "none";
  if (p.onText && (p.selected || !p.inObject || p.clicks >= 2)) return p.clicks >= 3 ? "all" : p.clicks === 2 ? "word" : "caret";
  return "select";
}

/** The word around a place in a text (what a double click selects): letters, digits
 *  and the marks inside a word; between words, the run of spaces or signs there.
 *  Self-contained: the deck's page runs it. */
export function wordAt(text: string, offset: number): { from: number; to: number } {
  const at = Math.max(0, Math.min(offset, text.length));
  const word = /[\p{L}\p{N}\p{M}_'\u2019]/u;
  const space = /\s/;
  const kind = (c: string | undefined) => (c === undefined ? -1 : word.test(c) ? 0 : space.test(c) ? 1 : 2);
  // At the end of a word the caret sits after it: that word.
  const k = kind(text[at]) === 0 || kind(text[at - 1]) !== 0 ? kind(text[at]) : 0;
  if (k < 0) return { from: at, to: at };
  let from = at;
  let to = at;
  while (from > 0 && kind(text[from - 1]) === k) from--;
  while (to < text.length && kind(text[to]) === k) to++;
  // A word's quote marks at its edges are not part of it.
  while (k === 0 && to > from && /['\u2019]/.test(text[to - 1]!)) to--;
  while (k === 0 && from < to && /['\u2019]/.test(text[from]!)) from++;
  return { from, to };
}

/** A place in a text, carried through a change someone else made to that text, so it
 *  stays next to the same characters: words put in before it move it on by their
 *  length, words after it leave it, words taken out before it move it back. A place
 *  inside the words the change replaced goes to the end of what replaced them. (The
 *  change is read as the one run that differs between the two texts; where that run
 *  could sit at more than one place, the earliest is taken.)
 *  Self-contained: the deck's page runs it. */
export function followChange(before: string, after: string, offset: number): number {
  const at = Math.max(0, Math.min(offset, before.length));
  if (before === after) return at;
  const max = Math.min(before.length, after.length);
  let head = 0;
  while (head < max && before.charCodeAt(head) === after.charCodeAt(head)) head++;
  let tail = 0;
  while (tail < max - head && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  if (at <= head) return at;
  if (at >= before.length - tail) return at + after.length - before.length;
  return after.length - tail;
}

/** What happened to the selection. */
export type SelectionEvent =
  /** The person pressed on the slide (as the page sees it). */
  | { type: "press"; slide: number; item: Path | null; text: { value: string; offset: number } | null; clicks: number }
  /** The page selected an item and the editor accepted it. */
  | { type: "picked"; slide: number; item: Path }
  /** Shift, Ctrl or Cmd with a click on a part: it joins the selection, or leaves it. */
  | { type: "toggle"; slide: number; item: Path }
  /** A box drawn over the slide, or Select all: the parts in it (marqueeItems), in
   *  place of what was selected, or added to it (`add`: Shift held). */
  | { type: "marquee"; slide: number; items: Path[]; add?: boolean }
  /** Editing a text began, or its caret or selected words moved. */
  | { type: "text"; slide: number; range: TextRange }
  /** Editing the text stopped; its item stays selected. */
  | { type: "text-end" }
  /** Esc: one step out, at most to nothing selected (Edit mode stays on). */
  | { type: "escape" }
  /** A change was applied and says what is selected after it. */
  | { type: "changed"; selection: Selection | null }
  /** Nothing selected any more (another slide, Edit mode off). */
  | { type: "clear" };

/** The selection after an event. */
export function reduceSelection(sel: Selection | null, e: SelectionEvent): { selection: Selection | null } {
  switch (e.type) {
    case "press": {
      // A click on one part of several selected selects that one alone.
      const selected = !!sel && sel.slide === e.slide && e.item !== null && sel.items.length === 1 && sel.items.includes(e.item);
      const intent = pressIntent({ inObject: e.item !== null, selected, onText: e.text !== null, clicks: e.clicks });
      if (intent === "none") return { selection: null };
      const items = e.item ? [e.item] : [];
      if (intent === "select" || !e.text) return { selection: { slide: e.slide, items } };
      const path = e.item ?? LOOSE_TEXT;
      const len = e.text.value.length;
      const r = intent === "all" ? { from: 0, to: len } : intent === "word" ? wordAt(e.text.value, e.text.offset) : { from: e.text.offset, to: e.text.offset };
      return { selection: { slide: e.slide, items, text: { path, ...r } } };
    }
    case "picked":
      return { selection: { slide: e.slide, items: [e.item] } };
    case "toggle": {
      if (e.item === LOOSE_TEXT) return { selection: sel };
      // What was selected on this slide stays (the text being typed is let go first).
      const held = sel && sel.slide === e.slide ? sel.items.filter((p) => p !== LOOSE_TEXT) : [];
      const items = held.includes(e.item) ? held.filter((p) => p !== e.item) : held.length >= SELECT_MAX ? held : [...held, e.item];
      return { selection: items.length ? { slide: e.slide, items } : null };
    }
    case "marquee": {
      const held = e.add && sel && sel.slide === e.slide ? sel.items.filter((p) => p !== LOOSE_TEXT) : [];
      const items = [...new Set([...held, ...e.items])].slice(0, SELECT_MAX);
      return { selection: items.length ? { slide: e.slide, items } : null };
    }
    case "text": {
      const items = sel && sel.slide === e.slide ? sel.items : [];
      return { selection: { slide: e.slide, items: e.range.path === LOOSE_TEXT || items.includes(e.range.path) ? items : [e.range.path], text: e.range } };
    }
    case "text-end":
      return { selection: sel ? (sel.items.length ? { slide: sel.slide, items: sel.items } : null) : null };
    case "escape":
      if (!sel) return { selection: null };
      if (sel.text) return reduceSelection(sel, { type: "text-end" });
      return { selection: null };
    case "changed":
      return { selection: e.selection };
    case "clear":
      return { selection: null };
  }
}

export function sameSelection(a: Selection | null, b: Selection | null): boolean {
  if (!a || !b) return a === b;
  return a.slide === b.slide && a.items.length === b.items.length && a.items.every((x, i) => x === b.items[i]) && (a.text?.path ?? null) === (b.text?.path ?? null) && a.text?.from === b.text?.from && a.text?.to === b.text?.to;
}
