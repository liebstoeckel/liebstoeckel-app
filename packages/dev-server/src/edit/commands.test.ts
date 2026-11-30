// The command registry: each command applies to the selections it is for, says why
// when it is off, shows its pressed state, and runs the host's function for it (a
// change goes to the host's one `edit` function as what it asks for).
import { describe, expect, test } from "bun:test";
import { BEHIND_HINT, COMMANDS, LINK_WORDS, linkHref, GROUPS, PRIMARY, blockNoun, command, commandView, runCommand, selectionKind, selectionLevel, STAYS_ON, shortcutSheet, SELECT_KEYS, DRAG_KEYS, TYPING_KEYS, appliesTo, newItem, newItemSize, placeWords, type CommandId, type ManyItem, type EditActions, type EditState } from "./commands";
import { barState, type PlaceKind } from "./messages";

const NONE: EditState = { on: true, text: null, part: null, block: null, sized: null, picture: null, movable: false, canUndo: false, canRedo: false, rail: null, host: { assistant: true, slides: true, nav: true, point: true, shortcuts: true } };
const noMarks = { bold: false, italic: false, strike: false, underline: false, link: false, tone: null, size: null, highlight: null };

/** Today's selections, as the editor has them. */
const FIX = {
  none: NONE,
  // MDX prose, words selected.
  words: { ...NONE, text: barState(true, { marks: { ...noMarks, bold: true }, range: true, whole: false }), block: { noun: "paragraph", options: { up: true, down: false, remove: true }, why: null }, movable: true },
  // MDX prose, a caret only.
  caret: { ...NONE, text: barState(true, { marks: noMarks, range: false, whole: false }) },
  // TSX text matched by value: only its words change.
  plain: { ...NONE, text: barState(false, null) },
  // A layout part with text, bold on, moved.
  part: { ...NONE, part: { noun: "the heading", text: true, current: { bold: true, italic: false, hidden: false, moved: true, tone: "accent" }, figure: null }, movable: true },
  // A layout part without text of its own, with texts inside it (a column).
  frame: { ...NONE, part: { noun: "the left column", text: false, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null }, movable: true },
  // The card around a chart slide's chart: no words in it at all.
  chartFrame: { ...NONE, part: { noun: "the chart", text: false, chart: true, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null }, movable: true },
  // A big-number figure the file states as text.
  figure: { ...NONE, part: { noun: "figure 1", text: true, current: { bold: false, italic: false, hidden: false, moved: false }, figure: { text: "40%" } }, movable: true },
  // A block built in code.
  coded: { ...NONE, block: { noun: "part", options: null, why: "This part is built in code. Ask the assistant to move or remove it." }, movable: true },
  // A chart picked by its size, resize only.
  chart: { ...NONE, sized: { why: null } },
  // A picture in an <Image>.
  picture: { ...NONE, picture: { file: "slides/01.mdx", form: "element", fits: true, path: "images/a.png", alt: "", fit: "contain", focus: "50% 50%", zoom: 1 }, part: null, movable: true },
  // A plain <img> from elsewhere.
  img: { ...NONE, picture: { file: "slides/01.mdx", form: "element", fits: false, path: null, alt: null, fit: "cover", focus: "50% 50%", zoom: 1 } },
  // A slide of the rail.
  rail: { ...NONE, rail: { index: 0, count: 3, skipped: true, actionable: true, off: null } },
  railCoded: { ...NONE, rail: { index: 2, count: 3, skipped: false, actionable: false, off: null } },
  railBusy: { ...NONE, rail: { index: 1, count: 3, skipped: false, actionable: true, off: "The assistant is working on the deck." } },
} satisfies Record<string, EditState>;

const view = (id: CommandId, s: EditState) => commandView(id, s);
/** Why a command is left out of the toolbar and the menus for this kind of selection
 *  (its key says this), or null when it is not left out. */
const absent = (id: CommandId, s: EditState) => {
  const w = command(id).when(s);
  return typeof w === "object" && "absent" in w ? w.absent : null;
};
const shown = (id: CommandId, s: EditState) => view(id, s).shown;

function recorder() {
  const calls: unknown[][] = [];
  const rec = (name: string) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return null;
  };
  // A change is recorded by what it asks for: a mark, a part change, a block move, a list
  // change, a picture change.
  const NAMES = { mark: "format", part: "partChange", block: "blockAction", list: "listOp", picture: "pictureChange", clip: "clip", paste: "paste", duplicate: "duplicate", many: "many", place: "place", placing: "placing", layerPicture: "layerPicture" } as const;
  const a: EditActions = {
    edit: (ask) => {
      const [k, v] = Object.entries(ask)[0]!;
      calls.push([NAMES[k as keyof typeof NAMES], v]);
      return null;
    },
    undo: rec("undo"),
    redo: rec("redo"),
    nudge: rec("nudge"),
    stopText: rec("stopText"),
    unselect: rec("unselect"),
    leave: rec("leave"),
    ask: rec("ask"),
    picture: { replace: rec("replace") },
    slide: rec("slide"),
    askSlide: rec("askSlide"),
    navigate: rec("navigate"),
    point: rec("point"),
    shortcuts: rec("shortcuts"),
    railGo: rec("railGo"),
    toStage: rec("toStage"),
    tell: rec("tell"),
  };
  return { a, calls };
}

describe("every command", () => {
  test("has a title, a known group, an icon, and the shortcut sheet lists every key", () => {
    const groups = new Set(GROUPS.map((g) => g.id));
    for (const c of COMMANDS) {
      expect(c.title(NONE).length).toBeGreaterThan(0);
      expect(groups.has(c.group)).toBe(true);
      expect(c.icon.length).toBeGreaterThan(0);
    }
    const sheet = shortcutSheet();
    const listed = sheet.filter((g) => g.group !== TYPING_KEYS.group).flatMap((g) => g.entries.filter((e) => !SELECT_KEYS.entries.some((x) => x.id === e.id) && !DRAG_KEYS.entries.some((x) => x.id === e.id)).flatMap((e) => e.keys));
    expect(listed.sort()).toEqual(COMMANDS.flatMap((c) => c.keys).sort());
    // The keys a bullet's text takes while typing come right after the list's commands.
    const names = sheet.map((g) => g.group);
    expect(names[names.indexOf("Bullets and figures") + 1]).toBe("While typing in a bullet");
    expect(sheet.find((g) => g.group === TYPING_KEYS.group)!.entries.flatMap((e) => e.keys)).toEqual(["Enter", "Backspace", "Delete", "ArrowUp", "ArrowDown", "Tab", "Shift+Tab"]);
  });

  test("no two commands that can show at once share a key", () => {
    for (const [name, s] of Object.entries(FIX))
      for (const st of [s, { ...s, movable: !s.movable }]) {
        // The rail's own keys only work with the focus on the rail, the others never there.
        const seen = new Map<string, CommandId>();
        for (const c of COMMANDS) {
          if (c.when(st) === "hidden") continue;
          for (const key of c.keys) {
            const k = `${c.rail ? "rail" : "slide"}:${key}`;
            const other = seen.get(k);
            if (other) throw new Error(`${k}: ${other} and ${c.id} both show for ${name}`);
            seen.set(k, c.id);
          }
        }
      }
  });

  test("ids are unique", () => {
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
  });
});

describe("marks", () => {
  test("bold on selected words is pressed when they are bold, and off without a selection or marks", () => {
    expect(view("bold", FIX.words)).toMatchObject({ shown: true, disabled: null, pressed: true });
    expect(view("bold", FIX.caret).disabled).toBe("Select some words first.");
    expect(view("bold", FIX.plain).disabled).toContain("ask the assistant");
    expect(shown("strike", FIX.part)).toBe(false);
    expect(shown("bold", FIX.none)).toBe(false);
  });

  test("bold toggles the words' mark while typing, and all of a part's text otherwise", () => {
    const r = recorder();
    runCommand("bold", FIX.words, r.a);
    runCommand("italic", FIX.words, r.a);
    runCommand("bold", FIX.part, r.a);
    expect(r.calls).toEqual([
      ["format", { unwrap: "bold" }],
      ["format", { wrap: { kind: "format", format: "italic" } }],
      ["partChange", { kind: "style", bold: false }],
    ]);
    expect(view("bold", FIX.part).title).toBe("Bold off for all of the heading");
  });

  test("a disabled command does not run and says why", () => {
    const r = recorder();
    expect(runCommand("bold", FIX.caret, r.a)).toEqual({ refused: "Select some words first." });
    expect(r.calls).toEqual([]);
  });

  test("link asks for its address first, takes it, and removes an existing link", () => {
    const r = recorder();
    expect(runCommand("link", FIX.words, r.a)).toEqual({ input: "link" });
    runCommand("link", FIX.words, r.a, { value: "https://liebstoeckel.app" });
    const linked = { ...FIX.words, text: barState(true, { marks: { ...noMarks, link: true }, range: false, whole: false }) };
    expect(view("link", linked)).toMatchObject({ title: "Remove the link", pressed: true, disabled: null });
    runCommand("link", linked, r.a);
    expect(r.calls).toEqual([
      ["format", { wrap: { kind: "link", href: "https://liebstoeckel.app" } }],
      ["format", { unwrap: "link" }],
    ]);
  });

  test("link checks the address itself: a bare domain or email gets its scheme, anything else is refused in words", () => {
    const r = recorder();
    runCommand("link", FIX.words, r.a, { value: " liebstoeckel.app/docs " });
    runCommand("link", FIX.words, r.a, { value: "someone@example.com" });
    for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "https://a b", "vbscript:x"]) expect(runCommand("link", FIX.words, r.a, { value: bad }), bad).toEqual({ refused: LINK_WORDS.notAddress });
    expect(r.calls).toEqual([
      ["format", { wrap: { kind: "link", href: "https://liebstoeckel.app/docs" } }],
      ["format", { wrap: { kind: "link", href: "mailto:someone@example.com" } }],
    ]);
    expect(linkHref("http://x.test")).toBe("http://x.test");
    expect(linkHref("")).toBeNull();
  });

  test("colour and size: brand tones while typing, plus 'as the slide sets it' on a part; off on a part without text", () => {
    // Words take no soft tint (it does not read as text on the background); a shape's fill does.
    expect(command("colour").options!(FIX.words).map((o) => o.value)).toEqual(["text", "muted", "primary", "accent", "accent2", "primary-deep", "accent-deep", "accent2-deep", "viz-0", "viz-1", "viz-2", "viz-3", "viz-4", "viz-5", null]);
    expect(command("colour").options!(FIX.words).map((o) => o.group ?? null)).toEqual(["text", "text", "brand", "brand", "brand", "strong", "strong", "strong", "chart", "chart", "chart", "chart", "chart", "chart", null]);
    expect(command("layer.fill").options!(FIX.words).map((o) => o.value)).toContain("accent-soft");
    expect(command("colour").options!(FIX.words).find((o) => o.value === "accent2-deep")?.label).toBe("Second accent, strong");
    expect(command("colour").options!(FIX.words).find((o) => o.value === "viz-0")?.label).toBe("Chart colour 1");
    expect(command("colour").options!(FIX.part).at(-1)).toEqual({ value: null, label: "As the slide sets it" });
    expect(view("colour", FIX.part).value).toBe("accent");
    expect(view("size", FIX.frame).disabled).toContain("click a text inside it");
    const r = recorder();
    expect(runCommand("colour", FIX.words, r.a)).toEqual({ input: "colour" });
    runCommand("colour", FIX.words, r.a, { value: "accent" });
    // A part with a size of its own: "as the slide sets it" takes it off; one without says so.
    runCommand("size", { ...FIX.part, part: { ...FIX.part.part, current: { ...FIX.part.part.current, size: "lg" } } }, r.a, { value: null });
    expect(runCommand("size", FIX.part, r.a, { value: null })).toEqual({ refused: "This has no size of its own: it is as the slide sets it." });
    runCommand("colour", FIX.words, r.a, { value: "neon" });
    expect(r.calls).toEqual([
      ["format", { restyle: "tone", value: "accent" }],
      ["partChange", { kind: "style", size: null }],
    ]);
  });
  test("underline (Mod+U) and highlight go on words; Default and None take a colour and a highlight off", () => {
    expect(command("underline").keys).toEqual(["Mod+U"]);
    expect(shown("underline", FIX.part)).toBe(false);
    expect(shown("highlight", FIX.part)).toBe(false);
    expect(command("highlight").options!(FIX.words)).toEqual([
      { value: "primary", label: "Primary" },
      { value: "accent", label: "Accent" },
      { value: "accent2", label: "Second accent" },
      { value: null, label: "None" },
    ]);
    const marked = { ...FIX.words, text: barState(true, { marks: { ...noMarks, underline: true, tone: "accent-soft", highlight: "accent" }, range: true, whole: false }) };
    expect(view("underline", marked).pressed).toBe(true);
    expect(view("highlight", marked).value).toBe("accent");
    expect(view("colour", marked).value).toBe("accent-soft");
    const r = recorder();
    runCommand("underline", FIX.words, r.a);
    runCommand("underline", marked, r.a);
    runCommand("highlight", FIX.words, r.a, { value: "accent2" });
    runCommand("highlight", marked, r.a, { value: null });
    runCommand("highlight", FIX.words, r.a, { value: null });
    runCommand("highlight", FIX.words, r.a, { value: "accent-soft" });
    runCommand("colour", marked, r.a, { value: null });
    runCommand("colour", FIX.words, r.a, { value: null });
    expect(r.calls).toEqual([
      ["format", { wrap: { kind: "format", format: "underline" } }],
      ["format", { unwrap: "underline" }],
      ["format", { restyle: "highlight", value: "accent2" }],
      ["format", { unwrap: "highlight" }],
      ["format", { unwrap: "tone" }],
    ]);
  });
});

describe("parts, blocks, pictures", () => {
  test("align, hide, reset and the figure follow the selected part", () => {
    expect(view("align", FIX.frame).disabled).toContain("Alignment goes on its words");
    expect(view("hide", FIX.part)).toMatchObject({ shown: true, pressed: false });
    expect(view("reset", FIX.part).disabled).toBeNull();
    expect(view("reset", FIX.figure).disabled).toBe("Nothing to reset: figure 1 is as the slide places it.");
    expect(view("figure", FIX.figure)).toMatchObject({ shown: true, value: "40%" });
    expect(shown("figure", FIX.part)).toBe(false);
    const r = recorder();
    runCommand("hide", FIX.part, r.a);
    runCommand("align", FIX.part, r.a, { value: "center" });
    runCommand("figure", FIX.figure, r.a, { value: "45%" });
    expect(r.calls).toEqual([
      ["partChange", { kind: "hide", hidden: true }],
      ["partChange", { kind: "style", align: "center" }],
      ["partChange", { kind: "figure", text: "45%" }],
    ]);
  });

  test("Place freely: on a part that can be placed freely, from the box the page showed; off with the reason; Put back on the item it became", () => {
    const part = { ...FIX.part, part: { ...FIX.part.part, path: "title", free: null } };
    expect(shown("part.free", FIX.part)).toBe(false);
    expect(view("part.free", part)).toMatchObject({ shown: true, disabled: null });
    expect(view("part.free", { ...part, part: { ...part.part, free: "A bullet or a figure belongs to its list." } }).disabled).toBe("A bullet or a figure belongs to its list.");
    const r = recorder();
    // Not shown yet where the part is: refused, nothing asked.
    expect(runCommand("part.free", part, r.a)).toEqual({ refused: expect.stringContaining("not shown where") });
    runCommand("part.free", { ...part, boxes: { title: { x: 96, y: 200, w: 900, h: 120, own: 72, words: { x: 96, y: 200, w: 900, h: 120 } } } }, r.a);
    const layer = { id: "title", kind: "text" as const, shape: null, index: 0, count: 1, handles: "text" as const, tone: null, step: 0, look: "title", align: null, bold: false, italic: false, fill: null, stroke: null, weight: null, radius: null };
    const item = { ...NONE, part: { noun: "the text box", text: true, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null, path: "layer.title", layer: { ...layer, freed: { part: "title", noun: "the heading" } } }, movable: true };
    expect(view("layer.putBack", item)).toMatchObject({ shown: true, title: expect.stringContaining("Put the heading back into the layout") });
    expect(shown("layer.putBack", { ...item, part: { ...item.part, layer } })).toBe(false);
    expect(shown("part.free", item)).toBe(false);
    runCommand("layer.putBack", item, r.a);
    runCommand("item.delete", item, r.a);
    expect(r.calls).toEqual([
      ["partChange", { kind: "free", box: { x: 96, y: 200, w: 900, h: 120, words: { x: 96, y: 200, w: 900, h: 120 }, own: 72 } }],
      ["tell", "The heading is placed freely now: drag it anywhere. Back into the layout puts it back."],
      ["partChange", { kind: "putBack" }],
      ["tell", "The heading is back in the layout, in its look there."],
      [undefined, [{ op: "remove", path: "layer.title" }, { op: "override", path: "title", patch: { kind: "hide", hidden: true } }]],
      ["tell", "The text box deleted. The heading stays hidden in the slide: select it in Edit mode and Show brings it back."],
    ]);
  });

  test("one order per slide: the steps a layer item takes, as the file allows them; a moved layout part's order among the layout's parts", () => {
    const layer = { id: "s1", kind: "shape" as const, shape: "rect" as const, index: 0, count: 2, handles: "box" as const, tone: null, step: 0, look: null, align: null, bold: false, italic: false, fill: "muted", stroke: null, weight: null, radius: null, behind: false, order: { forward: null, backward: null, front: null, back: "It is at the back already, behind the layout's own text and pictures." } };
    const item = { ...NONE, part: { noun: "the rectangle", text: false, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null, path: "layer.s1", layer }, movable: true };
    expect(view("layer.backward", item)).toMatchObject({ shown: true, disabled: null, title: expect.stringContaining("behind it") });
    expect(view("layer.back", item).disabled).toBe("It is at the back already, behind the layout's own text and pictures.");
    const r = recorder();
    runCommand("layer.backward", item, r.a);
    runCommand("layer.front", item, r.a);
    expect(r.calls).toEqual([
      [undefined, [{ op: "order", path: "layer.s1", to: "backward" }]],
      [undefined, [{ op: "order", path: "layer.s1", to: "front" }]],
    ]);
    // A layout part: off with the reason the file gives, else -1, none, 1.
    const part = (current: object) => ({ ...NONE, part: { noun: "the chart", text: false, current: { bold: false, italic: false, hidden: false, moved: true, ...current }, figure: null, path: "chart" }, movable: true });
    expect(shown("layer.forward", FIX.part)).toBe(false);
    expect(view("layer.forward", part({ order: "Only a part moved by hand has an order of its own." })).disabled).toBe("Only a part moved by hand has an order of its own.");
    expect(view("layer.backward", part({ order: null, z: -1 })).disabled).toBe("The chart is behind the layout's other parts already.");
    expect(view("layer.front", part({ order: null, z: 1 })).disabled).toBe("The chart is in front of the layout's other parts already.");
    const p = recorder();
    runCommand("layer.backward", part({ order: null }), p.a);
    runCommand("layer.forward", part({ order: null, z: -1 }), p.a);
    runCommand("layer.forward", part({ order: null }), p.a);
    runCommand("layer.back", part({ order: null, z: 1 }), p.a);
    expect(p.calls).toEqual([
      ["partChange", { kind: "order", z: -1 }],
      ["partChange", { kind: "order", z: null }],
      ["partChange", { kind: "order", z: 1 }],
      ["partChange", { kind: "order", z: -1 }],
    ]);
  });

  test("Tab, Shift+Tab and Select what is underneath: with a part selected, never while typing, where the host offers them", () => {
    const host = { ...FIX.part, host: { ...FIX.part.host, walk: true } };
    for (const id of ["select.next", "select.prev", "select.under"] as const) {
      expect(shown(id, host)).toBe(true);
      expect(shown(id, FIX.part)).toBe(false);
      expect(shown(id, { ...host, text: barState(false, null) })).toBe(false);
      expect(shown(id, { ...NONE, host: host.host })).toBe(false);
    }
    expect(command("select.next").keys).toEqual(["Tab"]);
    expect(command("select.prev").keys).toEqual(["Shift+Tab"]);
    const calls: string[] = [];
    const a = { ...recorder().a, walk: (to: string) => void calls.push(to) };
    runCommand("select.next", host, a);
    runCommand("select.prev", host, a);
    runCommand("select.under", host, a);
    expect(calls).toEqual(["next", "prev", "under"]);
  });

  test("a shape in front filled for the first time says how it goes behind the text", () => {
    const layer = { id: "s1", kind: "shape" as const, shape: "rect" as const, index: 0, count: 1, handles: "box" as const, tone: null, step: 0, look: null, align: null, bold: false, italic: false, fill: null, stroke: null, weight: null, radius: null, behind: false, order: { forward: "x", backward: null, front: "x", back: null } };
    const item = { ...NONE, part: { noun: "the rectangle", text: false, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null, path: "layer.s1", layer }, movable: true };
    const r = recorder();
    runCommand("layer.fill", item, r.a, { value: "muted" });
    runCommand("layer.fill", { ...item, part: { ...item.part, layer: { ...layer, fill: "muted" } } }, r.a, { value: "accent" });
    expect(r.calls.filter((c) => c[0] === "tell")).toEqual([["tell", BEHIND_HINT]]);
  });

  test("a part change's refusal comes back in words, also from an async host", async () => {
    const a = { ...recorder().a, edit: async () => "Someone changed it." };
    expect(await runCommand("hide", FIX.part, a)).toEqual({ refused: "Someone changed it." });
  });

  test("block moves say where the block is, a block in code says why", () => {
    expect(view("block.up", FIX.words).disabled).toBeNull();
    expect(view("block.down", FIX.words).disabled).toBe("The paragraph is at the bottom");
    expect(view("block.delete", FIX.coded).disabled).toContain("built in code");
    const r = recorder();
    runCommand("block.up", FIX.words, r.a);
    expect(r.calls).toEqual([["blockAction", "up"]]);
    expect(blockNoun("li")).toBe("bullet");
  });

  test("picture tools: fit pressed, focus off while it fits, a plain img says why", () => {
    expect(view("picture.fit", FIX.picture)).toMatchObject({ pressed: true, disabled: null });
    expect(view("picture.focus", FIX.picture).disabled).toContain("fills its frame");
    // A plain img never takes them: left out, the reason kept for a key.
    expect(view("picture.fill", FIX.img).shown).toBe(false);
    expect(absent("picture.fill", FIX.img)).toContain("Image");
    expect(absent("picture.replace", FIX.img)).toContain("not one of the deck's own files");
    const r = recorder();
    expect(runCommand("picture.description", FIX.picture, r.a)).toEqual({ input: "description" });
    runCommand("picture.fill", FIX.picture, r.a);
    runCommand("picture.description", FIX.picture, r.a, { value: "Loaves on the counter" });
    expect(r.calls).toEqual([
      ["pictureChange", { kind: "fit", fit: "cover" }],
      ["pictureChange", { kind: "alt", alt: "Loaves on the counter" }],
    ]);
  });

  test("Crop: asks for its layer, then writes fill, focus and zoom as one change", () => {
    // Offered also while the picture fits its frame (the crop fills it again).
    expect(view("picture.crop", FIX.picture)).toMatchObject({ shown: true, disabled: null, pressed: false });
    expect(view("picture.crop", { ...FIX.picture, picture: { ...FIX.picture.picture!, fit: "cover", zoom: 2 } }).pressed).toBe(true);
    expect(absent("picture.crop", FIX.img)).toContain("Image");
    expect(view("picture.crop", { ...FIX.picture, picture: { ...FIX.picture.picture!, zoomCode: true } }).disabled).toContain("set in code");
    const r = recorder();
    expect(runCommand("picture.crop", FIX.picture, r.a)).toEqual({ input: "crop" });
    runCommand("picture.crop", FIX.picture, r.a, { crop: { x: 100, y: 50, zoom: 1.5 } });
    expect(r.calls).toEqual([["pictureChange", { kind: "crop", x: 100, y: 50, zoom: 1.5 }]]);
  });
});

describe("selection, moving and slides", () => {
  test("Esc steps out one level: the text, the part, then nothing; it never leaves Edit mode", () => {
    expect(selectionLevel(FIX.words)).toBe("text");
    expect(selectionLevel(FIX.part)).toBe("object");
    expect(selectionLevel(FIX.chart)).toBe("object");
    expect(selectionLevel(FIX.none)).toBe("none");
    const r = recorder();
    runCommand("escape", FIX.words, r.a);
    runCommand("escape", FIX.part, r.a);
    // A further Esc with nothing selected: no command, only the words on how to leave.
    expect(runCommand("escape", FIX.none, r.a)).toEqual({ refused: STAYS_ON.button });
    expect(r.calls).toEqual([["stopText"], ["unselect"]]);
    // In the words of the host: the dashboard's mode switch, the dev shell's Edit button.
    expect(view("escape", { ...FIX.none, host: { ...FIX.none.host, modes: true } }).disabled).toBe("Edit mode stays on. Look or E leaves it.");
    expect(view("escape", FIX.none).disabled).toBe("Edit mode stays on. The Edit button or E leaves it.");
    expect(shown("escape", { ...FIX.none, on: false })).toBe(false);
  });

  test("the sheet's Esc row says its levels once", () => {
    const row = shortcutSheet().flatMap((g) => g.entries).find((e) => e.id === "escape")!;
    expect(row.title).toBe("Step out: the text, then the part (or all the selected parts), then nothing selected");
    expect(row.when).toBe("Edit mode stays on until you leave it (E, or Look)");
  });

  test("arrows nudge what moves (Shift: 10 px) and turn slides with nothing that moves", () => {
    expect(shown("nudge.left", FIX.part)).toBe(true);
    expect(shown("slide.prev", FIX.part)).toBe(false);
    expect(shown("nudge.left", FIX.none)).toBe(false);
    expect(shown("slide.prev", FIX.none)).toBe(true);
    // Typing keeps the arrows for the caret.
    expect(shown("nudge.left", FIX.words)).toBe(false);
    const r = recorder();
    /** The key that started a command, as the router passes it. */
    const pressed = (name: string) => ({ key: name });
    runCommand("nudge.left", FIX.part, r.a, pressed("Shift+ArrowLeft"));
    runCommand("nudge.down", FIX.part, r.a, pressed("ArrowDown"));
    runCommand("slide.next", FIX.none, r.a);
    expect(r.calls).toEqual([["nudge", -10, 0], ["nudge", 0, 1], ["navigate", "next"]]);
  });

  test("undo and redo are off with nothing to take back", () => {
    expect(view("undo", FIX.none).disabled).toBe("Nothing of yours to undo");
    expect(view("redo", { ...FIX.none, canRedo: true }).disabled).toBeNull();
  });

  test("the rail's slide actions: off while the assistant works, refused for a slide in code, ends of the list", () => {
    expect(view("slide.skip", FIX.rail).title).toBe("Show when presenting");
    expect(view("slide.moveUp", FIX.rail).disabled).toBe("This is the first slide.");
    expect(view("slide.moveDown", FIX.railCoded).disabled).toContain("built in code");
    expect(view("slide.delete", FIX.railBusy).disabled).toBe("The assistant is working on the deck.");
    expect(shown("slide.ask", FIX.railCoded)).toBe(true);
    expect(shown("slide.ask", FIX.rail)).toBe(false);
    expect(shown("slide.duplicate", FIX.none)).toBe(false);
    const r = recorder();
    runCommand("slide.skip", FIX.rail, r.a);
    runCommand("slide.moveDown", FIX.rail, r.a);
    runCommand("slide.ask", FIX.railCoded, r.a);
    expect(r.calls).toEqual([
      ["slide", { kind: "skip", index: 0, skip: false }],
      ["slide", { kind: "move", from: 0, to: 1 }],
      ["askSlide", 2],
    ]);
  });

  test("the rail's walk: Up, Down, Home and End stay inside the list, Enter goes to the stage", () => {
    const r = recorder();
    const at = (index: number) => ({ ...NONE, rail: { index, count: 3, skipped: false, actionable: true, off: null } });
    runCommand("rail.prev", at(0), r.a);
    runCommand("rail.next", at(0), r.a);
    runCommand("rail.next", at(2), r.a);
    runCommand("rail.first", at(2), r.a);
    runCommand("rail.last", at(0), r.a);
    runCommand("rail.stage", at(1), r.a);
    expect(r.calls).toEqual([["railGo", 0], ["railGo", 1], ["railGo", 2], ["railGo", 0], ["railGo", 2], ["railGo", 1], ["toStage"]]);
    // Off the rail they are not there.
    expect(shown("rail.next", NONE)).toBe(false);
    // They walk also while the assistant works; the slide actions wait.
    expect(view("rail.next", FIX.railBusy).disabled).toBeNull();
    expect(view("slide.duplicate", FIX.railBusy).disabled).toBe("The assistant is working on the deck.");
  });

  test("ask the assistant needs a selection and an assistant", () => {
    expect(shown("ask", FIX.part)).toBe(true);
    expect(shown("ask", FIX.none)).toBe(false);
    expect(shown("ask", { ...FIX.part, host: {} })).toBe(false);
  });

  test("E leaves Edit mode and P points while not typing; the sheet only where the host has one", () => {
    expect(shown("mode.leave", FIX.part)).toBe(true);
    expect(shown("mode.leave", FIX.words)).toBe(false);
    expect(shown("mode.point", FIX.none)).toBe(true);
    expect(shown("shortcuts", { ...FIX.none, host: {} })).toBe(false);
  });
});

describe("list commands", () => {
  const bullet = (index: number | null, more: Partial<NonNullable<EditState["list"]>> = {}): EditState => ({
    ...NONE,
    part: { noun: index === null ? "the list" : `bullet ${index + 1}`, text: index !== null, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null },
    list: { list: "bullets", index, count: 3, noun: "bullet", full: null, last: null, other: null, why: null, ...more },
    movable: true,
  });

  test("add, move, delete on a bullet; add at the end on the list around them", () => {
    const { a, calls } = recorder();
    runCommand("item.add", bullet(1), a);
    runCommand("item.up", bullet(1), a);
    runCommand("item.down", bullet(1), a);
    runCommand("item.delete", bullet(1), a);
    runCommand("item.add", bullet(null), a);
    expect(calls).toEqual([
      ["listOp", { op: "insert", list: "bullets", index: 2 }],
      ["listOp", { op: "move", path: "bullets.1", to: { list: "bullets", index: 0 } }],
      ["listOp", { op: "move", path: "bullets.1", to: { list: "bullets", index: 2 } }],
      ["listOp", { op: "remove", path: "bullets.1" }],
      ["listOp", { op: "insert", list: "bullets", index: 3 }],
    ]);
    expect(view("item.add", bullet(null)).title).toBe("Add a bullet");
    expect(shown("item.up", bullet(null))).toBe(false);
  });

  test("off with the reason at the ends and bounds", () => {
    expect(view("item.up", bullet(0)).disabled).toBe("This is the first bullet.");
    expect(view("item.down", bullet(2)).disabled).toBe("This is the last bullet.");
    expect(view("item.add", bullet(1, { full: "A big-number slide shows at most four figures." })).disabled).toBe("A big-number slide shows at most four figures.");
    expect(view("item.delete", bullet(0, { last: "keeps one" })).disabled).toBe("keeps one");
    expect(view("item.add", bullet(0, { why: "code" })).disabled).toBe("code");
  });

  test("to the other column only where there is one", () => {
    const { a, calls } = recorder();
    const s = bullet(2, { list: "left.bullets", other: { list: "right.bullets", words: "the right column", full: null } });
    expect(view("item.otherColumn", s).title).toBe("Move to the right column");
    runCommand("item.otherColumn", s, a);
    expect(calls).toEqual([["listOp", { op: "move", path: "left.bullets.2", to: { list: "right.bullets", index: 0 } }]]);
    expect(shown("item.otherColumn", bullet(1))).toBe(false);
  });

  test("Delete on a part that is no item hides it, and says it is not gone", () => {
    const { a, calls } = recorder();
    runCommand("item.delete", FIX.part, a);
    expect(calls).toEqual([["partChange", { kind: "hide", hidden: true }], ["tell", "The heading is hidden, not deleted. Show brings it back."]]);
    expect(view("item.delete", { ...FIX.part, part: { ...FIX.part.part, current: { ...FIX.part.part.current, hidden: true } } }).disabled).toBe("The heading is hidden already. Show brings it back.");
  });

  test("with a piece of an item selected (a figure's label), Delete hides that piece, the rest works on the item", () => {
    const { a, calls } = recorder();
    const s = bullet(1, { piece: true });
    expect(view("item.delete", s).title).toContain("hides");
    runCommand("item.delete", s, a);
    runCommand("item.add", s, a);
    expect(calls).toEqual([["partChange", { kind: "hide", hidden: true }], ["tell", "Bullet 2 is hidden, not deleted. Show brings it back."], ["listOp", { op: "insert", list: "bullets", index: 2 }]]);
  });

  test("they change the source, and stay out of typing", () => {
    for (const id of ["item.add", "item.up", "item.down", "item.otherColumn", "item.delete"] as const) {
      expect(command(id).changes, id).toBe(true);
      expect(shown(id, { ...bullet(1), text: barState(true, null) }), id).toBe(false);
    }
  });
});

describe("copy, cut, paste and duplicate", () => {
  const bullet = (index: number | null, more: Partial<NonNullable<EditState["list"]>> = {}): EditState => ({
    ...NONE,
    part: { noun: index === null ? "the list" : `bullet ${index + 1}`, text: index !== null, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null },
    list: { list: "bullets", index, count: 3, noun: "bullet", full: null, last: null, other: null, why: null, ...more },
    movable: true,
  });
  const clip = { kind: "text" as const, lines: ["a"] };

  test("on a bullet: each asks the host for its change; paste without a clip takes the editor's last copy", () => {
    const { a, calls } = recorder();
    runCommand("copy", bullet(1), a);
    runCommand("cut", bullet(1), a);
    runCommand("duplicate", bullet(1), a);
    runCommand("paste", bullet(1), a, { clip });
    expect(calls).toEqual([
      ["clip", "copy"],
      ["clip", "cut"],
      ["duplicate", true],
      ["paste", clip],
    ]);
    expect(runCommand("paste", bullet(1), a)).toEqual({ refused: "Nothing copied here yet. To paste from another app, press Ctrl+V (Cmd+V on a Mac)." });
    runCommand("paste", bullet(1), { ...a, lastClip: () => clip });
    expect(calls[calls.length - 1]).toEqual(["paste", clip]);
    expect(view("paste", bullet(1)).title).toBe("Paste after bullet 2");
    expect(view("duplicate", bullet(1)).title).toBe("Duplicate bullet 2");
  });

  test("a title copies and takes a paste over it; it is not cut or duplicated", () => {
    expect(view("copy", FIX.part).disabled).toBeNull();
    expect(view("paste", FIX.part).title).toBe("Paste over the heading");
    expect(view("cut", FIX.part).disabled).toBe("The heading stays on the slide: copy it instead.");
    expect(shown("duplicate", FIX.part)).toBe(false);
  });

  test("off with words: a full list, the last item, a block, a chart; hidden while typing (the text's own)", () => {
    expect(view("duplicate", bullet(1, { full: "This list takes at most twelve bullets." })).disabled).toBe("This list takes at most twelve bullets.");
    expect(view("cut", bullet(0, { last: "keeps one" })).disabled).toBe("keeps one");
    // Never for a block or a chart: left out, and the key says why.
    expect(view("copy", FIX.coded).shown).toBe(false);
    expect(absent("copy", FIX.coded)).toContain("slides made from a layout");
    expect(absent("paste", FIX.chart)).toBe("Only texts, bullets and figures can be copied by hand.");
    expect(runCommand("copy", FIX.chart, recorder().a)).toEqual({ refused: "Only texts, bullets and figures can be copied by hand." });
    expect(view("copy", { ...bullet(1), part: { ...bullet(1).part!, copyWhy: "in code" } }).disabled).toBe("in code");
    for (const id of ["copy", "cut", "duplicate"] as const) expect(shown(id, FIX.caret), id).toBe(false);
    expect(shown("paste", FIX.caret)).toBe(true);
    expect(shown("paste", FIX.plain)).toBe(false);
    expect(shown("paste", NONE)).toBe(false);
  });

  test("the rail: copy a slide, paste it after one once a slide is copied", () => {
    const { a, calls } = recorder();
    const withClip: EditActions = { ...a, slideClip: (w, i) => void calls.push(["slideClip", w, i]) };
    expect(view("slide.paste", FIX.rail).disabled).toBe("Copy a slide in this list first.");
    runCommand("slide.copy", FIX.rail, withClip);
    runCommand("slide.paste", { ...FIX.rail, slideCopied: true }, withClip);
    expect(calls).toEqual([["slideClip", "copy", 0], ["slideClip", "paste", 0]]);
    expect(view("slide.copy", FIX.railCoded).disabled).toContain("built in code");
  });

  test("the paste keys come as the browser's paste event: never routed from a keydown", () => {
    expect(command("paste").pasteKey).toBe(true);
    expect(command("slide.paste").pasteKey).toBe(true);
    expect(command("cut").changes && command("paste").changes && command("duplicate").changes).toBe(true);
  });
});

describe("several parts selected", () => {
  const plain = { bold: false, italic: false, hidden: false, moved: false };
  const it = (path: string, current: Partial<ManyItem["current"]> = {}, more: Partial<ManyItem> = {}): ManyItem => ({ path, noun: path.startsWith("bullets.") ? `bullet ${Number(path.split(".")[1]) + 1}` : "the heading", text: true, item: path.startsWith("bullets."), current: { ...plain, ...current }, ...more });
  const many = (items: ManyItem[], deleteWhy: string | null = null): EditState => ({ ...NONE, many: { items, deleteWhy }, movable: true });

  test("Bold shows pressed when all have it, mixed when one of two has it, and sets the one value for all", () => {
    expect(view("bold", many([it("bullets.0", { bold: true }), it("bullets.1", { bold: true })]))).toMatchObject({ pressed: true, mixed: false });
    const mixed = many([it("bullets.0", { bold: true }), it("bullets.1")]);
    expect(view("bold", mixed)).toMatchObject({ shown: true, pressed: false, mixed: true, disabled: null });
    const { a, calls } = recorder();
    runCommand("bold", mixed, a);
    // Mixed: Bold puts it on all of them; with all bold, it takes it off all.
    runCommand("bold", many([it("bullets.0", { bold: true }), it("title", { bold: true })]), a);
    expect(calls).toEqual([["many", { kind: "style", bold: true }], ["many", { kind: "style", bold: false }]]);
  });

  test("text styles only when every selected part has words; the title says how many", () => {
    // A mix with a picture: no text group at all (a mark would skip the picture unseen).
    const s = many([it("bullets.0"), it("bullets.1"), it("image", {}, { text: false, noun: "the picture" })]);
    for (const id of ["bold", "italic", "colour", "size", "size.up", "align"] as const) expect(view(id, s).shown, id).toBe(false);
    expect(absent("bold", s)).toContain("Select only parts with words");
    expect(runCommand("bold", s, recorder().a)).toEqual({ refused: absent("bold", s)! });
    expect(view("bold", many([it("bullets.0"), it("bullets.1")])).title).toBe("Bold: two parts");
    expect(absent("colour", many([it("image", {}, { text: false }), it("chart", {}, { text: false })]))).toBe("None of the selected parts has words to format.");
    expect(appliesTo(3, 3)).toBe("three parts");
  });

  test("Colour, Size and Align show the value all share, else none; a choice goes to all", () => {
    expect(view("colour", many([it("bullets.0", { tone: "accent" }), it("bullets.1", { tone: "accent" })])).value).toBe("accent");
    expect(view("colour", many([it("bullets.0", { tone: "accent" }), it("bullets.1")])).value).toBeNull();
    expect(view("align", many([it("title", { align: "center" }), it("kicker", { align: "center" })])).value).toBe("center");
    const { a, calls } = recorder();
    runCommand("colour", many([it("bullets.0"), it("bullets.2"), it("bullets.3")]), a, { value: "accent" });
    runCommand("size", many([it("bullets.0", { step: 2 }), it("title")]), a, { value: null });
    expect(calls).toEqual([["many", { kind: "style", tone: "accent" }], ["many", { kind: "style", size: null }]]);
    expect(command("colour").options!(many([it("title"), it("kicker")])).some((o) => o.value === null)).toBe(true);
  });

  test("Hide: pressed when all are hidden, mixed when some; shows them all again from there", () => {
    expect(view("hide", many([it("title", { hidden: true }), it("kicker")]))).toMatchObject({ pressed: false, mixed: true });
    const { a, calls } = recorder();
    runCommand("hide", many([it("title", { hidden: true }), it("kicker", { hidden: true })]), a);
    runCommand("hide", many([it("title", { hidden: true }), it("kicker")]), a);
    expect(calls).toEqual([["many", { kind: "hide", hidden: false }], ["many", { kind: "hide", hidden: true }]]);
  });

  test("Delete takes them all (Delete and Backspace), or says why a list keeps its items", () => {
    const { a, calls } = recorder();
    runCommand("item.delete", many([it("bullets.0"), it("bullets.2")]), a);
    expect(calls).toEqual([["many", { kind: "delete" }]]);
    expect(view("item.delete", many([it("bullets.0"), it("bullets.1")], "This list keeps at least one bullet.")).disabled).toBe("This list keeps at least one bullet.");
    expect(command("item.delete").keys).toEqual(["Delete", "Backspace"]);
  });

  test("Duplicate copies the items; Copy, Cut and Paste take one part at a time", () => {
    const s = many([it("bullets.0"), it("title")]);
    const { a, calls } = recorder();
    runCommand("duplicate", s, a);
    expect(calls).toEqual([["many", { kind: "duplicate" }]]);
    expect(absent("duplicate", many([it("title"), it("kicker", {}, { item: false })]))).toBe("Only bullets, figures, text boxes, pictures and shapes can be duplicated.");
    // Text boxes, pictures and shapes duplicate together too.
    expect(shown("duplicate", many([it("layer.t1", {}, { item: false }), it("layer.s1", {}, { item: false })]))).toBe(true);
    // A host that does not copy several: one part at a time.
    for (const id of ["copy", "cut", "paste"] as const) expect(absent(id, s), id).toContain("one part at a time");
  });

  test("Copy, Cut and Paste of several where the host copies them together", () => {
    const withClip = (copyWhy: string | null, deleteWhy: string | null = null): EditState => ({ ...NONE, many: { items: [it("layer.t1", {}, { item: false }), it("layer.s1", {}, { item: false })], deleteWhy, copyWhy }, movable: true });
    const ok = withClip(null);
    for (const id of ["copy", "cut", "paste"] as const) expect(view(id, ok), id).toMatchObject({ shown: true, disabled: null });
    expect(view("copy", ok).title).toBe("Copy them");
    const { a, calls } = recorder();
    runCommand("copy", ok, a);
    runCommand("cut", ok, a);
    expect(calls).toEqual([["clip", "copy"], ["clip", "cut"]]);
    // Not together: said why, and Cut follows Delete's bounds.
    expect(view("copy", withClip("Several parts copy together when...")).disabled).toBe("Several parts copy together when...");
    expect(view("cut", withClip(null, "This list keeps at least one bullet.")).disabled).toBe("This list keeps at least one bullet.");
  });

  test("what does not apply to several stays out: strike, links, the figure, list moves, the assistant", () => {
    const s = many([it("bullets.0"), it("bullets.1")]);
    for (const id of ["strike", "link", "figure", "item.add", "item.up", "item.down", "item.otherColumn", "ask"] as const) expect(shown(id, s), id).toBe(false);
    // The arrows nudge them all, Esc lets go of all of them.
    expect(shown("nudge.left", s)).toBe(true);
    expect(view("escape", s).title).toBe("Let go of the parts");
    expect(selectionLevel(s)).toBe("object");
  });

  test("Select all: Ctrl/Cmd+A where the host offers it, not while typing (that is all of the text)", () => {
    expect(shown("select.all", NONE)).toBe(false);
    const host = { ...NONE, host: { ...NONE.host, selectAll: true } };
    expect(shown("select.all", host)).toBe(true);
    expect(shown("select.all", { ...FIX.caret, host: host.host })).toBe(false);
    const { a, calls } = recorder();
    runCommand("select.all", host, { ...a, selectAll: () => void calls.push(["selectAll"]) });
    expect(calls).toEqual([["selectAll"]]);
    expect(command("select.all").keys).toEqual(["Mod+A"]);
  });

  test("the sheet lists Shift+click and the box", () => {
    const sel = shortcutSheet().find((g) => g.group === "Selection")!;
    expect(sel.entries.map((e) => e.id)).toEqual(["escape", "select.all", "select.next", "select.prev", "select.add", "select.box", "select.under"]);
  });
});

describe("Align and Distribute", () => {
  const plain = { bold: false, italic: false, hidden: false, moved: false };
  const it = (path: string): ManyItem => ({ path, noun: path, text: true, item: false, current: plain });
  const boxes = {
    "layer.s1": { x: 100, y: 200, w: 100, h: 100 },
    "layer.s2": { x: 300, y: 180, w: 60, h: 60 },
    "layer.s3": { x: 700, y: 240, w: 100, h: 80 },
    "bullets.1": { x: 96, y: 300, w: 600, h: 48 },
    "layer.t1": { x: 140, y: 500, w: 320, h: 40 },
  };
  const many = (paths: string[], b: EditState["boxes"] = boxes): EditState => ({ ...NONE, many: { items: paths.map(it), deleteWhy: null }, movable: true, boxes: b });
  const one = (path: string, noun: string, b: EditState["boxes"] = boxes): EditState => ({ ...NONE, part: { noun, text: true, current: plain, figure: null, path }, movable: true, boxes: b });

  test("a menu of choices: one part lines up with the slide, several with each other, three or more spread", () => {
    const three = many(["layer.s1", "layer.s2", "layer.s3"]);
    expect(view("arrange", three)).toMatchObject({ shown: true, disabled: null, title: "Align and distribute" });
    expect(command("arrange").options!(three).map((o) => o.label)).toEqual(["Align left", "Align centre", "Align right", "Align top", "Align middle", "Align bottom", "Distribute horizontally", "Distribute vertically"]);
    const single = one("layer.t1", "the text box");
    expect(view("arrange", single)).toMatchObject({ shown: true, disabled: null, title: "Align on the slide" });
    expect(command("arrange").options!(single).map((o) => o.value)).toEqual(["left", "centre", "right", "top", "middle", "bottom"]);
    // Without a choice it asks for one first.
    const { a } = recorder();
    expect(runCommand("arrange", three, a)).toEqual({ input: "arrange" });
  });

  test("three shapes: Align top, then Distribute horizontally, each one change with its own moves", () => {
    const { a, calls } = recorder();
    runCommand("arrange", many(["layer.s1", "layer.s2", "layer.s3"]), a, { value: "top" });
    runCommand("arrange", many(["layer.s1", "layer.s2", "layer.s3"]), a, { value: "horizontal" });
    expect(calls).toEqual([
      ["place", [{ path: "layer.s1", dx: 0, dy: -20 }, { path: "layer.s3", dx: 0, dy: -60 }]],
      // 100..800 across, 260 of shapes: gaps of 220, the middle one to 420.
      ["place", [{ path: "layer.s2", dx: 120, dy: 0 }]],
    ]);
  });

  test("a layout bullet and a layer item align left together", () => {
    const { a, calls } = recorder();
    runCommand("arrange", many(["bullets.1", "layer.t1"]), a, { value: "left" });
    expect(calls).toEqual([["place", [{ path: "layer.t1", dx: -44, dy: 0 }]]]);
  });

  test("Align centre with one item centres it on the slide; the words say where it went", () => {
    const told: string[] = [];
    const { a } = recorder();
    let asked: unknown = null;
    const host: EditActions = { ...a, edit: (ask) => ((asked = ask), null), tell: (t) => void told.push(t) };
    expect(runCommand("arrange", one("layer.t1", "the text box"), host, { value: "centre" })).toBeNull();
    expect(asked).toEqual({ place: [{ path: "layer.t1", dx: 340, dy: 0 }], done: "The text box moved to the middle of the slide, across." });
  });

  test("already lined up, two to distribute, and boxes the slide has not shown yet: said in words", () => {
    const { a, calls } = recorder();
    expect(runCommand("arrange", one("layer.s1", "the rectangle", { "layer.s1": { x: 0, y: 0, w: 10, h: 10 } }), a, { value: "left" })).toEqual({ refused: "Already lined up." });
    expect(runCommand("arrange", many(["layer.s1", "layer.s2"]), a, { value: "horizontal" })).toEqual({ refused: "Distribute spaces three or more parts evenly. Shift+click one more part, then try again." });
    expect(runCommand("arrange", many(["layer.s1", "layer.s2"], null), a, { value: "left" })).toEqual({ refused: "The slide has not shown where the selection is yet. Try again in a moment." });
    expect(runCommand("arrange", many(["layer.s1", "layer.s2", "layer.s3"], { ...boxes, "layer.s2": { x: 320, y: 180, w: 60, h: 60 }, "layer.s3": { x: 500, y: 180, w: 100, h: 60 }, "layer.s1": { x: 100, y: 180, w: 100, h: 60 } }), a, { value: "horizontal" })).toEqual({ refused: "Already evenly spaced." });
    expect(calls).toEqual([]);
  });

  test("a bullet inside a selected list goes with its list", () => {
    const { a, calls } = recorder();
    runCommand("arrange", many(["bullets", "bullets.1", "layer.t1"], { ...boxes, bullets: { x: 80, y: 200, w: 700, h: 300 } }), a, { value: "left" });
    expect(calls).toEqual([["place", [{ path: "layer.t1", dx: -60, dy: 0 }]]]);
  });

  test("off where a part cannot move: a chart on a slide built in code; not there for typing, blocks or nothing", () => {
    expect(view("arrange", { ...NONE, sized: { why: null }, movable: false }).shown).toBe(false);
    expect(absent("arrange", { ...NONE, sized: { why: null }, movable: false })).toBe("On a slide built in code a chart resizes but does not move. The assistant can move it.");
    expect(shown("arrange", { ...NONE, sized: { why: null }, movable: true })).toBe(false);
    expect(shown("arrange", FIX.words)).toBe(false);
    expect(shown("arrange", { ...FIX.words, text: null })).toBe(false);
    expect(shown("arrange", NONE)).toBe(false);
  });
});

describe("sizes in steps: Smaller, the size shown, Larger", () => {
  const title = (current: Record<string, unknown> = {}, box: { x: number; y: number; w: number; h: number; px?: number; own?: number } = { x: 0, y: 0, w: 600, h: 60, px: 52, own: 52 }): EditState => ({
    ...NONE,
    part: { noun: "the heading", text: true, current: { bold: false, italic: false, hidden: false, moved: false, ...current }, figure: null, path: "title" },
    boxes: { title: box },
    movable: true,
  });
  const words = (marks: Partial<typeof noMarks> & { step?: string | null }, px: number | undefined, own = 24) => ({ ...NONE, text: barState(true, { marks: { ...noMarks, ...marks }, range: true, whole: false, ...(px ? { px } : {}), own }) });

  test("the keys, the titles, the size shown and a dash when the selection has several", () => {
    expect(command("size.up").keys).toEqual(["Mod+Shift+."]);
    expect(command("size.down").keys).toEqual(["Mod+Shift+,"]);
    expect(view("size", title())).toMatchObject({ shown: true, value: "52", title: "Size: 52 (canvas pixels)" });
    expect(view("size.up", title()).title).toBe("Larger (one step)");
    const mixed = view("size", words({}, undefined));
    expect(mixed).toMatchObject({ value: null, mixed: true });
    expect(view("size.up", words({}, undefined)).title).toBe("Larger: each one step up");
    expect(command("size").options!(title())).toEqual([{ value: null, label: "As the slide sets it" }]);
  });

  test("off with a reason at the ends of the range, on a shape and on a part without words", () => {
    expect(view("size.up", title({ step: 8 })).disabled).toBe("Already as large as a size by hand goes (8 steps up).");
    expect(view("size.down", title({ step: -4 })).disabled).toBe("Already as small as a size by hand goes (4 steps down).");
    expect(view("size.down", title({ step: 8 })).disabled).toBeNull();
    expect(view("size.up", words({ step: "8" }, 66)).disabled).toBe("Already as large as a size by hand goes (8 steps up).");
    expect(view("size.up", FIX.frame).disabled).toContain("click a text inside it");
    const shape = { ...NONE, part: { noun: "the rectangle", text: false, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null, path: "layer.r1", layer: { step: 0 } as never } };
    expect(view("size.up", shape).shown).toBe(false);
    expect(absent("size.up", shape)).toBe("A shape has no words to size. Its line is its Weight.");
    // Pressed at the end anyway (its key): said in words, nothing changed.
    const r = recorder();
    expect(runCommand("size.up", title({ step: 8 }), r.a)).toEqual({ refused: "Already as large as a size by hand goes (8 steps up)." });
    expect(r.calls).toEqual([]);
  });

  test("each press asks for one step: on the words with the text's own size, on a part with the size the layout gives it, on a text box by its own step, on several parts each from its own", () => {
    const r = recorder();
    runCommand("size.up", words({}, 24), r.a);
    runCommand("size.down", title({ size: "xl" }), r.a);
    runCommand("size.up", { ...title(), part: { ...title().part!, path: "layer.t1", layer: { step: 2 } as never } }, r.a);
    runCommand("size.down", { ...title(), part: { ...title().part!, path: "layer.t1", layer: { step: 1 } as never } }, r.a);
    const two: EditState = { ...NONE, many: { items: [{ path: "title", noun: "the heading", text: true, item: false, current: { bold: false, italic: false, hidden: false, moved: false } }, { path: "kicker", noun: "the kicker", text: true, item: false, current: { bold: false, italic: false, hidden: false, moved: false } }] }, boxes: { title: { x: 0, y: 0, w: 1, h: 1, own: 52 }, kicker: { x: 0, y: 0, w: 1, h: 1, own: 13 } }, movable: true };
    runCommand("size.up", two, r.a);
    expect(r.calls).toEqual([
      ["format", { step: 1, own: 24 }],
      ["partChange", { kind: "step", by: -1, own: 52 }],
      [undefined, [{ op: "set", path: "layer.t1", value: { step: 3 } }]],
      [undefined, [{ op: "set", path: "layer.t1", value: { step: null } }]],
      ["many", { kind: "step", by: 1, own: { title: 52, kicker: 13 } }],
    ]);
  });

  test("as the slide sets it takes the size off words, a part and several parts", () => {
    const r = recorder();
    runCommand("size", words({ step: "2" }, 30), r.a, { value: null });
    runCommand("size", title({ step: 2 }), r.a, { value: null });
    expect(r.calls).toEqual([
      ["format", { unwrap: "size" }],
      ["partChange", { kind: "style", size: null }],
    ]);
  });
});

describe("kinds of selection and their primary group", () => {
  const cur = { bold: false, italic: false, hidden: false, moved: false };
  const layer = (kind: "text" | "image" | "shape") => ({ id: "x1", kind, shape: kind === "shape" ? "rect" : null, index: 0, count: 2 }) as never;
  const shape: EditState = { ...NONE, part: { noun: "the rectangle", text: false, current: cur, figure: null, path: "layer.x1", layer: layer("shape") }, movable: true };
  const textBox: EditState = { ...NONE, part: { noun: "the text box", text: true, current: cur, figure: null, path: "layer.x1", layer: layer("text") }, movable: true };
  const bullet: EditState = { ...NONE, part: { noun: "bullet 2", text: true, current: cur, figure: null }, list: { list: "bullets", index: 1, count: 3, noun: "bullet", full: null, last: null, other: null, why: null }, movable: true };
  const item = (path: string, text: boolean): ManyItem => ({ path, noun: path, text, item: false, current: cur });

  test("each selection has its kind", () => {
    expect(selectionKind(NONE)).toBe("none");
    expect(selectionKind(FIX.part)).toBe("text");
    expect(selectionKind(FIX.words)).toBe("text");
    expect(selectionKind(bullet)).toBe("item");
    expect(selectionKind({ ...bullet, text: barState(true, { marks: noMarks, range: true, whole: false }) })).toBe("text");
    expect(selectionKind(FIX.picture)).toBe("picture");
    expect(selectionKind(shape)).toBe("shape");
    expect(selectionKind(textBox)).toBe("textbox");
    expect(selectionKind(FIX.chart)).toBe("chart");
    expect(selectionKind(FIX.chartFrame)).toBe("chart-frame");
    expect(selectionKind(FIX.frame)).toBe("text");
    expect(selectionKind(FIX.coded)).toBe("block");
    expect(selectionKind({ ...NONE, many: { items: [item("title", true), item("kicker", true)] } })).toBe("many-text");
    expect(selectionKind({ ...NONE, many: { items: [item("title", true), item("image", false)] } })).toBe("many-mixed");
  });

  test("every primary command is a command, and a kind's primary commands are each its own once", () => {
    for (const [kind, ids] of Object.entries(PRIMARY)) {
      expect(new Set(ids).size, kind).toBe(ids.length);
      for (const id of ids) expect(command(id), `${kind}: ${id}`).toBeDefined();
    }
    expect(PRIMARY.chart).toEqual(["chart.data", "item.delete"]);
    expect(PRIMARY["free-chart"]).toEqual(["chart.data", "layer.back", "layer.backward", "layer.forward", "layer.front", "item.delete"]);
    expect(PRIMARY["chart-frame"]).toEqual(["layer.back", "layer.backward", "layer.forward", "layer.front", "hide"]);
    expect(PRIMARY.none).toEqual(["slide.layout", "slide.new", "paste"]);
    expect(PRIMARY["many-mixed"]).toEqual(["arrange"]);
  });

  test("what never applies to a kind is left out, with its reason kept for the key", () => {
    // A picture: no marks, no colour or size, no copy until pictures copy by hand.
    for (const id of ["bold", "italic", "colour", "size", "size.up", "copy", "cut", "paste"] as const) expect(view(id, FIX.picture).shown, id).toBe(false);
    // A shape: no text styles; a line has no fill, a circle no corners.
    for (const id of ["bold", "colour", "size", "align"] as const) expect(view(id, shape).shown, id).toBe(false);
    expect(absent("colour", shape)).toBe("Colours of a shape are its Fill and Outline.");
    const line = { ...shape, part: { ...shape.part!, layer: { ...(shape.part!.layer as object), shape: "line" } as never } };
    expect(view("layer.fill", line).shown).toBe(false);
    expect(absent("layer.fill", line)).toContain("no inside to fill");
    // Briefly unavailable stays shown, off with why: the front-most item's Bring forward.
    expect(view("layer.forward", { ...shape, part: { ...shape.part!, layer: { ...(shape.part!.layer as object), index: 1 } as never } }).disabled).toContain("in front of everything on the slide already");
  });

  test("Edit data: a chart's own command, off with why where Properties cannot change it", () => {
    expect(view("chart.data", FIX.chart).shown).toBe(false);
    expect(view("chart.data", { ...NONE, sized: { why: null, data: null } })).toMatchObject({ shown: true, disabled: null, title: "Edit data" });
    const off = "This chart is not one Properties can change. Ask the assistant to change its data.";
    expect(view("chart.data", { ...NONE, sized: { why: null, data: off } }).disabled).toBe(off);
    const r = recorder();
    let opened = 0;
    runCommand("chart.data", { ...NONE, sized: { why: null, data: null } }, { ...r.a, chartData: () => void opened++ });
    expect(opened).toBe(1);
    expect(command("chart.data").editorOnly).toBe(true);
  });

  test("a chart slide's own chart: Delete is there, off, and says what to do instead", () => {
    const v = view("item.delete", FIX.chart);
    expect(v.shown).toBe(true);
    expect(v.disabled).toContain("Change layout");
    expect(runCommand("item.delete", FIX.chart, recorder().a)).toEqual({ refused: v.disabled! });
  });

  test("a chart slide's chart frame: no text tools at all, its order and Hide", () => {
    // Nothing about words is drawn, not even off: the card holds a chart and nothing else.
    for (const id of ["bold", "italic", "colour", "highlight", "size.down", "size", "size.up", "align", "link"] as const) expect(view(id, FIX.chartFrame).shown, id).toBe(false);
    expect(absent("colour", FIX.chartFrame)).toContain("A chart has no words to format");
    expect(absent("align", FIX.chartFrame)).toContain("A chart has no words to format");
    // A column still says to click a text inside it.
    expect(view("colour", FIX.frame).disabled).toContain("click a text inside it");
    // Copy and Cut: the chart stays with its slide; a key says how to copy it.
    for (const id of ["copy", "cut"] as const) {
      expect(view(id, FIX.chartFrame).shown, id).toBe(false);
      expect(absent(id, FIX.chartFrame)).toContain("copy the whole slide");
      expect(runCommand(id, FIX.chartFrame, recorder().a)).toEqual({ refused: absent(id, FIX.chartFrame)! });
    }
    // Its order among the layout's parts: off until it is moved, with why; then on.
    const order = (o: string | null) => ({ ...FIX.chartFrame, part: { ...FIX.chartFrame.part!, current: { ...FIX.chartFrame.part!.current, order: o } } });
    expect(view("layer.backward", order("Only a part moved by hand has an order of its own."))).toMatchObject({ shown: true, disabled: "Only a part moved by hand has an order of its own." });
    expect(view("layer.backward", order(null))).toMatchObject({ shown: true, disabled: null });
    expect(view("hide", FIX.chartFrame).shown).toBe(true);
  });

  test("a chart on the layer: Edit data, its place in the order and Delete", () => {
    const layer = { id: "c1", kind: "chart", shape: null, index: 0, count: 1, handles: "box", tone: null, step: 0, look: null, align: null, bold: false, italic: false, fill: null, stroke: null, weight: null, radius: null, chart: "bar-chart" } as const;
    const free: EditState = { ...NONE, part: { noun: "the chart", text: false, current: { bold: false, italic: false, hidden: false, moved: false }, figure: null, layer }, movable: true };
    expect(selectionKind(free)).toBe("free-chart");
    expect(view("chart.data", free)).toMatchObject({ shown: true, disabled: null });
    expect(view("item.delete", free)).toMatchObject({ shown: true, disabled: null, title: "Delete the chart" });
    const r = recorder();
    runCommand("item.delete", free, r.a);
    expect(r.calls).toEqual([[undefined, [{ op: "remove", path: "layer.c1" }]]]);
    // One whose import is no registry chart: its data is the assistant's.
    expect(view("chart.data", { ...free, part: { ...free.part!, layer: { ...layer, chart: null } } }).disabled).toContain("Ask the assistant");
  });
});

describe("placing a new item by click", () => {
  const host = (kind: PlaceKind | null): EditState => ({ ...NONE, host: { ...NONE.host, layer: { ok: true as const, pictures: true }, place: { kind } } });

  test("Insert from the toolbar puts a placing cursor out; the same entry again places it now", () => {
    const { a, calls } = recorder();
    runCommand("insert.text", host(null), a);
    runCommand("insert.rect", host("text"), a);
    runCommand("insert.text", host("text"), a);
    expect(calls).toEqual([
      ["placing", { kind: "text", w: 320, h: 40 }],
      ["placing", { kind: "rect", w: 240, h: 160 }],
      ["placing", { kind: "text", w: 320, h: 40, now: true }],
    ]);
  });

  test("at a point (the slide's menu, or the click itself) it goes there, at the size drawn", () => {
    const { a, calls } = recorder();
    runCommand("insert.text", host(null), a, { point: { x: 900, y: 500 } });
    runCommand("insert.line", host(null), a, { point: { x: 100, y: 100 }, size: { w: -60, h: 80 } });
    runCommand("insert.rect", host(null), a, { point: { x: 10, y: 20 }, size: { w: 2, h: 2 } });
    expect(calls).toEqual([
      [undefined, [{ op: "insert", list: "layer", value: { kind: "text", x: 900, y: 500, w: 320, text: "Text" } }]],
      [undefined, [{ op: "insert", list: "layer", value: { kind: "shape", shape: "line", x: 100, y: 100, w: -60, h: 80 } }]],
      // A drag too small to mean a size: its own size.
      [undefined, [{ op: "insert", list: "layer", value: { kind: "shape", shape: "rect", x: 10, y: 20, w: 240, h: 160 } }]],
    ]);
    expect(newItem("ellipse", { x: 5, y: 6 }, { w: 300, h: 90 })).toEqual({ kind: "shape", shape: "ellipse", x: 5, y: 6, w: 300, h: 90 });
    expect(newItem("text")).toEqual({ kind: "text", x: 480, y: 344, w: 320, text: "Text" });
  });

  test("a picture: the file first, then the cursor with it; a host without a cursor puts it in the middle", () => {
    const file = new File(["x"], "a.png", { type: "image/png" });
    const { a, calls } = recorder();
    expect(runCommand("insert.picture", host(null), a)).toEqual({ input: "picture-file" });
    runCommand("insert.picture", host(null), a, { file });
    runCommand("insert.picture", { ...NONE, host: { ...NONE.host, layer: { ok: true, pictures: true } } }, a, { file });
    expect(calls).toEqual([
      ["placing", { kind: "picture", w: 480, h: 320, file }],
      ["layerPicture", { file }],
    ]);
  });

  test("Esc puts the cursor away first, also with nothing selected", () => {
    const calls: string[] = [];
    const { a } = recorder();
    const s = host("rect");
    expect(view("escape", s)).toMatchObject({ shown: true, disabled: null, title: "Put the new item away" });
    runCommand("escape", s, { ...a, cancelPlace: () => void calls.push("cancel") });
    expect(calls).toEqual(["cancel"]);
    expect(placeWords("line")).toContain("drag from one end to the other");
    expect(newItemSize("picture")).toEqual({ w: 480, h: 320 });
  });
});
