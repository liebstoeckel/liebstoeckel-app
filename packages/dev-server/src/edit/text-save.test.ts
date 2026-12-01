// The editors' shared rules for a save from the text being typed in.
import { describe, expect, test } from "bun:test";
import { readFrameEdit, type FrameEditMessage } from "./messages";
import { SAVE_WORDS, conflictOf, decideTextSave, skipText, staleText, type PendingText } from "./text-save";
import type { EditCommit, PlanContext } from "./plan";

type Save = Extract<FrameEditMessage, { type: "edit-text"; phase: "save" }>;
const rich = (original: string, now: string): EditCommit => ({ changes: [{ target: { kind: "rich", original, nth: 0, of: 1, part: "bullets.0" }, now }] });
const save = (commit: EditCommit, sel?: Save["sel"]): Save => ({ type: "edit-text", phase: "save", seq: 7, session: 3, slide: 0, commit, ...(sel ? { sel } : {}) });
const allowed = { id: 3, marks: true, list: true };
const bold: PendingText = { keep: 5, action: { wrap: { kind: "format", format: "bold" } }, range: { from: 5, to: 9 } };

describe("a save from the page", () => {
  test("the typing alone is planned as it came", () => {
    const out = decideTextSave({ save: save(rich("Hire four riders", "Hire four riders now")), allowed, pending: null, conflict: null });
    expect(out.decision).toEqual({ kind: "plan", commit: rich("Hire four riders", "Hire four riders now"), mark: false, again: null });
  });

  test("a save for another text, or none allowed, is refused without words", () => {
    expect(decideTextSave({ save: save(rich("a", "b")), allowed: null, pending: null, conflict: null }).decision).toEqual({ kind: "refuse", code: "invalid", words: null });
    expect(decideTextSave({ save: save(rich("a", "b")), allowed: { ...allowed, id: 4 }, pending: null, conflict: null }).decision.kind).toBe("refuse");
  });

  test("the answer to the editor's request for a mark carries it, once", () => {
    const out = decideTextSave({ save: save(rich("Hire four riders", "Hire four riders"), { for: 5, a: 5, b: 9 }), allowed, pending: bold, conflict: null });
    expect(out.pending).toBeNull();
    expect(out.decision).toMatchObject({ kind: "plan", mark: true, commit: { op: { op: "wrap", a: 5, b: 9 } } });
    // Another request's save does not answer this one.
    const other = decideTextSave({ save: save(rich("Hire four riders", "Hire four riders"), { for: 4, a: 5, b: 9 }), allowed, pending: bold, conflict: null });
    expect(other.pending).toBe(bold);
    expect(other.decision).toMatchObject({ kind: "plan", mark: false });
  });

  test("a selection the slide's rebuild widened to all of the text is never marked: the typing is saved, the person asked to select again", () => {
    const out = decideTextSave({ save: save(rich("Hire four riders", "Hire four riders x"), { for: 5, a: 0, b: 18 }), allowed, pending: bold, conflict: null });
    expect(out.decision).toEqual({ kind: "plan", commit: rich("Hire four riders", "Hire four riders x"), mark: false, again: null, say: SAVE_WORDS.moved });
    // All of it selected when the editor asked too: all of it is marked.
    const all = decideTextSave({ save: save(rich("Hire four riders", "Hire four riders"), { for: 5, a: 0, b: 16 }), allowed, pending: { ...bold, range: { from: 0, to: 16 } }, conflict: null });
    expect(all.decision).toMatchObject({ kind: "plan", mark: true });
  });

  test("a mark on words with none selected is said, never silently dropped", () => {
    const out = decideTextSave({ save: save(rich("Hire four riders", "Hire four riders"), { for: 5, a: 3, b: 3 }), allowed, pending: { ...bold, range: { from: 3, to: 3 } }, conflict: null });
    expect(out.decision).toMatchObject({ mark: false, say: SAVE_WORDS.noWords });
  });

  test("a text that takes no marks refuses the mark with words", () => {
    const out = decideTextSave({ save: save(rich("a b", "a b"), { for: 5, a: 0, b: 1 }), allowed: { ...allowed, marks: false }, pending: bold, conflict: null });
    expect(out.decision).toEqual({ kind: "refuse", code: "invalid", words: SAVE_WORDS.noMarks });
  });

  test("a list key only in a text that takes them", () => {
    const keyed = { ...rich("One", "One"), list: { key: "indent" as const, at: 3 } };
    expect(decideTextSave({ save: save(keyed), allowed: { ...allowed, list: false }, pending: null, conflict: null }).decision.kind).toBe("refuse");
    expect(decideTextSave({ save: save(keyed), allowed, pending: null, conflict: null }).decision.kind).toBe("plan");
  });
});

describe("someone else's change while the person typed", () => {
  const conflict = { session: 3, theirs: "Start Begin here", typed: "Begin here XY" };

  test("no save of that text is planned until the person chose", () => {
    const out = decideTextSave({ save: save(rich("Begin here", "Begin here XY")), allowed, pending: null, conflict });
    expect(out.decision).toEqual({ kind: "refuse", code: "stale", words: null });
    expect(out.conflict).toBe(conflict);
  });

  test("Use my text: the one save the person asked for goes, then the choice is done; never with a list key or a mark", () => {
    const mine = { ...conflict, mine: true };
    expect(decideTextSave({ save: save({ ...rich("Start Begin here", "Begin here XY"), list: { key: "split", at: 2 } }), allowed, pending: null, conflict: mine }).decision.kind).toBe("refuse");
    const out = decideTextSave({ save: save(rich("Start Begin here", "Begin here XY")), allowed, pending: null, conflict: mine });
    expect(out.decision.kind).toBe("plan");
    expect(out.conflict).toBeNull();
  });

  test("the page's notice becomes the conflict to keep; other notices do not", () => {
    const m = readFrameEdit({ source: "p", type: "edit-text", phase: "miss", slide: 0, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100, why: "changed", session: 3, theirs: "Start Begin here", text: "Begin here XY" }, "p");
    expect(m && m.type === "edit-text" && m.phase === "miss" ? conflictOf(m) : null).toEqual(conflict);
    const mixed = readFrameEdit({ source: "p", type: "edit-text", phase: "miss", slide: 0, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100, why: "mixed" }, "p");
    expect(mixed && mixed.type === "edit-text" && mixed.phase === "miss" ? conflictOf(mixed) : "x").toBeNull();
  });
});

describe("the page could not send the text for a mark", () => {
  test("the request waited for goes, with why; another is left", () => {
    const m = readFrameEdit({ source: "p", type: "edit-text", phase: "skip", session: 3, for: 5, why: "changed" }, "p");
    if (!m || m.type !== "edit-text" || m.phase !== "skip") throw new Error("not read");
    expect(skipText(m, bold)).toEqual({ pending: null, words: SAVE_WORDS.conflict });
    expect(skipText({ ...m, for: 4 }, bold)).toEqual({ pending: bold, words: null });
    expect(readFrameEdit({ source: "p", type: "edit-text", phase: "skip", session: 3, for: 5, why: "nope" }, "p")).toBeNull();
  });
});

describe("the replaced stretch on the wire", () => {
  const msg = (range: unknown, kind = "rich") => ({ source: "p", type: "edit-text", phase: "save", seq: 1, session: 3, slide: 0, commit: { changes: [{ target: kind === "rich" ? { kind, original: "Hire four riders", nth: 0, of: 1 } : { kind, original: "Hire four riders", nth: 0, of: 1 }, now: "Hire five riders", range }] } });
  const rangeOf = (d: unknown) => {
    const m = readFrameEdit(d, "p");
    return m && m.type === "edit-text" && m.phase === "save" ? (m.commit.changes[0]?.range ?? null) : "unread";
  };

  test("a layout text's range is read whole and in order", () => {
    expect(rangeOf(msg({ from: 0, to: 16 }))).toEqual({ from: 0, to: 16 });
  });

  test("a range that is not whole, in order and inside the text it starts from is left out, the save kept", () => {
    for (const r of [{ from: 3, to: 1 }, { from: 0, to: 17 }, { from: -1, to: 2 }, { from: 0.5, to: 2 }, "0-3", { from: 1 }]) expect(rangeOf(msg(r))).toBeNull();
  });

  test("only a layout text's: a literal's range is dropped", () => {
    expect(rangeOf(msg({ from: 0, to: 16 }, "literal"))).toBeNull();
  });
});

describe("a save refused as behind its file", () => {
  const FILE = "slides/02.tsx";
  const src = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default function S() {\n  return <BulletsSlide title="Plan" bullets={["Bt **Train** the team", { text: "Two", detail: "Line" }]} />;\n}\n`;
  const ctx: PlanContext = { read: (f) => (f === FILE ? src : null), slide: { file: FILE, uses: [] } };
  test("the text its part has in the file now, as the slide shows it", () => {
    expect(staleText(ctx, rich("Train the team", "Train the team X"))).toBe("Bt Train the team");
    const detail: EditCommit = { changes: [{ target: { kind: "rich", original: "Lin", nth: 0, of: 1, part: "bullets.1.detail" }, now: "Line" }] };
    expect(staleText(ctx, detail)).toBe("Line");
  });
  test("nothing for a text it cannot name (no part, an MDX text, a part the file lacks)", () => {
    expect(staleText(ctx, { changes: [{ target: { kind: "rich", original: "a", nth: 0, of: 1 }, now: "b" }] })).toBeUndefined();
    expect(staleText(ctx, { changes: [{ target: { kind: "stamp", file: FILE, from: 0, to: 1, exact: true, original: "a" }, now: "b" }] })).toBeUndefined();
    expect(staleText(ctx, { changes: [{ target: { kind: "rich", original: "a", nth: 0, of: 1, part: "bullets.7" }, now: "b" }] })).toBeUndefined();
  });
});
