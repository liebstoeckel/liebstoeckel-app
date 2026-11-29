// The key router: one meaning per key in each state, whichever window had the focus.
import { describe, expect, test } from "bun:test";
import { command, commandView, type EditState } from "./commands";
import { boundKeys, isMac, keyLabel, keyName, pageKeeps, routeKey, type KeyContext, type KeyLike } from "./keys";
import { barState, readFrameEdit } from "./messages";
import { editFrameSource } from "./frame";

const noMarks = { bold: false, italic: false, strike: false, underline: false, link: false, tone: null, size: null, highlight: null };
const NONE: EditState = { on: true, text: null, part: null, block: null, sized: null, picture: null, movable: false, canUndo: true, canRedo: true, rail: null, host: { assistant: true, slides: true, nav: true, point: true, shortcuts: true } };
const TYPING: EditState = { ...NONE, text: barState(true, { marks: noMarks, range: true, whole: false }), movable: true, part: { noun: "the heading", text: true, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null } };
const OBJECT: EditState = { ...NONE, part: { noun: "the heading", text: true, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null }, movable: true };

const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({ key, ...mods });
const ctrl = (key: string, mods: Partial<KeyLike> = {}) => k(key, { ctrlKey: true, ...mods });
const cmd = (key: string, mods: Partial<KeyLike> = {}) => k(key, { metaKey: true, ...mods });
const route = (e: KeyLike, state: EditState, more: Partial<KeyContext> = {}) => {
  const r = routeKey(e, { from: "editor", mac: false, state, ...more });
  return r && typeof r === "object" ? (r.disabled ? `${r.command} (off)` : r.command) : r;
};

describe("keyName", () => {
  test("one form for each key, Mod per platform", () => {
    expect(keyName(ctrl("z"), false)).toBe("Mod+Z");
    expect(keyName(ctrl("Z", { shiftKey: true }), false)).toBe("Mod+Shift+Z");
    expect(keyName(cmd("z", { shiftKey: true }), true)).toBe("Mod+Shift+Z");
    // On a Mac Ctrl is not the command key, elsewhere Meta is not.
    expect(keyName(ctrl("z"), true)).toBe("Ctrl+Z");
    expect(keyName(cmd("z"), false)).toBe("Meta+Z");
    expect(keyName(k("?", { shiftKey: true }), false)).toBe("?");
    expect(keyName(k("ArrowLeft", { shiftKey: true }), false)).toBe("Shift+ArrowLeft");
    expect(keyName(k(" "), false)).toBe("Space");
    expect(keyName(k("e"), false)).toBe("E");
    // A Mac's Option+letter types a character: the key is named by its place.
    expect(keyName(k("∫", { altKey: true, code: "KeyB" }), true)).toBe("Alt+B");
    // Larger and Smaller: the comma and full-stop keys with Mod+Shift, on any keyboard.
    expect(keyName(ctrl(">", { shiftKey: true, code: "Period" }), false)).toBe("Mod+Shift+.");
    expect(keyName(ctrl(";", { shiftKey: true, code: "Comma" }), false)).toBe("Mod+Shift+,");
    expect(keyName(cmd("<", { shiftKey: true, code: "Comma" }), true)).toBe("Mod+Shift+,");
    expect(keyLabel("Mod+Shift+.", false)).toBe("Ctrl+Shift+.");
    expect(route(ctrl(">", { shiftKey: true, code: "Period" }), OBJECT)).toBe("size.up");
    expect(route(ctrl("<", { shiftKey: true, code: "Comma" }), TYPING)).toBe("size.down");
  });

  test("labels: symbols on a Mac, words elsewhere", () => {
    expect(keyLabel("Mod+Shift+Z", true)).toBe("⌘⇧Z");
    expect(keyLabel("Mod+Shift+Z", false)).toBe("Ctrl+Shift+Z");
    expect(keyLabel("Shift+ArrowLeft", false)).toBe("Shift+←");
    expect(keyLabel("Escape", true)).toBe("Esc");
    expect(isMac({ platform: "MacIntel" })).toBe(true);
    expect(isMac({ platform: "Win32" })).toBe(false);
  });
});

describe("what the page keeps while typing", () => {
  const keeps = (e: KeyLike, unsaved = false, mac = false) => pageKeeps(e, true, unsaved, mac);
  test("characters, the caret, Enter, Esc, Tab, the clipboard; never a key outside the text", () => {
    for (const key of ["a", "?", " ", "é", "😀", "Backspace", "Delete", "Enter", "Escape", "Tab", "ArrowLeft", "Home", "PageDown"]) expect(keeps(k(key))).toBe(true);
    expect(keeps(k("ArrowLeft", { shiftKey: true, ctrlKey: true }))).toBe(true);
    expect(keeps(k("Tab", { shiftKey: true }))).toBe(true);
    for (const key of ["a", "c", "x", "v"]) expect(keeps(ctrl(key))).toBe(true);
    expect(keeps(k("x", { isComposing: true }))).toBe(true);
    expect(keeps(k("Process"))).toBe(true);
    // AltGr types characters on Windows and Linux.
    expect(keeps(ctrl("@", { altKey: true }))).toBe(true);
    // A Mac's Ctrl+A moves the caret to the line's start.
    expect(keeps(ctrl("a"), false, true)).toBe(true);
    expect(pageKeeps(k("a"), false, false, false)).toBe(false);
  });

  test("undo is the editor's, also while typing is not saved (it saves the typing first)", () => {
    expect(keeps(ctrl("z"), true)).toBe(false);
    expect(keeps(ctrl("z"), false)).toBe(false);
    expect(keeps(ctrl("Z", { shiftKey: true }), true)).toBe(false);
    expect(keeps(ctrl("y"), true)).toBe(false);
    expect(keeps(cmd("z"), true, true)).toBe(false);
  });

  test("marks and other shortcuts go to the editor", () => {
    expect(keeps(ctrl("b"))).toBe(false);
    expect(keeps(ctrl("i"))).toBe(false);
    expect(keeps(cmd("b"), false, true)).toBe(false);
    expect(keeps(k("F2"))).toBe(false);
  });

  test("runs on its own in the page: no names from around it", () => {
    const keepsAlone = new Function(`return (${pageKeeps.toString()})`)() as typeof pageKeeps;
    const nameAlone = new Function(`return (${keyName.toString()})`)() as typeof keyName;
    expect(keepsAlone(ctrl("a"), true, false, false)).toBe(true);
    expect(keepsAlone(ctrl("b"), true, false, false)).toBe(false);
    expect(nameAlone(ctrl("Z", { shiftKey: true }), false)).toBe("Mod+Shift+Z");
    // And the hosted page gets them as they are.
    const src = editFrameSource({ preview: "p", editor: "e" });
    expect(src).toContain(pageKeeps.toString());
    expect(src).toContain(keyName.toString());
  });
});

describe("routeKey: the table per state", () => {
  test("typing: kept keys are typing, the rest are commands", () => {
    const page = { from: "page" as const, typing: true };
    expect(route(k("b"), TYPING, page)).toBe("typing");
    expect(route(k("?"), TYPING, page)).toBe("typing");
    expect(route(k("Tab"), TYPING, page)).toBe("typing");
    expect(route(k("ArrowLeft"), TYPING, page)).toBe("typing");
    expect(route(k("Escape"), TYPING, page)).toBe("typing");
    expect(route(ctrl("b"), TYPING, page)).toBe("bold");
    expect(route(ctrl("i"), TYPING, page)).toBe("italic");
    expect(route(ctrl("z"), TYPING, page)).toBe("undo");
    expect(route(ctrl("z"), TYPING, { ...page, unsaved: true })).toBe("undo");
    expect(route(ctrl("Z", { shiftKey: true }), TYPING, page)).toBe("redo");
  });

  test("typing, focus on the editor (after a toolbar menu): Esc stops the text, B and I mark it", () => {
    expect(route(k("Escape"), TYPING)).toBe("escape");
    expect(route(ctrl("b"), TYPING)).toBe("bold");
    expect(route(ctrl("z"), TYPING)).toBe("undo");
    // No nudging, no slides, no E while a text is being edited.
    expect(route(k("ArrowLeft"), TYPING)).toBeNull();
    expect(route(k("e"), TYPING)).toBeNull();
  });

  test("a part selected: arrows nudge, Esc lets it go, B bolds all of it, from either window", () => {
    for (const from of ["page", "editor"] as const) {
      expect(route(k("ArrowLeft"), OBJECT, { from })).toBe("nudge.left");
      expect(route(k("ArrowUp", { shiftKey: true }), OBJECT, { from })).toBe("nudge.up");
      expect(route(k("Escape"), OBJECT, { from })).toBe("escape");
      expect(route(ctrl("b"), OBJECT, { from })).toBe("bold");
      expect(route(ctrl("z"), OBJECT, { from })).toBe("undo");
      expect(route(k("e"), OBJECT, { from })).toBe("mode.leave");
    }
  });

  test("nothing selected: arrows and Page keys turn slides, Esc is no command (it says how to leave), ? shows the sheet, deck keys do nothing", () => {
    for (const from of ["page", "editor"] as const) {
      expect(route(k("ArrowRight"), NONE, { from })).toBe("slide.next");
      expect(route(k("PageUp"), NONE, { from })).toBe("slide.prev");
      expect(route(k("Escape"), NONE, { from })).toBe("escape (off)");
      expect(routeKey(k("Escape"), { from, mac: false, state: NONE })).toEqual({ command: "escape", key: "Escape", disabled: "Edit mode stays on. The Edit button or E leaves it." });
      expect(route(k("?", { shiftKey: true }), NONE, { from })).toBe("shortcuts");
      expect(route(k("p"), NONE, { from })).toBe("mode.point");
      // The deck's own keys: blackout, space, full screen. Never the deck's in Edit mode.
      for (const key of ["b", " ", "f", "o", "Home"]) expect(route(k(key), NONE, { from })).toBeNull();
      // Bold with nothing to bold: nothing.
      expect(route(ctrl("b"), NONE, { from })).toBeNull();
    }
  });

  test("a command that does not apply now is still the editor's key, with why", () => {
    expect(route(ctrl("z"), { ...NONE, canUndo: false })).toBe("undo (off)");
    const caret = { ...TYPING, text: barState(true, { marks: noMarks, range: false, whole: false }) };
    const r = routeKey(ctrl("b"), { from: "editor", mac: false, state: caret });
    expect(r).toEqual({ command: "bold", key: "Mod+B", disabled: "Select some words first." });
  });

  test("a mark key typed in the page goes to the page's own selection, even when the editor's report of it says no words", () => {
    const caret = { ...TYPING, text: barState(true, { marks: noMarks, range: false, whole: false }) };
    // The page sends its selection with the text; no words there is said then.
    expect(routeKey(ctrl("b"), { from: "page", mac: false, state: caret, typing: true })).toEqual({ command: "bold", key: "Mod+B" });
    // Not from the editor's own window, and not in a text that takes no marks.
    expect(routeKey(ctrl("b"), { from: "editor", mac: false, state: caret })).toMatchObject({ disabled: "Select some words first." });
    const noMarksText = { ...TYPING, text: barState(false, { marks: noMarks, range: false, whole: false }) };
    expect(routeKey(ctrl("b"), { from: "page", mac: false, state: noMarksText, typing: true })).toMatchObject({ command: "bold", disabled: expect.any(String) });
  });

  test("Mod+U underlines the selected words, from the page as from the editor, and the page holds it back from the browser", () => {
    const words = { ...TYPING, text: barState(true, { marks: noMarks, range: true, whole: false }) };
    expect(routeKey(ctrl("u"), { from: "editor", mac: false, state: words })).toEqual({ command: "underline", key: "Mod+U" });
    expect(routeKey(ctrl("u"), { from: "page", mac: false, state: words, typing: true })).toEqual({ command: "underline", key: "Mod+U" });
    expect(boundKeys()).toContain("Mod+U");
  });

  test("the rail: undo, redo, Esc and the sheet; nothing of the slide's", () => {
    const rail = { from: "rail" as const };
    expect(route(ctrl("z"), OBJECT, rail)).toBe("undo");
    expect(route(k("Escape"), OBJECT, rail)).toBe("escape");
    expect(route(k("?"), OBJECT, rail)).toBe("shortcuts");
    // Without a slide of the rail named, its own keys have nothing to act on.
    expect(route(k("ArrowDown"), OBJECT, rail)).toBeNull();
    expect(route(ctrl("b"), OBJECT, rail)).toBeNull();
    expect(route(k("e"), OBJECT, rail)).toBeNull();
  });

  test("a field of the editor's own keeps its keys", () => {
    expect(route(k("Escape"), OBJECT, { field: true })).toBeNull();
    expect(route(ctrl("z"), OBJECT, { field: true })).toBeNull();
  });

  test("Esc's three levels from either window, and E leaves only outside typing", () => {
    for (const from of ["page", "editor"] as const) {
      expect(route(k("Escape"), TYPING, { from })).toBe("escape");
      expect(route(k("Escape"), OBJECT, { from })).toBe("escape");
      expect(route(k("Escape"), NONE, { from })).toBe("escape (off)");
      expect(route(k("e"), OBJECT, { from })).toBe("mode.leave");
      expect(route(k("e"), NONE, { from })).toBe("mode.leave");
    }
    // While typing, E is a letter: the page keeps it, the editor does nothing with it.
    expect(route(k("e"), TYPING)).toBeNull();
    expect(route(k("e"), TYPING, { from: "page", typing: true })).toBe("typing");
    // So is Esc in the text being typed: the page ends the text itself (the first level).
    expect(route(k("Escape"), TYPING, { from: "page", typing: true })).toBe("typing");
  });

  test("an open toolbar menu keeps its keys but undo and redo, which stay the editor's", () => {
    const menu = { field: true, menu: true };
    expect(route(ctrl("z"), OBJECT, menu)).toBe("undo");
    expect(route(ctrl("Z", { shiftKey: true }), OBJECT, menu)).toBe("redo");
    expect(route(ctrl("y"), OBJECT, menu)).toBe("redo");
    // Esc closes the menu; arrows, Enter and letters move in it.
    for (const e of [k("Escape"), k("ArrowDown"), k("Enter"), k("e"), ctrl("b"), k("Delete")]) expect(route(e, OBJECT, menu)).toBeNull();
    // Off with nothing to undo: still the editor's key, so the menu does not act on it.
    expect(route(ctrl("z"), { ...OBJECT, canUndo: false }, menu)).toBe("undo (off)");
  });

  test("outside Edit mode: the page's keys are the deck's, the editor's only undo and redo", () => {
    const off = { ...NONE, on: false };
    expect(route(k(" "), off, { from: "page" })).toBe("deck");
    expect(route(ctrl("z"), off, { from: "page" })).toBe("deck");
    expect(route(ctrl("z"), off)).toBe("undo");
    expect(route(k("Escape"), off)).toBeNull();
    expect(route(k("ArrowRight"), off)).toBeNull();
    expect(route(ctrl("b"), off)).toBeNull();
  });

  test("modifiers per platform: Cmd on a Mac, Ctrl elsewhere", () => {
    expect(routeKey(cmd("z"), { from: "editor", mac: true, state: OBJECT })).toMatchObject({ command: "undo" });
    expect(routeKey(ctrl("z"), { from: "editor", mac: true, state: OBJECT })).toBeNull();
    expect(routeKey(cmd("z"), { from: "editor", mac: false, state: OBJECT })).toBeNull();
    expect(routeKey(cmd("y"), { from: "editor", mac: true, state: OBJECT })).toMatchObject({ command: "redo" });
  });

  test("rail keys, a pure function of the key and the focused slide", () => {
    const slide = (index: number, more: Partial<NonNullable<EditState["rail"]>> = {}) => ({ index, count: 4, skipped: false, actionable: true, off: null, ...more });
    const on = (index: number, more: Partial<NonNullable<EditState["rail"]>> = {}, state: EditState = OBJECT) => ({ ...state, rail: slide(index, more) });
    const rail = { from: "rail" as const };
    expect(route(k("ArrowDown"), on(1), rail)).toBe("rail.next");
    expect(route(k("ArrowUp"), on(1), rail)).toBe("rail.prev");
    expect(route(k("Home"), on(1), rail)).toBe("rail.first");
    expect(route(k("End"), on(1), rail)).toBe("rail.last");
    expect(route(k("Enter"), on(1), rail)).toBe("rail.stage");
    expect(route(k("Delete"), on(1), rail)).toBe("slide.delete");
    expect(route(k("Backspace"), on(1), rail)).toBe("slide.delete");
    expect(route(ctrl("d"), on(1), rail)).toBe("slide.duplicate");
    expect(route(cmd("d"), on(1), { ...rail, mac: true })).toBe("slide.duplicate");
    expect(route(k("ArrowDown", { altKey: true }), on(1), rail)).toBe("slide.moveDown");
    expect(route(k("ArrowUp", { altKey: true }), on(1), rail)).toBe("slide.moveUp");
    // At the ends, in code, while the assistant works: the key is still the rail's (no
    // browser dialog, no scrolling), off with why.
    expect(route(k("ArrowUp", { altKey: true }), on(0), rail)).toBe("slide.moveUp (off)");
    expect(route(k("Delete"), on(1, { actionable: false }), rail)).toBe("slide.delete (off)");
    expect(route(ctrl("d"), on(1, { off: "The assistant is working on the deck." }), rail)).toBe("slide.duplicate (off)");
    // Outside Edit mode too: the rail's slide actions are there in both modes.
    const look = { ...NONE, on: false };
    expect(route(k("ArrowDown"), on(1, {}, look), rail)).toBe("rail.next");
    expect(route(ctrl("d"), on(1, {}, look), rail)).toBe("slide.duplicate");
    // The same keys elsewhere are not the rail's.
    expect(route(k("ArrowDown"), on(1), { from: "editor" })).toBe("nudge.down");
    expect(route(ctrl("d"), on(1), { from: "editor" })).toBeNull();
    expect(route(k("Delete"), on(1, {}, NONE), { from: "editor" })).toBeNull();
    // From the deck's page and the editor, with a rail slide named or not, in Edit mode
    // and outside it: never a slide action or a rail walk.
    for (const from of ["page", "editor"] as const)
      for (const state of [on(1), on(1, {}, look), on(1, {}, NONE), on(1, {}, { ...OBJECT, movable: false })])
        for (const e of [k("Delete"), k("Backspace"), ctrl("d"), cmd("d"), k("ArrowUp", { altKey: true }), k("ArrowDown", { altKey: true }), k("Home"), k("End"), k("Enter"), k("ArrowDown")]) {
          const r = routeKey(e, { from, mac: false, state });
          if (r && typeof r === "object") expect(r.command.startsWith("slide.") && r.command !== "slide.prev" && r.command !== "slide.next").toBe(false);
          if (r && typeof r === "object") expect(r.command.startsWith("rail.")).toBe(false);
        }
    // The page holds back Mod+D for a bullet's Duplicate (no bookmark dialog), never the
    // paste key: the browser's paste event carries the clipboard.
    expect(boundKeys()).toContain("Mod+D");
    expect(boundKeys()).not.toContain("Mod+V");
    expect(boundKeys()).not.toContain("Home");
  });

  test("a key from the deck's page never reaches the rail's actions or the assistant", () => {
    // Commands without keys cannot be reached; the router also skips them by origin.
    const r = routeKey(k("Escape"), { from: "page", mac: false, state: { ...OBJECT, rail: { index: 0, count: 2, skipped: false, actionable: true, off: null } } });
    expect(r).toMatchObject({ command: "escape" });
  });

  test("every bound key is a command's", () => {
    expect(boundKeys()).toContain("Mod+Z");
    expect(boundKeys()).toContain("Escape");
    expect(boundKeys()).toContain("?");
  });
});

describe("the page's key message", () => {
  const read = (d: Record<string, unknown>) => readFrameEdit({ source: "p", type: "edit-key", ...d }, "p");
  test("read with checked fields; the flags are only ever true when the page says so", () => {
    expect(read({ key: "b", code: "KeyB", ctrl: true })).toEqual({ type: "edit-key", key: "b", code: "KeyB", ctrl: true, meta: false, alt: false, shift: false, typing: false, unsaved: false });
    expect(read({ key: "ArrowLeft", shift: "yes" })).toMatchObject({ key: "ArrowLeft", code: "", shift: false });
    expect(read({ key: "é", code: "" })).toMatchObject({ key: "é" });
  });
  test("refused: no key, a long one, control characters, a code that is not a key's", () => {
    expect(read({})).toBeNull();
    expect(read({ key: "x".repeat(25) })).toBeNull();
    expect(read({ key: "\u0007" })).toBeNull();
    expect(read({ key: "a", code: "<script>" })).toBeNull();
    expect(read({ key: 1 })).toBeNull();
  });
  test("the page's old undo and leave messages are gone: a key is the only way", () => {
    expect(readFrameEdit({ source: "p", type: "edit-undo", redo: false }, "p")).toBeNull();
  });
});

describe("the page's right click message", () => {
  const read = (d: Record<string, unknown>) => readFrameEdit({ source: "p", type: "edit-hit", how: "context", ...d }, "p");
  test("only a slide and a place on the page, as fractions inside it", () => {
    expect(read({ slide: 2, rect: { x: 480, y: 135, w: 0, h: 0 }, vw: 960, vh: 540 })).toEqual({ type: "edit-hit", how: "context", slide: 2, at: { x: 0.5, y: 0.25 }, mods: { shift: false, alt: false, mod: false } });
    // Outside the page: held at its edge.
    expect(read({ slide: 0, rect: { x: -40, y: 900, w: 0, h: 0 }, vw: 960, vh: 540 })).toEqual({ type: "edit-hit", how: "context", slide: 0, at: { x: 0, y: 1 }, mods: { shift: false, alt: false, mod: false } });
    // Whatever else the page sends is not read.
    expect(read({ slide: 0, rect: { x: 1, y: 1, w: 0, h: 0 }, vw: 10, vh: 10, items: ["slide.delete"] })).toEqual({ type: "edit-hit", how: "context", slide: 0, at: { x: 0.1, y: 0.1 }, mods: { shift: false, alt: false, mod: false } });
  });
  test("refused: no slide, no place, no page size", () => {
    expect(read({ rect: { x: 1, y: 1, w: 0, h: 0 }, vw: 10, vh: 10 })).toBeNull();
    expect(read({ slide: 0, vw: 10, vh: 10 })).toBeNull();
    expect(read({ slide: 0, rect: { x: 1, y: 1, w: 0, h: 0 }, vw: 0, vh: 10 })).toBeNull();
    expect(read({ slide: -1, rect: { x: 1, y: 1, w: 0, h: 0 }, vw: 10, vh: 10 })).toBeNull();
  });
});

describe("list keys", () => {
  const base = { on: true, text: null, part: null, block: null, sized: null, picture: null, movable: true, canUndo: false, canRedo: false, rail: null, host: {} };
  const item = { ...base, part: { noun: "bullet 2", text: true, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null }, list: { list: "bullets", index: 1, count: 3, noun: "bullet", full: null, last: null, other: null, why: null } };
  const block = { ...base, block: { noun: "bullet", options: { up: true, down: true, remove: true }, why: null } };
  const route = (key: string, s: object, extra: Partial<{ altKey: boolean }> = {}) => routeKey({ key, ...extra }, { from: "page", mac: false, state: s as never });
  test("Delete and Backspace take out the selected item, or the selected block", () => {
    expect(route("Delete", item)).toEqual({ command: "item.delete", key: "Delete" });
    expect(route("Backspace", item)).toEqual({ command: "item.delete", key: "Backspace" });
    expect(route("Delete", block)).toEqual({ command: "block.delete", key: "Delete" });
  });
  test("Alt+Up and Alt+Down reorder; plain arrows still nudge", () => {
    expect(route("ArrowUp", item, { altKey: true })).toEqual({ command: "item.up", key: "Alt+ArrowUp" });
    expect(route("ArrowDown", block, { altKey: true })).toEqual({ command: "block.down", key: "Alt+ArrowDown" });
    expect(route("ArrowUp", item)).toEqual({ command: "nudge.up", key: "ArrowUp" });
  });
});

describe("New slide's keys", () => {
  const RAIL = { index: 2, count: 5, skipped: false, actionable: true, off: null };
  const HOSTED: EditState = { ...NONE, host: { ...NONE.host, newSlide: { off: null } } };
  test("Ctrl+M (Cmd+M outside a Mac) opens the gallery from a slide of the rail, also outside Edit mode", () => {
    expect(route(ctrl("m"), { ...HOSTED, rail: RAIL }, { from: "rail" })).toBe("slide.new");
    expect(route(ctrl("m"), { ...HOSTED, on: false, rail: RAIL }, { from: "rail" })).toBe("slide.new");
    expect(route(ctrl("m"), { ...HOSTED, rail: RAIL }, { from: "rail", mac: true })).toBe("slide.new");
    expect(route(ctrl("m"), { ...HOSTED, rail: { ...RAIL, off: "The assistant is working." } }, { from: "rail" })).toBe("slide.new (off)");
    expect(route(ctrl("m"), { ...HOSTED, rail: { ...RAIL, actionable: false } }, { from: "rail" })).toBe("slide.new (off)");
  });

  test("and from the editor with nothing selected, never from the deck's page or with a part selected", () => {
    expect(route(ctrl("m"), HOSTED)).toBe("slide.new");
    expect(route(ctrl("m"), { ...HOSTED, host: { ...HOSTED.host, newSlide: { off: "Wait." } } })).toBe("slide.new (off)");
    expect(route(ctrl("m"), { ...HOSTED, part: OBJECT.part })).toBeNull();
    expect(route(ctrl("m"), HOSTED, { from: "page" })).toBeNull();
    expect(route(ctrl("m"), { ...HOSTED, on: false })).toBeNull();
    // A host without slide actions (the dev server) has no New slide.
    expect(route(ctrl("m"), NONE)).toBeNull();
    expect(route(ctrl("m"), { ...NONE, rail: RAIL }, { from: "rail" })).toBeNull();
  });

  test("a Mac shows Control+M only (Cmd+M minimizes the window there); elsewhere one Ctrl+M", async () => {
    const { shownKeys } = await import("./keys");
    expect(shownKeys(["Ctrl+M", "Mod+M"], true).map((x) => keyLabel(x, true))).toEqual(["⌃M"]);
    expect(shownKeys(["Ctrl+M", "Mod+M"], false).map((x) => keyLabel(x, false))).toEqual(["Ctrl+M"]);
    expect(shownKeys(["Mod+Z", "Mod+Shift+Z"], true)).toEqual(["Mod+Z", "Mod+Shift+Z"]);
  });
});

describe("New slide in the menus", () => {
  test("first among a slide's actions, in the rail's menu and the slide's own", async () => {
    const { railMenu, slideMenu } = await import("./menu");
    const s: EditState = { ...NONE, host: { ...NONE.host, newSlide: { off: null } }, rail: { index: 1, count: 3, skipped: false, actionable: true, off: null } };
    const rail = railMenu(s).find((g) => g.id === "slide")!;
    expect(rail.items[0]).toMatchObject({ id: "slide.new", title: "New slide after this one...", disabled: null });
    expect(slideMenu(s).find((g) => g.id === "slide")!.items[0]!.id).toBe("slide.new");
    // Not where the host offers no slide actions.
    expect(railMenu({ ...s, host: { ...s.host, slides: false } }).flatMap((g) => g.items.map((i) => i.id))).not.toContain("slide.new");
  });
});

describe("Change layout", () => {
  const RAIL = { index: 1, count: 3, skipped: false, actionable: true, off: null, layoutOff: null };
  const HOSTED: EditState = { ...NONE, host: { ...NONE.host, changeLayout: { off: null } } };
  test("second among a slide's actions, in the rail's menu and the slide's own, off with the slide's reason", async () => {
    const { railMenu, slideMenu } = await import("./menu");
    const s: EditState = { ...HOSTED, host: { ...HOSTED.host, newSlide: { off: null } }, rail: RAIL };
    expect(railMenu(s).find((g) => g.id === "slide")!.items[1]).toMatchObject({ id: "slide.layout", title: "Change layout...", disabled: null, keys: [] });
    expect(slideMenu(s).find((g) => g.id === "slide")!.items[1]!.id).toBe("slide.layout");
    const mdx = railMenu({ ...s, rail: { ...RAIL, layoutOff: "Only a slide made from a layout..." } }).find((g) => g.id === "slide")!.items[1];
    expect(mdx).toMatchObject({ id: "slide.layout", disabled: "Only a slide made from a layout..." });
    expect(railMenu({ ...s, rail: { ...RAIL, off: "The assistant is working." } }).find((g) => g.id === "slide")!.items[1]).toMatchObject({ disabled: "The assistant is working." });
  });

  test("in the editor with nothing selected; never with a part selected, without the host (the dev server), or by a key", () => {
    expect(commandView("slide.layout", HOSTED)).toMatchObject({ shown: true, disabled: null });
    expect(commandView("slide.layout", { ...HOSTED, host: { ...HOSTED.host, changeLayout: { off: "Wait." } } })).toMatchObject({ shown: true, disabled: "Wait." });
    expect(commandView("slide.layout", { ...HOSTED, part: OBJECT.part }).shown).toBe(false);
    expect(commandView("slide.layout", { ...HOSTED, on: false }).shown).toBe(false);
    expect(commandView("slide.layout", NONE).shown).toBe(false);
    expect(commandView("slide.layout", { ...NONE, rail: RAIL }).shown).toBe(false);
    // A rail slide the host says nothing about: not offered.
    expect(commandView("slide.layout", { ...HOSTED, rail: { ...RAIL, layoutOff: undefined } }).shown).toBe(false);
    expect(command("slide.layout").keys).toEqual([]);
  });
});
