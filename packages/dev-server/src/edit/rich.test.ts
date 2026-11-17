import { describe, expect, test } from "bun:test";
import { plainText } from "@liebstoeckel/components/markup";
import { applySplices, type Splice } from "./splice";
import { applyRich, findRich, layoutElement, layoutStrings, type RichChange } from "./rich";
import { planRich } from "./parity";
import { checkTarget, planEdit, type EditTarget, type PlanContext } from "./plan";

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

function plan(src: string, shown: string, ...changes: RichChange[]): string {
  const r = planRich(FILE, src, { shown, nth: 0, of: 1 }, changes);
  if (!r.ok) throw new Error(r.why);
  return apply(src, r.splices);
}

/** What the layout reads from the file: every text prop's value, by path. */
function values(src: string): Record<string, string> {
  const found = layoutElement(FILE, src)!;
  return Object.fromEntries(layoutStrings(src, found).map((s) => [s.path, s.value]));
}

describe("layout strings", () => {
  test("the text props of the one layout element, by path", () => {
    expect(values(BULLETS)).toEqual({ kicker: "The plan", title: "Grow where we already win", "bullets.0": "Same-day delivery in Vienna", "bullets.1": "Two more depots", "bullets.1.detail": "Leipzig and Graz" });
  });
  test("columns, figures, quotes and entities", () => {
    const two = `import { TwoColumnSlide as Two } from "@liebstoeckel/components";\nexport default () => <Two title="A &amp; B" left={{ heading: "Now", text: "Phone", bullets: ["Slow", { text: "Wrong", detail: "1 in 10" }] }} right={{ heading: 'Then' }} />;\n`;
    expect(values(two)).toEqual({ title: "A & B", "left.heading": "Now", "left.text": "Phone", "left.bullets.0": "Slow", "left.bullets.1": "Wrong", "left.bullets.1.detail": "1 in 10", "right.heading": "Then" });
    const stats = `import { BigStatSlide } from "@liebstoeckel/components";\nexport default () => <BigStatSlide title={"Reach"} stats={[{ value: 14, label: "of 18", note: 'by phone' }, { value: "24/7", label: \`Support\` }]} />;\n`;
    expect(values(stats)).toEqual({ title: "Reach", "stats.0.label": "of 18", "stats.0.note": "by phone", "stats.1.label": "Support" });
  });
  test("no layout, two layouts, or one that only looks like ours: none", () => {
    expect(layoutElement(FILE, BULLETS.replace('"@liebstoeckel/components"', '"./evil"'))).toBeNull();
    expect(layoutElement(FILE, BULLETS.replace("return <BulletsSlide", "return <><BulletsSlide title=\"x\" bullets={[]} /><BulletsSlide"))).toBeNull();
    expect(layoutElement(FILE, `import { Box } from "@liebstoeckel/components";\nexport default () => <Box>Hi</Box>;\n`)).toBeNull();
  });
});

describe("planRich", () => {
  test("bold on a word of a title is a one-line change", () => {
    const out = plan(BULLETS, "Grow where we already win", { op: "mark", a: 14, b: 21, mark: "bold", on: true });
    expect(out).toContain(`title="Grow where we **already** win"`);
    expect(out.split("\n").filter((l, i) => l !== BULLETS.split("\n")[i]).length).toBe(1);
  });
  test("a colour on a bullet, then typing keeps it, then taking it off", () => {
    const one = plan(BULLETS, "Same-day delivery in Vienna", { op: "style", a: 21, b: 27, tone: "accent" });
    expect(one).toContain(`"Same-day delivery in [Vienna]{tone=accent}"`);
    const two = plan(one, "Same-day delivery in Vienna", { op: "text", now: "Same-day delivery in Vienna and Linz" });
    expect(two).toContain(`"Same-day delivery in [Vienna and Linz]{tone=accent}"`);
    const three = plan(two, "Same-day delivery in Vienna and Linz", { op: "style", a: 0, b: 8, size: "lg" });
    expect(three).toContain(`"[Same-day]{size=lg} delivery in [Vienna and Linz]{tone=accent}"`);
  });
  test("links: only web and mail addresses, removed again", () => {
    const one = plan(BULLETS, "Leipzig and Graz", { op: "link", a: 0, b: 7, href: "https://leipzig.de" });
    expect(one).toContain(`detail: "[Leipzig](https://leipzig.de) and Graz"`);
    expect(plan(one, "Leipzig and Graz", { op: "link", a: 0, b: 16, href: null })).toBe(BULLETS);
    for (const href of ["javascript:alert(1)", "data:text/html,x", "https://a.b/x y", "https://a.b/(x)", 'https://a.b/"', "//evil.example"]) {
      expect(planRich(FILE, BULLETS, { shown: "Leipzig and Graz", nth: 0, of: 1 }, [{ op: "link", a: 0, b: 7, href }]).ok).toBe(false);
    }
  });
  test("typed quotes, backslashes and markup characters stay text inside the string", () => {
    const typed = `Leipzig "and" **Graz** \\ [x](https://y.z) {x}`;
    const out = plan(BULLETS, "Leipzig and Graz", { op: "text", now: typed });
    const v = values(out)["bullets.1.detail"]!;
    expect(plainText(v)).toBe(typed);
    // A JSX attribute string with a quote typed into it becomes an expression.
    const t = plan(BULLETS, "The plan", { op: "text", now: `The "plan" & more` });
    expect(t).toContain(`kicker={"The \\"plan\\" & more"}`);
    expect(values(t).kicker).toBe(`The "plan" & more`);
    // In an attribute string a backslash is itself: the markup's escape is written as it is.
    const star = plan(BULLETS, "The plan", { op: "text", now: "The *plan*" });
    expect(star).toContain(`kicker="The \\*plan\\*"`);
    expect(plainText(values(star).kicker!)).toBe("The *plan*");
  });
  test("a mark over text with markup characters keeps them", () => {
    const src = BULLETS.replace("Grow where we already win", "Grow \\\\*fast\\\\* now");
    // The JavaScript string holds `Grow \\*fast\\* now`: it shows "Grow *fast* now".
    const shown = "Grow *fast* now";
    const r = planRich(FILE, src.replace('title="Grow \\\\*fast\\\\* now"', 'title={"Grow \\\\*fast\\\\* now"}'), { shown, nth: 0, of: 1 }, [{ op: "mark", a: 12, b: 15, mark: "italic", on: true }]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(plainText(r.value)).toBe(shown);
  });
  test("equal texts: the nth only when the page shows as many", () => {
    const twice = BULLETS.replace("Two more depots", "The plan");
    expect(planRich(FILE, twice, { shown: "The plan", nth: 0, of: 1 }, [{ op: "text", now: "x" }])).toEqual({ ok: false, why: "ambiguous" });
    const r = planRich(FILE, twice, { shown: "The plan", nth: 1, of: 2 }, [{ op: "text", now: "Our plan" }]);
    expect(r.ok && apply(twice, r.splices)).toContain(`{ text: "Our plan", detail`);
  });
});

describe("hostile pages", () => {
  test("text outside the layout's text props is never written", () => {
    const src = `import { ChartSlide } from "@liebstoeckel/components";\nimport { Bar } from "../charts/Bar";\nconst data = [{ label: "Phone", value: 14 }];\nexport default () => <ChartSlide title="Phone" kicker="k" aside={<a href="https://x.y" className="Phone">Phone</a>}><Bar data={data} label="Phone" /></ChartSlide>;\n`;
    const found = findRich(FILE, src, "Phone");
    expect(found.map((s) => s.from)).toEqual([src.indexOf('title="Phone"') + 6]);
    // A module specifier, a class name, an href, a chart's data: none of them is a layout's text.
    for (const shown of ["@liebstoeckel/components", "../charts/Bar", "https://x.y"]) expect(findRich(FILE, src, shown)).toEqual([]);
  });
  test("forged ranges, marks, tones and sizes", () => {
    const t = { shown: "Grow where we already win", nth: 0, of: 1 };
    const bad: RichChange[] = [
      { op: "mark", a: 0, b: 99, mark: "bold", on: true },
      { op: "mark", a: -1, b: 3, mark: "bold", on: true },
      { op: "mark", a: 3, b: 3, mark: "bold", on: true },
      { op: "mark", a: 4, b: 5, mark: "bold", on: true },
      { op: "mark", a: 0.5, b: 3, mark: "bold", on: true },
      { op: "mark", a: 0, b: 4, mark: "__proto__" as never, on: true },
      { op: "style", a: 0, b: 4, tone: "red" },
      { op: "style", a: 0, b: 4, tone: "accent} [x](javascript:1)" },
      { op: "style", a: 0, b: 4, size: "9xl" },
      { op: "style", a: 0, b: 4 },
      { op: "text", now: "line\nbreak" },
      { op: "text", now: "x".repeat(2001) },
      { op: "text", now: 5 as never },
    ];
    for (const c of bad) expect(planRich(FILE, BULLETS, t, [c]).ok).toBe(false);
  });
  test("a page cannot reach a string that only shows the same text elsewhere in the file", () => {
    const src = BULLETS.replace("export default", 'const secret = "Grow where we already win";\nexport default');
    const r = planRich(FILE, src, { shown: "Grow where we already win", nth: 0, of: 1 }, [{ op: "mark", a: 0, b: 4, mark: "bold", on: true }]);
    expect(r.ok && apply(src, r.splices)).toContain('const secret = "Grow where we already win"');
  });
  test("a backslash or a quote of the page's own is text, never the end of the string", () => {
    for (const now of [`"} onClick={alert(1)} x="`, "\\", "\\\\\"", "`${x}`", "</script>", "{...props}"]) {
      const out = plan(BULLETS, "Two more depots", { op: "text", now });
      expect(values(out)["bullets.1"]).toBe(applyRich("Two more depots", { op: "text", now }).ok ? (applyRich("Two more depots", { op: "text", now }) as { value: string }).value : "");
      expect(plainText(values(out)["bullets.1"]!)).toBe(now);
    }
  });
});

describe("through planEdit", () => {
  const ctx = (src: string): PlanContext => ({ read: (f) => (f === FILE ? src : null), slide: { file: FILE, uses: [] } });
  const rich = (original: string): EditTarget => ({ kind: "rich", original, nth: 0, of: 1 });
  test("a layout text takes marks; text the slide's code states takes words only", () => {
    expect(checkTarget(ctx(BULLETS), rich("The plan"))).toEqual({ ok: true, file: FILE, marks: true });
    const custom = `export default () => <div><p>Hello there</p></div>;\n`;
    expect(checkTarget(ctx(custom), rich("Hello there"))).toEqual({ ok: true, file: FILE, marks: false });
    const r = planEdit(ctx(custom), { changes: [{ target: rich("Hello there"), now: "Hello" }], op: { op: "wrap", a: 0, b: 5, with: { kind: "format", format: "bold" } } });
    expect(r.ok).toBe(false);
  });
  test("typing with a mark, removing a mark over a range, a colour on the whole text", () => {
    const one = planEdit(ctx(BULLETS), { changes: [{ target: rich("Two more depots"), now: "Two more depots soon" }], op: { op: "wrap", a: 16, b: 20, with: { kind: "format", format: "italic" } } });
    expect(one.ok).toBe(true);
    const a = one.ok ? apply(BULLETS, one.splices) : "";
    expect(a).toContain(`text: "Two more depots *soon*"`);
    const two = planEdit(ctx(a), { changes: [{ target: rich("Two more depots soon"), now: "Two more depots soon" }], op: { op: "unwrap", mark: "italic", a: 16, b: 20 } });
    expect(two.ok && apply(a, two.splices)).toContain(`text: "Two more depots soon"`);
    const three = planEdit(ctx(BULLETS), { changes: [{ target: rich("The plan"), now: "The plan" }], op: { op: "restyle", attr: "tone", value: "accent" } });
    expect(three.ok && apply(BULLETS, three.splices)).toContain(`kicker="[The plan]{tone=accent}"`);
    // Removing a mark while typing is refused (the page saves the typing first).
    expect(planEdit(ctx(BULLETS), { changes: [{ target: rich("The plan"), now: "The plans" }], op: { op: "unwrap", mark: "bold" } }).ok).toBe(false);
  });
});
