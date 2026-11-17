// The messages between the edit code in a deck's page (frame.ts) and the editor
// around it (the dashboard hosted, the dev shell locally), over postMessage. The
// page runs deck code, so everything it sends is read here as untrusted input:
// known types and shapes only, numbers checked, text capped. Pure and browser-safe.

import { MAX_CHANGES, MAX_TEXT, SIZES, TONES, type EditCommit, type EditOp, type EditTarget, type Format, type RefusalCode, type TextChange, type Wrap } from "./plan";
import type { BlockTarget } from "./blocks";
import { CANVAS_H, CANVAS_W, MIN_SIZE, type LayoutChange, type LayoutTarget } from "./layout";
import { PART_NAME } from "./parts";
import type { PartChange } from "./model";
import type { Pick } from "./selection";
import { figureTextOk } from "./figure";
import { LIST_KEYS, type ListKey, type ListText } from "./model";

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
  link: boolean;
  tone: string | null;
  size: string | null;
}

/** Page to editor. */
export type FrameEditMessage =
  | { type: "edit-ready"; tones: Record<string, string> }
  | { type: "edit-begin"; seq: number; slide: number; target: EditTarget; box: EditBox }
  /** The caret or the selected words moved in the text being edited: where they show,
   *  their marks, and (when the page can say) where they are in the text, in
   *  characters as shown. The editor only keeps that place to select it again. */
  | { type: "edit-select"; session: number; box: EditBox; marks: ActiveMarks; range: boolean; whole: boolean; from?: number; to?: number }
  | { type: "edit-commit"; seq: number; session: number; slide: number; commit: EditCommit }
  | { type: "edit-end"; session: number }
  /** A key the page did not keep for the text being edited, for the editor's key
   *  router. `typing`: it went to that text; `unsaved`: its typing is not saved yet.
   *  The page is deck code's window, so this can only start what a key of the
   *  editor's own could, and those flags only ever hold a key back as typing. */
  | { type: "edit-key"; key: string; code: string; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean; typing: boolean; unsaved: boolean }
  /** The block the person selected (around the text they clicked, or a part without
   *  text), with its tag in lower case (`li` for a list item); null: none any more. */
  | { type: "edit-block"; slide: number; block: BlockTarget; tag: string; box: EditBox }
  | { type: "edit-block"; slide: number; block: null }
  /** Why a text cannot be changed or saved: built by code, typing that crossed
   *  formatting, someone else's change to it, or the text gone from the slide (with
   *  what the person had typed, so it is not lost). */
  | { type: "edit-miss"; slide: number; box: EditBox; why: MissReason; text?: string }
  /** A part sized by its props (a chart) the person picked: its size and its place
   *  among the slide's parts of that size. The editor answers edit-sized-allow. */
  | { type: "edit-sized"; seq: number; slide: number; target: Extract<LayoutTarget, { kind: "sized" }>; box: EditBox }
  /** The person moved or resized a part: the selected block, or a picked part. */
  | { type: "edit-layout"; seq: number; slide: number; target: LayoutTarget; change: LayoutChange }
  /** The person dragged the selected item of a list (`bullets.2`) within the list's
   *  own part and let go where it should go: the place in its list, counted without
   *  it. Only numbers and the name the editor already accepted; the editor checks
   *  both against its selection and the file, as it does a drag. */
  | { type: "edit-reorder"; seq: number; slide: number; part: string; to: number }
  /** A part of the slide's layout the person selected (`title`, `bullets.2`), or
   *  none any more. The editor answers edit-part-allow. */
  | { type: "edit-part"; seq: number; slide: number; part: string; box: EditBox }
  | { type: "edit-part"; seq: number; slide: number; part: null }
  /** A drag or resize started or ended on the page: the editor's bars over the
   *  slide let the pointer through meanwhile. */
  | { type: "edit-drag"; on: boolean; box?: EditBox }
  /** Where the selected part (or picked chart, or block) shows now, and the slide's
   *  heading when it is another part: only for placing the editor's bar beside it.
   *  It never selects anything. */
  | { type: "edit-box"; slide: number; box: EditBox; heading: EditBox | null }
  /** Files are being dragged over the page (Edit mode): the editor raises its own
   *  drop zone over the stage, so the drop lands outside deck code's window. */
  | { type: "edit-file-drag"; on: boolean }
  /** A picture was pasted on the page while no text was being edited. The page is
   *  deck code's window, so this is only an offer: the editor asks the person before
   *  it adds anything. */
  | { type: "edit-paste-file"; name: string; mime: string; data: ArrayBuffer }
  /** A right click on the slide (Edit mode), at this point (fractions of the page),
   *  after the page selected what is under it as a click would. The editor opens its
   *  own menu there, drawn from what it has accepted as selected: the page names only
   *  the place. */
  | { type: "edit-context"; slide: number; at: { x: number; y: number } };

export type MissReason = "code" | "mixed" | "changed" | "lost";
const MISS = new Set<string>(["code", "mixed", "changed", "lost"]);

/** What the bar asks the page to do with the selection. */
export type BarAction = { wrap: Wrap } | { unwrap: Format | "link" } | { restyle: "tone" | "size"; value: string };

/** Editor to page. */
export type EditorEditMessage =
  /** `blocks`: the editor moves and deletes blocks too, so the page selects them.
   *  `layout`: the editor takes drags and resizes, so the page offers them.
   *  `keys`: the key names its commands take, which the page holds back from the browser. */
  | { type: "edit-mode"; on: boolean; blocks?: boolean; layout?: boolean; keys?: readonly string[] }
  /** `code` "stale": the slide is behind its file; the page asks again once it caught up. */
  /** `list`: the text is a bullet's text or its second line, so the page sends the list
   *  keys pressed in it (Enter, Backspace at its start, Tab, Shift+Tab). */
  | { type: "edit-allow"; seq: number; ok: boolean; marks: boolean; code?: RefusalCode; list?: ListText }
  /** `list` "done": the list key sent with the text was applied, the text is done; the
   *  editor selects what comes next with edit-selection. */
  | { type: "edit-result"; seq: number; ok: boolean; code?: RefusalCode; shifts?: Array<[number, number, number]>; list?: "done" }
  | { type: "edit-format"; action: BarAction }
  | { type: "edit-stop" }
  /** Select the block at [from, to) once the slide shows it (after a move). */
  | { type: "edit-select-block"; file: string; from: number; to: number; kind: "block" | "item" }
  /** Select this part on the slide (as a click would, so the page reports it and the
   *  editor checks it again), and with `text` edit its text with those characters
   *  selected; held until the slide shows it, for a few seconds. After an Undo or
   *  Redo: the person is put back where the change was made. `expect`: the text the
   *  part shows once the slide is rebuilt (a new item's), so the page does not open
   *  the part that had that name before. */
  | { type: "edit-selection"; slide: number; pick: Pick; text?: { from: number; to: number }; expect?: string }
  /** Let go of the selected block and part; `all`: the picked chart too (Esc). */
  | { type: "edit-unselect-block"; all?: boolean }
  /** What the picked part allows: moving it, resizing it (nothing: let it go). */
  | { type: "edit-sized-allow"; seq: number; ok: boolean; move: boolean; resize: boolean }
  /** The answer to edit-layout; on success the part to select again (a block by its
   *  new range, a sized part by its new size). */
  | { type: "edit-layout-result"; seq: number; ok: boolean; select?: { file: string; from: number; to: number }; size?: { width: number; height: number } }
  /** Arrow keys pressed outside the page: nudge the selected part. */
  | { type: "edit-nudge"; dx: number; dy: number }
  /** What the selected layout part allows (nothing: let it go). */
  | { type: "edit-part-allow"; seq: number; ok: boolean; move: boolean; resize: boolean };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const int = (v: unknown, max = 1e9): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max = MAX_TEXT): string | null => (typeof v === "string" && v.length <= max ? v : null);
const FILE = /^[A-Za-z0-9._@-]+(\/[A-Za-z0-9._@-]+)*$/;
const isFile = (f: unknown): f is string => typeof f === "string" && f.length <= 300 && FILE.test(f) && !f.split("/").some((s) => s === "." || s === "..");
const FORMATS = new Set(["bold", "italic", "strike"]);
const TONE_SET = new Set<string>(TONES.map((t) => t.value));
const SIZE_SET = new Set<string>(SIZES.map((s) => s.value));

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
export const readPartName = (v: unknown): string | null => (typeof v === "string" && v.length <= 40 && PART_NAME.test(v) ? v : null);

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
  return { dx, dy, ...(w !== undefined ? { w } : {}), ...(h !== undefined ? { h } : {}) };
}

export function readWrap(v: unknown): Wrap | null {
  const w = obj(v);
  if (!w) return null;
  if (w.kind === "format" && typeof w.format === "string" && FORMATS.has(w.format)) return { kind: "format", format: w.format as Format };
  if (w.kind === "link" && typeof w.href === "string" && w.href.length <= 2000) return { kind: "link", href: w.href };
  if (w.kind === "text" && w.attr === "tone" && typeof w.value === "string" && TONE_SET.has(w.value)) return { kind: "text", attr: "tone", value: w.value };
  if (w.kind === "text" && w.attr === "size" && typeof w.value === "string" && SIZE_SET.has(w.value)) return { kind: "text", attr: "size", value: w.value };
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
    return a !== null && b !== null && w ? { op: "wrap", a, b, with: w } : null;
  }
  // A range on removing or restyling: both ends or neither.
  const a = o.a === undefined ? undefined : int(o.a);
  const b = o.b === undefined ? undefined : int(o.b);
  if (a === null || b === null || (a === undefined) !== (b === undefined)) return null;
  const range = a !== undefined && b !== undefined ? { a, b } : {};
  if (o.op === "unwrap" && typeof o.mark === "string" && (FORMATS.has(o.mark) || o.mark === "link")) return { op: "unwrap", mark: o.mark as Format | "link", ...range };
  if (o.op === "restyle" && (o.attr === "tone" || o.attr === "size") && typeof o.value === "string" && (o.attr === "tone" ? TONE_SET : SIZE_SET).has(o.value)) return { op: "restyle", attr: o.attr, value: o.value, ...range };
  return null;
}

export function readCommit(v: unknown): EditCommit | null {
  const c = obj(v);
  if (!c || !Array.isArray(c.changes) || c.changes.length === 0 || c.changes.length > MAX_CHANGES) return null;
  const changes: TextChange[] = [];
  for (const raw of c.changes) {
    const ch = obj(raw);
    const target = readTarget(ch?.target);
    const now = text(ch?.now);
    if (!target || now === null) return null;
    changes.push({ target, now });
  }
  const op = readOp(c.op);
  if (op === null) return null;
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
    link: m.link === true,
    tone: typeof m.tone === "string" && TONE_SET.has(m.tone) ? m.tone : null,
    size: typeof m.size === "string" && SIZE_SET.has(m.size) ? m.size : null,
  };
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
    case "edit-begin": {
      const seq = int(d.seq);
      const slide = int(d.slide, 10_000);
      const target = readTarget(d.target);
      const box = readBox(d.rect, d.vw, d.vh);
      return seq !== null && slide !== null && target && box ? { type: "edit-begin", seq, slide, target, box } : null;
    }
    case "edit-select": {
      const session = int(d.session);
      const box = readBox(d.rect, d.vw, d.vh);
      if (session === null || !box) return null;
      // Where the selection is, only as a place to select again: whole, in order, capped.
      const from = int(d.from, MAX_TEXT);
      const to = int(d.to, MAX_TEXT);
      const at = from !== null && to !== null && from <= to ? { from, to } : {};
      return { type: "edit-select", session, box, marks: readMarks(d.marks), range: d.range === true, whole: d.whole === true, ...at };
    }
    case "edit-commit": {
      const seq = int(d.seq);
      const session = int(d.session);
      const slide = int(d.slide, 10_000);
      const commit = readCommit(d.commit);
      return seq !== null && session !== null && slide !== null && commit ? { type: "edit-commit", seq, session, slide, commit } : null;
    }
    case "edit-end": {
      const session = int(d.session);
      return session !== null ? { type: "edit-end", session } : null;
    }
    case "edit-context": {
      const slide = int(d.slide, 10_000);
      const box = readBox(d.rect, d.vw, d.vh);
      return slide !== null && box ? { type: "edit-context", slide, at: { x: box.x, y: box.y } } : null;
    }
    case "edit-key": {
      // A key as the browser names it (a character, or a name such as ArrowLeft).
      const key = typeof d.key === "string" && d.key.length > 0 && d.key.length <= 24 && !/[\u0000-\u001f\u007f]/.test(d.key) ? d.key : null;
      const code = d.code === undefined || d.code === "" ? "" : typeof d.code === "string" && /^[A-Za-z0-9]{1,24}$/.test(d.code) ? d.code : null;
      if (key === null || code === null) return null;
      return { type: "edit-key", key, code, ctrl: d.ctrl === true, meta: d.meta === true, alt: d.alt === true, shift: d.shift === true, typing: d.typing === true, unsaved: d.unsaved === true };
    }
    case "edit-block": {
      const slide = int(d.slide, 10_000);
      if (slide === null) return null;
      if (d.block === null) return { type: "edit-block", slide, block: null };
      const block = readBlockTarget(d.block);
      const box = readBox(d.rect, d.vw, d.vh);
      const tag = typeof d.tag === "string" && /^[a-z][a-z0-9-]{0,40}$/.test(d.tag) ? d.tag : null;
      return block && box && tag ? { type: "edit-block", slide, block, tag, box } : null;
    }
    case "edit-sized": {
      const seq = int(d.seq);
      const slide = int(d.slide, 10_000);
      const target = readLayoutTarget(d.target);
      const box = readBox(d.rect, d.vw, d.vh);
      return seq !== null && slide !== null && target?.kind === "sized" && box ? { type: "edit-sized", seq, slide, target, box } : null;
    }
    case "edit-layout": {
      const seq = int(d.seq);
      const slide = int(d.slide, 10_000);
      const target = readLayoutTarget(d.target);
      const change = readLayoutChange(d.change);
      return seq !== null && slide !== null && target && change ? { type: "edit-layout", seq, slide, target, change } : null;
    }
    case "edit-reorder": {
      const seq = int(d.seq);
      const slide = int(d.slide, 10_000);
      const part = readPartName(d.part);
      const to = int(d.to, 99);
      return seq !== null && slide !== null && part && to !== null ? { type: "edit-reorder", seq, slide, part, to } : null;
    }
    case "edit-part": {
      const seq = int(d.seq);
      const slide = int(d.slide, 10_000);
      if (seq === null || slide === null) return null;
      if (d.part === null) return { type: "edit-part", seq, slide, part: null };
      const part = readPartName(d.part);
      const box = readBox(d.rect, d.vw, d.vh);
      return part && box ? { type: "edit-part", seq, slide, part, box } : null;
    }
    case "edit-drag": {
      const box = d.on === true ? null : readBox(d.rect, d.vw, d.vh);
      return { type: "edit-drag", on: d.on === true, ...(box ? { box } : {}) };
    }
    case "edit-box": {
      const slide = int(d.slide, 10_000);
      const box = readBox(d.rect, d.vw, d.vh);
      if (slide === null || !box) return null;
      const heading = d.heading === undefined ? null : readBox(d.heading, d.vw, d.vh);
      return { type: "edit-box", slide, box, heading };
    }
    case "edit-miss": {
      const slide = int(d.slide, 10_000);
      const box = readBox(d.rect, d.vw, d.vh);
      if (slide === null || !box || typeof d.why !== "string" || !MISS.has(d.why)) return null;
      const t = typeof d.text === "string" ? d.text.slice(0, MAX_TEXT) : undefined;
      return { type: "edit-miss", slide, box, why: d.why as MissReason, ...(t ? { text: t } : {}) };
    }
    case "edit-file-drag":
      return { type: "edit-file-drag", on: d.on === true };
    case "edit-paste-file": {
      const data = d.data;
      if (!(data instanceof ArrayBuffer) || data.byteLength === 0 || data.byteLength > MAX_PASTE_BYTES) return null;
      const name = typeof d.name === "string" ? d.name.replace(/[\u0000-\u001f/\\]/g, "").slice(0, 120) : "";
      const mime = typeof d.mime === "string" && /^image\/[a-z0-9.+-]{1,40}$/.test(d.mime) ? d.mime : "";
      return { type: "edit-paste-file", name: name || "pasted picture", mime, data };
    }
    default:
      return null;
  }
}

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
}

export function barState(allowedMarks: boolean, select: { marks: ActiveMarks; range: boolean; whole: boolean } | null): BarState {
  const active = select?.marks ?? { bold: false, italic: false, strike: false, link: false, tone: null, size: null };
  if (!allowedMarks) return { marks: false, range: false, active, hint: "Only the words of this text change here. For bold, links, colours or sizes, ask the assistant." };
  const range = !!select && (select.range || select.whole);
  return { marks: true, range, active, hint: range ? null : "Select some words first." };
}

/** A whole-part change as an editor's bar sends it (restyle, hide, reset, a typed figure); the
 *  values are checked against their closed sets when it is planned. */
export function readPartChange(v: unknown): PartChange | null {
  const c = obj(v);
  if (!c) return null;
  if (c.kind === "reset") return { kind: "reset" };
  if (c.kind === "hide") return typeof c.hidden === "boolean" ? { kind: "hide", hidden: c.hidden } : null;
  // Free text, so checked here as well as when it is planned: short, one line, no
  // control characters or direction overrides.
  if (c.kind === "figure") return typeof c.text === "string" && figureTextOk(c.text) ? { kind: "figure", text: c.text } : null;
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
