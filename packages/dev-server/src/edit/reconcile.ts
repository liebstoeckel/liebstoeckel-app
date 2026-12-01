// What the page does with the slide's text for a text being typed in, whatever brought
// it: a redraw the observer saw, a save's answer, the end of a composition, a refusal.
// The page keeps, per text node, the text the source has (base), the person's (mine),
// another editor's that waits for the person (theirs), what the node showed when the
// page last looked (dom: the caret's offsets are in it), the slide's text not decided
// yet (slide) and the slide's last drawn text (drawn). Each call compares the node as it
// is now with that state, so a redraw the page did not act on at once (a list key or a
// save on its way, an input method composing) is decided on the next call; nothing
// depends on which batch of records carried it.
//
// These functions run in the page as their source (like followChange): no imports,
// nothing from the module around them, the helpers they need passed in.

/** One text node of the text being typed in, as the page keeps it. */
export interface TextView {
  /** The text the source has for it (as last saved or shown), with plain spaces
   *  unless the slide had no-break spaces of its own (`nbsp`). */
  base: string;
  /** The person's text, as the page shows it. */
  mine: string;
  /** Another editor's text, shown by the slide while the person had unsaved typing
   *  here: nothing is saved over it until the person chooses. */
  theirs: string | null;
  /** What the node showed when the page last looked: the caret's offsets are in it. */
  dom: string;
  /** A text the slide drew that is not decided yet (it came while a decision waited). */
  slide: string | null;
  /** The slide's last drawn text for the node (what its stamp, if any, describes). */
  drawn: string;
  nbsp: boolean;
}

/** How a call may act: `keep`, the node keeps what the slide drew and nothing is decided
 *  (a list key on its way, an input method composing: only the caret follows); `hold`,
 *  the person's text stays shown and the slide's waits for the save's answer; `decide`,
 *  the slide's text is the base, an echo, or another editor's; `rebase`, as decide, but
 *  another editor's change that leaves the person's typing alone is taken under it (the
 *  slide caught up after a refusal). */
export type ReconcileMode = "keep" | "hold" | "decide" | "rebase";

export interface ReconcileInput {
  view: TextView;
  /** The node's text now. */
  now: string;
  /** The slide wrote into the node since the page last looked (its own write, not the page's). */
  wrote: boolean;
  mode: ReconcileMode;
  /** The copy of this text in the save on its way (as typed), if any. */
  sent: string | null;
  /** A save is on its way for the text being typed in. */
  inflight: boolean;
  /** The caret's and the selection's offsets in the node, in `view.dom`. */
  caret: number[];
}

export interface Reconciled {
  /** What happened: nothing new; the slide's text noted for later; the slide's text is
   *  the text now; an echo of the person's own; another editor's text known already;
   *  another editor's text, kept apart; another editor's change taken under the typing. */
  kind: "same" | "held" | "adopt" | "ours" | "known" | "theirs" | "rebased";
  view: TextView;
  /** The text to put into the node (null: it stays as it is). */
  write: string | null;
  /** The caret's offsets in the node's text after the write. */
  caret: number[];
  /** Per offset: it was inside words the slide's change replaced (not before or after them). */
  inside: boolean[];
}

/** Decide the slide's text for one text node. `follow` maps an offset through a change
 *  (followChange); `rebase` merges two changes to one text (rebaseText). */
export function reconcileText(input: ReconcileInput, follow: (before: string, after: string, offset: number) => number, rebase: (base: string, a: string, b: string) => string | null): Reconciled {
  const v = input.view;
  const plain = (x: string) => (v.nbsp ? x : x.replace(/ /g, " "));
  const same = (a: string, b: string) => plain(a) === plain(b);
  const wrote = input.wrote || input.now !== v.dom;
  const x = wrote ? input.now : v.slide;
  const drawn = wrote ? input.now : v.drawn;
  const result = (kind: Reconciled["kind"], next: Omit<TextView, "dom" | "drawn" | "nbsp">, write: string | null): Reconciled => {
    const final = write ?? input.now;
    const from = v.dom;
    const max = Math.min(from.length, final.length);
    let head = 0;
    while (head < max && from.charCodeAt(head) === final.charCodeAt(head)) head++;
    let tail = 0;
    while (tail < max - head && from.charCodeAt(from.length - 1 - tail) === final.charCodeAt(final.length - 1 - tail)) tail++;
    return {
      kind,
      view: { ...next, dom: final, drawn, nbsp: v.nbsp },
      write: write !== null && write !== input.now ? write : null,
      caret: input.caret.map((o) => follow(from, final, o)),
      inside: input.caret.map((o) => from !== final && o > head && o < from.length - tail),
    };
  };
  const keep = { base: v.base, mine: v.mine, theirs: v.theirs };
  if (input.mode === "keep") {
    if (!wrote) return result("same", { ...keep, slide: v.slide }, null);
    return result("held", { ...keep, slide: same(input.now, v.mine) ? null : input.now }, null);
  }
  // The node shows the person's text again (the page wrote it back, or nothing came).
  if (x === null) return result("same", { ...keep, slide: null }, input.now === v.mine ? null : v.mine);
  if (same(x, v.mine)) {
    // The saved text came back with plain spaces where the browser keeps no-break ones
    // to show what was typed: the page keeps showing the person's.
    return result("same", { ...keep, slide: null }, v.mine);
  }
  const mine = plain(v.mine);
  // An echo of the person's own text: the base as it was, or the save on its way.
  if ((v.theirs === null && same(x, v.base)) || (input.sent !== null && same(x, input.sent))) return result("ours", { ...keep, slide: null }, v.mine);
  if (v.theirs !== null && same(x, v.theirs)) return result("known", { ...keep, slide: null }, v.mine);
  // A save on its way: its answer decides (the slide may be drawing a change older or
  // newer than it); the person's text stays shown meanwhile.
  if (input.inflight || input.mode === "hold") return result("held", { ...keep, slide: x }, v.mine);
  const unsaved = mine !== v.base && input.sent !== mine;
  const norm = v.nbsp ? x : x.replace(/ /g, " ");
  // Nothing of the person's is waiting here: the slide's text (an undo, someone else's
  // edit) is simply the text now.
  if (!unsaved && v.theirs === null) return result("adopt", { base: norm, mine: x, theirs: null, slide: null }, x);
  // The slide caught up with a change the editor refused the person's save for: a
  // change that leaves the person's typing alone goes under it, the typing on top.
  if (input.mode === "rebase" && v.theirs === null) {
    const merged = rebase(v.base, mine, norm);
    if (merged !== null) return result("rebased", { base: norm, mine: merged, theirs: null, slide: null }, merged);
  }
  return result("theirs", { base: v.base, mine: v.mine, theirs: norm, slide: null }, v.mine);
}

/** The person's input changed the node (a key, the end of a composition). When the slide
 *  drew a text the page had not decided yet and the node showed it (an input method
 *  composed over it), the input is the person's change to that text: with nothing of
 *  theirs unsaved, the slide's text is the base and the input on it; else the input goes
 *  into their own text at the same place (the slide's text still waits to be decided),
 *  or, where it touched the slide's change, the text is as the node shows it. */
export function typedOver(v: TextView, now: string, follow: (before: string, after: string, offset: number) => number): TextView {
  if (v.slide === null || v.dom !== v.slide) return { ...v, mine: now, dom: now };
  const x = v.slide;
  const norm = v.nbsp ? x : x.replace(/\u00a0/g, " ");
  const plain = v.nbsp ? v.mine : v.mine.replace(/\u00a0/g, " ");
  if (plain === v.base && v.theirs === null) return { ...v, base: norm, mine: now, dom: now, slide: null };
  const region = (a: string, b: string) => {
    const max = Math.min(a.length, b.length);
    let head = 0;
    while (head < max && a.charCodeAt(head) === b.charCodeAt(head)) head++;
    let tail = 0;
    while (tail < max - head && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++;
    return { from: head, to: a.length - tail, put: b.slice(head, b.length - tail) };
  };
  // The slide's change (from the base) and the input (on the slide's text).
  const theirs = region(v.base, norm);
  const input = region(x, now);
  const theirsTo = theirs.from + theirs.put.length;
  if (!(input.to < theirs.from || input.from > theirsTo)) return { ...v, mine: now, dom: now };
  // Into the person's text, a place where they inserted words is after them: they were
  // typing there, the caret after what they typed.
  const intoMine = (o: number) => {
    const r = region(v.base, v.mine);
    if (o >= r.to) return o + v.mine.length - v.base.length;
    return o <= r.from ? o : r.from + r.put.length;
  };
  const at = (o: number) => intoMine(follow(x, v.base, o));
  const from = at(input.from);
  const to = Math.max(from, at(input.to));
  return { ...v, mine: v.mine.slice(0, from) + input.put + v.mine.slice(to), dom: now };
}

/** Two changes made to one text, merged: null when they touch the same characters (or
 *  meet at one place, where their order is not known). */
export function rebaseText(base: string, a: string, b: string): string | null {
  const region = (to: string) => {
    const max = Math.min(base.length, to.length);
    let head = 0;
    while (head < max && base.charCodeAt(head) === to.charCodeAt(head)) head++;
    let tail = 0;
    while (tail < max - head && base.charCodeAt(base.length - 1 - tail) === to.charCodeAt(to.length - 1 - tail)) tail++;
    return { from: head, to: base.length - tail, put: to.slice(head, to.length - tail) };
  };
  if (a === base) return b;
  if (b === base || a === b) return a;
  const ra = region(a);
  const rb = region(b);
  const [first, second] = ra.from <= rb.from ? [ra, rb] : [rb, ra];
  if (first.to >= second.from) return null;
  return base.slice(0, first.from) + first.put + base.slice(first.to, second.from) + second.put + base.slice(second.to);
}

/** Where an MDX text is in its file (the page's stamp). */
export interface StampEntry {
  file: string;
  from: number;
  to: number;
  exact: boolean;
}

/** A fresh stamp for a text node, drawn for the slide's text `drawn`: the entry the next
 *  save starts from when it stamps the base (also while a save is on its way: it is the
 *  file as the slide draws it now, with every other editor's change before it); kept as
 *  `next` when it stamps the save on its way, for when that save is answered. */
export function entryFromStamp(cur: { entry: StampEntry | null; next: StampEntry | null }, stamp: StampEntry, drawn: string, base: string, sent: string | null, nbsp: boolean): { entry: StampEntry | null; next: StampEntry | null } {
  const plain = (x: string) => (nbsp ? x : x.replace(/ /g, " "));
  if (plain(drawn) === base) return { entry: stamp.exact ? { ...stamp, to: stamp.from + base.length } : stamp, next: cur.next };
  if (sent !== null && plain(drawn) === sent) return { entry: cur.entry, next: stamp };
  return cur;
}

/** A text node's entry once a save is answered: the stamp of the saved text when the slide
 *  drew it already (`next`), else the entry moved as the save moved the file. The shifts
 *  are where the save was planned (the entry it was sent with, `sentWith`); the entry now
 *  may be newer (a fresh stamp drawn meanwhile), so what moves it is applied to it. `own`:
 *  the save changed this text. */
export function entryAfterSave(entry: StampEntry, sentWith: StampEntry, shifts: ReadonlyArray<readonly [number, number, number]>, own: boolean, next: StampEntry | null, base: string): StampEntry {
  if (next) return next.exact ? { ...next, to: next.from + base.length } : next;
  let dFrom = 0;
  let dTo = 0;
  for (const [sf, st, len] of shifts) {
    const delta = len - (st - sf);
    if (own && sf >= sentWith.from && st <= sentWith.to) dTo += delta;
    else if (sentWith.from >= st) {
      dFrom += delta;
      dTo += delta;
    }
  }
  return { ...entry, from: entry.from + dFrom, to: entry.to + dTo };
}

/** What a refused list key does once the page caught up with the change it was refused
 *  for. `replay`: pressed again once at the caret that followed the other editor's words,
 *  dropped with a line when the caret was inside words they replaced; `again`: never
 *  pressed again, a line asks for it. The keys typed after it are typed either way. */
export type RefusedKey = "replay" | "again";
export const REFUSED_KEY: RefusedKey = "replay";

/** Decide a refused list key: press it again, or drop it with the reason for the line. */
export function refusedKeyAction(policy: RefusedKey, inside: boolean): { press: boolean; why: "key" | "again" | null } {
  if (policy === "again") return { press: false, why: "again" };
  return inside ? { press: false, why: "key" } : { press: true, why: null };
}

/** A text the page asked the editor to open: where the caret or the selected words go,
 *  in the text the element showed when that place was taken (`shown`). */
export interface Opening {
  range: { a: number; f: number };
  shown: string;
}

/** Where the caret or the selected words go once the text opens, in the text the element
 *  shows now: followed from the text the place was taken in, so another editor's words
 *  drawn meanwhile move it on, whenever they came (before the editor answered, or
 *  between a refused ask and the ask again once the slide caught up). An ask made again
 *  keeps the Opening it was first made with; the text it is made again on is not the
 *  one its place was taken in. */
export function openedRange(o: Opening, now: string, follow: (before: string, after: string, offset: number) => number): { a: number; f: number } {
  const len = now.length;
  return { a: Math.min(follow(o.shown, now, o.range.a), len), f: Math.min(follow(o.shown, now, o.range.f), len) };
}
