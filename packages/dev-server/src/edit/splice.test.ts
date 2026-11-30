// The changes between two texts as splices: each place that changed on its own.
import { describe, expect, test } from "bun:test";
import { applySplices, charSplices, diffSplices, MAX_SPLICES } from "./splice";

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
