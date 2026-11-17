import { describe, expect, test } from "bun:test";
import { applySplices, type Splice } from "./splice";
import { figureHint, figureText, parseFigure, statFigure } from "./figure";
import { planFigure } from "./parity";
import { partOptions } from "./parts";
import { planPartChange } from "./layout";
import { readPartChange } from "./messages";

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

const type = (src: string, part: string, text: string) => {
  const r = planFigure(FILE, src, part, text);
  if (!r.ok) throw new Error(r.why);
  return apply(src, r.splices);
};

describe("parseFigure", () => {
  test("one number between text without digits counts up, as typed", () => {
    expect(parseFigure("45%")).toEqual({ value: 45, prefix: "", suffix: "%", decimals: 0 });
    expect(parseFigure("€1.20M")).toEqual({ value: 1.2, prefix: "€", suffix: "M", decimals: 2 });
    expect(parseFigure("-3 pp")).toEqual({ value: -3, prefix: "", suffix: " pp", decimals: 0 });
    expect(parseFigure("+12")).toEqual({ value: 12, prefix: "+", suffix: "", decimals: 0 });
    expect(parseFigure("  7x ")).toEqual({ value: 7, prefix: "", suffix: "x", decimals: 0 });
  });
  test("anything else shows as typed: a string value", () => {
    for (const t of ["24/7", "1,200", "4,5%", "Q3/Q4", "007", "-0", "All", "1.2345678"]) expect(parseFigure(t)).toEqual({ value: t, prefix: "", suffix: "", decimals: 0 });
  });
  test("empty, long, multi-line, control characters and direction overrides are refused", () => {
    for (const t of ["", "   ", "x".repeat(41), "4\n5", "4\u0007", "\u202e54", "45\u2066", 45 as unknown as string]) expect(parseFigure(t)).toBeNull();
  });
  test("what it means shows exactly what was typed", () => {
    for (const t of ["45%", "€1.20M", "24/7", "-3 pp", "0.5"]) expect(figureText(parseFigure(t)!)).toBe(t);
  });
});

describe("figureHint", () => {
  test("says before saving whether the figure counts up or shows as typed", () => {
    expect(figureHint("45%")).toEqual({ ok: true, words: "Counts up to 45% when the slide opens." });
    expect(figureHint("24/7").words).toContain("more than one number");
    expect(figureHint("4,5%").words).toContain("without a comma");
    expect(figureHint("All").words).toBe("Shows as typed, without counting up.");
    expect(figureHint("  ").ok).toBe(false);
    expect(figureHint("x".repeat(41)).ok).toBe(false);
  });
});

describe("statFigure", () => {
  test("the figure as the file states it, prefix, decimals and suffix included", () => {
    expect(statFigure(FILE, STATS, "stat.0")).toMatchObject({ ok: true, text: "40%" });
    expect(statFigure(FILE, STATS, "stat.1")).toMatchObject({ ok: true, text: "€1.5M" });
    expect(statFigure(FILE, STATS, "stat.2")).toMatchObject({ ok: true, text: "24/7" });
  });
  test("only a figure part of a big-number slide the file has", () => {
    expect(statFigure(FILE, STATS, "stat.4")).toEqual({ ok: false, why: "unknown-part" });
    expect(statFigure(FILE, STATS, "stat.0.label")).toEqual({ ok: false, why: "unknown-part" });
    expect(statFigure(FILE, STATS, "__proto__")).toEqual({ ok: false, why: "unknown-part" });
    const bullets = `import { BulletsSlide } from "@liebstoeckel/components";\nexport default () => <BulletsSlide title="x" bullets={["a"]} />;\n`;
    expect(statFigure(FILE, bullets, "stat.0")).toEqual({ ok: false, why: "no-layout" });
  });
  test("the layout shows four figures: a fifth is not one", () => {
    const five = STATS.replace(`{ value: 12, label: "new **bakeries**" },`, `{ value: 12, label: "new **bakeries**" },\n        { value: 5, label: "five" },`);
    expect(statFigure(FILE, five, "stat.4")).toEqual({ ok: false, why: "unknown-part" });
  });
});

describe("planFigure", () => {
  test("a literal number: 40 becomes 45, one splice in that stat, parts untouched", () => {
    const r = planFigure(FILE, STATS, "stat.0", "45%");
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
    expect(planFigure(FILE, STATS, "stat.0", "40%")).toMatchObject({ ok: true, splices: [] });
    expect(planFigure(FILE, STATS, "stat.0", " 40% ")).toMatchObject({ ok: true, splices: [] });
  });
  test("a computed value is refused: the whole array is code to the editor", () => {
    const computed = STATS.replace(`{ value: 40, suffix: "%"`, `{ value: orders * 2, suffix: "%"`);
    expect(planFigure(FILE, computed, "stat.0", "45%")).toEqual({ ok: false, why: "not-literal" });
    expect(planFigure(FILE, computed, "stat.2", "25/7")).toEqual({ ok: false, why: "not-literal" });
    const variable = STATS.replace(/stats=\{\[[\s\S]*?\]\}/, "stats={stats}");
    expect(planFigure(FILE, variable, "stat.0", "45%")).toEqual({ ok: false, why: "not-literal" });
    const spread = STATS.replace(`title="A good year"`, `title="A good year" {...more}`);
    expect(planFigure(FILE, spread, "stat.0", "45%")).toEqual({ ok: false, why: "not-literal" });
    const twice = STATS.replace(`title="A good year"`, `title="A good year" stats={[]}`);
    expect(planFigure(FILE, twice, "stat.0", "45%")).toEqual({ ok: false, why: "not-literal" });
    const oddPrefix = STATS.replace(`{ value: 40, suffix: "%"`, `{ value: 40, prefix: null, suffix: "%"`);
    expect(planFigure(FILE, oddPrefix, "stat.0", "45%")).toEqual({ ok: false, why: "not-literal" });
    const duplicate = STATS.replace(`{ value: 40, suffix: "%"`, `{ value: 40, value: 41, suffix: "%"`);
    expect(planFigure(FILE, duplicate, "stat.0", "45%")).toEqual({ ok: false, why: "not-literal" });
  });
  test("a comment between keys is not removed with one", () => {
    const commented = STATS.replace(`{ value: 40, suffix: "%", label`, `{ value: 40, suffix: "%" /* unit */, label`);
    expect(planFigure(FILE, commented, "stat.0", "45")).toEqual({ ok: false, why: "cannot-write" });
    expect(type(commented, "stat.0", "45%")).toContain(`{ value: 45, suffix: "%" /* unit */, label`);
  });
  test("bad text is refused before the file is read", () => {
    expect(planFigure(FILE, STATS, "stat.0", "")).toEqual({ ok: false, why: "invalid" });
    expect(planFigure(FILE, STATS, "stat.0", "x".repeat(41))).toEqual({ ok: false, why: "invalid" });
  });
});

describe("the part bar's path", () => {
  test("partOptions names the figure of a figure part only", () => {
    const o = partOptions(FILE, STATS, "stat.1");
    expect(o.ok && o.figure).toEqual({ text: "€1.5M" });
    const l = partOptions(FILE, STATS, "stat.1.label");
    expect(l.ok && l.figure).toBeNull();
    expect(partOptions(FILE, STATS, "title")).toMatchObject({ ok: true, figure: null });
  });
  test("an array in code: its parts are refused as code, not as a changed slide", () => {
    const variable = STATS.replace(/stats=\{\[[\s\S]*?\]\}/, "stats={stats}");
    expect(partOptions(FILE, variable, "stat.0")).toEqual({ ok: false, why: "not-literal" });
  });
  test("planPartChange takes a figure as one change, refusals in words", () => {
    const ctx = { read: (f: string) => (f === FILE ? STATS : null), slide: { file: FILE, uses: [] } } as unknown as Parameters<typeof planPartChange>[0];
    const r = planPartChange(ctx, "stat.0", { kind: "figure", text: "45%" });
    expect(r.ok && apply(STATS, r.splices)).toContain(`{ value: 45, suffix: "%"`);
    const computed = STATS.replace(`{ value: 40, suffix: "%"`, `{ value: orders, suffix: "%"`);
    const c = planPartChange({ ...ctx, read: () => computed }, "stat.0", { kind: "figure", text: "45%" });
    expect(c.ok).toBe(false);
    if (!c.ok) {
      expect(c.refusal.code).toBe("from-code");
      expect(c.refusal.words).toContain("Ask the assistant");
    }
  });
  test("readPartChange checks the typed text", () => {
    expect(readPartChange({ kind: "figure", text: "45%" })).toEqual({ kind: "figure", text: "45%" });
    expect(readPartChange({ kind: "figure", text: "x".repeat(41) })).toBeNull();
    expect(readPartChange({ kind: "figure", text: "4\n5" })).toBeNull();
    expect(readPartChange({ kind: "figure", text: "\u202e45" })).toBeNull();
    expect(readPartChange({ kind: "figure", text: 45 })).toBeNull();
  });
});
