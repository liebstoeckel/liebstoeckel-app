import { describe, expect, test } from "bun:test";
import { applySplices, type Splice } from "./splice";
import { PART_NAME, partName, partNoun, readParts, type PartChange } from "./parts";
import { planPart } from "./parity";
import { editFrame } from "./frame";
import { layoutOptions, planLayout, planPartChange, type LayoutContext } from "./layout";
import { readFrameEdit, readLayoutTarget } from "./messages";
import { scanCode, flatten } from "./jsx-scan";

const FILE = "slides/02-plan.tsx";
const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";

export default function Plan() {
  return <BulletsSlide kicker="The plan" title="Grow where we already win" bullets={["Same-day delivery in Vienna", { text: "Two more depots", detail: "Leipzig and Graz" }]} />;
}
`;

function apply(src: string, splices: readonly Splice[]): string {
  if (!splices.length) return src;
  const r = applySplices(src, splices);
  if (!r.ok) throw new Error(r.reason);
  return r.text;
}

const step = (src: string, part: string, change: PartChange) => {
  const r = planPart(FILE, src, part, change);
  if (!r.ok) throw new Error(r.why);
  return apply(src, r.splices);
};

describe("planPart", () => {
  test("the first move adds the prop, later ones change its numbers, a reset takes it away", () => {
    const one = step(BULLETS, "title", { kind: "move", dx: 40, dy: -16 });
    expect(one).toContain(`parts={{ title: { x: 40, y: -16 } }} />`);
    const two = step(one, "title", { kind: "move", dx: 8, dy: 16 });
    expect(two).toContain(`parts={{ title: { x: 48 } }}`);
    const three = step(two, "bullets.1", { kind: "style", tone: "accent", size: "lg" });
    expect(three).toContain(`parts={{ title: { x: 48 }, "bullets.1": { tone: "accent", size: "lg" } }}`);
    const four = step(three, "title", { kind: "reset" });
    expect(four).toContain(`parts={{ "bullets.1": { tone: "accent", size: "lg" } }}`);
    expect(step(four, "bullets.1", { kind: "reset" })).toBe(BULLETS);
  });
  test("a resize from the top-left corner moves and sizes in one change", () => {
    expect(step(BULLETS, "list", { kind: "move", dx: -20, dy: -10, w: 640, h: 300 })).toContain(`parts={{ list: { x: -20, y: -10, w: 640, h: 300 } }}`);
  });
  test("styles: alignment, bold and italic, and off again", () => {
    const one = step(BULLETS, "kicker", { kind: "style", align: "center", bold: true });
    expect(one).toContain(`parts={{ kicker: { align: "center", bold: true } }}`);
    expect(step(one, "kicker", { kind: "style", align: null, bold: false })).toBe(BULLETS);
  });
  test("a container moves but takes no text styles", () => {
    expect(planPart(FILE, BULLETS, "list", { kind: "style", tone: "accent" })).toEqual({ ok: false, why: "not-text" });
  });
  test("keys someone else wrote stay, numbers are clamped to the canvas", () => {
    const src = BULLETS.replace("/>;", `parts={{ quote: { x: 1 }, title: { x: 1200, note: "hand" } }} />;`);
    // A name the layout does not have is kept in the file as written.
    const out = step(src, "title", { kind: "move", dx: 400, dy: 0 });
    expect(out).toContain(`parts={{ quote: { x: 1 }, title: { x: 1280, note: "hand" } }}`);
  });
});

describe("hostile pages", () => {
  test("names outside the layout's set, past the file's arrays, inherited keys", () => {
    for (const part of ["__proto__", "constructor", "toString", "hasOwnProperty", "bullets.2", "bullets.99", "bullets.-1", "bullets.01", "chart", "title.x", "stat.0", "", "x".repeat(41)]) {
      expect(planPart(FILE, BULLETS, part, { kind: "move", dx: 1, dy: 1 }).ok).toBe(false);
    }
    expect(partName("__proto__", "title")).toBeNull();
    expect(partName("hasOwnProperty", "title")).toBeNull();
    expect(partName("BulletsSlide", "bullets.3.label")).toBeNull();
    expect(partName("BigStatSlide", "stat.3.label")).toEqual({ base: "stat.label", index: 3, array: "stats", text: true });
  });
  test("numbers and values outside the closed sets", () => {
    const bad: PartChange[] = [
      { kind: "move", dx: 1e9, dy: 0 },
      { kind: "move", dx: 1.5, dy: 0 },
      { kind: "move", dx: Number.NaN, dy: 0 },
      { kind: "move", dx: 0, dy: 0, w: 4 },
      { kind: "move", dx: 0, dy: 0, w: 99999 },
      { kind: "style", tone: "red" },
      { kind: "style", tone: "accent; background:url(x)" },
      { kind: "style", size: "9xl" },
      { kind: "style", align: "left" },
      { kind: "style", bold: "yes" as never },
      { kind: "hide", hidden: "yes" as never },
      { kind: "spin" } as never,
    ];
    for (const c of bad) expect(planPart(FILE, BULLETS, "title", c).ok).toBe(false);
  });
  test("parts given as code, a spread or with odd keys is refused", () => {
    for (const parts of ["parts={hand}", "parts={{ ...hand }}", 'parts={{ ["title"]: { x: 1 } }}', 'parts={{ "__proto__": { x: 1 } }}', "parts={{ title: hand }}", 'parts="x"', "{...rest}"]) {
      expect(planPart(FILE, BULLETS.replace("/>;", `${parts} />;`), "title", { kind: "move", dx: 1, dy: 1 }).ok).toBe(false);
    }
  });
  test("the page's message is checked before anything is planned", () => {
    expect(readLayoutTarget({ kind: "part", part: "title" })).toEqual({ kind: "part", part: "title" });
    for (const part of ["__proto__", "Title", "bullets.100", "a.b.c.d", 5, null, "x".repeat(50)]) expect(readLayoutTarget({ kind: "part", part })).toBeNull();
    const msg = readFrameEdit({ source: "s", type: "edit-part", seq: 1, slide: 0, part: "bullets.1", rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100 }, "s");
    expect(msg).toMatchObject({ type: "edit-part", part: "bullets.1" });
    expect(readFrameEdit({ source: "s", type: "edit-part", seq: 1, slide: 0, part: "constructor()", rect: { x: 0, y: 0, w: 1, h: 1 }, vw: 1, vh: 1 }, "s")).toBeNull();
    // A drag on the page: the editor's bars step aside meanwhile.
    expect(readFrameEdit({ source: "s", type: "edit-drag", on: true }, "s")).toEqual({ type: "edit-drag", on: true });
    expect(readFrameEdit({ source: "s", type: "edit-drag", on: "yes" }, "s")).toEqual({ type: "edit-drag", on: false });
    // At its end, where the part shows now (clamped fractions of the page).
    expect(readFrameEdit({ source: "s", type: "edit-drag", on: false, rect: { x: 10, y: 20, w: 50, h: 10 }, vw: 100, vh: 100 }, "s")).toMatchObject({ type: "edit-drag", on: false, box: { x: 0.1, y: 0.2, w: 0.5 } });
  });
  test("readParts reads only plain data", () => {
    const el = (src: string) => flatten(scanCode(src)!).find((e) => e.name === "BulletsSlide")!;
    const src = BULLETS.replace("/>;", `parts={{ title: { x: 4 }, "bullets.0": { tone: "accent" } }} />;`);
    expect(readParts(src, el(src))).toEqual({ title: { x: 4 }, "bullets.0": { tone: "accent" } });
  });
});

describe("through the layout planner", () => {
  const ctx = (src: string): LayoutContext => ({ read: (f) => (f === FILE ? src : null), slide: { file: FILE, uses: [] }, catalog: [] });
  test("a part target moves and resizes; restyling goes through planPartChange", () => {
    expect(layoutOptions(ctx(BULLETS), { kind: "part", part: "title" })).toEqual({ move: true, resize: true, why: null, component: null });
    const moved = planLayout(ctx(BULLETS), { kind: "part", part: "title" }, { dx: 24, dy: 0 });
    expect(moved.ok && apply(BULLETS, moved.splices)).toContain(`parts={{ title: { x: 24 } }}`);
    const styled = planPartChange(ctx(BULLETS), "bullets.0", { kind: "style", tone: "primary" });
    expect(styled.ok && apply(BULLETS, styled.splices)).toContain(`parts={{ "bullets.0": { tone: "primary" } }}`);
    expect(planPartChange(ctx(BULLETS), "title", { kind: "move", dx: 1, dy: 1 }).ok).toBe(false);
    const gone = layoutOptions(ctx(BULLETS), { kind: "part", part: "bullets.5" });
    expect("ok" in gone && gone.refusal.code).toBe("stale");
  });
  test("a chart in a chart slide moves with its part and resizes through its own size", () => {
    const src = `import { ChartSlide } from "@liebstoeckel/components";\nimport { Bar } from "../charts/Bar";\nexport default () => <ChartSlide title="Phone">\n  <svg width={620} height={420} />\n</ChartSlide>;\n`;
    const t = { kind: "sized" as const, width: 620, height: 420, nth: 0, of: 1 };
    expect(layoutOptions(ctx(src), t)).toMatchObject({ move: true, resize: true });
    const r = planLayout(ctx(src), t, { dx: -40, dy: 8, w: 660 });
    const out = r.ok ? apply(src, r.splices) : "";
    expect(out).toContain(`<ChartSlide title="Phone" parts={{ chart: { x: -40, y: 8 } }}>`);
    expect(out).toContain(`<svg width={660} height={420} />`);
  });
});

test("part names in words", () => {
  expect(["title", "bullets.2", "bullets.0.detail", "stat.1.label", "stat.0.note", "left", "nope"].map(partNoun)).toEqual(["the heading", "bullet 3", "the second line of bullet 1", "the label of figure 2", "the note under figure 1", "the left column", "this part"]);
  expect(["left.bullets.0", "right.bullets.2.detail", "right"].map(partNoun)).toEqual(["bullet 1 in the left column", "the second line of bullet 3 in the right column", "the right column"]);
});

describe("bullets inside a two-column slide's columns", () => {
  const TWO = `import { TwoColumnSlide } from "@liebstoeckel/components";

export default function Compare() {
  return <TwoColumnSlide title="Today against tomorrow" left={{ heading: "Today", bullets: ["Phone orders", { text: "Paper lists", detail: "One per depot" }] }} right={{ heading: "Tomorrow", text: "One app." }} />;
}
`;
  const two = (src: string, part: string, change: PartChange) => {
    const r = planPart(FILE, src, part, change);
    if (!r.ok) throw new Error(r.why);
    return apply(src, r.splices);
  };
  test("a bullet and its second line are parts, counted in their column's own bullets", () => {
    expect(partName("TwoColumnSlide", "left.bullets.1")).toEqual({ base: "left.bullets", index: 1, array: "left.bullets", text: true });
    expect(partName("TwoColumnSlide", "right.bullets.0.detail")).toEqual({ base: "right.bullets.detail", index: 0, array: "right.bullets", text: true });
    const moved = two(TWO, "left.bullets.1", { kind: "move", dx: 24, dy: -8, w: 300 });
    expect(moved).toContain(`parts={{ "left.bullets.1": { x: 24, y: -8, w: 300 } }} />`);
    const styled = two(moved, "left.bullets.1.detail", { kind: "style", tone: "accent" });
    expect(styled).toContain(`parts={{ "left.bullets.1": { x: 24, y: -8, w: 300 }, "left.bullets.1.detail": { tone: "accent" } }}`);
    expect(two(two(styled, "left.bullets.1", { kind: "reset" }), "left.bullets.1.detail", { kind: "reset" })).toBe(TWO);
    expect(readParts(styled, flatten(scanCode(styled)!).find((e) => e.name === "TwoColumnSlide")!)).toEqual({ "left.bullets.1": { x: 24, y: -8, w: 300 }, "left.bullets.1.detail": { tone: "accent" } });
  });
  test("names past a column's bullets, in a column without bullets, or a column in code", () => {
    for (const part of ["left.bullets.2", "right.bullets.0", "left.bullets.0.label", "left.heading", "left.text", "middle.bullets.0", "bullets.0", "left.bullets", "left.constructor.0", "constructor.bullets.0", "left.bullets.0.detail.x"]) {
      expect(planPart(FILE, TWO, part, { kind: "move", dx: 1, dy: 1 })).toMatchObject({ ok: false });
    }
    expect(planPart(FILE, TWO, "right.bullets.0", { kind: "move", dx: 1, dy: 1 })).toEqual({ ok: false, why: "unknown-part" });
    for (const code of ["left={today}", "left={{ ...today }}", "left={{ heading: \"Today\", bullets: items }}", "left={{ bullets: [\"A\"], bullets: [\"A\", \"B\"] }}", "left={{ bullets: [\"A\", label()] }}", "left={{ bullets: [...items] }}"]) {
      const src = TWO.replace(/left=\{\{.*?\}\] \}\}/, code);
      expect(src).toContain(code);
      expect(planPart(FILE, src, "left.bullets.0", { kind: "move", dx: 1, dy: 1 })).toEqual({ ok: false, why: "not-literal" });
    }
  });
  test("the page may name them; the page's own copy of the name pattern is the editor's", () => {
    expect(readLayoutTarget({ kind: "part", part: "left.bullets.1" })).toEqual({ kind: "part", part: "left.bullets.1" });
    expect(readLayoutTarget({ kind: "part", part: "right.bullets.0.detail" })).toEqual({ kind: "part", part: "right.bullets.0.detail" });
    for (const part of ["left.bullets.1.detail.x", "a.b.c", "left..bullets.1", "Left.bullets.1"]) expect(readLayoutTarget({ kind: "part", part })).toBeNull();
    expect(editFrame.toString()).toContain(PART_NAME.source);
  });
});
