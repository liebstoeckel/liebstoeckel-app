// The editor's boundary: what the deck's page reports, turned into ops of the
// document model and planned. The page names what it touched in its own words (a
// text by its edit stamp or by the value it shows, a block by its stamp, a chart by
// its size, a layout's part by its name); here each is checked against the slide's
// file and becomes a path (`block.3`, `block.3.item.1`, `bullets.2`) with ops on it,
// and nothing behind this sees anything but paths. The writing itself is the model's
// (`model/`). The results keep the shapes the hosts and the page already speak.
// Pure and browser-safe.

import { mdxPathAt, mdxNodeAround, mdxNodeAt, readMdx } from "./model/read-mdx";
import { locateStamp } from "./model/mdx-text";
import { planMdxListKey } from "./model/mdx-blocks";
import { LAYOUT_WORDS, onlyChild, resizeSized, sizeAfter, sizedParts, type LayoutChange } from "./model/box";
import { keyFits, planListKey, planOp, planOps, planPasteTyping, stringPath, type ListKey, type Op, type OpOptions, type OpPlanned, type OpSelection, type ReplacedRange } from "./model";
import { BLOCK_WORDS, type BlockAction, type BlockPlanned, type BlockTarget } from "./blocks";
import { blockOfSized, findBlock, findSized, layoutPartOf, type LayoutContext, type LayoutPlanned, type LayoutTarget } from "./layout";
import { MAX_CHANGES, MAX_TEXT, WORDS, behindFile, listTextOf, literalsOf, opRefusal, pickLiteral, richOf, stampFileOk, typedText, type EditCommit, type EditOp, type ListKeyPress, type PlanContext, type Planned, type Refusal, type RefusalCode } from "./plan";
import type { RichString } from "./rich";
import { applySplices, charSplices, orderedSplices, splicesFit, type Splice } from "./splice";
import { scanElementAt } from "./jsx-scan";
import { LAYER_PATH, layerItem, readLayer } from "./model/layer";
import { parseRich } from "@liebstoeckel/components/markup";

/** A drag of a layer item as the numbers it writes: its corner moved by (dx, dy), a new
 *  width or height; a line's end moved, the other kept. */
function layerDragPatch(file: string, src: string, path: string, c: LayoutChange): Record<string, number> | { code: RefusalCode; why: string } {
  const doc = readLayer(file, src);
  if (!doc || "why" in doc) return { code: "from-code", why: doc ? doc.why : LAYOUT_WORDS.invalid };
  const item = layerItem(doc, path);
  if (!item) return { code: "stale", why: LAYOUT_WORDS.stale };
  const n = (k: string) => (typeof item.value[k] === "number" ? (item.value[k] as number) : 0);
  const line = item.value.shape === "line" || item.value.shape === "arrow";
  if (c.end) {
    if (!line) return { code: "invalid", why: LAYOUT_WORDS.invalid };
    const w = typeof item.value.w === "number" ? item.value.w : 200;
    if (c.end === "start") return { x: n("x") + c.dx, y: n("y") + c.dy, w: w - c.dx, h: n("h") - c.dy };
    return { w: w + c.dx, h: n("h") + c.dy };
  }
  const out: Record<string, number> = {};
  if (c.dx !== 0) out.x = n("x") + c.dx;
  if (c.dy !== 0) out.y = n("y") + c.dy;
  // A line is moved, not sized, by its frame: its ends have handles of their own.
  if (!line && c.w !== undefined) out.w = c.w;
  if (!line && c.h !== undefined && item.kind !== "text") out.h = c.h;
  return Object.keys(out).length ? out : { x: n("x") };
}

const refuse = (code: RefusalCode, words = WORDS[code]): { ok: false; refusal: Refusal } => ({ ok: false, refusal: { code, words } });

/** The mark ops of a commit's mark on a text at `path`: wrapped around [a, b) of the
 *  typed text, or (no range) taken off or set on the whole of it. Null when the mark
 *  does not fit with the typing (a mark taken off while typing). */
function markOps(path: string, original: string, now: string, op: EditOp, at?: Extract<Op, { op: "mark" }>["at"]): Op[] | null {
  const where = at ? { at } : {};
  // A paste is planned on the text as typed, by the layout text's own planner.
  if (op.op === "paste") return null;
  if (op.op === "wrap") {
    const w = op.with;
    const r = { path, from: op.a, to: op.b, ...where };
    if (w.kind === "format") return [{ op: "mark", ...r, mark: w.format, value: true }];
    if (w.kind === "link") return [{ op: "mark", ...r, mark: "link", value: w.href }];
    return [{ op: "mark", ...r, mark: w.attr, value: w.value }];
  }
  if (now !== original) return null;
  const len = now.length;
  const r = op.a === undefined && op.b === undefined ? { path, from: 0, to: len, ...where } : { path, from: op.a ?? -1, to: op.b ?? -1, ...where };
  if (op.op === "unwrap") return [op.mark === "link" || op.mark === "tone" || op.mark === "highlight" || op.mark === "size" ? { op: "mark", ...r, mark: op.mark, value: null } : { op: "mark", ...r, mark: op.mark, value: false }];
  if (op.op === "step") return [{ op: "mark", ...r, mark: "step", value: op.by, ...(op.own !== undefined ? { own: op.own } : {}) }];
  return [{ op: "mark", ...r, mark: op.attr, value: op.value }];
}

/** The ops a commit makes on a layout text at `path`: the typed text (checked
 *  against the text the page showed), then its mark. */
function typedOps(path: string, original: string, now: string, op: EditOp | undefined, range?: ReplacedRange): Op[] | null {
  const out: Op[] = [];
  if (now !== original) out.push({ op: "text", path, value: now, was: original, ...(range ? { range } : {}) });
  if (!op) return out;
  const m = markOps(path, original, now, op);
  return m ? [...out, ...m] : null;
}

/** The ops of a layout text's commit, with a format toggle decided on the file: the key
 *  was pressed on what the page showed, and the slide may not have shown the mark saved a
 *  moment before yet. A toggle that would change nothing in the file (bold put on words
 *  that are bold already, taken off words that are not) goes the other way, as a second
 *  press of the key does. */
function textOps(file: string, source: string, path: string, original: string, now: string, op: EditOp | undefined, range?: ReplacedRange): Op[] | null {
  const ops = typedOps(path, original, now, op, range);
  const last = ops?.[ops.length - 1];
  if (!ops || !op || !("toggle" in op && op.toggle) || last?.op !== "mark" || typeof last.value !== "boolean") return ops;
  // The same words, the mark the other way.
  const other: Op[] = [...ops.slice(0, -1), { ...last, value: !last.value }];
  const typing = ops.slice(0, -1);
  const marked = planOps(file, source, ops);
  const plain = typing.length ? planOps(file, source, typing) : ({ ok: true, splices: [] } as const);
  if (!marked.ok || !plain.ok) return ops;
  const after = (splices: readonly Splice[]) => (splices.length ? applySplices(source, splices) : ({ ok: true, text: source } as const));
  const a = after(marked.splices);
  const b = after(plain.splices);
  return a.ok && b.ok && a.text === b.text ? other : ops;
}

/** A typed change and the list key pressed in it, as one change: the key is planned
 *  on the file with the text already in it, and both go as one splice (one change
 *  set, one undo step). A key the slide refuses still saves the text, with the words
 *  why. */
function withKey(file: string, source: string, textSplices: Splice[], key: (typed: string) => ReturnType<typeof planListKey>): Planned {
  const typed = textSplices.length ? applySplices(source, textSplices) : { ok: true as const, text: source };
  if (!typed.ok) return refuse("stale");
  const k = key(typed.text);
  if (!k.ok) return { ok: true, file, splices: textSplices, list: { done: false, words: k.words, ...("once" in k && k.once ? { once: true } : {}) } };
  // (A key that only moves the caret changes nothing: the typed text alone is saved.)
  const after = k.splices.length ? applySplices(typed.text, k.splices) : typed;
  if (!after.ok) return refuse("invalid");
  // Only the characters the key changes are written: another editor typing in the same
  // bullet at the same moment keeps their words inside its text when the live document
  // merges the two changes (a bullet that becomes the line under the one above keeps its
  // string, quotes and all, and gets the object written around it).
  return { ok: true, file, splices: charSplices(source, after.text), list: { done: true, selection: k.selection } };
}

/** The path of the MDX block or item a stamped text is in. */
function mdxTextPath(file: string, source: string, range: { from: number; to: number }): string {
  return mdxNodeAround(readMdx(file, source), range.from, range.to)?.path ?? "block";
}

/** Plan one commit from the page: its texts as ops on one file (and the list key
 *  pressed with them), or a refusal. */
export function planCommit(ctx: PlanContext, commit: EditCommit): Planned {
  const changes = commit.changes;
  if (!Array.isArray(changes) || changes.length === 0) return refuse("invalid");
  if (changes.length > MAX_CHANGES) return refuse("too-much");
  // A list key goes with one layout text, or with the texts of one list item.
  if (commit.list && !(changes.length === 1 && changes[0]!.target?.kind === "rich") && !changes.every((c) => c?.target?.kind === "stamp")) return refuse("invalid");
  let file: string | null = null;
  let source: string | null = null;
  const ops: Op[] = [];
  let itemPath: string | null = null;
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i]!;
    const t = c.target;
    if (typeof c.now !== "string" || c.now.length > MAX_TEXT || typeof t?.original !== "string" || t.original.length > MAX_TEXT) return refuse("too-much");
    const now = typedText(t.original, c.now);
    const op = i === 0 ? commit.op : undefined;
    if (t.kind === "stamp") {
      if (!stampFileOk(ctx, t.file)) return refuse("not-on-slide");
      if (file !== null && file !== t.file) return refuse("invalid");
      file = t.file;
      source ??= ctx.read(file);
      if (source === null) return refuse("not-on-slide");
      const range = locateStamp(source, t);
      if (!range) return refuse("stale");
      const at = { kind: "stamp" as const, from: t.from, to: t.to, exact: t.exact };
      const path = mdxTextPath(file, source, range);
      if (commit.list) {
        // Every text of the commit in one list item.
        const node = mdxNodeAt(readMdx(file, source), path);
        if (!node || node.kind !== "item" || (itemPath !== null && itemPath !== path)) return refuse("invalid");
        itemPath = path;
      }
      ops.push({ op: "text", path, value: now, was: t.original, at });
      if (op) {
        const m = markOps(path, t.original, now, op, at);
        if (!m) return refuse("invalid");
        ops.push(...m);
      }
      continue;
    }
    if (t.kind === "rich" && typeof t.part === "string" && LAYER_PATH.test(t.part)) {
      // A text box of the free layer: its words by its id, one change of its own.
      if (changes.length !== 1 || commit.list) return refuse("invalid");
      return planLayerText(ctx, t.part, t.original, now, op, c.range);
    }
    if (t.kind === "rich") {
      const rich = richOf(ctx, t);
      if (rich === "ambiguous") return refuse("ambiguous");
      if (rich) {
        // A layout text is one change of its own: the whole text as it shows.
        if (changes.length !== 1) return refuse("invalid");
        return planRich(rich, t.original, now, op, commit.list, c.range);
      }
      // A layout text the file writes plainly, with other words than the page had:
      // the slide is behind its file, not a text the layout or its data make.
      if (behindFile(ctx, t)) return refuse("stale");
    }
    if (t.kind !== "literal" && t.kind !== "rich") return refuse("invalid");
    // The list keys are a bullet's only.
    if (commit.list) return refuse("invalid");
    if (op) return refuse("no-marks");
    const lits = literalsOf(ctx, t.original);
    if (!lits) return refuse("from-code");
    if (file !== null && file !== lits.file) return refuse("invalid");
    file = lits.file;
    source ??= lits.source;
    const lit = pickLiteral(lits.found, t);
    if (lit === "none") return refuse("from-code");
    if (lit === "ambiguous") return refuse("ambiguous");
    ops.push({ op: "text", path: "code", value: now, was: t.original, at: { kind: "literal", from: lit.from, to: lit.to } });
  }
  if (file === null || source === null) return refuse("invalid");
  const plan = planOps(file, source, ops);
  if (!plan.ok) return { ok: false, refusal: opRefusal(plan) };
  const press = commit.list;
  if (!press || !itemPath) return { ok: true, file, splices: plan.splices };
  if (commit.op || !Number.isInteger(press.at) || press.at < 0 || press.at > MAX_TEXT) return refuse("invalid");
  const path = itemPath;
  const f = file;
  return withKey(file, source, plan.splices, (typed) => planMdxListKey(f, typed, path, press.key, press.at));
}

/** A text box's commit: the typed words (checked against what the page showed), then
 *  its mark; a paste goes in over the selected words, the caret after it. */
function planLayerText(ctx: PlanContext, path: string, original: string, now: string, op: EditOp | undefined, range?: ReplacedRange): Planned {
  const file = ctx.slide.file;
  const source = file ? ctx.read(file) : null;
  if (!file || source === null) return refuse("not-on-slide");
  const typed: Op[] = now !== original ? [{ op: "text", path, value: now, was: original, ...(range ? { range } : {}) }] : [];
  if (op?.op === "paste") {
    const markup = op.lines.join(" ");
    const plan = planOps(file, source, [...typed, { op: "text", path, from: op.a, to: op.b, markup }]);
    if (!plan.ok) return { ok: false, refusal: opRefusal(plan) };
    const words = parseRich(markup).map((r) => r.text).join("");
    const at = op.a + words.length;
    const expect = now.slice(0, op.a) + words + now.slice(op.b);
    return { ok: true, file, splices: plan.splices, list: { done: true, selection: { path, text: { from: at, to: at, expect } } } };
  }
  const ops = textOps(file, source, path, original, now, op, range);
  if (!ops) return refuse("invalid");
  if (ops.length === 0) return { ok: true, file, splices: [] };
  const plan = planOps(file, source, ops);
  if (!plan.ok) return { ok: false, refusal: opRefusal(plan) };
  return { ok: true, file, splices: plan.splices };
}

/** A layout text's commit: its ops, and the list key pressed in it. */
function planRich(rich: { file: string; source: string; string: RichString }, original: string, now: string, op: EditOp | undefined, press: ListKeyPress | undefined, range?: ReplacedRange): Planned {
  const path = stringPath(rich.string.path);
  if (op?.op === "paste") return planRichPaste(rich, path, original, now, op, press, range);
  const ops = textOps(rich.file, rich.source, path, original, now, op, range);
  if (!ops) return refuse("invalid");
  const plan: OpPlanned = ops.length ? planOps(rich.file, rich.source, ops) : { ok: true, splices: [], selection: null };
  if (!plan.ok) return plan.code === "stale" || plan.code === "unknown" || plan.code === "not-layout" ? refuse("stale") : plan.code === "code" ? refuse("from-code", plan.words) : refuse("invalid");
  if (!press) return { ok: true, file: rich.file, splices: plan.splices };
  if (op) return refuse("invalid");
  if (!Number.isInteger(press.at) || press.at < 0 || press.at > now.length) return refuse("invalid");
  const kind = listTextOf(rich.file, rich.source, rich.string);
  if (!kind || !keyFits(press.key as ListKey, kind)) return refuse("invalid");
  return withKey(rich.file, rich.source, plan.splices, (typed) => planListKey(rich.file, typed, rich.string.path, press.key, press.at));
}

/** A paste while typing in a layout text: the typing saved, then the pasted lines on the
 *  text it leaves, as one change; the text is done, and the editor opens what the paste
 *  selects (the caret after the pasted words, or the last new bullet). */
function planRichPaste(rich: { file: string; source: string; string: RichString }, path: string, original: string, now: string, op: Extract<EditOp, { op: "paste" }>, press: ListKeyPress | undefined, range?: ReplacedRange): Planned {
  if (press) return refuse("invalid");
  const typed = now !== original ? planOps(rich.file, rich.source, [{ op: "text", path, value: now, was: original, ...(range ? { range } : {}) }]) : ({ ok: true, splices: [], selection: null } as OpPlanned);
  if (!typed.ok) return typed.code === "stale" || typed.code === "unknown" ? refuse("stale") : typed.code === "code" ? refuse("from-code", typed.words) : refuse("invalid");
  const after = typed.splices.length ? applySplices(rich.source, typed.splices) : { ok: true as const, text: rich.source };
  if (!after.ok) return refuse("stale");
  const p = planPasteTyping(rich.file, after.text, path, op.a, op.b, op.lines);
  if (!p.ok) return { ok: false, refusal: opRefusal(p) };
  const done = p.splices.length ? applySplices(after.text, p.splices) : after;
  if (!done.ok) return refuse("invalid");
  return { ok: true, file: rich.file, splices: charSplices(rich.source, done.text), list: { done: true, selection: p.selection, ...(p.words ? { words: p.words } : {}) } };
}

/** Plan ops on the slide's own file (one change, one undo step). */
export function planSlideOps(ctx: PlanContext, ops: readonly Op[], opts: OpOptions = {}): { ok: true; file: string; splices: Splice[]; selection: OpSelection | null } | { ok: false; refusal: Refusal } {
  const file = ctx.slide.file;
  const src = file ? ctx.read(file) : null;
  if (!file || src === null) return refuse("not-on-slide");
  const plan = planOps(file, src, ops, opts);
  return plan.ok ? { ok: true, file, splices: plan.splices, selection: plan.selection } : { ok: false, refusal: opRefusal(plan) };
}

/** The op a block action of the bar or a key makes on a block or item the page names
 *  by its stamp: a move one place up or down among its siblings, or its removal. */
export function blockOp(ctx: PlanContext, target: BlockTarget, action: BlockAction): { ok: true; file: string; src: string; op: Op } | { ok: false; refusal: Refusal } {
  const file = target.file;
  const no = (code: RefusalCode, words: string) => ({ ok: false as const, refusal: { code, words } });
  if (typeof file !== "string" || !file.endsWith(".mdx") || (file !== ctx.slide.file && !ctx.slide.uses.includes(file))) return no("not-on-slide", BLOCK_WORDS["not-on-slide"]);
  const src = ctx.read(file);
  if (src === null) return no("not-on-slide", BLOCK_WORDS["not-on-slide"]);
  const doc = readMdx(file, src);
  const path = mdxPathAt(doc, target);
  const node = path ? mdxNodeAt(doc, path) : undefined;
  if (!path || !node?.item) return no("stale", BLOCK_WORDS.stale);
  if (action === "delete") return { ok: true, file, src, op: { op: "remove", path } };
  if (action === "up" && node.item.index === 0) return no("invalid", BLOCK_WORDS.edge);
  return { ok: true, file, src, op: { op: "move", path, to: { list: node.item.list, index: node.item.index + (action === "up" ? -1 : 1) } } };
}

/** Plan a block action (move up, move down, delete) on a block or item the page names
 *  by its stamp; where the block is afterwards, to select it again. */
export function planBlockAction(ctx: PlanContext, target: BlockTarget, action: BlockAction): BlockPlanned {
  const b = blockOp(ctx, target, action);
  if (!b.ok) return b;
  const plan = planOps(b.file, b.src, [b.op]);
  if (!plan.ok) return { ok: false, refusal: { code: plan.code === "stale" ? "stale" : "invalid", words: plan.words } };
  const at = plan.selection?.at;
  return { ok: true, file: b.file, splices: plan.splices, ...(at ? { select: { from: at.from, to: at.to } } : {}) };
}

/** Checked splices of a drag, with the sized part's size afterwards. */
function dragDone(file: string, src: string, splices: Splice[], size?: { width: number; height: number }): LayoutPlanned {
  if (splices.length === 0) return { ok: true, file, splices: [], ...(size ? { size } : {}) };
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", LAYOUT_WORDS.invalid);
  return { ok: true, file, splices: sorted, ...(size ? { size } : {}) };
}

/** An MDX block's override op, planned: where it is afterwards, and its sized part's
 *  size when one was resized. */
function blockDrag(ctx: LayoutContext, file: string, src: string, block: { from: number; to: number }, change: LayoutChange, sized: ReturnType<typeof sizedParts>[number] | null): LayoutPlanned {
  const path = mdxPathAt(readMdx(file, src), { kind: "block", ...block });
  if (!path) return refuse("stale", LAYOUT_WORDS.stale);
  const plan = planOp(file, src, { op: "override", path, patch: { kind: "move", ...change } }, { catalog: ctx.catalog ?? [], read: (f) => ctx.read(f) });
  if (!plan.ok) return { ok: false, refusal: opRefusal(plan) };
  const resize = change.w !== undefined || change.h !== undefined;
  const at = plan.selection?.at;
  return { ok: true, file, splices: plan.splices, ...(at ? { select: { file, from: at.from, to: at.to } } : {}), ...(sized && resize ? { size: sizeAfter(sized, change) } : {}) };
}

/** Plan a move and/or resize of a part the page names (a stamped MDX block, a part
 *  sized by its props, a layout's part), from the file alone. */
export function planDrag(ctx: LayoutContext, target: LayoutTarget, change: LayoutChange): LayoutPlanned {
  const moved = change.dx !== 0 || change.dy !== 0;
  if (target.kind === "part") {
    const file = ctx.slide.file;
    const src = file ? ctx.read(file) : null;
    if (!file || src === null) return refuse("not-on-slide", LAYOUT_WORDS["not-on-slide"]);
    if (LAYER_PATH.test(target.part)) {
      // An item of the free layer: its own numbers, never a `parts` entry.
      const patch = layerDragPatch(file, src, target.part, change);
      if ("why" in patch) return refuse(patch.code as RefusalCode, patch.why as string);
      const plan = planOp(file, src, { op: "set", path: target.part, value: patch });
      if (!plan.ok) return { ok: false, refusal: opRefusal(plan) };
      return dragDone(file, src, plan.splices);
    }
    if (change.end) return refuse("invalid", LAYOUT_WORDS.invalid);
    const plan = planOp(file, src, { op: "override", path: target.part, patch: { kind: "move", dx: change.dx, dy: change.dy, ...(change.w !== undefined ? { w: change.w } : {}), ...(change.h !== undefined ? { h: change.h } : {}) } });
    if (!plan.ok) return { ok: false, refusal: opRefusal(plan) };
    return dragDone(file, src, plan.splices);
  }
  const opts = { catalog: ctx.catalog ?? [], read: (f: string) => ctx.read(f) };
  if (target.kind === "block") {
    const part = findBlock(ctx, target);
    if ("ok" in part) return part;
    const inside = part.el ? (part.el.name === "Box" ? onlyChild(part.src, part.el) : part.el) : null;
    const sized = inside ? (sizedParts(part.file, part.src, opts.catalog).find((s) => s.el.from === inside.from) ?? null) : null;
    return blockDrag(ctx, part.file, part.src, part.block, change, sized);
  }
  const found = findSized(ctx, target);
  if ("ok" in found) return found;
  const { file, src, part } = found;
  if (!moved) {
    const r = resizeSized(opts, file, src, part, change.w, change.h);
    if (!Array.isArray(r)) return refuse("from-code", r.words);
    return dragDone(file, src, r, sizeAfter(part, change));
  }
  if (!file.endsWith(".mdx")) {
    // A chart in a layout's part: the part moves, the chart's own size changes.
    const name = layoutPartOf(file, src, part.el);
    if (!name) return refuse("invalid", LAYOUT_WORDS.layout);
    const sizeSplices = resizeSized(opts, file, src, part, change.w, change.h);
    if (!Array.isArray(sizeSplices)) return refuse("from-code", sizeSplices.words);
    const plan = planOp(file, src, { op: "override", path: name, patch: { kind: "move", dx: change.dx, dy: change.dy } });
    if (!plan.ok) return { ok: false, refusal: opRefusal(plan) };
    return dragDone(file, src, [...plan.splices, ...sizeSplices], sizeAfter(part, change));
  }
  const block = blockOfSized(src, part);
  if (!block) return refuse("invalid", LAYOUT_WORDS.markup);
  if (!scanElementAt(src, block.from)) return refuse("invalid", LAYOUT_WORDS.invalid);
  return blockDrag(ctx, file, src, block, change, part);
}
