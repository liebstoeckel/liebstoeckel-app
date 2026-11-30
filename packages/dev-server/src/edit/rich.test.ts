import { describe, expect, test } from "bun:test";
import { applySplices, type Splice } from "./splice";
import { findRich, layoutElement, layoutStrings, pickRich } from "./rich";
import { checkTarget, type EditTarget, type PlanContext } from "./plan";
import { planCommit } from "./page-ops";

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

describe("hostile pages", () => {
  test("text outside the layout's text props is never written", () => {
    const src = `import { ChartSlide } from "@liebstoeckel/components";\nimport { Bar } from "../charts/Bar";\nconst data = [{ label: "Phone", value: 14 }];\nexport default () => <ChartSlide title="Phone" kicker="k" aside={<a href="https://x.y" className="Phone">Phone</a>}><Bar data={data} label="Phone" /></ChartSlide>;\n`;
    const found = findRich(FILE, src, "Phone");
    expect(found.map((s) => s.from)).toEqual([src.indexOf('title="Phone"') + 6]);
    // A module specifier, a class name, an href, a chart's data: none of them is a layout's text.
    for (const shown of ["@liebstoeckel/components", "../charts/Bar", "https://x.y"]) expect(findRich(FILE, src, shown)).toEqual([]);
  });
  test("equal texts: the nth only when the page shows as many", () => {
    const twice = BULLETS.replace("Two more depots", "The plan");
    expect(pickRich(findRich(FILE, twice, "The plan"), 0, 1)).toBe("ambiguous");
    const s = pickRich(findRich(FILE, twice, "The plan"), 1, 2);
    expect(typeof s !== "string" && s.path).toBe("bullets.1");
  });
});

describe("through planCommit", () => {
  const ctx = (src: string): PlanContext => ({ read: (f) => (f === FILE ? src : null), slide: { file: FILE, uses: [] } });
  const rich = (original: string): EditTarget => ({ kind: "rich", original, nth: 0, of: 1 });
  test("a layout text the page shows older than its file is a slide behind its file, never text the layout or its data make", () => {
    // Another session saved more words into the bullet; this page still shows the words before.
    const ahead = BULLETS.replace("Same-day delivery in Vienna", "Same-day delivery in Vienna and Graz");
    const shown: EditTarget = { kind: "rich", original: "Same-day delivery in Vienna", nth: 0, of: 1, part: "bullets.0" };
    expect(checkTarget(ctx(ahead), shown)).toMatchObject({ ok: false, refusal: { code: "stale" } });
    expect(checkTarget(ctx(ahead), { ...shown, original: "Two more depots", part: "bullets.1" })).toMatchObject({ ok: true });
    expect(checkTarget(ctx(ahead), { ...shown, original: "Leipzig", part: "bullets.1" })).toMatchObject({ ok: false, refusal: { code: "stale" } });
    // A save of typing from that page: the same, so the page waits for the slide.
    expect(planCommit(ctx(ahead), { changes: [{ target: shown, now: "Same-day delivery in Vienna!" }] })).toMatchObject({ ok: false, refusal: { code: "stale" } });
    // A part the file writes as code (or a text no part names) is still the layout's or its data's.
    const code = ahead.replace(/bullets=\{\[.*\]\}/, "bullets={items}");
    expect(checkTarget(ctx(code), shown)).toMatchObject({ ok: false, refusal: { code: "from-code" } });
    expect(checkTarget(ctx(ahead), { ...shown, part: undefined })).toMatchObject({ ok: false, refusal: { code: "from-code" } });
  });
  test("a layout text takes marks; text the slide's code states takes words only", () => {
    expect(checkTarget(ctx(BULLETS), rich("The plan"))).toEqual({ ok: true, file: FILE, marks: true });
    const custom = `export default () => <div><p>Hello there</p></div>;\n`;
    expect(checkTarget(ctx(custom), rich("Hello there"))).toEqual({ ok: true, file: FILE, marks: false });
    const r = planCommit(ctx(custom), { changes: [{ target: rich("Hello there"), now: "Hello" }], op: { op: "wrap", a: 0, b: 5, with: { kind: "format", format: "bold" } } });
    expect(r.ok).toBe(false);
  });
  test("typing with a mark, removing a mark over a range, a colour on the whole text", () => {
    const one = planCommit(ctx(BULLETS), { changes: [{ target: rich("Two more depots"), now: "Two more depots soon" }], op: { op: "wrap", a: 16, b: 20, with: { kind: "format", format: "italic" } } });
    expect(one.ok).toBe(true);
    const a = one.ok ? apply(BULLETS, one.splices) : "";
    expect(a).toContain(`text: "Two more depots *soon*"`);
    const two = planCommit(ctx(a), { changes: [{ target: rich("Two more depots soon"), now: "Two more depots soon" }], op: { op: "unwrap", mark: "italic", a: 16, b: 20 } });
    expect(two.ok && apply(a, two.splices)).toContain(`text: "Two more depots soon"`);
    const three = planCommit(ctx(BULLETS), { changes: [{ target: rich("The plan"), now: "The plan" }], op: { op: "restyle", attr: "tone", value: "accent" } });
    expect(three.ok && apply(BULLETS, three.splices)).toContain(`kicker="[The plan]{tone=accent}"`);
    // Removing a mark while typing is refused (the page saves the typing first).
    expect(planCommit(ctx(BULLETS), { changes: [{ target: rich("The plan"), now: "The plans" }], op: { op: "unwrap", mark: "bold" } }).ok).toBe(false);
  });
  test("a toggle on selected words is decided on the file: a second press before the slide showed the first takes it off again", () => {
    const bold = { kind: "format", format: "bold" } as const;
    const t = rich("Same-day delivery in Vienna");
    const on = planCommit(ctx(BULLETS), { changes: [{ target: t, now: t.original }], op: { op: "wrap", a: 0, b: 8, with: bold, toggle: true } });
    const a = on.ok ? apply(BULLETS, on.splices) : "";
    expect(a).toContain(`"**Same-day** delivery in Vienna"`);
    // The page still showed the words plain, so the key asked to put bold on: it comes off.
    const again = planCommit(ctx(a), { changes: [{ target: t, now: t.original }], op: { op: "wrap", a: 0, b: 8, with: bold, toggle: true } });
    expect(again.ok && apply(a, again.splices)).toContain(`"Same-day delivery in Vienna"`);
    // The page still showed them bold after they were taken off: the key puts it on.
    const back = planCommit(ctx(BULLETS), { changes: [{ target: t, now: t.original }], op: { op: "unwrap", mark: "bold", a: 0, b: 8, toggle: true } });
    expect(back.ok && apply(BULLETS, back.splices)).toContain(`"**Same-day** delivery in Vienna"`);
    // Partly bold: the mark goes on the rest, as it did.
    const part = planCommit(ctx(a), { changes: [{ target: t, now: t.original }], op: { op: "wrap", a: 0, b: 17, with: bold, toggle: true } });
    expect(part.ok && apply(a, part.splices)).toContain(`"**Same-day delivery** in Vienna"`);
    // With typing in the same save, the toggle is decided on the text as typed.
    const typed = planCommit(ctx(a), { changes: [{ target: t, now: `${t.original}!` }], op: { op: "wrap", a: 0, b: 8, with: bold, toggle: true } });
    expect(typed.ok && apply(a, typed.splices)).toContain(`"Same-day delivery in Vienna!"`);
    // Without the toggle (an op from elsewhere), a mark already there changes nothing.
    const plain = planCommit(ctx(a), { changes: [{ target: t, now: t.original }], op: { op: "wrap", a: 0, b: 8, with: bold } });
    expect(plain.ok && apply(a, plain.splices)).toBe(a);
  });
});
