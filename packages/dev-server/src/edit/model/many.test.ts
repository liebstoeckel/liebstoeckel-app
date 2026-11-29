import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import { manyPick, planMany, outermost, nounList, withoutContainers, type ManyChange } from "./many";
import { readSlide } from "./read";

const imp = (layout: string) => `import { ${layout} } from "@liebstoeckel/components";\n\n`;
const FILE = "slides/s.tsx";

const BULLETS = `${imp("BulletsSlide")}export default function S() {
  return (
    <BulletsSlide
      kicker="Q3"
      title="Plan"
      bullets={[
        "One",
        { text: "Two", detail: "More" },
        "Three",
        "Four",
      ]}
      parts={{ "bullets.1": { x: 10 }, "bullets.1.detail": { tone: "accent" }, "bullets.3": { bold: true }, title: { size: "lg" } }}
    />
  );
}
`;

/** Apply a planned change; its inverse gives the file back byte for byte, and the slide still reads. */
function run(src: string, paths: string[], change: ManyChange) {
  const p = planMany(FILE, src, paths, change);
  if (!p.ok) throw new Error(p.words);
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("splices do not fit");
  const back = applySplices(r.text, r.inverse);
  expect(back.ok && back.text).toBe(src);
  expect(readSlide(FILE, r.text)?.problems).toEqual([]);
  return { ...p, text: r.text };
}
const refusal = (src: string, paths: string[], change: ManyChange) => {
  const p = planMany(FILE, src, paths, change);
  return p.ok ? null : p.words;
};
const partsOf = (text: string) => /parts=\{\{ (.*) \}\}/.exec(text)?.[1];

describe("one change set for several parts", () => {
  test("a colour on three bullets: one change, each bullet has it, the rest of the file as it was", () => {
    const r = run(BULLETS, ["bullets.0", "bullets.2", "bullets.3"], { kind: "style", tone: "accent" });
    expect(r.splices.length).toBe(1);
    expect(r.applied).toBe(3);
    expect(r.skipped).toBe(0);
    expect(r.selection).toEqual(["bullets.0", "bullets.2", "bullets.3"]);
    const doc = readSlide(FILE, r.text)!;
    const o = "overrides" in doc.parts ? doc.parts.overrides : {};
    expect(o["bullets.0"]).toEqual({ tone: "accent" });
    expect(o["bullets.2"]).toEqual({ tone: "accent" });
    expect(o["bullets.3"]).toEqual({ bold: true, tone: "accent" });
    expect(o["bullets.1"]).toEqual({ x: 10 });
  });

  test("bold on all: one change set, also on a part bold already", () => {
    const r = run(BULLETS, ["title", "bullets.3"], { kind: "style", bold: true });
    const doc = readSlide(FILE, r.text)!;
    const o = "overrides" in doc.parts ? doc.parts.overrides : {};
    expect(o.title).toEqual({ size: "lg", bold: true });
    expect(o["bullets.3"]).toEqual({ bold: true });
  });

  test("a part without words of its own is skipped by a text style, and counted", () => {
    const r = run(BULLETS, ["bullets", "bullets.0"], { kind: "style", tone: "muted" });
    expect(r.applied).toBe(1);
    expect(r.skipped).toBe(1);
    expect(refusal(BULLETS, ["bullets"], { kind: "style", tone: "muted" })).toBe("None of the selected parts has words to format.");
  });

  test("hide and reset go on every part", () => {
    const h = run(BULLETS, ["title", "kicker"], { kind: "hide", hidden: true });
    expect(partsOf(h.text)).toContain(`title: { size: "lg", hidden: true }`);
    const r = run(BULLETS, ["title", "bullets.3"], { kind: "reset" });
    const doc = readSlide(FILE, r.text)!;
    const o = "overrides" in doc.parts ? doc.parts.overrides : {};
    expect(o.title).toBeUndefined();
    expect(o["bullets.3"]).toBeUndefined();
    expect(o["bullets.1"]).toEqual({ x: 10 });
  });

  test("a move goes on each part by the same amount; a part inside another selected one moves with it", () => {
    const r = run(BULLETS, ["title", "bullets.1", "bullets.1.detail"], { kind: "move", dx: 8, dy: -4 });
    expect(r.applied).toBe(2);
    expect(r.skipped).toBe(0);
    const doc = readSlide(FILE, r.text)!;
    const o = "overrides" in doc.parts ? doc.parts.overrides : {};
    expect(o.title).toMatchObject({ x: 8, y: -4 });
    expect(o["bullets.1"]).toMatchObject({ x: 18, y: -4 });
    expect(o["bullets.1.detail"]).toEqual({ tone: "accent" });
  });

  test("paths the slide does not have are left out; none known is refused", () => {
    const r = run(BULLETS, ["title", "bullets.9"], { kind: "style", italic: true });
    expect(r.applied).toBe(1);
    expect(r.skipped).toBe(1);
    expect(refusal(BULLETS, ["bullets.9", "x"], { kind: "reset" })).toBe("This slide does not have that any more. Select it again.");
    expect(refusal(BULLETS, [], { kind: "reset" })).not.toBeNull();
    expect(refusal(`export default () => <div />;\n`, ["title"], { kind: "reset" })).not.toBeNull();
  });
});

describe("Delete with several selected", () => {
  test("two bullets out of one list: removed, the overrides of the rest stay on their items", () => {
    const r = run(BULLETS, ["bullets.0", "bullets.2"], { kind: "delete" });
    expect(r.text).toContain(`bullets={[\n        { text: "Two", detail: "More" },\n        "Four",\n      ]}`);
    // Two became 0 and Four became 1: their overrides followed them, renumbered once.
    expect(partsOf(r.text)).toBe(`"bullets.0": { x: 10 }, "bullets.0.detail": { tone: "accent" }, "bullets.1": { bold: true }, title: { size: "lg" }`);
    expect(r.selection).toEqual([]);
    expect(r.words).toBe("Two bullets deleted. Undo brings them back.");
  });

  test("bullets and the title: the bullets go, the title is hidden, and the words say so", () => {
    const r = run(BULLETS, ["title", "bullets.1", "bullets.3"], { kind: "delete" });
    expect(r.text).toContain(`bullets={[\n        "One",\n        "Three",\n      ]}`);
    expect(partsOf(r.text)).toBe(`title: { size: "lg", hidden: true }`);
    expect(r.words).toBe("Two bullets deleted; the heading hidden, not deleted (Show brings it back). Undo brings them back.");
  });

  test("a bullet's second line with its bullet goes with the bullet", () => {
    const r = run(BULLETS, ["bullets.1", "bullets.1.detail"], { kind: "delete" });
    expect(r.applied).toBe(1);
    expect(r.text).not.toContain("Two");
  });

  test("a list keeps its minimum: refused before anything changes, with how many may go", () => {
    expect(refusal(BULLETS, ["bullets.0", "bullets.1", "bullets.2", "bullets.3"], { kind: "delete" })).toBe("This list keeps at least one bullet. Ask the assistant for another layout. Select three or fewer.");
  });
});

describe("Duplicate with several selected", () => {
  test("each copied right after itself; the copies selected, numbered as the list is now", () => {
    const r = run(BULLETS, ["bullets.1", "bullets.3"], { kind: "duplicate" });
    expect(r.text).toContain(`"One",\n        { text: "Two", detail: "More" },\n        { text: "Two", detail: "More" },\n        "Three",\n        "Four",\n        "Four",`);
    expect(r.selection).toEqual(["bullets.2", "bullets.5"]);
    const doc = readSlide(FILE, r.text)!;
    const o = "overrides" in doc.parts ? doc.parts.overrides : {};
    // The copies bring their own overrides.
    expect(o["bullets.2"]).toEqual({ x: 10 });
    expect(o["bullets.2.detail"]).toEqual({ tone: "accent" });
    expect(o["bullets.5"]).toEqual({ bold: true });
    expect(o["bullets.4"]).toEqual({ bold: true });
  });

  test("only items: a title alone is refused", () => {
    expect(refusal(BULLETS, ["title"], { kind: "duplicate" })).toBe("Only bullets and figures can be duplicated. Select some first.");
  });
});

describe("helpers", () => {
  test("outermost drops a part inside another selected one", () => {
    expect(outermost(["bullets", "bullets.1", "title", "bullets.1.detail"])).toEqual(["bullets", "title"]);
  });
  test("nounList counts what it names", () => {
    const doc = readSlide(FILE, BULLETS);
    expect(nounList(["bullets.0", "bullets.1", "title"], doc)).toBe("two bullets and the heading");
    expect(nounList(["kicker"], doc)).toBe("the kicker");
  });
});

describe("what a box takes", () => {
  test("the part around a list gives way to its items in the box", () => {
    const v = (name: string, list: string | null, index: number | null) => ({ name, list: list ? { list, index } : null });
    expect(withoutContainers([v("title", null, null), v("list", "bullets", null), v("bullets.0", "bullets", 0), v("bullets.1", "bullets", 1)]).map((x) => x.name)).toEqual(["title", "bullets.0", "bullets.1"]);
    // A list alone in the box stays.
    expect(withoutContainers([v("title", null, null), v("list", "bullets", null)]).map((x) => x.name)).toEqual(["title", "list"]);
  });
});

describe("a group of free items and parts", () => {
  const LAYERED = `${imp("BulletsSlide")}export default function S() {
  return (
    <BulletsSlide
      title="Plan"
      bullets={["One", "Two"]}
      layer={[
        { id: "s1", kind: "shape", shape: "rect", x: 100, y: 400, w: 200, h: 100 },
        { id: "s2", kind: "shape", shape: "ellipse", x: 400, y: 400, w: 80, h: 80 },
        { id: "t1", kind: "text", x: 120, y: 420, w: 160, text: "Hi" },
      ]}
    />
  );
}
`;

  test("a drag of two shapes and a text box: one change set moves all three by the same amount", () => {
    const r = run(LAYERED, ["layer.s1", "layer.s2", "layer.t1"], { kind: "move", dx: 40, dy: -24 });
    expect(r.text).toContain(`shape: "rect", x: 140, y: 376,`);
    expect(r.text).toContain(`shape: "ellipse", x: 440, y: 376,`);
    expect(r.text).toContain(`kind: "text", x: 160, y: 396,`);
    expect(r.applied).toBe(3);
    // They stay selected.
    expect(r.selection).toEqual(["layer.s1", "layer.s2", "layer.t1"]);
  });

  test("with a part of the layout: the part's offset and the items' numbers, still one change set", () => {
    const r = run(LAYERED, ["layer.s1", "title"], { kind: "move", dx: 16, dy: 0 });
    expect(r.text).toContain(`shape: "rect", x: 116, y: 400,`);
    expect(r.text).toContain(`title: { x: 16 }`);
    expect(r.selection).toEqual(["layer.s1", "title"]);
  });

  test("Duplicate of free items: copied together beside the originals, the copies selected", () => {
    const r = run(LAYERED, ["layer.s1", "layer.t1"], { kind: "duplicate" });
    expect(r.text).toContain(`shape: "rect", x: 116, y: 416,`);
    expect(r.text).toContain(`kind: "text", x: 136, y: 436,`);
    expect(r.selection).toHaveLength(2);
    expect(r.selection.every((p) => /^layer\./.test(p) && !["layer.s1", "layer.t1"].includes(p))).toBe(true);
  });

  test("what an undo step keeps of the selection: several together, one alone, or nothing", () => {
    expect(manyPick(["layer.s1", "layer.s2", "layer.t1"])).toEqual({ pick: { kind: "part", part: "layer.s1" }, items: ["layer.s1", "layer.s2", "layer.t1"] });
    expect(manyPick(["title"])).toEqual({ pick: { kind: "part", part: "title" } });
    expect(manyPick([])).toBeNull();
  });
});
