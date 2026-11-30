import { describe, expect, test } from "bun:test";
import { PART_NAME } from "./parts";
import { LAYER_PATH } from "./model/layer";
import { LOOSE_TEXT, SELECT_LAYER, SELECT_MAX, SELECT_PART, followChange, marqueeItems, pickPath, pressIntent, reduceSelection, sameSelection, wordAt, type Selection } from "./selection";
import * as Y from "yjs";
import { editFrameSource } from "./frame";

const press = (sel: Selection | null, item: string | null, clicks = 1, text: { value: string; offset: number } | null = { value: "Revenue grew in Q3", offset: 9 }) =>
  reduceSelection(sel, { type: "press", slide: 2, item, text, clicks }).selection;

describe("a press on the slide, object first", () => {
  test("the first click selects the part, with no caret", () => {
    expect(press(null, "bullets.1")).toEqual({ slide: 2, items: ["bullets.1"] });
  });

  test("a second click on the selected part's text puts the caret where it landed", () => {
    const once = press(null, "bullets.1");
    expect(press(once, "bullets.1")).toEqual({ slide: 2, items: ["bullets.1"], text: { path: "bullets.1", from: 9, to: 9 } });
  });

  test("a click on another part selects that one instead", () => {
    const once = press(null, "bullets.1");
    expect(press(once, "bullets.2")).toEqual({ slide: 2, items: ["bullets.2"] });
  });

  test("the same part on another slide is not the selected one", () => {
    const elsewhere: Selection = { slide: 3, items: ["bullets.1"] };
    expect(press(elsewhere, "bullets.1")).toEqual({ slide: 2, items: ["bullets.1"] });
  });

  test("a double click edits with the word under the pointer selected, also on a part not selected yet", () => {
    expect(press(null, "bullets.1", 2)).toEqual({ slide: 2, items: ["bullets.1"], text: { path: "bullets.1", from: 8, to: 12 } });
  });

  test("a triple click selects the whole text", () => {
    expect(press(null, "title", 3)?.text).toEqual({ path: "title", from: 0, to: 18 });
  });

  test("a click beside the text in the selected part keeps it selected, with no caret", () => {
    const once = press(null, "bullets.1");
    expect(press(once, "bullets.1", 1, null)).toEqual({ slide: 2, items: ["bullets.1"] });
  });

  test("a click on empty slide lets go", () => {
    expect(press({ slide: 2, items: ["title"] }, null, 1, null)).toBeNull();
  });

  test("text in no part (a code slide's) goes straight into typing", () => {
    expect(press(null, null)).toEqual({ slide: 2, items: [], text: { path: LOOSE_TEXT, from: 9, to: 9 } });
  });

  test("pressIntent alone, as the page runs it", () => {
    expect(pressIntent({ inObject: true, selected: false, onText: true, clicks: 1 })).toBe("select");
    expect(pressIntent({ inObject: true, selected: true, onText: true, clicks: 1 })).toBe("caret");
    expect(pressIntent({ inObject: true, selected: true, onText: false, clicks: 2 })).toBe("select");
    expect(pressIntent({ inObject: false, selected: false, onText: false, clicks: 1 })).toBe("none");
  });
});

describe("Esc steps out one level", () => {
  const typing: Selection = { slide: 1, items: ["title"], text: { path: "title", from: 2, to: 5 } };
  test("text, then the part, then nothing; a further Esc stays at nothing", () => {
    const a = reduceSelection(typing, { type: "escape" });
    expect(a.selection).toEqual({ slide: 1, items: ["title"] });
    const b = reduceSelection(a.selection, { type: "escape" });
    expect(b).toEqual({ selection: null });
    expect(reduceSelection(b.selection, { type: "escape" })).toEqual({ selection: null });
  });

  test("a code slide's text has no part around it: Esc lets go of everything", () => {
    expect(reduceSelection({ slide: 1, items: [], text: { path: LOOSE_TEXT, from: 0, to: 0 } }, { type: "escape" }).selection).toBeNull();
  });
});

describe("the editor's side", () => {
  test("a pick the editor accepted, then the text in it and its selected words", () => {
    const picked = reduceSelection(null, { type: "picked", slide: 0, item: "bullets.0" }).selection;
    const typing = reduceSelection(picked, { type: "text", slide: 0, range: { path: "bullets.0", from: 4, to: 9 } }).selection;
    expect(typing).toEqual({ slide: 0, items: ["bullets.0"], text: { path: "bullets.0", from: 4, to: 9 } });
    expect(reduceSelection(typing, { type: "text-end" }).selection).toEqual({ slide: 0, items: ["bullets.0"] });
  });

  test("a change says what is selected after it: the marked words stay selected", () => {
    const before: Selection = { slide: 0, items: ["title"], text: { path: "title", from: 4, to: 9 } };
    const after = reduceSelection(before, { type: "changed", selection: { ...before } }).selection;
    expect(sameSelection(after, before)).toBe(true);
    expect(sameSelection(after, { ...before, text: { path: "title", from: 4, to: 8 } })).toBe(false);
  });

  test("Edit mode off or another slide: nothing selected", () => {
    expect(reduceSelection({ slide: 0, items: ["title"] }, { type: "clear" }).selection).toBeNull();
  });

  test("the page's picks as keys: a part by its name, the others never meet a part's name", () => {
    expect(pickPath({ kind: "part", part: "left.bullets.1" })).toBe("left.bullets.1");
    expect(pickPath({ kind: "item", file: "slides/02.mdx", from: 40, to: 70 })).toBe("@i:slides/02.mdx#40-70");
    expect(pickPath({ kind: "block", file: "slides/02.mdx", from: 0, to: 12 })).toBe("@b:slides/02.mdx#0-12");
    expect(pickPath({ kind: "sized", width: 620, height: 440, nth: 0, of: 1 })).toBe("@s:620x440:0:1");
  });
});

describe("several parts at once", () => {
  const toggle = (sel: Selection | null, item: string, slide = 2) => reduceSelection(sel, { type: "toggle", slide, item }).selection;

  test("Shift+click adds a part, and again takes it out; the last one out leaves nothing", () => {
    const one = press(null, "bullets.0");
    const two = toggle(one, "bullets.2");
    expect(two).toEqual({ slide: 2, items: ["bullets.0", "bullets.2"] });
    const three = toggle(two, "title");
    expect(three?.items).toEqual(["bullets.0", "bullets.2", "title"]);
    expect(toggle(three, "bullets.2")?.items).toEqual(["bullets.0", "title"]);
    expect(toggle(toggle({ slide: 2, items: ["title"] }, "title"), "title")).toEqual({ slide: 2, items: ["title"] });
    expect(toggle({ slide: 2, items: ["title"] }, "title")).toBeNull();
  });

  test("with nothing selected, or on another slide, Shift+click starts a selection of its own", () => {
    expect(toggle(null, "title")).toEqual({ slide: 2, items: ["title"] });
    expect(toggle({ slide: 5, items: ["bullets.1"] }, "title")).toEqual({ slide: 2, items: ["title"] });
  });

  test("while typing, Shift+click keeps the part being typed in and adds the other; the text is let go", () => {
    const typing: Selection = { slide: 2, items: ["bullets.1"], text: { path: "bullets.1", from: 3, to: 3 } };
    expect(toggle(typing, "bullets.3")).toEqual({ slide: 2, items: ["bullets.1", "bullets.3"] });
    // A code slide's loose text is no part to keep.
    expect(toggle({ slide: 2, items: [], text: { path: LOOSE_TEXT, from: 0, to: 0 } }, "title")).toEqual({ slide: 2, items: ["title"] });
  });

  test("never more than SELECT_MAX", () => {
    let sel: Selection | null = null;
    for (let i = 0; i < SELECT_MAX + 4; i++) sel = toggle(sel, `bullets.${i}`);
    expect(sel?.items.length).toBe(SELECT_MAX);
  });

  test("a plain click on one of several selected selects that one alone, and does not start typing", () => {
    const group: Selection = { slide: 2, items: ["bullets.0", "bullets.1"] };
    expect(press(group, "bullets.1")).toEqual({ slide: 2, items: ["bullets.1"] });
  });

  test("Esc lets go of all of them at once", () => {
    expect(reduceSelection({ slide: 2, items: ["bullets.0", "title"] }, { type: "escape" })).toEqual({ selection: null });
  });

  test("a box over the slide: its parts in place of the selection, or added with Shift", () => {
    const held: Selection = { slide: 2, items: ["kicker"] };
    expect(reduceSelection(held, { type: "marquee", slide: 2, items: ["title", "bullets.0"] }).selection).toEqual({ slide: 2, items: ["title", "bullets.0"] });
    expect(reduceSelection(held, { type: "marquee", slide: 2, items: ["title", "kicker"], add: true }).selection).toEqual({ slide: 2, items: ["kicker", "title"] });
    expect(reduceSelection(held, { type: "marquee", slide: 2, items: [] }).selection).toBeNull();
  });

  test("what a box takes of the names the page found: items, not their pieces or the list around them", () => {
    // Two bullets and the title in the box: the page finds the list around them, the
    // second line of one of them, and the bullets themselves.
    expect(marqueeItems(["title", "bullets", "bullets.0", "bullets.0.detail", "bullets.1"])).toEqual(["title", "bullets.0", "bullets.1"]);
    // A column with its heading and bullets gives way to them.
    expect(marqueeItems(["left", "left.heading", "left.bullets", "left.bullets.0"])).toEqual(["left.heading", "left.bullets.0"]);
    // A list alone in the box (no bullet touched) is what it selects.
    expect(marqueeItems(["bullets"])).toEqual(["bullets"]);
  });

  test("a box's names are read as untrusted: only part names, each once, capped", () => {
    expect(marqueeItems(["title", "title", "@b:x#1-2", "../x", 5, null, "Title", "bullets.100"])).toEqual(["title"]);
    expect(marqueeItems(Array.from({ length: 80 }, (_, i) => `stat.${i % 99}`)).length).toBe(SELECT_MAX);
  });

  test("Select all is a box over the whole slide", () => {
    const all = marqueeItems(["kicker", "title", "bullets", "bullets.0", "bullets.1", "bullets.2", "bullets.2.detail"]);
    expect(reduceSelection({ slide: 2, items: ["title"], text: { path: "title", from: 0, to: 2 } }, { type: "marquee", slide: 2, items: all }).selection).toEqual({ slide: 2, items: ["kicker", "title", "bullets.0", "bullets.1", "bullets.2"] });
  });

  test("across a change that renumbers: the editor names the parts after it (two bullets duplicated)", () => {
    const before: Selection = { slide: 2, items: ["bullets.1", "bullets.3"] };
    // The copies land at 2 and 5 (the second after the first copy), and are selected.
    expect(reduceSelection(before, { type: "changed", selection: { slide: 2, items: ["bullets.2", "bullets.5"] } }).selection).toEqual({ slide: 2, items: ["bullets.2", "bullets.5"] });
  });

  test("the part pattern here is the editor's own", () => {
    expect(SELECT_PART.source).toBe(PART_NAME.source);
    expect(SELECT_LAYER.source).toBe(LAYER_PATH.source);
    expect(marqueeItems(["title", "layer.t1", "layer.bad name", "layer.s-2"])).toEqual(["title", "layer.t1", "layer.s-2"]);
  });
});

describe("wordAt", () => {
  test("the word under a place, its end included", () => {
    expect(wordAt("Revenue grew in Q3", 2)).toEqual({ from: 0, to: 7 });
    expect(wordAt("Revenue grew in Q3", 7)).toEqual({ from: 0, to: 7 });
    expect(wordAt("Revenue grew in Q3", 18)).toEqual({ from: 16, to: 18 });
  });

  test("letters beyond ASCII and a word's own apostrophe", () => {
    expect(wordAt("Größe der Märkte", 12)).toEqual({ from: 10, to: 16 });
    expect(wordAt("the team's plan", 6)).toEqual({ from: 4, to: 10 });
    expect(wordAt("'quoted' word", 3)).toEqual({ from: 1, to: 7 });
  });

  test("between words: the run of spaces or signs there", () => {
    expect(wordAt("one   two", 4)).toEqual({ from: 3, to: 6 });
    expect(wordAt("up 19% now", 5)).toEqual({ from: 3, to: 5 });
    expect(wordAt("x -- y", 3)).toEqual({ from: 2, to: 4 });
    expect(wordAt("", 0)).toEqual({ from: 0, to: 0 });
  });
});

describe("followChange: the caret through another editor's change to its text", () => {
  test("words put in before the caret move it on; after it, they leave it", () => {
    // The caret at the end of the person's words, another editor types at the start.
    expect(followChange("Train the dispatch team XY700", "Bt700 Train the dispatch team XY700", 29)).toBe(35);
    expect(followChange("Train the dispatch team", "Train the dispatch team soon", 5)).toBe(5);
    expect(followChange("Train the dispatch team", "Train the new dispatch team", 18)).toBe(22);
    expect(followChange("Train the dispatch team", "Train the new dispatch team", 6)).toBe(6);
  });
  test("words taken out before the caret move it back; a caret inside them goes to where they were", () => {
    expect(followChange("Bt Train the team", "Train the team", 17)).toBe(14);
    expect(followChange("Bt Train the team", "Train the team", 1)).toBe(0);
    expect(followChange("Train the whole team", "Train the new team", 13)).toBe(13);
    expect(followChange("Train the whole team", "Train the team", 13)).toBe(10);
  });
  test("an unchanged text, an empty one, a place past the end", () => {
    expect(followChange("abc", "abc", 2)).toBe(2);
    expect(followChange("", "new", 0)).toBe(0);
    expect(followChange("abc", "", 2)).toBe(0);
    expect(followChange("abc", "xabc", 9)).toBe(4);
  });
  test("the same moment as the live document merges it: A's caret at its end, B's words at the start", () => {
    const a = new Y.Doc();
    a.getText("t").insert(0, "Train the dispatch team");
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    a.getText("t").insert(23, " XY700");
    const before = a.getText("t").toString();
    const caret = before.length;
    b.getText("t").insert(0, "Bt700 ");
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
    const after = a.getText("t").toString();
    expect(after).toBe("Bt700 Train the dispatch team XY700");
    const at = followChange(before, after, caret);
    // Enter there cuts the bullet after the person's words, not before them.
    expect([after.slice(0, at), after.slice(at)]).toEqual(["Bt700 Train the dispatch team XY700", ""]);
  });
  test("runs on its own in the page, and the page gets it", () => {
    const alone = new Function(`return (${followChange.toString()})`)() as typeof followChange;
    expect(alone("team XY", "Bt team XY", 7)).toBe(10);
    expect(editFrameSource({ preview: "p", editor: "e" })).toContain(followChange.toString());
  });
});
