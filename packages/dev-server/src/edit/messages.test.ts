// The messages between a deck's page and its editor: the page sends what the person did
// (hit, key, text, drag, file) and two announcements; everything else it might send is
// dropped. A save never carries a mark: the editor decides marks (markCommit) from the
// text and the selection the page sent for its own request.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEXT_TONES } from "@liebstoeckel/components/markup";
import { clipMessage, readFrameEdit } from "./messages";
import { CLIP_LIMITS, clipFormats } from "./model";
import { markCommit, readRequest } from "./editor";
import type { BarAction } from "./messages";
import type { EditCommit, EditOp } from "./plan";

const S = "page";
const read = (d: Record<string, unknown>) => readFrameEdit({ source: S, ...d }, S);
const RECT = { rect: { x: 25, y: 50, w: 50, h: 25 }, vw: 100, vh: 100 };
const NO_MODS = { shift: false, alt: false, mod: false };

describe("hits", () => {
  test("a pick of a text, a part, a block and a chart, with the modifier keys", () => {
    expect(read({ type: "edit-hit", how: "pick", seq: 3, slide: 1, what: { kind: "part", part: "title" }, ...RECT, mods: { shift: true, mod: "yes" } })).toEqual({ type: "edit-hit", how: "pick", seq: 3, slide: 1, what: { kind: "part", part: "title" }, box: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, mods: { shift: true, alt: false, mod: false } });
    expect(read({ type: "edit-hit", how: "pick", seq: 1, slide: 0, what: { kind: "item", file: "slides/a.mdx", from: 4, to: 9, tag: "li" }, ...RECT })).toMatchObject({ what: { kind: "item", file: "slides/a.mdx", from: 4, to: 9, tag: "li" }, mods: NO_MODS });
    expect(read({ type: "edit-hit", how: "pick", seq: 1, slide: 0, what: { kind: "sized", width: 640, height: 360, nth: 0, of: 1 }, ...RECT })).toMatchObject({ what: { kind: "sized", width: 640, height: 360, nth: 0, of: 1 } });
    expect(read({ type: "edit-hit", how: "pick", seq: 1, slide: 0, what: { kind: "text", target: { kind: "rich", original: "Hi", nth: 0, of: 1, part: "title" } }, ...RECT })).toMatchObject({ what: { kind: "text", target: { kind: "rich", part: "title" } } });
  });
  test("let go and a right click", () => {
    expect(read({ type: "edit-hit", how: "none", seq: 2, slide: 0, of: "part" })).toEqual({ type: "edit-hit", how: "none", seq: 2, slide: 0, of: "part" });
    expect(read({ type: "edit-hit", how: "none", seq: 2, slide: 0, of: "chart" })).toBeNull();
    // A double click on the picked chart: only which slide, nothing the page could name.
    expect(read({ type: "edit-hit", how: "open", seq: 3, slide: 1, what: { kind: "part", part: "x" } })).toEqual({ type: "edit-hit", how: "open", seq: 3, slide: 1 });
    expect(read({ type: "edit-hit", how: "open", slide: 1 })).toBeNull();
    expect(read({ type: "edit-hit", how: "context", slide: 0, rect: { x: 50, y: 25, w: 0, h: 0 }, vw: 100, vh: 100, mods: { alt: true } })).toEqual({ type: "edit-hit", how: "context", slide: 0, at: { x: 0.5, y: 0.25 }, mods: { shift: false, alt: true, mod: false } });
  });
  test("hostile hits are refused", () => {
    const bad: unknown[] = [
      { kind: "part", part: "__proto__" },
      { kind: "block", file: "../etc/passwd", from: 0, to: 4, tag: "p" },
      { kind: "block", file: "slides/a.mdx", from: 4, to: 4, tag: "p" },
      { kind: "item", file: "slides/a.mdx", from: 0, to: 4, tag: "<script>" },
      { kind: "sized", width: -1, height: 3, nth: 0, of: 1 },
      { kind: "sized", width: 3, height: 3, nth: 2, of: 1 },
      { kind: "text", target: { kind: "stamp", file: "x.mdx", from: 3, to: 1, exact: true, original: "" } },
      { kind: "code", src: "alert(1)" },
      null,
    ];
    for (const what of bad) expect(read({ type: "edit-hit", how: "pick", seq: 1, slide: 0, what, ...RECT })).toBeNull();
    expect(read({ type: "edit-hit", how: "pick", seq: -1, slide: 0, what: { kind: "part", part: "title" }, ...RECT })).toBeNull();
    expect(read({ type: "edit-hit", how: "steal", seq: 1, slide: 0 })).toBeNull();
  });
});

describe("text", () => {
  const target = { kind: "rich", original: "Hello world", nth: 0, of: 1, part: "title" };
  test("a caret, an end and a miss", () => {
    expect(read({ type: "edit-text", phase: "caret", session: 4, ...RECT, marks: { bold: true }, range: true, from: 2, to: 5 })).toMatchObject({ phase: "caret", session: 4, range: true, from: 2, to: 5, marks: { bold: true, italic: false } });
    expect(read({ type: "edit-text", phase: "end", session: 4 })).toEqual({ type: "edit-text", phase: "end", session: 4 });
    expect(read({ type: "edit-text", phase: "miss", slide: 0, ...RECT, why: "lost", text: "typed" })).toMatchObject({ phase: "miss", why: "lost", text: "typed" });
    expect(read({ type: "edit-text", phase: "miss", slide: 0, ...RECT, why: "because" })).toBeNull();
    for (const why of ["unsaved", "key", "again"]) expect(read({ type: "edit-text", phase: "miss", slide: 0, ...RECT, why, text: "typed" })).toMatchObject({ phase: "miss", why });
  });
  test("whether the text is saved: one of three words", () => {
    expect(read({ type: "edit-text", phase: "state", session: 4, state: "held" })).toEqual({ type: "edit-text", phase: "state", session: 4, state: "held" });
    expect(read({ type: "edit-text", phase: "state", session: 4, state: "saving" })).toMatchObject({ state: "saving" });
    expect(read({ type: "edit-text", phase: "state", session: 4, state: "lost" })).toBeNull();
    expect(read({ type: "edit-text", phase: "state", state: "saved" })).toBeNull();
  });
  test("a save with the selection for the editor's mark: whole, in order, within the text", () => {
    const base = { type: "edit-text", phase: "save", seq: 7, session: 4, slide: 0, commit: { changes: [{ target, now: "Hello world" }] } };
    expect(read({ ...base, sel: { for: 2, a: 0, b: 5, run: { a: 0, b: 11 } } })).toMatchObject({ sel: { for: 2, a: 0, b: 5, run: { a: 0, b: 11 } } });
    for (const sel of [{ for: 2, a: 5, b: 1 }, { for: 2, a: 0, b: 12 }, { for: -1, a: 0, b: 1 }, { for: 2, a: 0, b: 1, run: { a: 0, b: 99 } }, "all"]) expect(read({ ...base, sel })).toBeNull();
    // Not with a list key: those go on their own.
    expect(read({ ...base, commit: { ...base.commit, list: { key: "split", at: 1 } }, sel: { for: 2, a: 0, b: 1 } })).toBeNull();
    // A mark from the page is refused whatever it says.
    expect(read({ ...base, commit: { ...base.commit, op: { op: "unwrap", mark: "bold" } } })).toBeNull();
  });
});

describe("drags and files", () => {
  test("a drop and a new place in a list", () => {
    expect(read({ type: "edit-drag", phase: "drop", seq: 1, slide: 0, target: { kind: "part", part: "title" }, change: { dx: 8, dy: -16 } })).toEqual({ type: "edit-drag", phase: "drop", seq: 1, slide: 0, target: { kind: "part", part: "title" }, change: { dx: 8, dy: -16 } });
    expect(read({ type: "edit-drag", phase: "drop", seq: 1, slide: 0, target: { kind: "part", part: "title" }, change: { dx: 0.5, dy: 0 } })).toBeNull();
    // A resize's height stopped at the room the layout leaves: said when the gesture ends.
    expect(read({ type: "edit-drag", phase: "end", capped: true })).toEqual({ type: "edit-drag", phase: "end", capped: true });
    expect(read({ type: "edit-drag", phase: "end", capped: "yes" })).toEqual({ type: "edit-drag", phase: "end" });
    expect(read({ type: "edit-drag", phase: "order", seq: 1, slide: 0, part: "bullets.2", to: 0 })).toEqual({ type: "edit-drag", phase: "order", seq: 1, slide: 0, part: "bullets.2", to: 0 });
    expect(read({ type: "edit-drag", phase: "order", seq: 1, slide: 0, part: "bullets.2", to: 500 })).toBeNull();
  });
  test("the old messages are gone", () => {
    for (const type of ["edit-begin", "edit-part", "edit-block", "edit-sized", "edit-context", "edit-select", "edit-commit", "edit-end", "edit-miss", "edit-layout", "edit-reorder", "edit-file-drag", "edit-paste-file"])
      expect(read({ type, seq: 1, slide: 0, session: 1, part: "title", on: true, ...RECT })).toBeNull();
  });
});

// The rules a mark followed when the page decided it (before the editor did), written
// out as they were, from the same inputs: the commit the page sent with the op, for
// a layout's text (one change of all of it, a run per text node) and an MDX text (the
// selected text node first, the others it changed after it).
function oldOp(rich: boolean, now: string, original: string, a: number, b: number, run: { a: number; b: number }, action: BarAction): EditOp | "save-first" | "nothing" {
  // Steps came later than this oracle: they have tests of their own.
  if ("step" in action) return "nothing";
  if (rich) {
    // A format on selected words is a toggle, decided on the file (a later rule).
    const format = (f: string) => f === "bold" || f === "italic" || f === "strike" || f === "underline";
    if ("wrap" in action) return b <= a ? "nothing" : { op: "wrap", a, b, with: action.wrap, ...(action.wrap.kind === "format" ? { toggle: true as const } : {}) };
    if (now !== original) return "save-first";
    if ("unwrap" in action) return { op: "unwrap", mark: action.unwrap, ...(b > a ? { a, b } : { a: run.a, b: run.b }), ...(b > a && format(action.unwrap) ? { toggle: true as const } : {}) };
    return { op: "restyle", attr: action.restyle, value: action.value, ...(b > a ? { a, b } : { a: 0, b: now.length }) };
  }
  if ("wrap" in action) return b <= a ? "nothing" : { op: "wrap", a, b, with: action.wrap };
  if (now !== original) return "save-first";
  const partial = b > a && (a > 0 || b < now.length);
  if ("restyle" in action && partial) return { op: "wrap", a, b, with: { kind: "text", attr: action.restyle, value: action.value } };
  return "unwrap" in action ? { op: "unwrap", mark: action.unwrap } : { op: "restyle", attr: action.restyle, value: action.value };
}

describe("marks are the editor's: the same op as the page's old rules", () => {
  const ACTIONS: BarAction[] = [
    { wrap: { kind: "format", format: "bold" } },
    { wrap: { kind: "link", href: "https://example.com" } },
    { wrap: { kind: "text", attr: "tone", value: "accent" } },
    { unwrap: "italic" },
    { unwrap: "link" },
    { restyle: "tone", value: "primary" },
    { restyle: "size", value: "lg" },
  ];
  const RANGES = [
    [0, 0],
    [2, 2],
    [0, 5],
    [3, 8],
    [0, 11],
  ] as const;
  for (const rich of [true, false])
    for (const typed of [false, true])
      test(`${rich ? "a layout's text" : "an MDX text"}, ${typed ? "with typing not saved" : "saved"}`, () => {
        const original = "Hello world";
        const now = typed ? "Hello world!" : original;
        const target = rich ? { kind: "rich" as const, original, nth: 0, of: 1, part: "title" } : { kind: "stamp" as const, file: "slides/a.mdx", from: 10, to: 21, exact: true, original };
        const other = { target: { kind: "stamp" as const, file: "slides/a.mdx", from: 30, to: 33, exact: true, original: "Two" }, now: "Too" };
        const commit: EditCommit = { changes: rich ? [{ target, now }] : [{ target, now }, other] };
        for (const action of ACTIONS)
          for (const [a, b] of RANGES) {
            const run = { a: 6, b: now.length };
            const old = oldOp(rich, now, original, a, b, run, action);
            const plan = markCommit({ commit, sel: { for: 1, a, b, run } }, action);
            if (old === "nothing") {
              expect(plan).toEqual({ commit: rich ? { changes: commit.changes } : typed ? commit : { changes: [other] }, mark: false, again: false });
            } else if (old === "save-first") {
              expect(plan).toEqual({ commit: rich ? { changes: commit.changes } : commit, mark: false, again: true });
            } else expect(plan).toEqual({ commit: { changes: commit.changes, op: old }, mark: true, again: false });
          }
      });
  test("a selection past the text is held at its end", () => {
    const commit: EditCommit = { changes: [{ target: { kind: "rich", original: "Hi", nth: 0, of: 1 }, now: "Hi" }] };
    expect(markCommit({ commit, sel: { for: 1, a: 1, b: 40 } }, { wrap: { kind: "format", format: "bold" } }).commit?.op).toEqual({ op: "wrap", a: 1, b: 2, with: { kind: "format", format: "bold" }, toggle: true });
  });
});

describe("requests the shell sends the dev server", () => {
  test("each kind, checked; a mark only from the editor's own request", () => {
    const commit = { changes: [{ target: { kind: "literal", original: "x", nth: 0, of: 1 }, now: "y" }], op: { op: "unwrap", mark: "bold" } };
    expect(readRequest({ kind: "text", commit })).toMatchObject({ kind: "text", commit: { op: { op: "unwrap", mark: "bold" } } });
    // A toggle is kept for the formats only.
    const toggled = (op: Record<string, unknown>) => (readRequest({ kind: "text", commit: { ...commit, op } }) as { commit: { op: unknown } } | null)?.commit.op;
    expect(toggled({ op: "wrap", a: 0, b: 1, with: { kind: "format", format: "bold" }, toggle: true })).toEqual({ op: "wrap", a: 0, b: 1, with: { kind: "format", format: "bold" }, toggle: true });
    expect(toggled({ op: "unwrap", mark: "italic", a: 0, b: 1, toggle: true })).toEqual({ op: "unwrap", mark: "italic", a: 0, b: 1, toggle: true });
    expect(toggled({ op: "unwrap", mark: "link", a: 0, b: 1, toggle: true })).toEqual({ op: "unwrap", mark: "link", a: 0, b: 1 });
    expect(toggled({ op: "wrap", a: 0, b: 1, with: { kind: "link", href: "https://example.com" }, toggle: "yes" })).toEqual({ op: "wrap", a: 0, b: 1, with: { kind: "link", href: "https://example.com" } });
    expect(readRequest({ kind: "drag", target: { kind: "part", part: "title" }, change: { dx: 1, dy: 2 } })).toEqual({ kind: "drag", target: { kind: "part", part: "title" }, change: { dx: 1, dy: 2 } });
    expect(readRequest({ kind: "part", part: "title", change: { kind: "hide", hidden: true } })).toEqual({ kind: "part", part: "title", change: { kind: "hide", hidden: true } });
    expect(readRequest({ kind: "list", op: { op: "remove", path: "bullets.1" } })).toEqual({ kind: "list", op: { op: "remove", path: "bullets.1" } });
    expect(readRequest({ kind: "block", target: { kind: "block", file: "slides/a.mdx", from: 0, to: 5 }, action: "up" })).toMatchObject({ kind: "block", action: "up" });
  });
  test("anything else is refused, and undo splices are not a request", () => {
    for (const r of [
      { kind: "splices", file: "slides/a.mdx", splices: [{ from: 0, to: 1, expect: "a", insert: "b" }] },
      { kind: "undo", file: "slides/a.mdx" },
      { kind: "block", target: { kind: "block", file: "slides/a.mdx", from: 0, to: 5 }, action: "explode" },
      { kind: "part", part: "title", change: { kind: "style", tone: { x: 1 } } },
      null,
      "text",
    ])
      expect(readRequest(r)).toBeNull();
    // A new item is the layout's own: text in the request is not read.
    expect(readRequest({ kind: "list", op: { op: "insert", list: "bullets", index: 1, value: "<script>" } })).toEqual({ kind: "list", op: { op: "insert", list: "bullets", index: 1 } });
  });
});

describe("several parts", () => {
  test("a box over the slide: its place and the part names it touched, read as names only", () => {
    expect(read({ type: "edit-hit", how: "marquee", seq: 4, slide: 2, ...RECT, parts: ["title", "bullets.0"], mods: { shift: true } })).toEqual({ type: "edit-hit", how: "marquee", seq: 4, slide: 2, box: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, parts: ["title", "bullets.0"], mods: { shift: true, alt: false, mod: false } });
    expect(read({ type: "edit-hit", how: "marquee", seq: 4, slide: 2, ...RECT, parts: [] })).toMatchObject({ parts: [] });
    for (const parts of [["title", "__proto__"], ["Title"], "title", [1], Array.from({ length: 65 }, () => "title")]) expect(read({ type: "edit-hit", how: "marquee", seq: 4, slide: 2, ...RECT, parts })).toBeNull();
  });

  test("several parts moved together: names and whole canvas pixels, never a size", () => {
    expect(read({ type: "edit-drag", phase: "group", seq: 5, slide: 1, parts: ["title", "bullets.1"], change: { dx: 8, dy: -1 } })).toEqual({ type: "edit-drag", phase: "group", seq: 5, slide: 1, parts: ["title", "bullets.1"], change: { dx: 8, dy: -1 } });
    expect(read({ type: "edit-drag", phase: "group", seq: 5, slide: 1, parts: ["title"], change: { dx: 8, dy: 0, w: 100 } })).toBeNull();
    expect(read({ type: "edit-drag", phase: "group", seq: 5, slide: 1, parts: [], change: { dx: 8, dy: 0 } })).toBeNull();
    expect(read({ type: "edit-drag", phase: "group", seq: 5, slide: 1, parts: Array.from({ length: 17 }, (_, i) => `bullets.${i}`), change: { dx: 1, dy: 0 } })).toBeNull();
    expect(read({ type: "edit-drag", phase: "group", seq: 5, slide: 1, parts: ["title"], change: { dx: 0.5, dy: 0 } })).toBeNull();
  });

  test("the dev route's request for several: part names, capped, and only the closed kinds of change", () => {
    expect(readRequest({ kind: "many", paths: ["bullets.0", "title"], change: { kind: "style", tone: "accent" } })).toEqual({ kind: "many", paths: ["bullets.0", "title"], change: { kind: "style", tone: "accent" } });
    expect(readRequest({ kind: "many", paths: ["bullets.0"], change: { kind: "delete" } })).toEqual({ kind: "many", paths: ["bullets.0"], change: { kind: "delete" } });
    expect(readRequest({ kind: "many", paths: ["title"], change: { kind: "move", dx: 3, dy: 4 } })).toEqual({ kind: "many", paths: ["title"], change: { kind: "move", dx: 3, dy: 4 } });
    for (const bad of [
      { kind: "many", paths: ["../x"], change: { kind: "delete" } },
      { kind: "many", paths: [], change: { kind: "delete" } },
      { kind: "many", paths: Array.from({ length: 17 }, (_, i) => `bullets.${i}`), change: { kind: "delete" } },
      { kind: "many", paths: ["title"], change: { kind: "figure", text: "4" } },
      { kind: "many", paths: ["title"], change: { kind: "put", value: {} } },
      { kind: "many", paths: ["title"], change: { kind: "move", dx: 1e9, dy: 0 } },
      { kind: "many", paths: ["title"], change: { kind: "style", tone: { x: 1 } } },
    ]) expect(readRequest(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("drags of a layer item", () => {
  test("its numbers are read as whole canvas pixels within bounds, a line's end alone", () => {
    const drop = (change: unknown, part = "layer.t1") => read({ type: "edit-drag", phase: "drop", seq: 1, slide: 0, target: { kind: "part", part }, change });
    expect(drop({ dx: 12, dy: -4, w: 300 })).toEqual({ type: "edit-drag", phase: "drop", seq: 1, slide: 0, target: { kind: "part", part: "layer.t1" }, change: { dx: 12, dy: -4, w: 300 } });
    expect(drop({ dx: 12, dy: -4, end: "start" }, "layer.a1")).toMatchObject({ change: { dx: 12, dy: -4, end: "start" } });
    // Too far, not whole, too big, a size with an end, an unknown end, a name no item takes.
    for (const c of [{ dx: 99999, dy: 0 }, { dx: 1.5, dy: 0 }, { dx: 0, dy: 0, w: 5000 }, { dx: 0, dy: 0, w: 100, end: "end" }, { dx: 0, dy: 0, end: "middle" }]) expect(drop(c)).toBeNull();
    expect(drop({ dx: 1, dy: 1 }, "layer.-x")).toBeNull();
    expect(drop({ dx: 1, dy: 1 }, "layer.t1<script>")).toBeNull();
  });
});

describe("a right click's place on the canvas", () => {
  test("whole pixels within the slide's reach, else left out", () => {
    const ctx = (canvas: unknown) => read({ type: "edit-hit", how: "context", slide: 0, rect: { x: 10, y: 10, w: 0, h: 0 }, vw: 100, vh: 100, mods: {}, canvas });
    expect(ctx({ x: 1000, y: 560 })).toMatchObject({ how: "context", canvas: { x: 1000, y: 560 } });
    for (const c of [{ x: 1.5, y: 2 }, { x: 99999, y: 0 }, "1,2", null]) expect((ctx(c) as { canvas?: unknown }).canvas).toBeUndefined();
  });
});

describe("where the selected parts show (for Align and Distribute)", () => {
  test("canvas boxes by part name come along with the selection's box", () => {
    const parts = [
      { part: "bullets.1", x: 96, y: 210.5, w: 600, h: 48 },
      { part: "layer.t1", x: -20, y: 400, w: 320, h: 40 },
    ];
    expect(read({ type: "edit-box", slide: 2, ...RECT, parts })).toEqual({ type: "edit-box", slide: 2, box: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, heading: null, parts });
    // Without them it is the bar's place only, as before.
    expect(read({ type: "edit-box", slide: 2, ...RECT })).toEqual({ type: "edit-box", slide: 2, box: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, heading: null });
  });

  test("anything else is dropped: names a layout does not write, twice the same, numbers out of reach, too many", () => {
    const one = (b: Record<string, unknown>) => read({ type: "edit-box", slide: 0, ...RECT, parts: [{ part: "title", x: 0, y: 0, w: 10, h: 10, ...b }] });
    expect(one({ part: "Title<script>" })).toBeNull();
    expect(one({ x: Number.NaN })).toBeNull();
    expect(one({ x: 99_999 })).toBeNull();
    expect(one({ w: -1 })).toBeNull();
    expect(one({ h: "10" })).toBeNull();
    expect(read({ type: "edit-box", slide: 0, ...RECT, parts: [{ part: "title", x: 0, y: 0, w: 1, h: 1 }, { part: "title", x: 1, y: 1, w: 1, h: 1 }] })).toBeNull();
    expect(read({ type: "edit-box", slide: 0, ...RECT, parts: Array.from({ length: 17 }, (_, i) => ({ part: `bullets.${i}`, x: 0, y: 0, w: 1, h: 1 })) })).toBeNull();
    expect(read({ type: "edit-box", slide: 0, ...RECT, parts: "title" })).toBeNull();
  });

  test("a shell's place change: part names and whole pixels only", () => {
    expect(readRequest({ kind: "many", paths: ["title", "layer.t1"], change: { kind: "place", moves: [{ path: "title", dx: -8, dy: 0 }, { path: "layer.t1", dx: 0, dy: 12 }] } })).toEqual({ kind: "many", paths: ["title", "layer.t1"], change: { kind: "place", moves: [{ path: "title", dx: -8, dy: 0 }, { path: "layer.t1", dx: 0, dy: 12 }] } });
    expect(readRequest({ kind: "many", paths: ["title"], change: { kind: "place", moves: [{ path: "title", dx: 0.5, dy: 0 }] } })).toBeNull();
    expect(readRequest({ kind: "many", paths: ["title"], change: { kind: "place", moves: [{ path: "../x", dx: 1, dy: 0 }] } })).toBeNull();
    expect(readRequest({ kind: "many", paths: ["title"], change: { kind: "place", moves: [] } })).toBeNull();
  });
});

describe("the wider tones and the two marks from the page", () => {
  const src = S;
  test("the page names every tone the brand sets, checked as colours; underline and a highlight on the caret", () => {
    const ready = readFrameEdit({ source: src, type: "edit-ready", tones: { "accent-soft": "#463e29", "viz-3": "rgb(1, 2, 3)", "primary-deep": "url(x)", bogus: "#fff" } }, src);
    expect(ready).toEqual({ type: "edit-ready", tones: { "accent-soft": "#463e29", "viz-3": "rgb(1, 2, 3)" } });
    const caret = readFrameEdit({ source: src, type: "edit-text", phase: "caret", session: 1, rect: { x: 0, y: 0, w: 1, h: 1 }, vw: 10, vh: 10, marks: { underline: true, highlight: "accent", tone: "accent2-deep" }, range: true }, src);
    expect(caret).toMatchObject({ marks: { underline: true, highlight: "accent", tone: "accent2-deep" } });
    const forged = readFrameEdit({ source: src, type: "edit-text", phase: "caret", session: 1, rect: { x: 0, y: 0, w: 1, h: 1 }, vw: 10, vh: 10, marks: { underline: "yes", highlight: "muted", tone: "hasOwnProperty" }, range: true }, src);
    expect(forged).toMatchObject({ marks: { underline: false, highlight: null, tone: null } });
  });

  test("the page script's own list of tones is the components' list", () => {
    const frame = readFileSync(join(import.meta.dir, "frame.ts"), "utf8");
    const list = /const all = (\[[^\]]*\]);/.exec(frame)?.[1];
    expect(list && JSON.parse(list)).toEqual([...TEXT_TONES]);
  });

  test("the editor's request takes the new marks and their values, nothing else", () => {
    const target = { kind: "stamp", file: "slides/a.mdx", from: 0, to: 3, exact: true, original: "One" };
    const op = (o: unknown) => {
      const r = readRequest({ kind: "text", commit: { changes: [{ target, now: "One" }], op: o } });
      return r && r.kind === "text" ? (r.commit.op ?? null) : null;
    };
    expect(op({ op: "unwrap", mark: "underline" })).toEqual({ op: "unwrap", mark: "underline" });
    expect(op({ op: "unwrap", mark: "tone" })).toEqual({ op: "unwrap", mark: "tone" });
    expect(op({ op: "unwrap", mark: "highlight" })).toEqual({ op: "unwrap", mark: "highlight" });
    expect(op({ op: "restyle", attr: "highlight", value: "accent2" })).toEqual({ op: "restyle", attr: "highlight", value: "accent2" });
    expect(op({ op: "restyle", attr: "tone", value: "viz-5" })).toEqual({ op: "restyle", attr: "tone", value: "viz-5" });
    expect(op({ op: "wrap", a: 0, b: 2, with: { kind: "format", format: "underline" } })).toEqual({ op: "wrap", a: 0, b: 2, with: { kind: "format", format: "underline" } });
    expect(op({ op: "restyle", attr: "highlight", value: "text" })).toBeNull();
    // A size comes off too ("as the slide sets it"), its steps with it.
    expect(op({ op: "unwrap", mark: "size" })).toEqual({ op: "unwrap", mark: "size" });
    expect(op({ op: "restyle", attr: "style", value: "color:red" })).toBeNull();
  });
});

describe("the clipboard: the paste the page forwards, its copies and the words it asks about", () => {
  const KEY = { type: "edit-key", key: "v", code: "KeyV", ctrl: true, meta: false, alt: false, shift: false, typing: false, unsaved: false };
  test("a paste forwards the clipboard's three strings, each within its cap, and nothing else", () => {
    expect(read({ ...KEY, clip: { plain: "Hi", html: "<b>Hi</b>", json: '{"liebstoeckel":1}', files: ["x"] } })).toEqual({ ...KEY, clip: { plain: "Hi", html: "<b>Hi</b>", json: '{"liebstoeckel":1}' } } as never);
    // A string over its cap (or not a string) is dropped, the rest kept as untrusted text.
    const big = read({ ...KEY, clip: { plain: "x".repeat(CLIP_LIMITS.plain + 1), html: 4, json: "j".repeat(CLIP_LIMITS.json + 1) } });
    expect(big).toMatchObject({ clip: { plain: null, html: null, json: null } });
    expect(read({ ...KEY, clip: "Hi" })).toEqual(KEY as never);
  });
  test("the page says it wrote the editor's clip, by its id, in a copy or a cut", () => {
    expect(read({ type: "edit-copy", id: 4, cut: false })).toEqual({ type: "edit-copy", id: 4, cut: false });
    expect(read({ type: "edit-copy", id: 4, cut: true, clip: { json: "{}" } })).toEqual({ type: "edit-copy", id: 4, cut: true });
    for (const bad of [{ id: 0, cut: false }, { id: -1, cut: false }, { id: 1.5, cut: false }, { id: "4", cut: false }, { id: 4 }, { id: 4, cut: "yes" }]) expect(read({ type: "edit-copy", ...bad })).toBeNull();
  });
  test("words asked about: a layout's text by how it shows, a range within it", () => {
    const target = { kind: "rich", original: "Open two depots", nth: 0, of: 1, part: "bullets.0" };
    expect(read({ type: "edit-text", phase: "words", session: 2, slide: 0, target, a: 5, b: 8 })).toEqual({ type: "edit-text", phase: "words", session: 2, slide: 0, target, a: 5, b: 8 } as never);
    // Not a layout's text, an empty or reversed range, one past the text, a forged part name.
    expect(read({ type: "edit-text", phase: "words", session: 2, slide: 0, target: { kind: "literal", original: "Open", nth: 0, of: 1 }, a: 0, b: 2 })).toBeNull();
    expect(read({ type: "edit-text", phase: "words", session: 2, slide: 0, target, a: 5, b: 5 })).toBeNull();
    expect(read({ type: "edit-text", phase: "words", session: 2, slide: 0, target, a: 8, b: 5 })).toBeNull();
    expect(read({ type: "edit-text", phase: "words", session: 2, slide: 0, target, a: 5, b: 16 })).toBeNull();
    expect(read({ type: "edit-text", phase: "words", session: 2, slide: 0, target: { ...target, part: "<img>" }, a: 0, b: 2 })).toBeNull();
    expect(read({ type: "edit-text", phase: "words", session: "2", slide: 0, target, a: 0, b: 2 })).toBeNull();
  });
  test("the copy answer: the editor's clip as the clipboard's two strings, bound to the part or the words", () => {
    const clip = { kind: "item", noun: "bullet", value: "Open [two]{tone=accent}" } as const;
    expect(clipMessage(3, 1, { part: "bullets.0" }, clip)).toEqual({ type: "edit-clip", id: 3, slide: 1, part: "bullets.0", clip: { json: clipFormats(clip).json, plain: "Open two" } });
    expect(clipMessage(4, 1, { words: { session: 2, a: 5, b: 8 } }, { kind: "text", lines: ["[two]{tone=accent}"] })).toMatchObject({ words: { session: 2, a: 5, b: 8 }, clip: { plain: "two" } });
    // Nothing to copy, or more than a clipboard takes: the page writes nothing of ours.
    expect(clipMessage(5, 1, { part: "list" }, null).clip).toBeNull();
    expect(clipMessage(6, 1, { part: "title" }, { kind: "text", lines: ["x".repeat(CLIP_LIMITS.json)] }).clip).toBeNull();
  });
});
