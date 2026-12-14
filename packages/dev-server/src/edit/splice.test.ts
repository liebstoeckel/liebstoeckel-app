// The changes between two texts as splices: each place that changed on its own.
import { describe, expect, test } from "bun:test";
import { applySplices, charSplices, CONTEXT, diffSplices, isSplice, MAX_SPLICES } from "./splice";

const apply = (a: string, b: string) => {
  const sp = diffSplices(a, b);
  if (a === b) return expect(sp).toEqual([]), sp;
  const r = applySplices(a, sp);
  expect(r.ok && r.text).toBe(b);
  return sp;
};

describe("diffSplices", () => {
  test("two places far apart are two splices, each only what changed", () => {
    const a = "list={[\n  \"one\",\n  \"two\",\n  \"three\",\n]}\nmiddle line\nparts={{ \"bullets.2\": { bold: true } }}\n";
    const b = "list={[\n  \"one\",\n  \"three\",\n]}\nmiddle line\nparts={{ \"bullets.1\": { bold: true } }}\n";
    const sp = apply(a, b);
    expect(sp.length).toBe(2);
    expect(sp[0]).toMatchObject({ expect: '  "two",\n', insert: "" });
    expect(sp[1]).toMatchObject({ expect: "2", insert: "1" });
  });

  test("the same text, one line, insertions and deletions at either end", () => {
    expect(diffSplices("abc", "abc")).toEqual([]);
    expect(apply("one line", "one long line").length).toBe(1);
    apply("", "a\nb\n");
    apply("a\nb\n", "");
    apply("a\nb\nc\n", "x\na\nb\nc\ny\n");
    apply("a\r\nb\r\n", "a\r\nc\r\n");
  });

  test("random edits always give the text back", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const words = ["alpha", "beta", "gamma", "delta", "\n", "\n", "  ", "x"];
    for (let k = 0; k < 300; k++) {
      const a = Array.from({ length: rnd(40) }, () => words[rnd(words.length)]).join("");
      const b = Array.from({ length: rnd(40) }, () => words[rnd(words.length)]).join("");
      apply(a, b);
    }
  });
});

describe("charSplices", () => {
  const check = (a: string, b: string) => {
    const sp = charSplices(a, b);
    if (a === b) return expect(sp).toEqual([]), sp;
    const r = applySplices(a, sp);
    expect(r.ok && r.text).toBe(b);
    expect(sp.length).toBeLessThanOrEqual(MAX_SPLICES);
    return sp;
  };
  test("a bullet that becomes the line under the one above keeps its string: the object goes around it", () => {
    const a = `bullets={[\n    "Open the north depot",\n    "Train the team",\n  ]}`;
    const b = `bullets={[\n    { text: "Open the north depot", detail: "Train the team" },\n  ]}`;
    const sp = check(a, b);
    expect(sp.map((s) => [s.expect, s.insert])).toEqual([["", "{ text: "], ["\n   ", " detail:"], ["", " }"]]);
  });
  test("random edits always give the text back, in at most as many splices as a change carries", () => {
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const words = ["alpha", "beta", '"', ", ", "\n    ", "{ text: ", " }", "x", "😀"];
    for (let k = 0; k < 300; k++) {
      const a = Array.from({ length: rnd(30) }, () => words[rnd(words.length)]).join("");
      const b = Array.from({ length: rnd(30) }, () => words[rnd(words.length)]).join("");
      check(a, b);
    }
    check("😀😃", "😃😀");
    check("x".repeat(2000), "y".repeat(2000));
  });
});

describe("the inverse after an outside change", () => {
  const SRC = 'import { Title } from "@liebstoeckel/components";\n\nexport default function S() {\n  return <Title>Big news</Title>;\n}\n';
  const deleted = () => {
    const at = SRC.indexOf("Big ");
    const r = applySplices(SRC, [{ from: at, to: at + 4, expect: "Big ", insert: "" }]);
    if (!r.ok) throw new Error("expected the deletion to apply");
    return r;
  };

  test("undo of a deletion gives the file back while nothing else changed", () => {
    const r = deleted();
    expect(r.inverse[0]).toMatchObject({ expect: "", insert: "Big " });
    expect(r.inverse[0]!.before!.length).toBe(CONTEXT);
    expect(applySplices(r.text, r.inverse)).toMatchObject({ ok: true, text: SRC });
  });

  test("a line added above it makes the undo stale instead of a write at the old offset", () => {
    const r = deleted();
    // The review's scenario: the file changes above the deletion (an agent batch, an IDE
    // save), so the old offset now falls inside `function`.
    const outside = r.text.replace("\n\nexport default", "\n// A note\n\nexport default");
    expect(applySplices(outside, r.inverse)).toEqual({ ok: false, reason: "stale" });
    // A Revert to the file before the deletion: stale too, never "Big Big".
    expect(applySplices(SRC, r.inverse)).toEqual({ ok: false, reason: "stale" });
  });

  test("a change far from it leaves the undo possible", () => {
    const r = deleted();
    const below = `${r.text}\n// ${"x".repeat(80)}\n`;
    expect(applySplices(below, r.inverse)).toMatchObject({ ok: true, text: `${SRC}\n// ${"x".repeat(80)}\n` });
  });

  test("redo carries context too, and a step at the file's edges has short context", () => {
    const r = applySplices("abc", [{ from: 0, to: 0, expect: "", insert: "X" }]);
    expect(r).toMatchObject({ ok: true, text: "Xabc", inverse: [{ from: 0, to: 1, expect: "X", insert: "", before: "", after: "abc" }] });
    if (!r.ok) return;
    const back = applySplices(r.text, r.inverse);
    expect(back).toMatchObject({ ok: true, text: "abc", inverse: [{ from: 0, to: 0, expect: "", insert: "X", before: "", after: "abc" }] });
  });

  test("context is checked as a splice's shape: bounded, and never before the file's start", () => {
    expect(isSplice({ from: 2, to: 2, expect: "", insert: "x", before: "ab", after: "" })).toBe(true);
    expect(isSplice({ from: 1, to: 1, expect: "", insert: "x", before: "ab" })).toBe(false);
    expect(isSplice({ from: 40, to: 40, expect: "", insert: "x", after: "y".repeat(CONTEXT + 1) })).toBe(false);
    expect(isSplice({ from: 0, to: 0, expect: "", insert: "x", after: 3 })).toBe(false);
  });
});
