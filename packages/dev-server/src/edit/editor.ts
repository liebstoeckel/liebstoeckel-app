// The editor's side of what a deck's page reports, once for every host (the dashboard
// on the live document, the dev server on the file on disk, the browser preview's
// stand-in in the tests): what a click picked is answered (answerHit), what the person
// asks for is planned as one request (planRequest), and a mark is decided here from the
// text and the selection the page sent for it (markCommit). The page runs deck code, so
// what it names is only a hint: each is checked against the slide's file here, and a
// mark, its kind and its range are the editor's. Pure and browser-safe.

import { blockOptions, type BlockAction, type BlockTarget } from "./blocks";
import { layoutOptions, type LayoutContext, type LayoutOptions, type LayoutTarget } from "./layout";
import { partNoun, partOptions, type PartFigure } from "./parts";
import { checkTarget, opRefusal, richOf, typedText, WORDS, type EditCommit, type EditOp, type EditTarget, type ListKeyResult, type PlanContext, type Refusal } from "./plan";
import { CLIP_WORDS, copyClip, itemText, wordsClip, listState, partChangeOps, planDuplicate, planMany, planPaste, readClipJson, readListOp, readSlide, type Clip, type ListOp, type ListState, type ListText, type ManyChange, type Op, type OpSelection, type PartChange } from "./model";
import { SELECT_MAX } from "./selection";
import { partHidden, partZ, plainText, stepOf } from "@liebstoeckel/components/markup";
import { planBlockAction, planCommit, planDrag, planSlideOps } from "./page-ops";
import { readBlockTarget, readCommit, readLayoutChange, readLayoutTarget, readPartChange, readPartName, type BarAction, type EditorEditMessage, type HitWhat, type TextSnapshot } from "./messages";
import type { LayoutChange } from "./model/box";
import { LAYER_PATH, layerItem, layerNoun, layerView, notByHand, readLayer, type LayerView } from "./model/layer";
import { LOCK_WORDS } from "./lock-words";
import { freedOf, freeWhy } from "./model/free";
import { orderWhy } from "./model/override";
import type { PartCurrent } from "./commands";
import type { Splice } from "./splice";

/** A part of the slide's layout as the editor shows it: what it is in words, whether it
 *  holds text, its hand styles now, a big-number slide's figure, its place in a list. */
export interface PartView {
  name: string;
  noun: string;
  text: boolean;
  /** It frames the layout's chart (a chart slide's card): no words, so no text tools. */
  chart?: true;
  current: PartCurrent;
  figure: PartFigure | null;
  list: ListState | null;
  /** What Copy puts on the clipboard for it (null: it cannot be copied, `copyWhy` says). */
  clip: Clip | null;
  copyWhy?: string;
  /** An item of the free layer (`layer.t1`): its kind, order and settings. */
  layer?: LayerView;
  /** Why this part of the layout cannot be placed freely (null: it can). */
  free?: string | null;
}

/** A selected item of the free layer as the editor shows it. */
function layerPartView(file: string, src: string, name: string): PartView | null {
  const doc = readLayer(file, src);
  if (!doc || "why" in doc) return null;
  const v = layerView(doc, name, src);
  if (!v) return null;
  return {
    name,
    noun: layerNoun(v.kind, v.shape),
    text: v.kind === "text",
    current: { ...(v.tone ? { tone: v.tone } : {}), ...(v.step ? { step: v.step } : {}), ...(v.align ? { align: v.align } : {}), bold: v.bold, italic: v.italic, hidden: false, moved: false },
    figure: null,
    list: null,
    ...copyOf(file, src, name),
    layer: { ...v, freed: freedOf(file, src, name) },
  };
}

/** The selected part as the slide's file states it now (null: the file does not have it
 *  as a part it can change by hand). */
export function partView(file: string, src: string, name: string): PartView | null {
  if (LAYER_PATH.test(name)) return layerPartView(file, src, name);
  const o = partOptions(file, src, name);
  if (!o.ok) return null;
  const c = o.current;
  const doc = readSlide(file, src);
  return {
    name,
    noun: partNoun(name),
    text: o.text,
    ...(o.chart ? { chart: true as const } : {}),
    // Hidden either way (a part kept in its space too): Show takes either off.
    current: { tone: c.tone, size: c.size, ...(stepOf(c.step) ? { step: c.step } : {}), align: c.align, bold: c.bold === true, italic: c.italic === true, hidden: partHidden(c.hidden) !== null, moved: c.x !== undefined || c.y !== undefined || c.w !== undefined || c.h !== undefined, z: partZ(c.z), order: orderWhy(file, src, name) },
    figure: o.figure,
    list: doc ? listState(doc, name) : null,
    ...copyOf(file, src, name),
    free: freeWhy(file, src, name),
  };
}

function copyOf(file: string, src: string, name: string): { clip: Clip | null; copyWhy?: string } {
  const c = copyClip(file, src, name);
  return "why" in c ? { clip: null, copyWhy: c.why } : { clip: c };
}

/** What a copy of the words [a, b) the person selected in the text being typed puts on
 *  the clipboard: those words with their marks, as the slide's file has the text now (a
 *  layout's text or a text box's words). Null when the file's text does not show as the
 *  page said (typing not saved yet, someone else's change) or nothing is selected: the
 *  browser's own copy of the words goes then. The page only names the text; its markup
 *  is the file's. */
export function wordsOf(ctx: PlanContext, target: Extract<EditTarget, { kind: "rich" }>, a: number, b: number): Clip | null {
  let markup: string | null = null;
  if (typeof target.part === "string" && LAYER_PATH.test(target.part)) {
    const file = ctx.slide.file;
    const src = file ? ctx.read(file) : null;
    const doc = file && src !== null ? readLayer(file, src) : null;
    const item = doc && !("why" in doc) ? layerItem(doc, target.part) : undefined;
    if (item && item.kind === "text" && typeof item.value.text === "string") markup = item.value.text;
  } else {
    const rich = richOf(ctx, target);
    if (rich && rich !== "ambiguous") markup = rich.string.value;
  }
  if (markup === null) return null;
  const shown = (t: string) => t.replace(/\u00a0/g, " ");
  if (shown(plainText(markup)) !== shown(target.original)) return null;
  return wordsClip(markup, a, b);
}

/** What the editor makes of a hit: a text that may be typed in, a part or a chart that
 *  may be moved or resized, an MDX block and what can be done with it; or why not. */
export type HitAnswer =
  | { kind: "text"; ok: true; marks: boolean; list?: ListText }
  | { kind: "part"; ok: true; move: boolean; resize: boolean; part: PartView }
  | { kind: "block"; ok: true; options: { up: boolean; down: boolean; remove: boolean } | null; why: string | null }
  | { kind: "sized"; ok: true; options: LayoutOptions }
  | { kind: HitWhat["kind"]; ok: false; refusal: Refusal };

const BLOCK_STALE = "This part changed since the slide was shown. Click it again in a moment.";
export const BLOCK_CODE = "This part is built in code. Ask the assistant to move or remove it.";

/** Answer what a click on the slide picked, from the slide's files alone. */
export function answerHit(ctx: LayoutContext, what: HitWhat): HitAnswer {
  if (what.kind === "text") {
    const a = checkTarget(ctx, what.target);
    return a.ok ? { kind: "text", ok: true, marks: a.marks, ...(a.list ? { list: a.list } : {}) } : { kind: "text", ok: false, refusal: a.refusal };
  }
  if (what.kind === "block" || what.kind === "item") {
    const target: BlockTarget = { kind: what.kind, file: what.file, from: what.from, to: what.to };
    const options = blockOptions(ctx, target);
    return { kind: "block", ok: true, options, why: options ? null : what.file.endsWith(".mdx") ? BLOCK_STALE : BLOCK_CODE };
  }
  if (what.kind === "part" && LAYER_PATH.test(what.part)) {
    // An item of the free layer: it moves and sizes by its own numbers.
    const file = ctx.slide.file;
    const src = file ? ctx.read(file) : null;
    const part = file && src !== null ? partView(file, src, what.part) : null;
    if (!part) return { kind: "part", ok: false, refusal: { code: "stale", words: WORDS.stale } };
    const doc = part.layer && src !== null && file ? readLayer(file, src) : null;
    const item = doc && !("why" in doc) ? layerItem(doc, what.part) : null;
    if (item && notByHand(item.value)) return { kind: "part", ok: false, refusal: { code: "not-by-hand", words: LOCK_WORDS.layerKind } };
    return { kind: "part", ok: true, move: true, resize: true, part };
  }
  if (what.kind === "part") {
    const options = layoutOptions(ctx, { kind: "part", part: what.part });
    if ("ok" in options) return { kind: "part", ok: false, refusal: options.refusal };
    const file = ctx.slide.file;
    const src = file ? ctx.read(file) : null;
    const part = file && src !== null ? partView(file, src, what.part) : null;
    if (!part) return { kind: "part", ok: false, refusal: { code: "stale", words: WORDS.stale } };
    return { kind: "part", ok: true, move: options.move, resize: options.resize, part };
  }
  if (what.kind !== "sized") return { kind: "block", ok: false, refusal: { code: "invalid", words: WORDS.invalid } };
  const options = layoutOptions(ctx, what);
  return "ok" in options ? { kind: "sized", ok: false, refusal: options.refusal } : { kind: "sized", ok: true, options };
}

/** The page's answer to a hit (its seq), from the editor's answer; null for a block,
 *  whose page does not wait for one. */
export function selectAnswer(seq: number, a: HitAnswer): EditorEditMessage | null {
  if (a.kind === "block" || a.kind === "item") return null;
  if (!a.ok) return a.kind === "text" ? { type: "edit-select", seq, ok: false, marks: false, code: a.refusal.code } : { type: "edit-select", seq, ok: false, move: false, resize: false };
  if (a.kind === "text") return { type: "edit-select", seq, ok: true, marks: a.marks, ...(a.list ? { list: a.list } : {}) };
  if (a.kind === "part") return { type: "edit-select", seq, ok: true, move: a.move, resize: a.resize, ...(a.part.layer ? { handles: a.part.layer.handles } : {}) };
  return { type: "edit-select", seq, ok: a.options.move || a.options.resize, move: a.options.move, resize: a.options.resize };
}

/** One change the person asks for on the slide on the stage: typed text (with a list
 *  key, or the editor's mark), a drag of a part, a whole-part change (a style, hiding
 *  it, its figure), a list change, or a move or removal of an MDX block. */
export type EditRequest =
  | { kind: "text"; commit: EditCommit }
  | { kind: "drag"; target: LayoutTarget; change: LayoutChange }
  | { kind: "part"; part: string; change: PartChange }
  | { kind: "list"; op: ListOp }
  | { kind: "block"; target: BlockTarget; action: BlockAction }
  /** What the clipboard held, pasted onto the selected part (after it, in a list). */
  | { kind: "paste"; path: string; clip: Clip }
  /** A copy of the selected bullet or figure, right after it. */
  | { kind: "duplicate"; path: string }
  /** One change to several selected parts of a layout slide, as one change set. */
  | { kind: "many"; paths: string[]; change: ManyChange }
  /** Ops on the free layer of the slide (an item put on it, ordered, styled, taken
   *  out), as one change. */
  | { kind: "ops"; ops: Op[] };

export type RequestPlanned =
  | {
      ok: true;
      file: string;
      splices: Splice[];
      /** What a list change or a part change selects afterwards. */
      selection?: OpSelection | null;
      /** Where a moved block is afterwards (a drag also names its file). */
      select?: { file?: string; from: number; to: number };
      /** A sized part's size after a resize. */
      size?: { width: number; height: number };
      /** How a list key sent with typed text went (or a paste while typing). */
      list?: ListKeyResult;
      /** What to say once it is applied (a paste that joined lines, a text replaced). */
      words?: string;
      /** A change to several parts: what is selected afterwards, and how many took it. */
      many?: { selection: string[]; applied: number; skipped: number };
    }
  | { ok: false; refusal: Refusal };

/** Plan one request against the slide's files: checked splices on one file, or why not. */
export function planRequest(ctx: LayoutContext, req: EditRequest): RequestPlanned {
  switch (req.kind) {
    case "text":
      return planCommit(ctx, req.commit);
    case "drag":
      return planDrag(ctx, req.target, req.change);
    case "part":
      return planSlideOps(ctx, partChangeOps(req.part, req.change));
    case "list":
      return planSlideOps(ctx, [req.op]);
    case "ops":
      return planSlideOps(ctx, req.ops);
    case "block":
      return planBlockAction(ctx, req.target, req.action);
    case "many": {
      const file = ctx.slide.file;
      const src = file ? ctx.read(file) : null;
      if (!file || src === null) return { ok: false, refusal: { code: "not-on-slide", words: WORDS["not-on-slide"] } };
      const p = planMany(file, src, req.paths, req.change);
      if (!p.ok) return { ok: false, refusal: opRefusal(p) };
      return { ok: true, file, splices: p.splices, many: { selection: p.selection, applied: p.applied, skipped: p.skipped }, ...(p.words ? { words: p.words } : {}) };
    }
    case "paste":
    case "duplicate": {
      const file = ctx.slide.file;
      const src = file ? ctx.read(file) : null;
      if (!file || src === null) return { ok: false, refusal: { code: "not-on-slide", words: WORDS["not-on-slide"] } };
      const p = req.kind === "paste" ? planPaste(file, src, req.path, req.clip) : planDuplicate(file, src, req.path);
      if (!p.ok) return { ok: false, refusal: opRefusal(p) };
      return { ok: true, file, splices: p.splices, selection: p.selection, ...(p.many ? { many: { selection: p.many, applied: p.many.length, skipped: 0 } } : {}), ...(p.words ? { words: p.words } : {}) };
    }
  }
}

/** A request as the dev server takes it from the shell, checked; null for anything else. */
export function readRequest(v: unknown): EditRequest | null {
  const r = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!r) return null;
  if (r.kind === "text") {
    const commit = readCommit(r.commit, true);
    return commit ? { kind: "text", commit } : null;
  }
  if (r.kind === "drag") {
    const target = readLayoutTarget(r.target);
    const change = readLayoutChange(r.change);
    return target && change ? { kind: "drag", target, change } : null;
  }
  if (r.kind === "part") {
    const part = readPartName(r.part);
    const change = readPartChange(r.change);
    return part && change ? { kind: "part", part, change } : null;
  }
  if (r.kind === "list") {
    const op = readListOp(r.op);
    return op ? { kind: "list", op } : null;
  }
  if (r.kind === "paste" || r.kind === "duplicate") {
    // Nothing selected (""): a copied text box, picture or shape pastes on the slide.
    const path = r.kind === "paste" && r.path === "" ? "" : readPartName(r.path);
    if (path === null) return null;
    if (r.kind === "duplicate") return path ? { kind: "duplicate", path } : null;
    // The clipboard is checked again here, as any paste is.
    const clip = r.clip && typeof r.clip === "object" ? readClipJson({ ...(r.clip as object), liebstoeckel: 1 }) : null;
    return clip ? { kind: "paste", path, clip } : null;
  }
  if (r.kind === "ops") {
    const ops = readLayerOps(r.ops);
    return ops ? { kind: "ops", ops } : null;
  }
  if (r.kind === "many") {
    const paths = Array.isArray(r.paths) && r.paths.length > 0 && r.paths.length <= SELECT_MAX ? r.paths.map(readPartName) : null;
    const change = readManyChange(r.change);
    return paths && paths.every((p): p is string => p !== null) && change ? { kind: "many", paths, change } : null;
  }
  if (r.kind === "block") {
    const target = readBlockTarget(r.target);
    const action = r.action === "up" || r.action === "down" || r.action === "delete" ? r.action : null;
    return target && action ? { kind: "block", target, action } : null;
  }
  return null;
}

/** Ops on the free layer as a shell sends them: only its shapes, its paths and plain
 *  data (the planner checks every value against the item schema again). */
export function readLayerOps(v: unknown): Op[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 16) return null;
  const out: Op[] = [];
  const isPlain = (x: unknown): boolean => {
    try {
      return x !== null && typeof x === "object" && !Array.isArray(x) && JSON.stringify(x).length <= 4000;
    } catch {
      return false;
    }
  };
  for (const raw of v) {
    const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    if (!o) return null;
    const path = typeof o.path === "string" && LAYER_PATH.test(o.path) ? o.path : null;
    if (o.op === "insert" && o.list === "layer" && isPlain(o.value)) out.push({ op: "insert", list: "layer", value: JSON.parse(JSON.stringify(o.value)) as unknown });
    else if (o.op === "remove" && path) out.push({ op: "remove", path });
    else if (o.op === "set" && path && isPlain(o.value)) out.push({ op: "set", path, value: JSON.parse(JSON.stringify(o.value)) as unknown });
    else if (o.op === "move" && path && o.to && typeof o.to === "object" && (o.to as { list?: unknown }).list === "layer" && Number.isInteger((o.to as { index?: unknown }).index)) out.push({ op: "move", path, to: { list: "layer", index: (o.to as { index: number }).index } });
    else if (o.op === "order" && path && (o.to === "forward" || o.to === "backward" || o.to === "front" || o.to === "back")) out.push({ op: "order", path, to: o.to });
    // A text the slide does not state, written in; one whose words are gone, taken out;
    // the slide's speaker notes.
    else if (o.op === "insert" && typeof o.attr === "string" && /^[a-z][A-Za-z]{0,30}$/.test(o.attr) && (o.value === undefined || (typeof o.value === "string" && o.value.length <= 400))) out.push({ op: "insert", attr: o.attr, ...(typeof o.value === "string" ? { value: o.value } : {}) });
    else if (o.op === "remove" && typeof o.path === "string" && /^[a-z]{1,20}$/.test(o.path)) out.push({ op: "remove", path: o.path });
    else if (o.op === "set" && o.path === "notes" && typeof o.value === "string" && o.value.length <= 20_000) out.push({ op: "set", path: "notes", value: o.value });
    // With a text box or picture placed freely deleted: its part hidden, the space it kept closed.
    else if (o.op === "override" && typeof o.path === "string" && readPartName(o.path) === o.path && !LAYER_PATH.test(o.path) && (o.patch as { kind?: unknown; hidden?: unknown } | null)?.kind === "hide" && (o.patch as { hidden?: unknown }).hidden === true) out.push({ op: "override", path: o.path, patch: { kind: "hide", hidden: true } });
    else return null;
  }
  return out;
}

/** A change to several parts as a shell sends it: only the closed kinds, values read
 *  as a part's change is (their sets are checked again when it is planned). */
export function readManyChange(v: unknown): ManyChange | null {
  const c = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!c) return null;
  if (c.kind === "delete" || c.kind === "duplicate") return { kind: c.kind };
  if (c.kind === "move") {
    const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && Math.abs(n) <= 2560;
    return ok(c.dx) && ok(c.dy) ? { kind: "move", dx: c.dx, dy: c.dy } : null;
  }
  if (c.kind === "place") {
    // Each part its own move (Align, Distribute): part names, whole pixels; that there is
    // one for every selected path and for no other is checked when it is planned.
    const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && Math.abs(n) <= 2560;
    if (!Array.isArray(c.moves) || c.moves.length === 0 || c.moves.length > SELECT_MAX) return null;
    const moves: Array<{ path: string; dx: number; dy: number }> = [];
    for (const raw of c.moves) {
      const m = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      const path = m ? readPartName(m.path) : null;
      if (!m || !path || !ok(m.dx) || !ok(m.dy)) return null;
      moves.push({ path, dx: m.dx, dy: m.dy });
    }
    return { kind: "place", moves };
  }
  if (c.kind === "step") {
    if (c.by !== 1 && c.by !== -1) return null;
    const own: Record<string, number> = {};
    const raw = c.own && typeof c.own === "object" && !Array.isArray(c.own) ? (c.own as Record<string, unknown>) : {};
    const keys = Object.keys(raw);
    if (keys.length > SELECT_MAX) return null;
    for (const k of keys) {
      const path = readPartName(k);
      const v = raw[k];
      if (!path || typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 2000) return null;
      own[path] = v;
    }
    return { kind: "step", by: c.by, own };
  }
  const p = readPartChange(c);
  return p && (p.kind === "style" || p.kind === "hide" || p.kind === "reset") ? p : null;
}

/** What the editor does with a save that answers its request for the text and its
 *  selection: the commit to plan (null: nothing to save), whether it carries the mark,
 *  and whether to ask for the text again once this is saved (a mark taken off or a colour
 *  set on the whole text waits for its typing to be saved first). */
export interface MarkPlan {
  commit: EditCommit | null;
  mark: boolean;
  again: boolean;
}

/** Decide a mark on the text being edited, from the save the page sent for it: the
 *  texts as typed, the selected characters of the first, and the run the caret is in. A
 *  mark goes on the selected words (a colour or size on part of a text the same way);
 *  with nothing selected, a mark taken off goes from the run the caret is in, a colour
 *  or size from all of the text. */
export function markCommit(save: { commit: EditCommit; sel: TextSnapshot }, action: BarAction): MarkPlan {
  const changes = save.commit.changes;
  const first = changes[0];
  if (!first) return { commit: null, mark: false, again: false };
  const rich = first.target.kind === "rich";
  const now = typedText(first.target.original, first.now);
  const len = now.length;
  const a = Math.min(save.sel.a, len);
  const b = Math.min(Math.max(save.sel.b, a), len);
  const unchanged = (c: EditCommit["changes"][number]) => typedText(c.target.original, c.now) === c.target.original;
  // The typing alone: a layout's text as it is (all of it is one change), an MDX text's
  // changed texts only.
  const typing = (): EditCommit | null => {
    const list = rich ? changes : changes.filter((c) => !unchanged(c));
    return list.length ? { changes: list.slice() } : null;
  };
  const withOp = (op: EditOp): MarkPlan => ({ commit: { changes: changes.slice(), op }, mark: true, again: false });
  // A format on selected words of a layout's text is a toggle, decided on the file.
  const toggle = rich && b > a ? { toggle: true as const } : {};
  if ("wrap" in action) return b > a ? withOp({ op: "wrap", a, b, with: action.wrap, ...(action.wrap.kind === "format" ? toggle : {}) }) : { commit: typing(), mark: false, again: false };
  if ("step" in action) {
    // On the selected words, or all of the text with none selected: its typing saved first.
    if (rich ? !changes.every(unchanged) : !unchanged(first)) return { commit: typing(), mark: false, again: true };
    const range = b > a ? { a, b } : { a: 0, b: len };
    if (range.b <= range.a) return { commit: null, mark: false, again: false };
    return withOp({ op: "step", by: action.step, ...(action.own !== null ? { own: action.own } : {}), ...range });
  }
  // Taking a mark off or setting a colour on the whole text: its typing saved first.
  if (rich ? !changes.every(unchanged) : !unchanged(first)) return { commit: typing(), mark: false, again: true };
  if (rich) {
    if ("unwrap" in action) {
      const run = save.sel.run ? { a: Math.min(save.sel.run.a, len), b: Math.min(Math.max(save.sel.run.b, save.sel.run.a), len) } : { a: 0, b: len };
      const range = b > a ? { a, b } : run;
      const format = action.unwrap === "bold" || action.unwrap === "italic" || action.unwrap === "strike" || action.unwrap === "underline";
      return withOp({ op: "unwrap", mark: action.unwrap, ...range, ...(format ? toggle : {}) });
    }
    const range = b > a ? { a, b } : { a: 0, b: len };
    return withOp({ op: "restyle", attr: action.restyle, value: action.value, ...range });
  }
  const partial = b > a && (a > 0 || b < len);
  if ("restyle" in action && partial) return withOp({ op: "wrap", a, b, with: { kind: "text", attr: action.restyle, value: action.value } });
  return withOp("unwrap" in action ? { op: "unwrap", mark: action.unwrap } : { op: "restyle", attr: action.restyle, value: action.value });
}

/** The lines a clip pastes as into a text being typed in (null: not text, why in words). */
export function clipLines(clip: Clip): string[] | { why: string } {
  if (clip.kind === "slide") return { why: "A slide pastes in the slide list: select a slide there and paste." };
  const lines = clip.kind === "text" ? clip.lines : clip.kind === "items" ? clip.values.map(itemText).filter(Boolean) : [itemText(clip.value)].filter(Boolean);
  return lines.length ? lines : { why: CLIP_WORDS.nothing };
}

/** The commit a paste while typing makes, from the save the page sent for it: the texts
 *  as typed and the pasted lines over the selected characters of the first (a layout's
 *  text; other texts take a paste as typing, on the page). */
export function pasteCommit(save: { commit: EditCommit; sel: TextSnapshot }, lines: string[]): EditCommit | null {
  const first = save.commit.changes[0];
  if (!first || first.target.kind !== "rich") return null;
  const len = typedText(first.target.original, first.now).length;
  const a = Math.min(save.sel.a, len);
  const b = Math.min(Math.max(save.sel.b, a), len);
  return { changes: save.commit.changes.slice(0, 1), op: { op: "paste", a, b, lines: lines.slice() } };
}
