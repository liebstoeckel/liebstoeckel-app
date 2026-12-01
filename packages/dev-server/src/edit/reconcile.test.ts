import { describe, expect, test } from "bun:test";
import { entryAfterSave, entryFromStamp, openedRange, rebaseText, reconcileText, refusedKeyAction, typedOver, type ReconcileInput, type StampEntry, type TextView } from "./reconcile";
import { followChange } from "./selection";

const view = (base: string, extra: Partial<TextView> = {}): TextView => ({ base, mine: base, theirs: null, dom: base, slide: null, drawn: base, nbsp: false, ...extra });
const run = (input: Partial<ReconcileInput> & { view: TextView; now: string }) => reconcileText({ wrote: false, mode: "decide", sent: null, inflight: false, caret: [], ...input }, followChange, rebaseText);

describe("reconcileText", () => {
  test("another editor's words before the caret, nothing unsaved: the text is theirs now and the caret moves on", () => {
    const v = view("Train the team XY");
    const r = run({ view: v, now: "Bt Train the team XY", wrote: true, caret: [17] });
    expect(r.kind).toBe("adopt");
    expect(r.view).toMatchObject({ base: "Bt Train the team XY", mine: "Bt Train the team XY", dom: "Bt Train the team XY", slide: null });
    expect(r.write).toBeNull();
    expect(r.caret).toEqual([20]);
    expect(r.inside).toEqual([false]);
  });

  test("a redraw the observer never acted on is still decided: the node differs from what the page last saw", () => {
    const v = view("Train XY");
    // No record says the slide wrote (a dropped batch); the node shows another text.
    const r = run({ view: v, now: "Bt Train XY", caret: [8] });
    expect(r.kind).toBe("adopt");
    expect(r.caret).toEqual([11]);
  });

  test("keep: a list key on its way, the node keeps the slide's text and only the caret follows", () => {
    const v = view("Train XY");
    const r = run({ view: v, now: "Bt Train XY", wrote: true, mode: "keep", caret: [8, 8] });
    expect(r.kind).toBe("held");
    expect(r.write).toBeNull();
    expect(r.caret).toEqual([11, 11]);
    expect(r.view).toMatchObject({ base: "Train XY", mine: "Train XY", dom: "Bt Train XY", slide: "Bt Train XY" });
    // The answer (a refusal) decides it later: the node is as the page last saw it, the
    // slide's text waits in the view.
    const d = run({ view: r.view, now: "Bt Train XY", caret: [11] });
    expect(d.kind).toBe("adopt");
    expect(d.view).toMatchObject({ base: "Bt Train XY", mine: "Bt Train XY", slide: null });
    expect(d.caret).toEqual([11]);
  });

  test("keep with nothing new: nothing changes", () => {
    const v = view("Train");
    expect(run({ view: v, now: "Train", mode: "keep", caret: [3] })).toMatchObject({ kind: "same", write: null, caret: [3] });
  });

  test("keep while the slide draws the person's own text: nothing waits", () => {
    const v = view("Train", { mine: "Train X", dom: "Train X" });
    expect(run({ view: v, now: "Train X", wrote: true, mode: "keep" }).view.slide).toBeNull();
  });

  test("the saved text drawn with plain spaces where the browser keeps a no-break one: the person's stays", () => {
    const v = view("A", { mine: "A ", dom: "A " });
    const r = run({ view: v, now: "A ", wrote: true, caret: [2] });
    expect(r.kind).toBe("same");
    expect(r.write).toBe("A ");
    expect(r.caret).toEqual([2]);
  });

  test("an echo of the base or of the save on its way puts the person's text back", () => {
    const v = view("Train", { mine: "Train XYZ", dom: "Train XYZ" });
    expect(run({ view: v, now: "Train", wrote: true, caret: [9] })).toMatchObject({ kind: "ours", write: "Train XYZ", caret: [9] });
    expect(run({ view: v, now: "Train XY", wrote: true, sent: "Train XY", inflight: true, caret: [9] })).toMatchObject({ kind: "ours", write: "Train XYZ", caret: [9] });
  });

  test("another editor's text known already is not news", () => {
    const v = view("Train", { mine: "Train X", dom: "Train X", theirs: "Bt Train" });
    expect(run({ view: v, now: "Bt Train", wrote: true })).toMatchObject({ kind: "known", write: "Train X" });
  });

  test("hold: a save on its way, another editor's text waits for its answer with the person's text shown", () => {
    const v = view("Train", { mine: "Train X", dom: "Train X" });
    const r = run({ view: v, now: "Bt Train", wrote: true, sent: "Train X", inflight: true, caret: [7] });
    expect(r).toMatchObject({ kind: "held", write: "Train X", caret: [7] });
    expect(r.view.slide).toBe("Bt Train");
    // The answer: refused (the file had their words). Caught up: their change goes under the typing.
    const d = run({ view: r.view, now: "Train X", mode: "rebase", caret: [7] });
    expect(d).toMatchObject({ kind: "rebased", write: "Bt Train X", caret: [10] });
    expect(d.view).toMatchObject({ base: "Bt Train", mine: "Bt Train X", theirs: null, slide: null });
  });

  test("refused before the slide draws the other editor's change: nothing is decided until it does, then it goes under the typing", () => {
    // The person's key and the save at Esc reached the editor after the other editor's
    // change, so the save is refused as behind its file before the slide drew that change.
    const v = view("Train the dispatch team XY", { mine: "Train the dispatch team XQ", dom: "Train the dispatch team XQ" });
    const refused = run({ view: v, now: "Train the dispatch team XQ", mode: "rebase", caret: [26] });
    expect(refused).toMatchObject({ kind: "same", write: null, caret: [26] });
    expect(refused.view).toMatchObject({ base: "Train the dispatch team XY", mine: "Train the dispatch team XQ", theirs: null, slide: null });
    // The slide draws it a moment later: the typing goes onto it, the caret after it.
    const drawn = run({ view: refused.view, now: "Bt Train the dispatch team XY", wrote: true, mode: "rebase", caret: [26] });
    expect(drawn).toMatchObject({ kind: "rebased", write: "Bt Train the dispatch team XQ", caret: [29] });
    expect(drawn.view).toMatchObject({ base: "Bt Train the dispatch team XY", mine: "Bt Train the dispatch team XQ", dom: "Bt Train the dispatch team XQ", theirs: null, slide: null });
  });

  test("held while the node shows a text the page never saw drawn: the next call decides it all the same", () => {
    // The redraw came in records the page did not act on (they were taken as the
    // person's input): no write is noted, but the node is not what the page last saw.
    const v = view("Train XY", { mine: "Train XQ", dom: "Train XQ" });
    const r = run({ view: v, now: "Bt Train XY", mode: "rebase", caret: [8] });
    expect(r).toMatchObject({ kind: "rebased", write: "Bt Train XQ", caret: [11] });
    // A save on its way instead: held with the slide's text noted, and decided by its answer.
    const h = run({ view: v, now: "Bt Train XY", sent: "Train XQ", inflight: true, caret: [8] });
    expect(h).toMatchObject({ kind: "held", write: "Train XQ", caret: [8] });
    expect(h.view.slide).toBe("Bt Train XY");
    const d = run({ view: h.view, now: "Train XQ", mode: "rebase", caret: [8] });
    expect(d).toMatchObject({ kind: "rebased", write: "Bt Train XQ", caret: [11] });
  });

  test("unsaved typing and another editor's text: kept apart, nothing saved over it", () => {
    const v = view("Begin here", { mine: "Begin here XY", dom: "Begin here XY" });
    const r = run({ view: v, now: "Start Begin here", wrote: true, caret: [13] });
    expect(r).toMatchObject({ kind: "theirs", write: "Begin here XY", caret: [13] });
    expect(r.view).toMatchObject({ base: "Begin here", mine: "Begin here XY", theirs: "Start Begin here" });
  });

  test("rebase on words the person changed too: kept apart (the notice)", () => {
    const v = view("Train the team", { mine: "Train our team", dom: "Train our team" });
    const r = run({ view: v, now: "Train a team", wrote: true, mode: "rebase" });
    expect(r.kind).toBe("theirs");
    expect(r.view.theirs).toBe("Train a team");
  });

  test("the caret inside words the other editor replaced is said", () => {
    const v = view("Train the dispatch team");
    const r = run({ view: v, now: "Train the new team", wrote: true, caret: [12, 23, 2] });
    expect(r.kind).toBe("adopt");
    expect(r.inside).toEqual([true, false, false]);
    expect(r.caret).toEqual([13, 18, 2]);
  });

  test("the no-break spaces of a text that has them stay its own", () => {
    const v = view("a b", { nbsp: true });
    const r = run({ view: v, now: "a b c", wrote: true });
    expect(r.kind).toBe("adopt");
    expect(r.view.base).toBe("a b c");
  });
});

describe("typedOver", () => {
  test("typing with nothing waiting is the person's text", () => {
    expect(typedOver(view("Train"), "TrainX", followChange)).toMatchObject({ mine: "TrainX", dom: "TrainX", base: "Train" });
  });

  test("a composition over a redraw it was composed on: the redraw is the base, the composition on it", () => {
    const kept = run({ view: view("Train"), now: "Bt Train", wrote: true, mode: "keep" }).view;
    const v = typedOver(kept, "Bt Trainあ", followChange);
    expect(v).toMatchObject({ base: "Bt Train", mine: "Bt Trainあ", slide: null });
    // Nothing more to decide: the text is the person's, to be saved on the new base.
    expect(run({ view: v, now: "Bt Trainあ" }).kind).toBe("same");
  });

  test("a composition over a redraw with typing unsaved: the composition goes onto the person's text, their text kept apart", () => {
    const kept = run({ view: view("Train", { mine: "Train X", dom: "Train X" }), now: "Bt Train", wrote: true, mode: "keep" }).view;
    const v = typedOver(kept, "Bt Trainあ", followChange);
    expect(v.mine).toBe("Train Xあ");
    const d = run({ view: v, now: "Bt Trainあ" });
    expect(d).toMatchObject({ kind: "theirs", write: "Train Xあ" });
    expect(d.view.theirs).toBe("Bt Train");
  });
});

describe("rebaseText", () => {
  test("changes apart merge, in either order", () => {
    expect(rebaseText("Train the team", "Train the team XY", "Bt Train the team")).toBe("Bt Train the team XY");
    expect(rebaseText("Train the team", "Bt Train the team", "Train the team XY")).toBe("Bt Train the team XY");
  });
  test("changes on the same words, or meeting at one place, do not", () => {
    expect(rebaseText("Train the team", "Train our team", "Train a team")).toBeNull();
    expect(rebaseText("ab", "aXb", "aYb")).toBeNull();
  });
  test("one side unchanged is the other", () => {
    expect(rebaseText("a", "a", "b")).toBe("b");
    expect(rebaseText("a", "b", "a")).toBe("b");
    expect(rebaseText("a", "b", "b")).toBe("b");
  });
});

describe("stamps", () => {
  const e = (from: number, to: number, exact = false): StampEntry => ({ file: "slides/01.mdx", from, to, exact });

  test("a fresh stamp of the base is the entry now, also while a save is on its way", () => {
    expect(entryFromStamp({ entry: e(10, 15), next: null }, e(14, 19), "Hello", "Hello", "Hello X", false)).toEqual({ entry: e(14, 19), next: null });
    expect(entryFromStamp({ entry: e(10, 15, true), next: null }, e(14, 99, true), "Hello", "Hello", null, false).entry).toEqual(e(14, 19, true));
  });
  test("a fresh stamp of the save on its way waits for its answer; another text's stamp changes nothing", () => {
    expect(entryFromStamp({ entry: e(10, 15), next: null }, e(14, 21), "Hello X", "Hello", "Hello X", false)).toEqual({ entry: e(10, 15), next: e(14, 21) });
    expect(entryFromStamp({ entry: e(10, 15), next: null }, e(14, 21), "Bt Hello", "Hello", "Hello X", false)).toEqual({ entry: e(10, 15), next: null });
  });

  test("an answered save moves the entry it was planned on, and that move goes onto a fresher entry", () => {
    // Planned at [10, 15): the text grew by 2.
    expect(entryAfterSave(e(10, 15), e(10, 15), [[10, 15, 7]], true, null, "Hello X")).toEqual(e(10, 17));
    // Another editor typed 4 characters earlier in the file while the save was on its
    // way, and the slide drew it (the fresh stamp of the base): their 4 and the save's 2.
    expect(entryAfterSave(e(14, 19), e(10, 15), [[10, 15, 7]], true, null, "Hello X")).toEqual(e(14, 21));
    // A save of another text before it moves it; one after it does not.
    expect(entryAfterSave(e(30, 35), e(30, 35), [[10, 15, 9]], false, null, "abcde")).toEqual(e(34, 39));
    expect(entryAfterSave(e(30, 35), e(30, 35), [[40, 45, 9]], false, null, "abcde")).toEqual(e(30, 35));
    // The slide drew the save already: its stamp is the entry.
    expect(entryAfterSave(e(10, 15), e(10, 15), [[10, 15, 7]], true, e(14, 21), "Hello X")).toEqual(e(14, 21));
  });
});

describe("refusedKeyAction", () => {
  test("replay presses the key again unless the caret was inside replaced words", () => {
    expect(refusedKeyAction("replay", false)).toEqual({ press: true, why: null });
    expect(refusedKeyAction("replay", true)).toEqual({ press: false, why: "key" });
  });
  test("again never presses it again", () => {
    expect(refusedKeyAction("again", false)).toEqual({ press: false, why: "again" });
  });
});

describe("in the page", () => {
  test("the functions run from their source alone", () => {
    const f = new Function(`return [${reconcileText.toString()}, ${rebaseText.toString()}, ${followChange.toString()}, ${typedOver.toString()}, ${entryFromStamp.toString()}, ${entryAfterSave.toString()}, ${refusedKeyAction.toString()}]`)() as [typeof reconcileText, typeof rebaseText, typeof followChange, typeof typedOver, typeof entryFromStamp, typeof entryAfterSave, typeof refusedKeyAction];
    const [rec, reb, fol, typ] = f;
    const r = rec({ view: view("Train XY"), now: "Bt Train XY", wrote: true, mode: "decide", sent: null, inflight: false, caret: [8] }, fol, reb);
    expect(r.caret).toEqual([11]);
    expect(typ(view("a"), "ab", fol).mine).toBe("ab");
  });
});

describe("openedRange", () => {
  // A list key (Tab) was applied: the editor asks the page to open the detail line it made,
  // the caret at 26, after the person's " XY". Another editor puts "Bt " before the words.
  const before = "Train the dispatch team XY";
  const after = "Bt Train the dispatch team XY";
  const opened = (o: { range: { a: number; f: number }; shown: string }, now: string) => openedRange(o, now, followChange);

  test("the other editor's words drawn before the page asked: the place was taken in their text already", () => {
    expect(opened({ range: { a: 29, f: 29 }, shown: after }, after)).toEqual({ a: 29, f: 29 });
  });

  test("drawn between the ask and the editor's answer: the caret follows them", () => {
    expect(opened({ range: { a: 26, f: 26 }, shown: before }, after)).toEqual({ a: 29, f: 29 });
  });

  test("the ask refused (the editor's file had their change) and made again once the slide drew it: the caret follows them", () => {
    // The ask made again keeps the text its place was taken in.
    const first = { range: { a: 26, f: 26 }, shown: before };
    expect(opened(first, after)).toEqual({ a: 29, f: 29 });
    // Taken as if the place were in the text the ask is made again on, the caret would
    // stay at 26, inside the person's own words ("...teamQ XY" once a letter is typed).
    expect(opened({ range: first.range, shown: after }, after)).toEqual({ a: 26, f: 26 });
  });

  test("refused again while the other editor went on typing: followed from the first text to the last", () => {
    const first = { range: { a: 26, f: 26 }, shown: before };
    expect(opened(first, "Bt30 Train the dispatch team XY")).toEqual({ a: 31, f: 31 });
  });

  test("the other editor's words after the place: it stays (a join's caret, their words at the end)", () => {
    expect(opened({ range: { a: 4, f: 4 }, shown: "LeadTrain the dispatch team XY" }, "LeadTrain the dispatch team XY now")).toEqual({ a: 4, f: 4 });
  });

  test("selected words move with the text; a place past a shorter text ends at its end", () => {
    expect(opened({ range: { a: 6, f: 9 }, shown: before }, after)).toEqual({ a: 9, f: 12 });
    expect(opened({ range: { a: 26, f: 26 }, shown: before }, "Train")).toEqual({ a: 5, f: 5 });
  });
});
