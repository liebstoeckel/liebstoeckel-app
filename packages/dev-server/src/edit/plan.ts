// What the page reports about a text a person types in, and what that text allows.
// The frame says which text changed and how (its edit stamp or its rendered value);
// the editor looks at the file itself and decides, so a report from the frame is
// only ever a request: the file has to agree with it and belong to the slide on the
// stage. Here are the shapes of those reports and the readers that check them
// before anything is typed (`checkTarget`); the changes themselves are the document
// model's ops (`model/`), which the editor's boundary (`page-ops.ts`) makes from a
// report. Marks (bold, italic, strikethrough, links, a brand colour or size) go only
// into MDX prose and a layout's text props. Pure and browser-safe.

import { findLiterals, matchableText } from "./literals";
import { listTextAt, readSlide, type ListKey, type ListText, type OpPlanned, type OpSelection } from "./model";
import { locateStamp, PAGE_WORDS, type Format, type TextAttr, type Wrap } from "./model/mdx-text";
import { mdxListTextAt } from "./model/mdx-blocks";
import { readMdx } from "./model/read-mdx";
import { LAYER_PATH, layerItem, readLayer } from "./model/layer";
import { findRich, layoutElement, layoutStrings, pickRich, type RichString } from "./rich";
import type { Splice } from "./splice";

export { escapeMdx, HIGHLIGHTS, MAX_TEXT, SIZES, textAttrOk, TONES, type Format, type Size, type TextAttr, type Tone, type ToneGroup, type Wrap } from "./model/mdx-text";

/** What taking a mark off names: a format, a link, or a colour or highlight. */
/** A mark taken off; `size`: the words' size, fixed or in steps. */
export type Unwrap = Format | "link" | "tone" | "highlight" | "size";


/** Where the changed text is: an MDX text node by its edit stamp, text the slide's
 *  code states plainly, by value (the `nth` of `of` equal texts on the slide, in
 *  page order), or the whole text of a layout's text prop as it shows (the page saw
 *  the layout's marker on it; the file decides; `part`: the layout part the page
 *  found it in, which names an empty text). `original` is the text as the slide
 *  showed it. */
export type EditTarget =
  | { kind: "stamp"; file: string; from: number; to: number; exact: boolean; original: string }
  | { kind: "literal"; original: string; nth: number; of: number }
  | { kind: "rich"; original: string; nth: number; of: number; part?: string };

export interface TextChange {
  target: EditTarget;
  now: string;
  /** A layout text's: the stretch [from, to) of `target.original` (UTF-16 units) the
   *  person replaced since it, as the page saw it. The editor uses it only when `now`
   *  is that text with only that stretch replaced; otherwise it guesses from the
   *  common start and end. */
  range?: { from: number; to: number };
}


/** A mark applied to the first change: around [a, b) of its new text, removed
 *  from the whole of it, or a colour or size set on the whole of it. On a layout's
 *  text (a rich target) removing and restyling take a range [a, b) too. */
export type EditOp =
  /** `toggle`: a bold, italic, strike or underline the person switched on selected
   *  words of a layout's text (a key or the bar's button). Whether it goes on or off is
   *  decided from the file when it is planned: one that would change nothing there goes
   *  the other way (the slide had not shown the mark saved just before). */
  | { op: "wrap"; a: number; b: number; with: Wrap; toggle?: true }
  | { op: "unwrap"; mark: Unwrap; a?: number; b?: number; toggle?: true }
  | { op: "restyle"; attr: TextAttr; value: string; a?: number; b?: number }
  /** [a, b) of the typed text one step larger (1) or smaller (-1); `own`: the text's
   *  size without a size of its own, as the page showed it. */
  | { op: "step"; by: 1 | -1; own?: number; a: number; b: number }
  /** Lines of marked text (the layouts' markup) put over [a, b) of the typed text: a
   *  paste, decided by the editor from what the clipboard held. */
  | { op: "paste"; a: number; b: number; lines: string[] };

/** A list key pressed while a bullet's text is typed in, with the caret's place in
 *  the text as typed now: saved with the text, as one change. */
export interface ListKeyPress {
  key: ListKey;
  at: number;
}

export interface EditCommit {
  changes: TextChange[];
  op?: EditOp;
  list?: ListKeyPress;
}

/** The slide on the stage: its own file and the deck files it uses (deck-relative). */
export interface SlideFiles {
  file: string | null;
  uses: readonly string[];
}

export interface PlanContext {
  /** A deck file's current text, or null. */
  read(file: string): string | null;
  slide: SlideFiles;
}

/** `not-by-hand`: a free layer item in a form hand editing leaves alone (turned, words in a
 *  shape, a block arrow or a brace). */
export type RefusalCode = "stale" | "not-on-slide" | "from-code" | "ambiguous" | "no-marks" | "invalid" | "too-much" | "not-by-hand";

export interface Refusal {
  code: RefusalCode;
  /** What to tell the person. */
  words: string;
}

/** How a list key went: applied (what to select next), or not, with why in words
 *  (null: nothing to say; `once`: say it the first time only). The typed text is
 *  saved either way. */
export type ListKeyResult = { done: true; selection: OpSelection | null; words?: string } | { done: false; words: string | null; once?: boolean };

export type Planned = { ok: true; file: string; splices: Splice[]; list?: ListKeyResult } | { ok: false; refusal: Refusal };

/** What a target allows, checked against the file before anything is typed. `list`:
 *  the text is a bullet's text or its second line, which take the list keys. */
export type Allowed = { ok: true; file: string; marks: boolean; list?: ListText } | { ok: false; refusal: Refusal };

export const WORDS: Record<RefusalCode, string> = PAGE_WORDS;

const refuse = (code: RefusalCode, words = WORDS[code]): { ok: false; refusal: Refusal } => ({ ok: false, refusal: { code, words } });

export const MAX_CHANGES = 16;

const SOURCE_FILE = /\.(tsx|jsx|ts|js|mdx)$/;

/** A stamp names a text of the slide's own MDX file, or of one it uses. */
export function stampFileOk(ctx: PlanContext, file: string): boolean {
  if (!file.endsWith(".mdx")) return false;
  return file === ctx.slide.file || ctx.slide.uses.includes(file);
}

/** The strings of the slide's own file that show `original`, in file order. */
export function literalsOf(ctx: PlanContext, original: string) {
  const file = ctx.slide.file;
  if (!file || !SOURCE_FILE.test(file)) return null;
  const source = ctx.read(file);
  if (source === null) return null;
  return { file, source, found: findLiterals(source, original) };
}

/** The layout text a rich target means, in the slide's own file: null when the
 *  file has none that shows it. */
export function richOf(ctx: PlanContext, t: Extract<EditTarget, { kind: "rich" }>): { file: string; source: string; string: RichString } | "ambiguous" | null {
  const file = ctx.slide.file;
  if (!file || !/\.(tsx|jsx|mdx)$/.test(file)) return null;
  const source = ctx.read(file);
  if (source === null) return null;
  const picked = pickRich(findRich(file, source, t.original, t.part), t.nth, t.of);
  if (picked === "ambiguous") return "ambiguous";
  return picked === "not-found" ? null : { file, source, string: picked };
}

/** Whether a layout text is a bullet's text or its second line. */
export function listTextOf(file: string, source: string, s: RichString): ListText | null {
  const doc = readSlide(file, source);
  return doc ? listTextAt(doc, s.path) : null;
}

/** Pick the literal a target means: the only one, or the nth when the slide shows
 *  as many equal texts as the file has. */
export function pickLiteral<T>(found: T[], t: { nth: number; of: number }): T | "none" | "ambiguous" {
  if (found.length === 0) return "none";
  if (found.length === 1) return found[0]!;
  if (Number.isInteger(t.nth) && t.of === found.length && t.nth >= 0 && t.nth < found.length) return found[t.nth]!;
  return "ambiguous";
}

/** What the person may do with a text before they type: whether it can be changed
 *  by hand, whether marks can go on it, and whether it takes the list keys (a
 *  bullet's text). */
export function checkTarget(ctx: PlanContext, t: EditTarget): Allowed {
  if (typeof t.original !== "string" || t.original.length > MAX_TEXT_CHECK) return refuse("too-much");
  if (t.kind === "stamp") {
    if (!stampFileOk(ctx, t.file)) return refuse("not-on-slide");
    const source = ctx.read(t.file);
    if (source === null) return refuse("not-on-slide");
    const range = locateStamp(source, t);
    if (!range) return refuse("stale");
    const list = mdxListTextAt(readMdx(t.file, source), source, range.from, range.to);
    return { ok: true, file: t.file, marks: true, ...(list ? { list } : {}) };
  }
  if (t.kind === "rich" && typeof t.part === "string" && LAYER_PATH.test(t.part)) {
    // A text box of the free layer: its words by its id.
    const file = ctx.slide.file;
    const source = file ? ctx.read(file) : null;
    if (!file || source === null) return refuse("not-on-slide");
    const doc = readLayer(file, source);
    if (!doc || "why" in doc) return refuse(doc ? "from-code" : "stale");
    const item = layerItem(doc, t.part);
    if (!item || item.kind !== "text" || typeof item.value.text !== "string") return refuse("stale");
    return { ok: true, file, marks: true };
  }
  if (t.kind === "rich") {
    const rich = richOf(ctx, t);
    if (rich === "ambiguous") return refuse("ambiguous");
    if (rich) {
      const list = listTextOf(rich.file, rich.source, rich.string);
      return { ok: true, file: rich.file, marks: true, ...(list ? { list } : {}) };
    }
    // The part the page names holds a text the file writes plainly, with other words
    // than the page shows: the slide is behind its file (someone's save, maybe from
    // another session, is still being drawn). The page asks again once it is redrawn;
    // the text is not one the layout or its data make.
    if (behindFile(ctx, t)) return refuse("stale");
    // Not a layout's text prop after all: as text the code states plainly, words only.
  }
  if (!matchableText(t.original)) return refuse("from-code");
  const lits = literalsOf(ctx, t.original);
  if (!lits) return refuse("from-code");
  const lit = pickLiteral(lits.found, t);
  // Written plainly in a file the slide imports (its data, a shared module): that
  // file is not the slide's to change by hand.
  if (lit === "none") return refuse(inUsedFile(ctx, t.original) ? "not-on-slide" : "from-code");
  if (lit === "ambiguous") return refuse("ambiguous");
  return { ok: true, file: lits.file, marks: false };
}

const MAX_TEXT_CHECK = 4000;

/** Whether a source file the slide imports states `original` as a plain string. */
function inUsedFile(ctx: PlanContext, original: string): boolean {
  for (const file of ctx.slide.uses.slice(0, 50)) {
    if (!SOURCE_FILE.test(file) || file.endsWith(".mdx")) continue;
    const src = ctx.read(file);
    if (src !== null && src.length <= 500_000 && findLiterals(src, original).length > 0) return true;
  }
  return false;
}

/** Whether the layout part a page's text sits in (`bullets.2`, `title`) is a text the
 *  slide's file writes plainly (as a string, or a bullet with its second line). */
export function behindFile(ctx: PlanContext, t: Extract<EditTarget, { kind: "rich" }>): boolean {
  const part = t.part;
  const file = ctx.slide.file;
  if (typeof part !== "string" || !file || !/\.(tsx|jsx|mdx)$/.test(file)) return false;
  const source = ctx.read(file);
  const found = source === null ? null : layoutElement(file, source);
  if (source === null || !found) return false;
  // (A big-number slide's part names say `stat` where the prop is `stats`.)
  return layoutStrings(source, found).some((s) => s.path.replace(/^stats\./, "stat.") === part);
}

/** Normalise what a browser put into edited text: no-break spaces it added for
 *  spaces the person typed become spaces again (unless the slide had them). */
export function typedText(original: string, now: string): string {
  return original.includes(" ") ? now : now.replace(/ /g, " ");
}

/** An op's refusal as the page and the bars take it: a part written as code is the
 *  assistant's, a part the slide does not have (yet) is a slide behind its file. */
export function opRefusal(p: Extract<OpPlanned, { ok: false }>): Refusal {
  const code: RefusalCode = p.code === "code" ? "from-code" : p.code === "unknown" || p.code === "not-layout" || p.code === "stale" ? "stale" : p.code === "no-marks" ? "no-marks" : "invalid";
  return { code, words: p.words };
}
