// The list keys while a bullet's text is typed in: Enter cuts the bullet in two at
// the caret, Backspace at its start joins it to the bullet before (an empty one is
// simply taken out), Delete at its end joins the next one to it, Tab makes it the
// second line of the bullet above and Shift+Tab makes a second line a bullet of its
// own again. Up and Down at the text's first or last line go on to the text above or
// below in the same list (a bullet's second line counts as a text of its own). Each is planned on the document
// model against the file as it is (with what was typed already in it), in the file's
// own style, the `parts` overrides of the list renamed in the same change, and
// returns what to select next: the text to type in, the caret's place in it, and the
// text the page should find there once the slide is rebuilt. Marks stay on the
// characters they were on. Pure and browser-safe.

import { plainText, type LayoutList } from "@liebstoeckel/components/markup";
import type { Lit } from "../literal-value";
import { quoteString } from "../literal-value";
import { joinRich, splitRich } from "./text";
import type { Splice } from "../splice";
import { entrySplices, finish, fullWords, insertSplices, lastWords, listAt, listNode, partsSplices, quoteNear, removeSplices, type OpPlanned, type Rename } from "./ops";
import { nodeAt, readSlide, type SlideDoc } from "./read";

export type ListKey = "split" | "join" | "joinNext" | "indent" | "outdent" | "up" | "down";
export const LIST_KEYS: readonly ListKey[] = ["split", "join", "joinNext", "indent", "outdent", "up", "down"];
/** The keys that only move the caret to another text: they change nothing in the file
 *  (what was typed is saved with them). */
export const MOVE_KEYS: readonly ListKey[] = ["up", "down"];

/** What a text of a slide is among its lists: a bullet's own text, its second line, or
 *  (on an MDX slide) the text of an item of a list inside another item. */
export type ListText = "item" | "detail" | "nested";

export const KEY_WORDS = {
  noLine: "This slide's bullets have no second line.",
  first: "The first bullet has no bullet above it to go under.",
  aboveHasLine: "The bullet above already has a second line.",
  ownLine: "This bullet has a second line of its own, so it cannot become one.",
  bothLines: "Both bullets have a second line; delete one first.",
  notList: "Only a bullet's text takes these keys.",
} as const;

/** A list key's plan: the change, or why not in words. `quiet`: nothing to say (a key
 *  that does nothing there in any editor, Backspace at the start of the first bullet);
 *  `once`: say it the first time only. */
export type KeyPlanned = OpPlanned | { ok: false; code: "quiet"; words: null };

type StrLit = Extract<Lit, { kind: "string" }>;
type ObjLit = Extract<Lit, { kind: "object" }>;

/** A list whose items are texts (bullets), the place of a text in it, and whether
 *  it is the item's text or its second line. */
interface Place {
  list: LayoutList & { count: number };
  index: number;
  piece: "detail" | null;
}

function placeOf(doc: SlideDoc, path: string): Place | null {
  if (typeof path !== "string" || path.length > 60) return null;
  const m = /^(.+)\.(0|[1-9]\d?)(?:\.(detail))?$/.exec(path);
  if (!m) return null;
  const ln = listNode(doc, m[1]!);
  if (!ln || !ln.l.shorthand || ln.node.why) return null;
  const index = Number(m[2]);
  if (index >= ln.l.count) return null;
  const item = nodeAt(doc, `${m[1]}.${index}`);
  if (!item || item.kind !== "item" || item.why || !item.text) return null;
  if (m[3] && !ln.l.pieces.includes("detail")) return null;
  return { list: ln.l, index, piece: m[3] ? "detail" : null };
}

/** Whether the text at `path` (a path as the file names it) is a bullet's text or its
 *  second line, or neither. */
export function listTextAt(doc: SlideDoc, path: string): ListText | null {
  const p = placeOf(doc, path);
  if (!p) return null;
  if (p.piece) return nodeAt(doc, path)?.kind === "text" && nodeAt(doc, path)?.range ? "detail" : null;
  return "item";
}

/** The keys each kind of text takes. */
export function keyFits(key: ListKey, text: ListText): boolean {
  if (key === "up" || key === "down") return true;
  if (text === "nested") return true;
  return key === "outdent" ? text === "detail" : text === "item";
}

/** An item as the file writes it: its text, its second line, the object around them. */
interface Item {
  lit: Lit;
  text: StrLit;
  obj: ObjLit | null;
  detail: StrLit | null;
}

function itemOf(l: LayoutList, lit: Lit): Item | null {
  if (lit.kind === "string") return { lit, text: lit, obj: null, detail: null };
  if (lit.kind !== "object" || !l.shorthand) return null;
  const t = lit.entries.find((e) => e.key === l.shorthand)?.value;
  const d = lit.entries.find((e) => e.key === "detail")?.value;
  if (!t || t.kind !== "string") return null;
  if (d && d.kind !== "string") return null;
  return { lit, text: t, obj: lit, detail: d ?? null };
}

const q = (s: StrLit): '"' | "'" => (s.quote === "'" ? "'" : '"');

/** Splices that give an item a new text and/or second line (null: none any more), in
 *  its own style: a string that gets a second line becomes `{ text, detail }`, an
 *  object left with its text only becomes that string again. */
function itemSplices(src: string, it: Item, change: { text?: string; detail?: string | null }, quote: '"' | "'"): Splice[] {
  const textSrc = change.text === undefined ? src.slice(it.text.from, it.text.to) : quoteString(change.text, q(it.text));
  const whole = (insert: string): Splice[] => [{ from: it.lit.from, to: it.lit.to, expect: src.slice(it.lit.from, it.lit.to), insert }];
  if (!it.obj) {
    if (change.detail) return whole(`{ text: ${textSrc}, detail: ${quoteString(change.detail, quote)} }`);
    return change.text === undefined ? [] : whole(textSrc);
  }
  const out: Splice[] = [];
  if (change.detail === null && it.detail) {
    // Its second line goes: an object of a text and a second line becomes the text.
    if (it.obj.entries.length === 2) return whole(textSrc);
    const entries = it.obj.entries;
    const k = entries.findIndex((e) => e.value === it.detail);
    const next = entries[k + 1];
    const from = next ? entries[k]!.keyFrom : entries[k - 1]!.value.to;
    const to = next ? next.keyFrom : entries[k]!.value.to;
    out.push({ from, to, expect: src.slice(from, to), insert: "" });
  } else if (typeof change.detail === "string") {
    if (it.detail) out.push({ from: it.detail.from, to: it.detail.to, expect: src.slice(it.detail.from, it.detail.to), insert: quoteString(change.detail, q(it.detail)) });
    else out.push(...entrySplices(src, it.obj, "detail", quoteString(change.detail, quote)));
  }
  if (change.text !== undefined) out.push({ from: it.text.from, to: it.text.to, expect: src.slice(it.text.from, it.text.to), insert: textSrc });
  return out;
}

const plainLen = (v: string) => plainText(v).length;
const blank = (v: string) => plainText(v).trim() === "";

/** Plan a list key on the text at `path` (as the file names it: `bullets.2`,
 *  `left.bullets.0`, `bullets.2.detail`), the caret at `at` (UTF-16 units of the text
 *  as it shows). */
export function planListKey(file: string, src: string, path: string, key: ListKey, at: number): KeyPlanned {
  const refuse = (code: "not-layout" | "unknown" | "code" | "bounds" | "invalid", words: string, once = false): KeyPlanned => ({ ok: false, code, words, ...(once ? { once: true } : {}) });
  const doc = readSlide(file, src);
  if (!doc) return refuse("not-layout", KEY_WORDS.notList);
  const p = placeOf(doc, path);
  const kind = p ? listTextAt(doc, path) : null;
  if (!p || !kind || !LIST_KEYS.includes(key) || !keyFits(key, kind)) return refuse("invalid", KEY_WORDS.notList);
  const l = p.list;
  const listLit = listAt(doc, src, l);
  if (listLit.state !== "array") return refuse("code", listLit.state === "refused" ? listLit.words : KEY_WORDS.notList);
  const items = listLit.lit.items;
  const lists = doc.nodes.flatMap((n) => (n.kind === "list" && n.list ? [n.list] : []));
  const i = p.index;
  const it = itemOf(l, items[i]!);
  if (!it) return refuse("code", KEY_WORDS.notList);
  const quote = quoteNear(listLit.lit);
  const quiet: KeyPlanned = { ok: false, code: "quiet", words: null };

  if (key === "up" || key === "down") {
    // The texts of the list in reading order: each bullet, then its second line.
    const texts: Array<{ path: string; value: string }> = [];
    items.forEach((lit, k) => {
      const t = itemOf(l, lit);
      if (!t) return;
      texts.push({ path: `${l.part}.${k}`, value: t.text.value });
      if (t.detail && !blank(t.detail.value)) texts.push({ path: `${l.part}.${k}.detail`, value: t.detail.value });
    });
    const here = texts.findIndex((t) => t.path === (p.piece ? `${l.part}.${i}.detail` : `${l.part}.${i}`));
    const to = here < 0 ? undefined : texts[here + (key === "down" ? 1 : -1)];
    if (!to) return quiet;
    // Up ends at the end of the text above, Down starts at the start of the one below.
    const caret = key === "down" ? 0 : plainLen(to.value);
    return finish(src, [], { path: to.path, text: { from: caret, to: caret, expect: plainText(to.value) } });
  }
  if (key === "joinNext") {
    // Delete at the end of a bullet: the next one joins it, as Backspace at its start would.
    if (i + 1 >= l.count) return quiet;
    return planListKey(file, src, `${l.part}.${i + 1}`, "join", 0);
  }

  const parts = (rename: Rename) => partsSplices(doc, src, lists, (list, index, piece) => (list === l.part ? rename(list, index, piece) : { list, index }));
  const done = (splices: Splice[], rename: Rename, path: string, caret: number, expect: string): KeyPlanned => {
    const ps = parts(rename);
    if (!Array.isArray(ps)) return refuse("code", ps.words);
    return finish(src, [...splices, ...ps], { path, text: { from: caret, to: caret, expect: plainText(expect) } });
  };

  if (key === "split") {
    if (l.count >= l.max) return refuse("bounds", fullWords(l));
    const halves = splitRich(it.text.value, at);
    if (!halves) return refuse("invalid", KEY_WORDS.notList);
    const [a, b] = halves;
    // At the start of a text: an empty bullet goes in before it, and the text keeps
    // its second line and its look.
    if (blank(a) && !blank(b)) {
      return done(insertSplices(src, listLit.lit, i, quoteString("", quote)), (list, index) => ({ list, index: index >= i ? index + 1 : index }), `${l.part}.${i + 1}`, 0, it.text.value);
    }
    // Else the first half stays (with the second line and the look), the rest is a new
    // bullet after it.
    const splices = [...itemSplices(src, it, { text: a }, quote), ...insertSplices(src, listLit.lit, i + 1, quoteString(b, quote))];
    return done(splices, (list, index) => ({ list, index: index > i ? index + 1 : index }), `${l.part}.${i + 1}`, 0, b);
  }

  if (key === "join") {
    if (i === 0) return quiet;
    if (l.count <= l.min) return refuse("bounds", lastWords(l));
    const prev = itemOf(l, items[i - 1]!);
    if (!prev) return refuse("code", KEY_WORDS.notList);
    const moveLine = !!it.detail && !blank(it.detail.value);
    if (moveLine && prev.detail && !blank(prev.detail.value)) return refuse("invalid", KEY_WORDS.bothLines);
    const joined = joinRich(prev.text.value, it.text.value);
    if (joined === null) return refuse("invalid", KEY_WORDS.notList);
    const splices = [...itemSplices(src, prev, { text: joined, ...(moveLine ? { detail: it.detail!.value } : {}) }, quote), ...removeSplices(src, listLit.lit, i)];
    return done(
      splices,
      (list, index, piece) => (index < i ? { list, index } : index > i ? { list, index: index - 1 } : piece === "detail" && moveLine ? { list, index: i - 1 } : null),
      `${l.part}.${i - 1}`,
      plainLen(prev.text.value),
      joined,
    );
  }

  if (key === "indent") {
    if (!l.pieces.includes("detail")) return refuse("invalid", KEY_WORDS.noLine, true);
    if (i === 0) return refuse("invalid", KEY_WORDS.first);
    if (it.detail && !blank(it.detail.value)) return refuse("invalid", KEY_WORDS.ownLine);
    const prev = itemOf(l, items[i - 1]!);
    if (!prev) return refuse("code", KEY_WORDS.notList);
    if (prev.detail && !blank(prev.detail.value)) return refuse("invalid", KEY_WORDS.aboveHasLine);
    if (l.count <= l.min) return refuse("bounds", lastWords(l));
    const splices = [...itemSplices(src, prev, { detail: it.text.value }, quote), ...removeSplices(src, listLit.lit, i)];
    return done(
      splices,
      (list, index, piece) => (index < i ? { list, index } : index > i ? { list, index: index - 1 } : piece === null ? { list, index: i - 1, piece: "detail" } : null),
      `${l.part}.${i - 1}.detail`,
      at,
      it.text.value,
    );
  }

  // outdent: the second line becomes a bullet of its own after its bullet.
  if (!it.detail) return refuse("invalid", KEY_WORDS.notList);
  if (l.count >= l.max) return refuse("bounds", fullWords(l));
  const line = it.detail.value;
  const splices = [...itemSplices(src, it, { detail: null }, quote), ...insertSplices(src, listLit.lit, i + 1, quoteString(line, q(it.detail)))];
  return done(
    splices,
    (list, index, piece) => (index < i ? { list, index } : index > i ? { list, index: index + 1 } : piece === "detail" ? { list, index: i + 1, piece: null } : { list, index }),
    `${l.part}.${i + 1}`,
    at,
    line,
  );
}
