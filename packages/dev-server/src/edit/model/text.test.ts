import { describe, expect, test } from "bun:test";
import { plainText } from "@liebstoeckel/components/markup";
import { applySplices, type Splice } from "../splice";
import { layoutElement, layoutStrings } from "../rich";
import { planOp, planOps, type Op } from "./ops";
import { applyRich, TEXT_WORDS, type MarkOp } from "./text";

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

function plan(src: string, ...ops: Op[]): string {
  const r = planOps(FILE, src, ops);
  if (!r.ok) throw new Error(r.words);
  return apply(src, r.splices);
}

const mark = (path: string, from: number, to: number, m: MarkOp["mark"], value: MarkOp["value"]): MarkOp => ({ op: "mark", path, from, to, mark: m, value });

/** What the layout reads from the file: every text prop's value, by path. */
function values(src: string): Record<string, string> {
  const found = layoutElement(FILE, src)!;
  return Object.fromEntries(layoutStrings(src, found).map((s) => [s.path, s.value]));
}

describe("text and mark", () => {
  test("bold on a word of a title is a one-line change", () => {
    const out = plan(BULLETS, mark("title", 14, 21, "bold", true));
    expect(out).toContain(`title="Grow where we **already** win"`);
    expect(out.split("\n").filter((l, i) => l !== BULLETS.split("\n")[i]).length).toBe(1);
  });
  test("a colour on a bullet, then typing keeps it, then a size", () => {
    const one = plan(BULLETS, mark("bullets.0", 21, 27, "tone", "accent"));
    expect(one).toContain(`"Same-day delivery in [Vienna]{tone=accent}"`);
    const two = plan(one, { op: "text", path: "bullets.0", value: "Same-day delivery in Vienna and Linz", was: "Same-day delivery in Vienna" });
    expect(two).toContain(`"Same-day delivery in [Vienna and Linz]{tone=accent}"`);
    const three = plan(two, mark("bullets.0", 0, 8, "size", "lg"));
    expect(three).toContain(`"[Same-day]{size=lg} delivery in [Vienna and Linz]{tone=accent}"`);
  });
  test("typing and a mark as one change: the mark on the typed text", () => {
    const r = planOps(FILE, BULLETS, [{ op: "text", path: "bullets.1", value: "Two more depots soon", was: "Two more depots" }, mark("bullets.1", 16, 20, "italic", true)]);
    expect(r.ok && r.splices.length).toBe(1);
    expect(r.ok && apply(BULLETS, r.splices)).toContain(`text: "Two more depots *soon*"`);
    expect(r.ok && r.selection).toEqual({ path: "bullets.1", text: { from: 16, to: 20, expect: "soon" } });
  });
  test("links: only web and mail addresses, removed again", () => {
    const one = plan(BULLETS, mark("bullets.1.detail", 0, 7, "link", "https://leipzig.de"));
    expect(one).toContain(`detail: "[Leipzig](https://leipzig.de) and Graz"`);
    expect(plan(one, mark("bullets.1.detail", 0, 16, "link", null))).toBe(BULLETS);
    for (const href of ["javascript:alert(1)", "data:text/html,x", "https://a.b/x y", "https://a.b/(x)", 'https://a.b/"', "//evil.example"]) {
      expect(planOp(FILE, BULLETS, mark("bullets.1.detail", 0, 7, "link", href))).toMatchObject({ ok: false, code: "invalid", words: TEXT_WORDS.link });
    }
  });
  test("typed quotes, backslashes and markup characters stay text inside the string", () => {
    const typed = `Leipzig "and" **Graz** \\ [x](https://y.z) {x}`;
    const out = plan(BULLETS, { op: "text", path: "bullets.1.detail", value: typed });
    expect(plainText(values(out)["bullets.1.detail"]!)).toBe(typed);
    // A JSX attribute string with a quote typed into it becomes an expression.
    const t = plan(BULLETS, { op: "text", path: "kicker", value: `The "plan" & more` });
    expect(t).toContain(`kicker={"The \\"plan\\" & more"}`);
    expect(values(t).kicker).toBe(`The "plan" & more`);
    // In an attribute string a backslash is itself: the markup's escape is written as it is.
    const star = plan(BULLETS, { op: "text", path: "kicker", value: "The *plan*" });
    expect(star).toContain(`kicker="The \\*plan\\*"`);
    expect(plainText(values(star).kicker!)).toBe("The *plan*");
  });
  test("a mark over text with markup characters keeps them", () => {
    const src = BULLETS.replace('title="Grow where we already win"', 'title={"Grow \\\\*fast\\\\* now"}');
    // The JavaScript string holds `Grow \\*fast\\* now`: it shows "Grow *fast* now".
    const out = plan(src, mark("title", 12, 15, "italic", true));
    expect(plainText(values(out).title!)).toBe("Grow *fast* now");
  });
  test("a big-number slide's labels by their part names", () => {
    const stats = `import { BigStatSlide } from "@liebstoeckel/components";\nexport default () => <BigStatSlide title="Reach" stats={[{ value: 14, label: "of 18", note: 'by phone' }]} />;\n`;
    expect(plan(stats, mark("stat.0.note", 3, 8, "bold", true))).toContain(`note: 'by **phone**'`);
    expect(planOp(FILE, stats, mark("stats.0.note", 3, 8, "bold", true)).ok).toBe(false);
  });
});

describe("refusals in words", () => {
  test("the text changed since the page showed it", () => {
    expect(planOp(FILE, BULLETS, { op: "text", path: "kicker", value: "Our plan", was: "The plans" })).toMatchObject({ ok: false, code: "stale", words: TEXT_WORDS.changed });
  });
  test("a path the slide does not have, or that is no text", () => {
    expect(planOp(FILE, BULLETS, { op: "text", path: "bullets.5", value: "x" })).toMatchObject({ ok: false, code: "unknown" });
    expect(planOp(FILE, BULLETS, { op: "text", path: "subtitle", value: "x" })).toMatchObject({ ok: false, code: "unknown" });
    const stats = `import { BigStatSlide } from "@liebstoeckel/components";\nexport default () => <BigStatSlide title="Reach" stats={[{ value: 14, label: "of 18" }]} />;\n`;
    // A figure has its own rules, and so has a number: never a text op.
    for (const path of ["stat.0.value", "stat.0", "stat.0.decimals", "stats", "stat"]) expect(planOp(FILE, stats, { op: "text", path, value: "99" }).ok).toBe(false);
    expect(planOp(FILE, stats, { op: "text", path: "stat.0.value", value: "99" })).toMatchObject({ ok: false, code: "invalid", words: TEXT_WORDS.notText });
  });
  test("a text written as code, or twice", () => {
    const code = BULLETS.replace('title="Grow where we already win"', "title={heading}");
    expect(planOp(FILE, code, { op: "text", path: "title", value: "x" })).toMatchObject({ ok: false, code: "code" });
    const twice = BULLETS.replace('kicker="The plan"', 'kicker="The plan" kicker="Plan"');
    expect(planOp(FILE, twice, { op: "text", path: "kicker", value: "x" })).toMatchObject({ ok: false, code: "code" });
  });
  test("not a layout slide", () => {
    expect(planOp(FILE, `export default () => <h1>Hi</h1>;\n`, { op: "text", path: "title", value: "x" })).toMatchObject({ ok: false, code: "not-layout" });
  });
});

describe("hostile values", () => {
  test("forged ranges, marks, tones and sizes", () => {
    const bad: MarkOp[] = [
      mark("title", 0, 99, "bold", true),
      mark("title", -1, 3, "bold", true),
      mark("title", 3, 3, "bold", true),
      mark("title", 4, 5, "bold", true),
      mark("title", 0.5, 3, "bold", true),
      mark("title", 0, 4, "__proto__" as never, true),
      mark("title", 0, 4, "bold", "yes"),
      mark("title", 0, 4, "tone", "red"),
      mark("title", 0, 4, "tone", "accent} [x](javascript:1)"),
      mark("title", 0, 4, "size", "9xl"),
      mark("title", 0, 4, "link", true),
    ];
    for (const c of bad) expect(planOp(FILE, BULLETS, c).ok).toBe(false);
    for (const value of ["line\nbreak", "x".repeat(2001), 5 as never]) expect(planOp(FILE, BULLETS, { op: "text", path: "title", value }).ok).toBe(false);
    for (const path of ["__proto__", "constructor", "title.x", "", "x".repeat(61), 5 as never]) expect(planOp(FILE, BULLETS, { op: "text", path, value: "x" }).ok).toBe(false);
    expect(planOps(FILE, BULLETS, []).ok).toBe(false);
    expect(planOps(FILE, BULLETS, Array.from({ length: 17 }, () => ({ op: "text", path: "title", value: "x" }) as Op)).ok).toBe(false);
  });
  test("a page cannot reach a string that only shows the same text elsewhere in the file", () => {
    const src = BULLETS.replace("export default", 'const secret = "Grow where we already win";\nexport default');
    expect(plan(src, mark("title", 0, 4, "bold", true))).toContain('const secret = "Grow where we already win"');
  });
  test("a backslash or a quote of the page's own is text, never the end of the string", () => {
    for (const now of [`"} onClick={alert(1)} x="`, "\\", '\\\\"', "`${x}`", "</script>", "{...props}"]) {
      const out = plan(BULLETS, { op: "text", path: "bullets.1", value: now });
      const want = applyRich("Two more depots", { op: "text", now });
      expect(values(out)["bullets.1"]).toBe(want.ok ? want.value : "");
      expect(plainText(values(out)["bullets.1"]!)).toBe(now);
    }
  });
});

describe("text with the stretch the person replaced", () => {
  const typed = (value: string, now: string, range?: { from: number; to: number }) => {
    const r = applyRich(value, { op: "text", now, ...(range ? { range } : {}) });
    if (!r.ok) throw new Error(r.why);
    return r.value;
  };

  test("all of it retyped over a bold word: no bold remains, whatever letters the texts share", () => {
    expect(typed("Hire **four** riders", "Hire five riders", { from: 0, to: 16 })).toBe("Hire five riders");
    // Saved part way, then on from there: the first part already has no bold.
    expect(typed("Hire **four** riders", "Hire f", { from: 0, to: 16 })).toBe("Hire f");
    expect(typed("Hire f", "Hire five riders", { from: 6, to: 6 })).toBe("Hire five riders");
  });

  test("without a range, the old guess from the common start and end", () => {
    expect(typed("Hire **four** riders", "Hire five riders")).toBe("Hire **five** riders");
  });

  test("a double-clicked bold word retyped keeps its bold (the first replaced character's marks)", () => {
    expect(typed("Hire **four** riders", "Hire five riders", { from: 5, to: 9 })).toBe("Hire **five** riders");
  });

  test("over part of a mark: the typed characters take the first replaced one's marks, the rest of the mark stays", () => {
    // "ur ri" replaced by "X": starts in the bold word.
    expect(typed("Hire **four** riders", "Hire foXders", { from: 7, to: 12 })).toBe("Hire **foX**ders");
    // Starts before it: plain, and the bold word's end goes with the stretch.
    expect(typed("Hire **four** riders", "HirXur riders", { from: 3, to: 7 })).toBe("HirX**ur** riders");
  });

  test("across two marks: marks wholly inside the stretch go", () => {
    // " bold and italic " (from the plain space before "bold") replaced by " new ".
    expect(typed("A **bold** and *italic* end", "A new end", { from: 1, to: 18 })).toBe("A new end");
    // Started on the bold word: what is typed is bold, the italic goes.
    expect(typed("A **bold** and *italic* end", "A new end", { from: 2, to: 17 })).toBe("A **new** end");
  });

  test("typed at a caret: the marks of the character before it, never a link", () => {
    expect(typed("Hire **four** riders", "Hire fourth riders", { from: 9, to: 9 })).toBe("Hire **fourth** riders");
    expect(typed("See [docs](https://a.example) now", "See docs, now", { from: 8, to: 8 })).toBe("See [docs](https://a.example), now");
  });

  test("a range that does not fit the texts falls back to the guess", () => {
    // Outside the text, inverted, or the text outside it changed too.
    for (const range of [{ from: 0, to: 99 }, { from: 9, to: 5 }, { from: 10, to: 16 }, { from: -1, to: 3 }, { from: 1.5, to: 3 }]) {
      expect(typed("Hire **four** riders", "Hire five riders", range)).toBe("Hire **five** riders");
    }
  });

  test("a concurrent change that only adds a mark passes the base check: the range applies to the file's marks now", () => {
    // The page started from "Hire four riders" (no marks); the file has bold on "riders" by now.
    const src = BULLETS.replace(`"Same-day delivery in Vienna"`, `"Hire four **riders**"`);
    const out = plan(src, { op: "text", path: "bullets.0", value: "Hire five **riders**".replace(/\*/g, ""), was: "Hire four riders", range: { from: 5, to: 9 } });
    expect(out).toContain(`"Hire five **riders**"`);
  });

  test("the range goes only with the text it was measured on", () => {
    const src = BULLETS.replace(`"Same-day delivery in Vienna"`, `"Hire **four** riders"`);
    // Without `was` the range is not used.
    expect(plan(src, { op: "text", path: "bullets.0", value: "Hire five riders", range: { from: 0, to: 16 } })).toContain(`"Hire **five** riders"`);
    expect(plan(src, { op: "text", path: "bullets.0", value: "Hire five riders", was: "Hire four riders", range: { from: 0, to: 16 } })).toContain(`"Hire five riders"`);
  });
});
