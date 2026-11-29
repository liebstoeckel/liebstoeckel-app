import { describe, expect, test } from "bun:test";
import { applySplices, type Splice } from "../splice";
import { partName, readParts } from "../parts";
import { flatten, scanCode } from "../jsx-scan";
import { planOp } from "./ops";
import { cleanOverride, ORDER_WORDS, orderWhy, OVERRIDE_WORDS, partsAround, type OverridePatch } from "./override";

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

const override = (src: string, path: string, patch: OverridePatch) => planOp(FILE, src, { op: "override", path, patch });
const step = (src: string, part: string, change: OverridePatch) => {
  const r = override(src, part, change);
  if (!r.ok) throw new Error(r.words);
  return apply(src, r.splices);
};

describe("override", () => {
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
  test("a first parts prop goes on a line of its own after a layer list or an object prop, and goes again with it", () => {
    const layered = `import { BulletsSlide } from "@liebstoeckel/components";

export default function Plan() {
  return (
    <BulletsSlide
      title="Grow where we already win"
      bullets={["One", "Two"]}
      layer={[
        { id: "t1", kind: "text", x: 40, y: 600, w: 300, text: "Note" },
      ]}
    />
  );
}
`;
    const hidden = step(layered, "title", { kind: "hide", hidden: true });
    expect(hidden).toContain(`      ]}\n      parts={{ title: { hidden: true } }}\n    />`);
    expect(step(hidden, "title", { kind: "reset" })).toBe(layered);
    // One line of attributes ending in an object that runs over lines: under it, one step in.
    const obj = `import { BulletsSlide } from "@liebstoeckel/components";

export default function Plan() {
  return <BulletsSlide title="Plan" bullets={["One"]} theme={{
    accent: "red",
  }} />;
}
`;
    const moved = step(obj, "title", { kind: "move", dx: 8, dy: 0 });
    expect(moved).toContain(`  }}\n    parts={{ title: { x: 8 } }} />`);
    expect(step(moved, "title", { kind: "reset" })).toBe(obj);
    // All on one line: after a space, as before.
    expect(step(BULLETS, "title", { kind: "move", dx: 8, dy: 0 })).toContain(`detail: "Leipzig and Graz" }]} parts={{ title: { x: 8 } }} />`);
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
    expect(override(BULLETS, "list", { kind: "style", tone: "accent" })).toMatchObject({ ok: false, code: "invalid", words: OVERRIDE_WORDS.notText });
  });
  test("keys someone else wrote stay, numbers are clamped to the canvas", () => {
    const src = BULLETS.replace("/>;", `parts={{ quote: { x: 1 }, title: { x: 1200, note: "hand" } }} />;`);
    // A name the layout does not have is kept in the file as written.
    const out = step(src, "title", { kind: "move", dx: 400, dy: 0 });
    expect(out).toContain(`parts={{ quote: { x: 1 }, title: { x: 1280, note: "hand" } }}`);
  });
});

describe("an order among the layout's parts, and the two hidden forms", () => {
  /** A change applied; its inverse gives the file back byte for byte (one Undo). */
  const once = (src: string, part: string, change: OverridePatch) => {
    const r = override(src, part, change);
    if (!r.ok) throw new Error(r.words);
    const a = applySplices(src, r.splices);
    if (!a.ok) throw new Error(a.reason);
    const back = applySplices(a.text, a.inverse);
    expect(back.ok && back.text).toBe(src);
    return a.text;
  };
  test("a moved part goes in front of or behind the others: -1, none, 1, one field each", () => {
    const moved = step(BULLETS, "title", { kind: "move", dx: 40, dy: 200 });
    const behind = once(moved, "title", { kind: "order", z: -1 });
    expect(behind).toContain("parts={{ title: { x: 40, y: 200, z: -1 } }}");
    const none = once(behind, "title", { kind: "order", z: null });
    expect(none).toBe(moved);
    expect(once(moved, "title", { kind: "order", z: 1 })).toContain("parts={{ title: { x: 40, y: 200, z: 1 } }}");
    // A move keeps it; a reset takes it with the rest.
    expect(step(behind, "title", { kind: "move", dx: 8, dy: 0 })).toContain("parts={{ title: { x: 48, y: 200, z: -1 } }}");
    expect(step(behind, "title", { kind: "reset" })).toBe(BULLETS);
  });
  test("only on a part moved by hand, and not inside another part moved by hand", () => {
    expect(orderWhy(FILE, BULLETS, "title")).toBe(ORDER_WORDS.unmoved);
    const r = override(BULLETS, "title", { kind: "order", z: 1 });
    expect(!r.ok && r.words).toBe(ORDER_WORDS.unmoved);
    const bullet = step(BULLETS, "bullets.1", { kind: "move", dx: 10, dy: 10 });
    expect(orderWhy(FILE, bullet, "bullets.1")).toBeNull();
    const inMoved = step(bullet, "list", { kind: "move", dx: 0, dy: 30 });
    expect(orderWhy(FILE, inMoved, "bullets.1")).toBe(ORDER_WORDS.trapped);
    expect(orderWhy(FILE, inMoved, "list")).toBeNull();
    expect(partsAround("BulletsSlide", "bullets.1.detail").sort()).toEqual(["bullets", "bullets.1", "list"]);
    expect(partsAround("TwoColumnSlide", "left.bullets.0").sort()).toEqual(["left", "left.bullets"]);
    expect(partsAround("BigStatSlide", "stat.1.label").sort()).toEqual(["stat", "stat.1", "stats"]);
  });
  test("the cleaner a paste, a duplicate and Place freely go through keeps both hidden forms and an order", () => {
    expect(cleanOverride({ hidden: "keep-space" })).toEqual({ hidden: "keep-space" });
    expect(cleanOverride({ hidden: true, x: 4 })).toEqual({ x: 4, hidden: true });
    expect(cleanOverride({ x: 4, z: -1 })).toEqual({ x: 4, z: -1 });
    for (const v of ["kept", "true", 1, false, null]) expect(cleanOverride({ hidden: v })).toBeNull();
    for (const z of [2, 0, "1", true, -1.5]) expect(cleanOverride({ z })).toBeNull();
    const put = once(BULLETS, "title", { kind: "put", value: { tone: "accent", hidden: "keep-space" } });
    expect(put).toContain('parts={{ title: { tone: "accent", hidden: "keep-space" } }}');
    expect(readParts(put, flatten(scanCode(put)!).find((e) => e.name === "BulletsSlide")!)!.title).toEqual({ tone: "accent", hidden: "keep-space" });
    // Hide writes true over the space kept (the slide closes up); Show takes either off.
    expect(once(put, "title", { kind: "hide", hidden: true })).toContain('parts={{ title: { tone: "accent", hidden: true } }}');
    expect(once(put, "title", { kind: "hide", hidden: false })).toContain('parts={{ title: { tone: "accent" } }}');
  });
});

describe("hostile pages", () => {
  test("names outside the layout's set, past the file's arrays, inherited keys", () => {
    for (const part of ["__proto__", "constructor", "toString", "hasOwnProperty", "bullets.2", "bullets.99", "bullets.-1", "bullets.01", "chart", "title.x", "stat.0", "", "x".repeat(41)]) {
      expect(override(BULLETS, part, { kind: "move", dx: 1, dy: 1 }).ok).toBe(false);
    }
    expect(partName("__proto__", "title")).toBeNull();
    expect(partName("hasOwnProperty", "title")).toBeNull();
    expect(partName("BulletsSlide", "bullets.3.label")).toBeNull();
    expect(partName("BigStatSlide", "stat.3.label")).toEqual({ base: "stat.label", index: 3, array: "stats", text: true });
  });
  test("numbers and values outside the closed sets", () => {
    const bad: OverridePatch[] = [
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
    for (const c of bad) expect(override(BULLETS, "title", c).ok).toBe(false);
  });
  test("parts given as code, a spread or with odd keys is refused", () => {
    for (const parts of ["parts={hand}", "parts={{ ...hand }}", 'parts={{ ["title"]: { x: 1 } }}', 'parts={{ "__proto__": { x: 1 } }}', "parts={{ title: hand }}", 'parts="x"', "{...rest}"]) {
      expect(override(BULLETS.replace("/>;", `${parts} />;`), "title", { kind: "move", dx: 1, dy: 1 }).ok).toBe(false);
    }
  });
});

describe("bullets inside a two-column slide's columns", () => {
  const TWO = `import { TwoColumnSlide } from "@liebstoeckel/components";

export default function Compare() {
  return <TwoColumnSlide title="Today against tomorrow" left={{ heading: "Today", bullets: ["Phone orders", { text: "Paper lists", detail: "One per depot" }] }} right={{ heading: "Tomorrow", text: "One app." }} />;
}
`;
  const two = (src: string, part: string, change: OverridePatch) => step(src, part, change);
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
      expect(override(TWO, part, { kind: "move", dx: 1, dy: 1 })).toMatchObject({ ok: false });
    }
    expect(override(TWO, "right.bullets.0", { kind: "move", dx: 1, dy: 1 })).toMatchObject({ ok: false, code: "unknown" });
    for (const code of ["left={today}", "left={{ ...today }}", "left={{ heading: \"Today\", bullets: items }}", "left={{ bullets: [\"A\"], bullets: [\"A\", \"B\"] }}", "left={{ bullets: [\"A\", label()] }}", "left={{ bullets: [...items] }}"]) {
      const src = TWO.replace(/left=\{\{.*?\}\] \}\}/, code);
      expect(src).toContain(code);
      expect(override(src, "left.bullets.0", { kind: "move", dx: 1, dy: 1 })).toMatchObject({ ok: false, code: "code", words: OVERRIDE_WORDS.code });
    }
  });
});
