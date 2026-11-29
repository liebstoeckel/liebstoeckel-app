// Paste and Duplicate on a layout slide, planned against the file as ops of the
// document model: an item from the clipboard goes in after the selected item of a list
// that takes it (at the end with the part around the list selected), with its own
// overrides; lines of text become one item each in a list of bullets, or replace the
// selected text (joined with spaces where a text takes one line). Pasted while typing,
// the text goes in at the caret with its marks; several lines in a bullet become
// bullets of their own after it. One change set, one undo step, the new item (or the
// caret after the pasted words) selected. Duplicate is the item copied from the file
// itself, pasted after it. Pure and browser-safe.

import { parseRich, type PartOverride } from "@liebstoeckel/components/markup";
import { partNoun } from "../parts";
import { CLIP_WORDS, cleanItem, copyClip, itemText, type Clip } from "./clipboard";
import { count, fullWords, itemNoun, listState, planOp, whyAt, type Op } from "./ops";
import { nodeAt, readSlide, type SlideDoc } from "./read";
import { refuse, type OpPlanned, type OpSelection } from "./result";
import { chainOps, splitRich, stringAt } from "./text";
import { LAYER_PATH, layerItem, planLayerPaste, readLayer } from "./layer";

/** A text box's words as its file writes them (null: no such text box). */
function layerText(file: string, src: string, path: string): string | null {
  const doc = readLayer(file, src);
  const it = doc && !("why" in doc) ? layerItem(doc, path) : null;
  return it && typeof it.value.text === "string" ? it.value.text : null;
}

/** `many`: several items pasted at once, all selected afterwards (in their order). */
export type PastePlanned = (Extract<OpPlanned, { ok: true }> & { words?: string; many?: string[] }) | Extract<OpPlanned, { ok: false }>;

export const PASTE_WORDS = {
  slide: "A slide pastes in the slide list: select a slide there and paste.",
  figureWords: "Words paste into a bullet or a text. To add a figure here, copy a figure.",
  bulletInFigures: "A bullet does not go among the figures. Paste it into a list of bullets.",
  figureInBullets: "A figure does not go into a list of bullets. Paste it among the figures of a big-number slide.",
  duplicate: "Only bullets and figures can be duplicated. Select one first.",
} as const;

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const plainLength = (markup: string) => parseRich(markup).reduce((n, r) => n + r.text.length, 0);
const plainOf = (markup: string) => parseRich(markup).map((r) => r.text).join("");

/** Several lines for a text that takes one: joined with spaces, and the words that say so. */
function oneLine(path: string, lines: readonly string[]): { markup: string; words?: string } {
  if (lines.length <= 1) return { markup: lines[0] ?? "" };
  return { markup: lines.join(" "), words: `${capital(partNoun(path))} takes one line, so the ${count(lines.length)} lines were joined with spaces.` };
}

/** Why `n` more items do not fit in a list, in words: its bound and how many still fit. */
function boundWords(l: { part: string; min: number; max: number; count: number }, n: number): string {
  const free = Math.max(0, l.max - l.count);
  const noun = itemNoun(l.part, free !== 1);
  return `${fullWords({ ...l, path: l.part, container: null, newItem: null, shorthand: null, item: { kind: "text" }, pieces: [] })} ${free === 0 ? "It is full." : `Only ${count(free)} more ${noun} fit${free === 1 ? "s" : ""}, and this pastes ${count(n)}.`}`;
}

/** The ops that put `values` in after `index - 1` of a list, and each one's overrides
 *  (`parts[i]` for the i-th; one record alone is the first's). */
function insertOps(list: string, index: number, values: unknown[], parts?: Record<string, PartOverride> | ReadonlyArray<Record<string, PartOverride> | null>): Op[] {
  const ops: Op[] = values.map((value, i) => ({ op: "insert", list, index: index + i, value }));
  const each: ReadonlyArray<Record<string, PartOverride> | null> = Array.isArray(parts) ? (parts as ReadonlyArray<Record<string, PartOverride> | null>) : [(parts as Record<string, PartOverride> | undefined) ?? null];
  each.forEach((p, i) => {
    for (const [piece, o] of Object.entries(p ?? {}) as Array<[string, PartOverride]>) ops.push({ op: "override", path: piece ? `${list}.${index + i}.${piece}` : `${list}.${index + i}`, patch: { kind: "put", value: o } });
  });
  return ops;
}

function run(file: string, src: string, ops: Op[], selection: OpSelection, words?: string): PastePlanned {
  const plan = chainOps(src, ops.map((op) => (text: string) => planOp(file, text, op)));
  if (!plan.ok) return plan;
  return { ok: true, splices: plan.splices, selection, ...(words ? { words } : {}) };
}

/** Plan a paste of `clip` onto the part at `path` (the editor's selection). */
export function planPaste(file: string, src: string, path: string, clip: Clip): PastePlanned {
  // An item of the free layer goes on this slide's layer, whatever is selected.
  if (clip.kind === "item" && clip.noun === "layer") return planLayerPaste(file, src, [clip.value]) as PastePlanned;
  // Several: all of them, at their own places; all of them selected afterwards.
  if (clip.kind === "items" && clip.noun === "layer") {
    const p = planLayerPaste(file, src, clip.values);
    if (!p.ok) return p;
    const many = (p.ids ?? []).map((id) => `layer.${id}`);
    return { ok: true, splices: p.splices, selection: p.selection, ...(many.length >= 2 ? { many } : {}), words: `${capital(count(clip.values.length))} pasted.` };
  }
  if (typeof path === "string" && LAYER_PATH.test(path)) {
    // Words over a selected text box's words.
    if (clip.kind !== "text") return refuse("invalid", CLIP_WORDS.notHere) as PastePlanned;
    const markup = clip.lines.join(" ");
    const len = plainLength(layerText(file, src, path) ?? "");
    return run(file, src, [{ op: "text", path, from: 0, to: len, markup }], { path }, "The text box's words are replaced. Undo brings them back.");
  }
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", CLIP_WORDS.notLayout) as PastePlanned;
  if (clip.kind === "slide") return refuse("invalid", PASTE_WORDS.slide) as PastePlanned;
  const ls = typeof path === "string" ? listState(doc, path) : null;
  // An item on the clipboard goes into a list, also with a piece of an item selected.
  if (ls && (!ls.piece || clip.kind === "item")) return pasteIntoList(file, src, doc, ls, clip);
  return pasteIntoText(file, src, doc, path, clip);
}

function pasteIntoList(file: string, src: string, doc: SlideDoc, ls: NonNullable<ReturnType<typeof listState>>, clip: Exclude<Clip, { kind: "slide" }>): PastePlanned {
  if (ls.why) return refuse("code", ls.why) as PastePlanned;
  const node = nodeAt(doc, ls.list);
  const l = node?.list;
  if (!l) return refuse("unknown", CLIP_WORDS.select) as PastePlanned;
  const index = ls.index === null ? ls.count : ls.index + 1;
  let values: unknown[];
  if (clip.kind === "item" || clip.kind === "items") {
    const vs = (clip.kind === "item" ? [clip.value] : clip.values).map((x) => cleanItem(l, x));
    if (vs.some((v) => v === null)) return refuse("invalid", l.part === "stat" ? PASTE_WORDS.bulletInFigures : clip.noun === "figure" ? PASTE_WORDS.figureInBullets : CLIP_WORDS.select) as PastePlanned;
    values = vs;
  } else {
    if (!l.shorthand && l.item.kind !== "text") return refuse("invalid", PASTE_WORDS.figureWords) as PastePlanned;
    values = clip.lines.map((x) => cleanItem(l, x));
    if (values.some((v) => v === null)) return refuse("invalid", CLIP_WORDS.nothing) as PastePlanned;
  }
  if (l.count + values.length > l.max) return refuse("bounds", boundWords(l, values.length)) as PastePlanned;
  const ops = insertOps(l.part, index, values, clip.kind === "item" ? clip.parts : clip.kind === "items" ? clip.parts : undefined);
  const planned = run(file, src, ops, { path: `${l.part}.${index + values.length - 1}` });
  if (!planned.ok || clip.kind !== "items" || values.length < 2) return planned;
  return { ...planned, many: values.map((_, i) => `${l.part}.${index + i}`) };
}

function pasteIntoText(file: string, src: string, doc: SlideDoc, path: string, clip: Exclude<Clip, { kind: "slide" }>): PastePlanned {
  const s = stringAt(doc, src, path);
  if (!("form" in s)) {
    const why = whyAt(doc, path);
    return refuse(why ? "code" : "invalid", why ?? CLIP_WORDS.notHere) as PastePlanned;
  }
  const lines = clip.kind === "item" ? [itemText(clip.value)].filter(Boolean) : clip.kind === "items" ? clip.values.map(itemText).filter(Boolean) : clip.lines;
  if (lines.length === 0) return refuse("invalid", CLIP_WORDS.nothing) as PastePlanned;
  const one = oneLine(path, lines);
  const len = plainLength(s.value);
  const ops: Op[] = [{ op: "text", path, from: 0, to: len, markup: one.markup }];
  return run(file, src, ops, { path }, one.words ?? `${capital(partNoun(path))} is replaced. Undo brings it back.`);
}

/** Plan Duplicate on the part at `path`: its item copied from the file itself (its
 *  value and its own overrides), put in right after it. */
export function planDuplicate(file: string, src: string, path: string): PastePlanned {
  if (typeof path === "string" && LAYER_PATH.test(path)) {
    const clip = copyClip(file, src, path);
    if ("why" in clip) return refuse("invalid", clip.why) as PastePlanned;
    return planPaste(file, src, path, clip);
  }
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", CLIP_WORDS.notLayout) as PastePlanned;
  const ls = listState(doc, path);
  if (!ls || ls.index === null) return refuse("invalid", PASTE_WORDS.duplicate) as PastePlanned;
  const item = `${ls.list}.${ls.index}`;
  const clip = copyClip(file, src, item);
  if ("why" in clip) return refuse("invalid", clip.why) as PastePlanned;
  return pasteIntoList(file, src, doc, { ...ls, piece: false }, clip as Exclude<Clip, { kind: "slide" }>);
}

/** The ops of a paste while typing, on the file as the typing leaves it: the lines go in
 *  over [a, b) of the text at `path` with their marks, and the caret goes after them;
 *  several lines in a bullet go in as bullets of their own after it (the selected words
 *  taken out first; a bullet left blank is replaced by the first line), the last one
 *  selected with the caret at its end. A text that takes one line gets them joined. */
export function planPasteTyping(file: string, src: string, path: string, a: number, b: number, lines: readonly string[]): PastePlanned {
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", CLIP_WORDS.notLayout) as PastePlanned;
  const s = stringAt(doc, src, path);
  if (!("form" in s)) return refuse(s.code === "code" ? "code" : "invalid", s.words) as PastePlanned;
  const len = plainLength(s.value);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < a || b > len || lines.length === 0) return refuse("invalid", CLIP_WORDS.nothing) as PastePlanned;
  const ls = listState(doc, path);
  const item = ls && ls.index !== null && !ls.piece && !ls.why ? ls : null;
  if (lines.length === 1 || !item) {
    const one = oneLine(path, lines);
    const at = a + plainLength(one.markup);
    const parts = splitRich(s.value, a);
    const rest = parts ? splitRich(parts[1], b - a) : null;
    const expect = parts && rest ? plainOf(parts[0]) + plainOf(one.markup) + plainOf(rest[1]) : "";
    return run(file, src, [{ op: "text", path, from: a, to: b, markup: one.markup }], { path, text: { from: at, to: at, expect } }, one.words);
  }
  const l = nodeAt(doc, item.list)?.list;
  if (!l) return refuse("unknown", CLIP_WORDS.select) as PastePlanned;
  const values = lines.map((x) => cleanItem(l, x));
  if (values.some((v) => v === null)) return refuse("invalid", CLIP_WORDS.nothing) as PastePlanned;
  const before = splitRich(s.value, a);
  const after = before ? splitRich(before[1], b - a) : null;
  const left = before && after ? plainOf(before[0]) + plainOf(after[1]) : null;
  const blank = left !== null && left.trim() === "";
  const adds = blank ? values.length - 1 : values.length;
  if (l.count + adds > l.max) return refuse("bounds", boundWords(l, adds)) as PastePlanned;
  const ops: Op[] = blank ? [{ op: "text", path, from: 0, to: len, markup: values[0] as string }] : b > a ? [{ op: "text", path, from: a, to: b, markup: "" }] : [];
  const rest = blank ? values.slice(1) : values;
  ops.push(...insertOps(l.part, item.index! + 1, rest));
  const last = `${l.part}.${item.index! + rest.length}`;
  const lastText = plainOf(lines[lines.length - 1]!);
  return run(file, src, ops, { path: last, text: { from: lastText.length, to: lastText.length, expect: lastText } });
}
