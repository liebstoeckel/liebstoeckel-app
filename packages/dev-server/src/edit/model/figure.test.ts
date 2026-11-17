import { describe, expect, test } from "bun:test";
import { applySplices, type Splice } from "../splice";
import { FIGURE_WORDS } from "../figure";
import { planOp } from "./ops";

const FILE = "slides/03-numbers.tsx";
const STATS = `import { BigStatSlide } from "@liebstoeckel/components";

export default function Numbers() {
  return (
    <BigStatSlide
      title="A good year"
      stats={[
        { value: 40, suffix: "%", label: "more orders" },
        { value: 1.5, prefix: "€", suffix: "M", decimals: 1, label: "revenue" },
        { value: "24/7", label: "support" },
        { value: 12, label: "new **bakeries**" },
      ]}
      parts={{ "stat.0": { tone: "accent" } }}
    />
  );
}
`;

function apply(src: string, splices: readonly Splice[]): string {
  if (!splices.length) return src;
  const r = applySplices(src, splices);
  if (!r.ok) throw new Error(r.reason);
  return r.text;
}

/** The figure of part `stat.N` typed as `text`. */
const figure = (src: string, part: string, text: unknown) => planOp(FILE, src, { op: "set", path: `${part}.figure`, value: text });
const type = (src: string, part: string, text: string) => {
  const r = figure(src, part, text);
  if (!r.ok) throw new Error(r.words);
  return apply(src, r.splices);
};

describe("set on a figure", () => {
  test("a literal number: 40 becomes 45, one splice in that stat, parts untouched", () => {
    const r = figure(STATS, "stat.0", "45%");
    expect(r.ok && r.splices.length).toBe(1);
    const out = type(STATS, "stat.0", "45%");
    expect(out).toBe(STATS.replace(`{ value: 40, suffix: "%"`, `{ value: 45, suffix: "%"`));
  });
  test("a unit added, changed and taken away", () => {
    const plain = STATS.replace(`{ value: 40, suffix: "%", label`, `{ value: 40, label`);
    const added = type(plain, "stat.0", "45%");
    expect(added).toContain(`{ value: 45, suffix: "%", label: "more orders" }`);
    expect(type(added, "stat.0", "45 pp")).toContain(`{ value: 45, suffix: " pp", label: "more orders" }`);
    expect(type(added, "stat.0", "45")).toContain(`{ value: 45, label: "more orders" }`);
  });
  test("prefix and decimals follow what is typed", () => {
    expect(type(STATS, "stat.1", "€2.25M")).toContain(`{ value: 2.25, prefix: "€", suffix: "M", decimals: 2, label: "revenue" }`);
    expect(type(STATS, "stat.1", "2M")).toContain(`{ value: 2, suffix: "M", label: "revenue" }`);
    expect(type(STATS, "stat.0", "$40.0%")).toContain(`{ value: 40, prefix: "$", suffix: "%", decimals: 1, label: "more orders" }`);
  });
  test("a string with a unit stays a string, shown as typed; a number turns it back", () => {
    expect(type(STATS, "stat.2", "365/24")).toContain(`{ value: "365/24", label: "support" }`);
    const s = type(STATS, "stat.0", "1,200 orders");
    expect(s).toContain(`{ value: "1,200 orders", label: "more orders" }`);
    expect(type(s, "stat.0", "1200 orders")).toContain(`{ value: 1200, suffix: " orders", label: "more orders" }`);
    expect(type(STATS, "stat.2", "99.9%")).toContain(`{ value: 99.9, suffix: "%", decimals: 1, label: "support" }`);
  });
  test("strings are escaped for JavaScript in the file's own quotes", () => {
    expect(type(STATS, "stat.2", `"best" \\ ever`)).toContain(`{ value: "\\"best\\" \\\\ ever", label: "support" }`);
    const single = STATS.replace(`{ value: "24/7", label: "support" }`, `{ value: '24/7', label: 'support' }`);
    expect(type(single, "stat.2", "it's 24/7")).toContain(`{ value: 'it\\'s 24/7', label: 'support' }`);
  });
  test("a multi-line stat keeps its style", () => {
    const multi = STATS.replace(`{ value: 12, label: "new **bakeries**" },`, `{\n          value: 12,\n          label: "new **bakeries**",\n        },`);
    expect(type(multi, "stat.3", "15%")).toContain(`{\n          value: 15,\n          suffix: "%",\n          label: "new **bakeries**",\n        },`);
  });
  test("the same figure again changes nothing", () => {
    expect(figure(STATS, "stat.0", "40%")).toMatchObject({ ok: true, splices: [] });
    expect(figure(STATS, "stat.0", " 40% ")).toMatchObject({ ok: true, splices: [] });
  });
  test("a computed value is refused: the whole array is code to the editor", () => {
    const computed = STATS.replace(`{ value: 40, suffix: "%"`, `{ value: orders * 2, suffix: "%"`);
    expect(figure(computed, "stat.0", "45%")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["not-literal"] });
    expect(figure(computed, "stat.2", "25/7")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["not-literal"] });
    const variable = STATS.replace(/stats=\{\[[\s\S]*?\]\}/, "stats={stats}");
    expect(figure(variable, "stat.0", "45%")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["not-literal"] });
    const spread = STATS.replace(`title="A good year"`, `title="A good year" {...more}`);
    expect(figure(spread, "stat.0", "45%")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["not-literal"] });
    const twice = STATS.replace(`title="A good year"`, `title="A good year" stats={[]}`);
    expect(figure(twice, "stat.0", "45%")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["not-literal"] });
    const oddPrefix = STATS.replace(`{ value: 40, suffix: "%"`, `{ value: 40, prefix: null, suffix: "%"`);
    expect(figure(oddPrefix, "stat.0", "45%")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["not-literal"] });
    const duplicate = STATS.replace(`{ value: 40, suffix: "%"`, `{ value: 40, value: 41, suffix: "%"`);
    expect(figure(duplicate, "stat.0", "45%")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["not-literal"] });
  });
  test("a comment between keys is not removed with one", () => {
    const commented = STATS.replace(`{ value: 40, suffix: "%", label`, `{ value: 40, suffix: "%" /* unit */, label`);
    expect(figure(commented, "stat.0", "45")).toMatchObject({ ok: false, code: "code", words: FIGURE_WORDS["cannot-write"] });
    expect(type(commented, "stat.0", "45%")).toContain(`{ value: 45, suffix: "%" /* unit */, label`);
  });
  test("bad text is refused before the file is read", () => {
    expect(figure(STATS, "stat.0", "")).toMatchObject({ ok: false, code: "invalid", words: FIGURE_WORDS.invalid });
    expect(figure(STATS, "stat.0", "x".repeat(41))).toMatchObject({ ok: false, code: "invalid", words: FIGURE_WORDS.invalid });
  });
});

describe("hostile values", () => {
  test("only a figure's path, and only typed text that fits", () => {
    for (const path of ["stat.9.figure", "stat.0.figurex", "stat.0.value", "title.figure", "stat.figure", "__proto__.figure"]) expect(planOp(FILE, STATS, { op: "set", path, value: "45%" }).ok).toBe(false);
    for (const value of [45, null, { x: 1 }, "4\n5", "\u202e45", "x".repeat(41)]) expect(figure(STATS, "stat.0", value).ok).toBe(false);
  });
});
