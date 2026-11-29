import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import { KEY_WORDS, listTextAt, planListKey, type ListKey } from "./keys";
import { readSlide } from "./read";

const imp = (layout: string) => `import { ${layout} } from "@liebstoeckel/components";\n\n`;

/** Apply a planned key; its inverse has to give the file back byte for byte. */
function run(src: string, path: string, key: ListKey, at = 0): { text: string; selection: unknown } {
  const p = planListKey("slides/s.tsx", src, path, key, at);
  if (!p.ok) throw new Error(String(p.words));
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("splices do not fit");
  const back = applySplices(r.text, r.inverse);
  expect(back.ok && back.text).toBe(src);
  expect(readSlide("slides/s.tsx", r.text)?.problems).toEqual([]);
  return { text: r.text, selection: p.selection };
}
const refusal = (src: string, path: string, key: ListKey, at = 0) => {
  const p = planListKey("slides/s.tsx", src, path, key, at);
  return p.ok ? null : { code: p.code, words: p.words, ...("once" in p && p.once ? { once: true } : {}) };
};

const slide = (bullets: string, parts = "") => `${imp("BulletsSlide")}export default function S() {
  return (
    <BulletsSlide
      title="Plan"
      bullets={[
${bullets}
      ]}${parts ? `\n      parts={{ ${parts} }}` : ""}
    />
  );
}
`;
const B = (...lines: string[]) => lines.map((l) => `        ${l},`).join("\n");
const bulletsOf = (text: string) => /bullets=\{\[\n([\s\S]*?)\n {6}\]\}/.exec(text)![1]!;
const partsOf = (text: string) => /parts=\{\{ ([\s\S]*?) \}\}/.exec(text)?.[1] ?? null;

describe("Enter splits a bullet at the caret", () => {
  const src = slide(B(`"Grow **fast** now"`, `"Two"`), `"bullets.0": { tone: "accent" }, "bullets.1": { x: 4 }`);

  test("in the middle: the first half stays with its look, the rest is a new bullet, caret at its start", () => {
    const r = run(src, "bullets.0", "split", 5);
    expect(bulletsOf(r.text)).toBe(B(`"Grow "`, `"**fast** now"`, `"Two"`));
    expect(partsOf(r.text)).toBe(`"bullets.0": { tone: "accent" }, "bullets.2": { x: 4 }`);
    expect(r.selection).toEqual({ path: "bullets.1", text: { from: 0, to: 0, expect: "fast now" } });
  });

  test("inside a mark: both halves keep it", () => {
    expect(bulletsOf(run(src, "bullets.0", "split", 7).text)).toBe(B(`"Grow **fa**"`, `"**st** now"`, `"Two"`));
  });

  test("beside a mark: the mark stays whole on its side", () => {
    expect(bulletsOf(run(src, "bullets.0", "split", 9).text)).toBe(B(`"Grow **fast**"`, `" now"`, `"Two"`));
  });

  test("at the end: an empty bullet after it, ready to type in", () => {
    const r = run(src, "bullets.0", "split", 13);
    expect(bulletsOf(r.text)).toBe(B(`"Grow **fast** now"`, `""`, `"Two"`));
    expect(r.selection).toEqual({ path: "bullets.1", text: { from: 0, to: 0, expect: "" } });
  });

  test("at the start: an empty bullet before it; the text keeps its look and its second line", () => {
    const withLine = slide(B(`"One"`, `{ text: "Two", detail: "More" }`), `"bullets.1": { bold: true }, "bullets.1.detail": { tone: "muted" }`);
    const r = run(withLine, "bullets.1", "split", 0);
    expect(bulletsOf(r.text)).toBe(B(`"One"`, `""`, `{ text: "Two", detail: "More" }`));
    expect(partsOf(r.text)).toBe(`"bullets.2": { bold: true }, "bullets.2.detail": { tone: "muted" }`);
    expect(r.selection).toEqual({ path: "bullets.2", text: { from: 0, to: 0, expect: "Two" } });
  });

  test("a bullet with a second line: the line stays with the first half", () => {
    const r = run(slide(B(`{ text: "Alpha beta", detail: "More" }`)), "bullets.0", "split", 6);
    expect(bulletsOf(r.text)).toBe(B(`{ text: "Alpha ", detail: "More" }`, `"beta"`));
  });

  test("a list at its bound says so; a caret inside a character or past the end is no place", () => {
    const full = slide(B(...Array.from({ length: 12 }, (_, i) => `"b${i}"`)));
    expect(refusal(full, "bullets.3", "split", 1)).toEqual({ code: "bounds", words: "This list takes at most twelve bullets." });
    expect(refusal(slide(B(`"a😀b"`)), "bullets.0", "split", 2)?.code).toBe("invalid");
    expect(refusal(src, "bullets.0", "split", 99)?.code).toBe("invalid");
  });

  test("single quotes and a one-line list keep their style; a column's bullets split too", () => {
    expect(run(`${imp("BulletsSlide")}export default () => <BulletsSlide title='x' bullets={['ab', 'c']} />;\n`, "bullets.0", "split", 1).text).toContain(`bullets={['a', 'b', 'c']}`);
    const two = `${imp("TwoColumnSlide")}export default () => <TwoColumnSlide title="x" left={{ heading: "L", bullets: ["ab"] }} right={{ heading: "R" }} />;\n`;
    const r = run(two, "left.bullets.0", "split", 1);
    expect(r.text).toContain(`bullets: ["a", "b"]`);
    expect(r.selection).toEqual({ path: "left.bullets.1", text: { from: 0, to: 0, expect: "b" } });
  });
});

describe("Backspace at the start joins a bullet to the one before", () => {
  test("the texts join with their marks at the seam; the caret goes there; the joined bullet's look goes", () => {
    const src = slide(B(`"Grow **fa**"`, `"**st** now"`, `"Three"`), `"bullets.1": { tone: "accent" }, "bullets.2": { x: 4 }`);
    const r = run(src, "bullets.1", "join");
    expect(bulletsOf(r.text)).toBe(B(`"Grow **fast** now"`, `"Three"`));
    expect(partsOf(r.text)).toBe(`"bullets.1": { x: 4 }`);
    expect(r.selection).toEqual({ path: "bullets.0", text: { from: 7, to: 7, expect: "Grow fast now" } });
  });

  test("an empty bullet is simply taken out, the caret at the end of the one before", () => {
    const r = run(slide(B(`"One"`, `""`, `"Three"`)), "bullets.1", "join");
    expect(bulletsOf(r.text)).toBe(B(`"One"`, `"Three"`));
    expect(r.selection).toEqual({ path: "bullets.0", text: { from: 3, to: 3, expect: "One" } });
  });

  test("Enter and then Backspace give the file back", () => {
    const src = slide(B(`"Grow **fast** now"`, `"Two"`), `"bullets.1": { x: 4 }`);
    for (const at of [0, 5, 7, 13]) {
      const split = run(src, "bullets.0", "split", at);
      expect(run(split.text, "bullets.1", "join").text).toBe(src);
    }
  });

  test("a second line moves up with its bullet when the one before has none; with two it says so", () => {
    const r = run(slide(B(`"One"`, `{ text: "Two", detail: "More" }`), `"bullets.1.detail": { tone: "muted" }`), "bullets.1", "join");
    expect(bulletsOf(r.text)).toBe(B(`{ text: "OneTwo", detail: "More" }`));
    expect(partsOf(r.text)).toBe(`"bullets.0.detail": { tone: "muted" }`);
    expect(refusal(slide(B(`{ text: "One", detail: "A" }`, `{ text: "Two", detail: "B" }`)), "bullets.1", "join")).toEqual({ code: "invalid", words: KEY_WORDS.bothLines });
  });

  test("at the start of the first bullet nothing happens, without a word", () => {
    expect(refusal(slide(B(`"One"`, `"Two"`)), "bullets.0", "join")).toEqual({ code: "quiet", words: null });
  });
});

describe("Delete at the end joins the next bullet to it", () => {
  test("the texts join with their marks at the seam; the caret stays where they meet", () => {
    const src = slide(B(`"Grow **fa**"`, `"**st** now"`, `"Three"`), `"bullets.1": { tone: "accent" }, "bullets.2": { x: 4 }`);
    const r = run(src, "bullets.0", "joinNext", 7);
    expect(bulletsOf(r.text)).toBe(B(`"Grow **fast** now"`, `"Three"`));
    // The joined bullet's look goes, the ones after it keep theirs.
    expect(partsOf(r.text)).toBe(`"bullets.1": { x: 4 }`);
    expect(r.selection).toEqual({ path: "bullets.0", text: { from: 7, to: 7, expect: "Grow fast now" } });
  });

  test("the same as Backspace at the start of the next one; at the last bullet nothing happens", () => {
    const src = slide(B(`"One"`, `{ text: "Two", detail: "More" }`));
    expect(run(src, "bullets.0", "joinNext", 3).text).toBe(run(src, "bullets.1", "join").text);
    expect(refusal(src, "bullets.1", "joinNext", 3)).toEqual({ code: "quiet", words: null });
  });
});

describe("Up and Down at a text's edge go to the text above or below", () => {
  const src = slide(B(`"One"`, `{ text: "Two", detail: "More **words**" }`, `"Three"`));

  test("through the bullets and their second lines, nothing changed in the file", () => {
    const down = planListKey("slides/s.tsx", src, "bullets.0", "down", 3);
    expect(down).toEqual({ ok: true, splices: [], selection: { path: "bullets.1", text: { from: 0, to: 0, expect: "Two" } } });
    expect(planListKey("slides/s.tsx", src, "bullets.1", "down", 3)).toMatchObject({ ok: true, selection: { path: "bullets.1.detail", text: { from: 0, to: 0, expect: "More words" } } });
    // Up ends at the end of the text above.
    expect(planListKey("slides/s.tsx", src, "bullets.2", "up", 0)).toMatchObject({ ok: true, selection: { path: "bullets.1.detail", text: { from: 10, to: 10, expect: "More words" } } });
    expect(planListKey("slides/s.tsx", src, "bullets.1.detail", "up", 0)).toMatchObject({ ok: true, selection: { path: "bullets.1", text: { from: 3, to: 3 } } });
  });

  test("past the first or the last text nothing happens, without a word", () => {
    expect(refusal(src, "bullets.0", "up")).toEqual({ code: "quiet", words: null });
    expect(refusal(src, "bullets.2", "down")).toEqual({ code: "quiet", words: null });
  });
});

describe("Tab and Shift+Tab: a second line under the bullet above, and back", () => {
  const src = slide(B(`"One"`, `"Two **bold**"`, `"Three"`), `"bullets.1": { tone: "accent" }, "bullets.2": { x: 4 }`);

  test("Tab makes the bullet the second line of the one above, its look with it; Shift+Tab gives the file back", () => {
    const r = run(src, "bullets.1", "indent", 2);
    expect(bulletsOf(r.text)).toBe(B(`{ text: "One", detail: "Two **bold**" }`, `"Three"`));
    expect(partsOf(r.text)).toBe(`"bullets.0.detail": { tone: "accent" }, "bullets.1": { x: 4 }`);
    expect(r.selection).toEqual({ path: "bullets.0.detail", text: { from: 2, to: 2, expect: "Two bold" } });
    const back = run(r.text, "bullets.0.detail", "outdent", 2);
    expect(back.text).toBe(src);
    expect(back.selection).toEqual({ path: "bullets.1", text: { from: 2, to: 2, expect: "Two bold" } });
  });

  test("into an object's empty second line, and out of an object that keeps other keys", () => {
    const objs = slide(B(`{ text: "One", detail: "" }`, `"Two"`));
    expect(bulletsOf(run(objs, "bullets.1", "indent").text)).toBe(B(`{ text: "One", detail: "Two" }`));
    const out = run(slide(B(`{ text: "One", detail: "Two", extra: 1 }`)), "bullets.0.detail", "outdent");
    expect(bulletsOf(out.text)).toBe(B(`{ text: "One", extra: 1 }`, `"Two"`));
  });

  test("refusals in words", () => {
    expect(refusal(src, "bullets.0", "indent")).toEqual({ code: "invalid", words: KEY_WORDS.first });
    expect(refusal(slide(B(`{ text: "One", detail: "A" }`, `"Two"`)), "bullets.1", "indent")).toEqual({ code: "invalid", words: KEY_WORDS.aboveHasLine });
    expect(refusal(slide(B(`"One"`, `{ text: "Two", detail: "B" }`)), "bullets.1", "indent")).toEqual({ code: "invalid", words: KEY_WORDS.ownLine });
    // Each key fits one kind of text: Tab a bullet's text, Shift+Tab a second line.
    expect(refusal(src, "bullets.1", "outdent")?.code).toBe("invalid");
    expect(refusal(slide(B(`{ text: "One", detail: "A" }`)), "bullets.0.detail", "split")?.code).toBe("invalid");
  });
});

test("only a bullet's text and its second line are list texts", () => {
  const src = slide(B(`"One"`, `{ text: "Two", detail: "More" }`));
  const doc = readSlide("slides/s.tsx", src)!;
  expect(listTextAt(doc, "bullets.0")).toBe("item");
  expect(listTextAt(doc, "bullets.1.detail")).toBe("detail");
  expect(listTextAt(doc, "bullets.0.detail")).toBeNull();
  expect(listTextAt(doc, "title")).toBeNull();
  expect(listTextAt(doc, "bullets.7")).toBeNull();
  const stats = `${imp("BigStatSlide")}export default () => <BigStatSlide title="x" stats={[{ value: 3, label: "Things" }]} />;\n`;
  const sd = readSlide("slides/s.tsx", stats)!;
  expect(listTextAt(sd, "stat.0")).toBeNull();
  expect(listTextAt(sd, "stats.0.label")).toBeNull();
  expect(refusal(stats, "stat.0", "split")?.code).toBe("invalid");
  // A list written as code takes no keys.
  expect(refusal(`${imp("BulletsSlide")}const xs = ["a"];\nexport default () => <BulletsSlide title="x" bullets={xs} />;\n`, "bullets.0", "split")?.code).toBe("invalid");
});
