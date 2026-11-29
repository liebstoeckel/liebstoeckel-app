// A change to several parts of a layout slide at once, planned as one change set:
// a style, hiding, a reset, a move on each selected part (the same for all, or each
// its own: Align and Distribute), a Delete (items leave
// their lists, fixed parts are hidden as Delete on one does) or a Duplicate (each
// item copied right after itself). Each path is read against the file; parts that do
// not take the change (a colour on a part without words) are skipped and counted,
// so the editor can say how many it applied to. One change set, one undo step,
// however many parts. Pure and browser-safe.

import { partNoun, partOptions, PART_NAME } from "../parts";
import { count, fullWords, itemNoun, lastWords, planOp, type Op } from "./ops";
import type { OverridePatch } from "./override";
import { planDuplicate } from "./paste";
import { nodeAt, readSlide, type SlideDoc } from "./read";
import { refuse, OP_WORDS, type OpRefusal } from "./result";
import { chainOps } from "./text";
import { SELECT_MAX } from "../selection";
import { applySplices, diffSplices, type Splice } from "../splice";
import { itemValue, LAYER_PATH, layerItem, planLayerPaste, readLayer } from "./layer";
import { freedPart } from "./free";
import { stepOf } from "@liebstoeckel/components/markup";

/** What a command asks of every selected part. */
export type ManyChange =
  | Extract<OverridePatch, { kind: "style" | "hide" | "reset" }>
  /** The same move for each part (a nudge, a group drag), in canvas pixels. */
  | { kind: "move"; dx: number; dy: number }
  /** Each part its own move (Align, Distribute), in canvas pixels: one for every path. */
  | { kind: "place"; moves: ReadonlyArray<{ path: string; dx: number; dy: number }> }
  | { kind: "delete" }
  | { kind: "duplicate" }
  /** Each part one step larger (1) or smaller (-1) from its own size; `own`: each
   *  part's size without a size by hand as the page showed it, by path. */
  | { kind: "step"; by: 1 | -1; own?: Readonly<Record<string, number>> };

export type ManyPlanned =
  | {
      ok: true;
      splices: Splice[];
      /** What is selected afterwards (empty: nothing). */
      selection: string[];
      /** How many parts took the change, and how many were left as they are. */
      applied: number;
      skipped: number;
      /** What to say once it is applied. */
      words?: string;
    }
  | { ok: false; code: OpRefusal; words: string };


export const MANY_WORDS = {
  none: "None of the selected parts takes this.",
  noText: "None of the selected parts has words to format.",
  duplicate: "Only bullets and figures can be duplicated. Select some first.",
} as const;

const ITEM = /^(.+)\.(0|[1-9]\d?)$/;
const PIECE = /^(.+\.(?:0|[1-9]\d?))\.[a-z]{1,20}$/;
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** The paths that mean something on their own for a move, a delete or a duplicate:
 *  a part inside another selected part (a bullet's second line with its bullet, a
 *  bullet with the list around it) goes with that one. */
export function outermost(paths: readonly string[]): string[] {
  return paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}.`)));
}

/** An item of a list (`bullets.2`), with its list and place; null for anything else. */
function itemOf(doc: SlideDoc, path: string): { list: string; index: number } | null {
  const n = nodeAt(doc, path);
  if (!n || n.kind !== "item" || !n.item) return null;
  return n.item;
}

/** A list of nouns in words: "the title, two bullets and the kicker". */
export function nounList(paths: readonly string[], doc: SlideDoc | null): string {
  const groups = new Map<string, number>();
  const order: string[] = [];
  for (const p of paths) {
    const it = doc ? itemOf(doc, p) : null;
    const key = it ? itemNoun(it.list) : partNoun(p);
    if (!groups.has(key)) order.push(key);
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const words = order.map((k) => {
    const n = groups.get(k)!;
    if (n === 1) return /^(a|an|the) /.test(k) ? k : `the ${k}`;
    return `${count(n)} ${k.replace(/^(a|an|the) /, "")}s`;
  });
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** Plan `change` on the parts at `paths` of a layout slide file, as one change set. */
export function planMany(file: string, src: string, paths: readonly string[], change: ManyChange): ManyPlanned {
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", OP_WORDS.notLayout) as ManyPlanned;
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > SELECT_MAX || !change || typeof change !== "object") return refuse("invalid", OP_WORDS.invalid) as ManyPlanned;
  // Each path once, only part names the slide has now.
  const named = [...new Set(paths)].filter((p) => typeof p === "string" && (PART_NAME.test(p) || LAYER_PATH.test(p)));
  // The free layer's items by their own numbers and settings (layer.ts).
  const layer = readLayer(file, src);
  const items = layer && !("why" in layer) ? layer : null;
  const isItem = (p: string) => LAYER_PATH.test(p);
  // Each part its own move: exactly one for every path asked for, and none for another.
  const moves = change.kind === "place" ? placeMoves(change, named) : null;
  if (change.kind === "place" && !moves) return refuse("invalid", OP_WORDS.invalid) as ManyPlanned;
  const deltaOf = (p: string): { dx: number; dy: number } | null => (change.kind === "move" ? { dx: change.dx, dy: change.dy } : (moves?.get(p) ?? null));
  const known = named.filter((p) => (isItem(p) ? !!items && !!layerItem(items, p) : !!nodeAt(doc, p)));
  if (known.length === 0) return refuse("unknown", OP_WORDS.unknown) as ManyPlanned;
  const gone = named.length - known.length;
  /** The change as it reaches some of the paths (a move for each of them only). */
  const only = (ps: readonly string[]): ManyChange => (change.kind === "place" ? { kind: "place", moves: change.moves.filter((m) => ps.includes(m.path)) } : change);

  const own = known.filter(isItem);
  if (own.length) {
    const rest = known.filter((p) => !isItem(p));
    // Items of the free layer with or without parts of the layout: each op as one change.
    const layerOps: Op[] = [];
    for (const p of own) {
      const it = layerItem(items!, p)!;
      if (change.kind === "delete") {
        layerOps.push({ op: "remove", path: p });
        // A text box or picture placed freely: the space its part kept closes up with it.
        const part = freedPart(file, src, it, items!);
        if (part && !known.includes(part)) layerOps.push({ op: "override", path: part, patch: { kind: "hide", hidden: true } });
      }
      else if (change.kind === "move" || change.kind === "place") {
        const m = deltaOf(p);
        if (m && (m.dx !== 0 || m.dy !== 0)) layerOps.push({ op: "set", path: p, value: { x: Number(it.value.x ?? 0) + m.dx, y: Number(it.value.y ?? 0) + m.dy } });
      }
      else if (change.kind === "style" && it.kind === "text") {
        const v: Record<string, unknown> = {};
        for (const k of ["tone", "align", "bold", "italic"] as const) if (change[k] !== undefined) v[k] = change[k];
        // A text box's size is its step: "as the slide sets it" takes it off.
        if (change.size === null && it.value.step !== undefined) v.step = null;
        if (Object.keys(v).length) layerOps.push({ op: "set", path: p, value: v });
      } else if (change.kind === "step" && it.kind === "text") {
        const next = (stepOf(it.value.step) ?? 0) + change.by;
        if (next >= -4 && next <= 8) layerOps.push({ op: "set", path: p, value: { step: next === 0 ? null : next } });
      }
    }
    if (change.kind === "duplicate") {
      // The items of the free layer copied together (beside the originals, as they are
      // arranged), then the bullets and figures, each right after itself; all the copies
      // selected.
      const values = own.map((p) => itemValue(layerItem(items!, p)!));
      if (values.some((v) => !v)) return refuse("invalid", MANY_WORDS.duplicate) as ManyPlanned;
      const lp = planLayerPaste(file, src, values);
      if (!lp.ok) return lp as ManyPlanned;
      const copies = (lp.ids ?? []).map((id) => `layer.${id}`);
      const after = applySplices(src, lp.splices);
      if (!after.ok) return refuse("invalid", OP_WORDS.invalid) as ManyPlanned;
      const restPlan = rest.length ? planMany(file, after.text, rest, only(rest)) : null;
      const both = restPlan && restPlan.ok ? applySplices(after.text, restPlan.splices) : null;
      const text = both && both.ok ? both.text : after.text;
      const took = restPlan && restPlan.ok && both && both.ok;
      return { ok: true, splices: diffSplices(src, text), selection: [...copies, ...(took ? restPlan.selection : [])], applied: own.length + (took ? restPlan.applied : 0), skipped: gone + (took ? restPlan.skipped : rest.length), words: "Duplicated." };
    }
    if (rest.length === 0) {
      const plan = chainSkipping(file, src, layerOps);
      if (!plan.ok) return plan;
      return { ok: true, splices: plan.splices, selection: change.kind === "delete" ? [] : own, applied: plan.applied, skipped: known.length - plan.applied + gone, ...(change.kind === "delete" ? { words: `${capital(count(own.length))} deleted. Undo brings ${own.length === 1 ? "it" : "them"} back.` } : {}) };
    }
    // Both: the layout's parts first (as planned alone), then the items on the text they leave.
    const first = planMany(file, src, rest, only(rest));
    const after = first.ok ? applySplices(src, first.splices) : null;
    const base = after && after.ok ? after.text : src;
    const second = layerOps.length ? chainSkipping(file, base, layerOps) : { ok: true as const, splices: [], applied: 0 };
    if (!first.ok && !second.ok) return first;
    const text = second.ok && second.splices.length ? applySplices(base, second.splices) : { ok: true as const, text: base };
    if (!text.ok) return refuse("invalid", OP_WORDS.invalid) as ManyPlanned;
    const applied = (first.ok ? first.applied : 0) + (second.ok ? second.applied : 0);
    return { ok: true, splices: diffSplices(src, text.text), selection: change.kind === "delete" ? [] : known, applied, skipped: known.length - applied + gone, ...(first.ok && first.words ? { words: first.words } : {}) };
  }

  if (change.kind === "duplicate") return duplicate(file, src, doc, known, gone);
  if (change.kind === "delete") return remove(file, src, doc, known, gone);

  let targets: string[];
  let patch: OverridePatch;
  if (change.kind === "move" || change.kind === "place") {
    if (change.kind === "move" && (!Number.isInteger(change.dx) || !Number.isInteger(change.dy))) return refuse("invalid", OP_WORDS.invalid) as ManyPlanned;
    targets = outermost(known);
    // Each part by its own move (a part inside another selected one goes with that one).
    const ops: Op[] = [];
    for (const path of targets) {
      const m = deltaOf(path);
      if (m && (m.dx !== 0 || m.dy !== 0)) ops.push({ op: "override", path, patch: { kind: "move", dx: m.dx, dy: m.dy } });
    }
    if (ops.length === 0) return refuse("invalid", MANY_WORDS.none) as ManyPlanned;
    const plan = chainSkipping(file, src, ops);
    if (!plan.ok) return plan;
    return { ok: true, splices: plan.splices, selection: known, applied: plan.applied, skipped: ops.length - plan.applied + gone };
  } else if (change.kind === "step") {
    if (change.by !== 1 && change.by !== -1) return refuse("invalid", OP_WORDS.invalid) as ManyPlanned;
    targets = known.filter((p) => {
      const o = partOptions(file, src, p);
      return o.ok && o.text;
    });
    if (targets.length === 0) return refuse("invalid", MANY_WORDS.noText) as ManyPlanned;
    // Each part from its own size; one as large (or small) as a step goes stays as it is.
    const ops: Op[] = targets.map((path) => {
      const own = change.own && Object.hasOwn(change.own, path) ? change.own[path] : undefined;
      return { op: "override", path, patch: { kind: "step", by: change.by, ...(typeof own === "number" ? { own } : {}) } };
    });
    const plan = chainSkipping(file, src, ops);
    if (!plan.ok) return plan;
    return { ok: true, splices: plan.splices, selection: known, applied: plan.applied, skipped: known.length - plan.applied + gone };
  } else if (change.kind === "style") {
    // Text styles go on parts with words only.
    targets = known.filter((p) => {
      const o = partOptions(file, src, p);
      return o.ok && o.text;
    });
    if (targets.length === 0) return refuse("invalid", MANY_WORDS.noText) as ManyPlanned;
    patch = change;
  } else {
    targets = known;
    patch = change;
  }
  // Parts the file writes in code are left as they are, as a part refused alone is.
  const ops: Op[] = targets.map((path) => ({ op: "override", path, patch }));
  const plan = chainSkipping(file, src, ops);
  if (!plan.ok) return plan;
  return { ok: true, splices: plan.splices, selection: known, applied: plan.applied, skipped: known.length - plan.applied + gone };
}

/** The moves of a `place` change by path: whole canvas pixels within twice the canvas,
 *  one for each of `paths` and for no other part; null otherwise. */
function placeMoves(change: Extract<ManyChange, { kind: "place" }>, paths: readonly string[]): Map<string, { dx: number; dy: number }> | null {
  if (!Array.isArray(change.moves) || change.moves.length === 0 || change.moves.length > SELECT_MAX) return null;
  const out = new Map<string, { dx: number; dy: number }>();
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && Math.abs(n) <= 2560;
  for (const m of change.moves) {
    if (!m || typeof m.path !== "string" || out.has(m.path) || !paths.includes(m.path) || !ok(m.dx) || !ok(m.dy)) return null;
    out.set(m.path, { dx: m.dx, dy: m.dy });
  }
  return out.size === paths.length ? out : null;
}

/** Plan each op on the text the ones before leave; an op the file refuses (a part set
 *  in code) is skipped, and the rest go on. Refused when none applies. */
function chainSkipping(file: string, src: string, ops: readonly Op[]): { ok: true; splices: Splice[]; applied: number } | Extract<ManyPlanned, { ok: false }> {
  let applied = 0;
  let first: { code: OpRefusal; words: string } | null = null;
  const plans = ops.map((op) => (text: string) => {
    const p = planOp(file, text, op);
    if (p.ok) {
      applied++;
      return p;
    }
    if (!first) first = { code: p.code, words: p.words };
    // Skipped: nothing changes for this one.
    return { ok: true as const, splices: [], selection: null };
  });
  const plan = chainOps(src, plans);
  if (!plan.ok) return { ok: false, code: plan.code, words: plan.words };
  if (applied === 0) {
    const f = first as { code: OpRefusal; words: string } | null;
    return { ok: false, code: f?.code ?? "invalid", words: f?.words ?? MANY_WORDS.none };
  }
  return { ok: true, splices: plan.splices, applied };
}

/** Delete: items leave their lists (highest place first, so the `parts` keys of the
 *  items after them renumber right); a fixed part, or a piece of an item, is hidden. */
function remove(file: string, src: string, doc: SlideDoc, known: string[], gone: number): ManyPlanned {
  const top = outermost(known);
  const byList = new Map<string, number[]>();
  const hide: string[] = [];
  for (const p of top) {
    const it = itemOf(doc, p);
    if (it && !PIECE.test(p)) byList.set(it.list, [...(byList.get(it.list) ?? []), it.index]);
    else hide.push(p);
  }
  for (const [list, idx] of byList) {
    const l = nodeAt(doc, list)?.list;
    if (!l) return refuse("unknown", OP_WORDS.unknown) as ManyPlanned;
    const why = nodeAt(doc, list)?.why;
    if (why) return refuse("code", why) as ManyPlanned;
    if (l.count - idx.length < l.min) {
      const left = l.count - l.min;
      const tail = left <= 0 ? "" : ` Select ${count(left)} or fewer.`;
      return refuse("bounds", `${lastWords(l)}${tail}`) as ManyPlanned;
    }
  }
  const ops: Op[] = [];
  for (const [list, idx] of byList) for (const i of [...idx].sort((a, b) => b - a)) ops.push({ op: "remove", path: `${list}.${i}` });
  for (const p of hide) ops.push({ op: "override", path: p, patch: { kind: "hide", hidden: true } });
  const plan = chainOps(src, ops.map((op) => (text: string) => planOp(file, text, op)));
  if (!plan.ok) return plan as ManyPlanned;
  const removed = top.filter((p) => !hide.includes(p));
  const said: string[] = [];
  if (removed.length) said.push(`${capital(nounList(removed, doc))} deleted`);
  if (hide.length) said.push(`${removed.length ? nounList(hide, doc) : capital(nounList(hide, doc))} hidden, not deleted (Show brings ${hide.length === 1 ? "it" : "them"} back)`);
  return { ok: true, splices: plan.splices, selection: [], applied: top.length, skipped: known.length - top.length + gone, words: `${said.join("; ")}. Undo brings ${top.length === 1 ? "it" : "them"} back.` };
}

/** Duplicate: each selected item copied right after itself (the highest place first),
 *  the copies selected. */
function duplicate(file: string, src: string, doc: SlideDoc, known: string[], gone: number): ManyPlanned {
  // A piece of an item stands for its item.
  const items = [...new Set(known.map((p) => PIECE.exec(p)?.[1] ?? p))].filter((p) => itemOf(doc, p));
  if (items.length === 0) return refuse("invalid", MANY_WORDS.duplicate) as ManyPlanned;
  const byList = new Map<string, number[]>();
  for (const p of items) {
    const it = itemOf(doc, p)!;
    byList.set(it.list, [...(byList.get(it.list) ?? []), it.index]);
  }
  for (const [list, idx] of byList) {
    const l = nodeAt(doc, list)?.list;
    if (!l) return refuse("unknown", OP_WORDS.unknown) as ManyPlanned;
    if (l.count + idx.length > l.max) return refuse("bounds", `${fullWords(l)} ${l.count >= l.max ? "It is full." : `Only ${count(l.max - l.count)} more fit${l.max - l.count === 1 ? "s" : ""}.`}`) as ManyPlanned;
  }
  const plans: Array<(text: string) => ReturnType<typeof planDuplicate>> = [];
  const selection: string[] = [];
  for (const [list, idx] of byList) {
    const asc = [...idx].sort((a, b) => a - b);
    for (const i of [...asc].reverse()) plans.push((text) => planDuplicate(file, text, `${list}.${i}`));
    // The copy of the j-th item (in order) lands after it and after the copies before it.
    asc.forEach((i, j) => selection.push(`${list}.${i + j + 1}`));
  }
  const plan = chainOps(src, plans);
  if (!plan.ok) return plan as ManyPlanned;
  return { ok: true, splices: plan.splices, selection, applied: items.length, skipped: known.length - items.length + gone, words: `${capital(nounList(items, doc))} duplicated.` };
}

/** Whether a list's items are the items at `paths`, for the commands: the lists and how
 *  many of each, so Delete can say a list keeps its items before it is pressed. */
export function manyListBounds(doc: SlideDoc, paths: readonly string[]): string | null {
  const byList = new Map<string, number>();
  for (const p of outermost(paths)) {
    if (PIECE.test(p) || !ITEM.test(p)) continue;
    const it = itemOf(doc, p);
    if (it) byList.set(it.list, (byList.get(it.list) ?? 0) + 1);
  }
  for (const [list, n] of byList) {
    const l = nodeAt(doc, list)?.list;
    if (l && l.count - n < l.min) return lastWords(l);
  }
  return null;
}

/** What is selected after a change, as an editor keeps it with an undo step: one part
 *  by itself, several together (by name, the first standing for all), or nothing. */
export function manyPick(names: readonly string[]): { pick: { kind: "part"; part: string }; items?: string[] } | null {
  const named = names.filter((n) => typeof n === "string" && n.length > 0).slice(0, SELECT_MAX);
  if (named.length === 0) return null;
  return named.length === 1 ? { pick: { kind: "part", part: named[0]! } } : { pick: { kind: "part", part: named[0]! }, items: named };
}

/** What a box (or Select all) takes of the parts found in it, as the editor read them:
 *  the part around a list (its `list`, a column's bullets) gives way to items of that
 *  list in the box, as a part around other parts does by its name (marqueeItems). */
export function withoutContainers<T extends { name: string; list: { list: string; index: number | null } | null }>(views: readonly T[]): T[] {
  return views.filter((v) => !(v.list && v.list.index === null && views.some((o) => o !== v && o.list?.list === v.list!.list && o.list.index !== null)));
}
