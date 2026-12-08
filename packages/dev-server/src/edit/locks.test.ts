// What the page's hover learns is locked on a slide: each part the page names is judged
// by the answer a click on it gets, and a locked one comes back with a closed key whose
// words are the words that click gives.
import { describe, expect, test } from "bun:test";
import { answerHit, BLOCK_CODE } from "./editor";
import { LOCK_KEYS, LOCK_WORDS, SURVEY_MAX, isLockKey, lockOf, locksMessage, slideLocks } from "./locks";
import { readFrameEdit, type HitWhat } from "./messages";
import { PAGE_WORDS } from "./model/mdx-text";
import { LAYOUT_WORDS } from "./model/box";
import { editFrameSource } from "./frame";

const files: Record<string, string> = {
  // Text the slide's code makes, a text written twice, one written plainly.
  "slides/code.tsx": 'const n = 3;\nconst names = ["Q1", "Q2"];\nexport default () => <div><h1>{`Total ${n}`}</h1><p>Q1</p><p>Plain words</p><span title={names[0]} /></div>;\n',
  // A text from the slide's data file.
  "slides/imported.tsx": 'import { heading } from "./data";\nexport default () => <h1>{heading}</h1>;\n',
  "slides/data.ts": 'export const heading = "Quarterly revenue";\n',
  // A layout whose bullets the file makes in code, and one that writes them plainly.
  "slides/layout.tsx": 'import { BulletsSlide } from "@liebstoeckel/components";\nconst points = () => ["One", "Two"];\nexport default () => <BulletsSlide title="Plan" bullets={points()} />;\n',
  "slides/plain.tsx": 'import { BulletsSlide } from "@liebstoeckel/components";\nexport default () => <BulletsSlide title="Plan" bullets={["One", "Two"]} />;\n',
  // A chart another file draws, and two of one size, one of them sized in code.
  "slides/chart.tsx": 'import { Revenue } from "./revenue";\nexport default () => <Revenue />;\n',
  "slides/charts.tsx": 'const w = 300;\nexport default () => <div><svg width={300} height={200} /><svg width={w} height={200} /></div>;\n',
  "slides/page.mdx": "# Hello\n\nFirst paragraph.\n",
  // Free layer items: a plain box, a turned one, words in a shape, a brace, a table.
  "slides/layer.tsx": 'import { BulletsSlide } from "@liebstoeckel/components";\nexport default () => <BulletsSlide title="Plan" bullets={["One"]} layer={[\n  { id: "box", kind: "shape", shape: "rect", x: 10, y: 10, w: 100, h: 50 },\n  { id: "turn", kind: "shape", shape: "rect", x: 10, y: 100, w: 100, h: 50, rotate: 15 },\n  { id: "words", kind: "shape", shape: "ellipse", x: 200, y: 10, w: 100, h: 50, text: "Hi" },\n  { id: "brace", kind: "shape", shape: "left-brace", x: 400, y: 10, w: 30, h: 100 },\n  { id: "grid", kind: "table", x: 10, y: 300, w: 400, rows: [["A", "B"], ["1", "2"]] },\n]} />;\n',
};
const ctx = (file: string | null, uses: string[] = []) => ({ read: (f: string) => files[f] ?? null, slide: { file, uses } });
const text = (original: string, nth = 0, of = 1): HitWhat => ({ kind: "text", target: { kind: "literal", original, nth, of } });
/** The key a part gets, and the words the click on it gives. */
const judged = (c: ReturnType<typeof ctx>, what: HitWhat) => {
  const a = answerHit(c, what);
  return { why: lockOf(what, a), words: a.ok ? (a.kind === "block" ? a.why : null) : a.refusal.words };
};

describe("one lock per reason, with the words the click gives", () => {
  test("a text computed in code", () => {
    const j = judged(ctx("slides/code.tsx"), text("Total 3"));
    expect(j).toEqual({ why: "code", words: LOCK_WORDS.code });
  });
  test("a text from another file the slide imports", () => {
    const j = judged(ctx("slides/imported.tsx", ["slides/data.ts"]), text("Quarterly revenue"));
    expect(j).toEqual({ why: "elsewhere", words: LOCK_WORDS.elsewhere });
    // Without the file among the slide's own: made by its code, as before.
    expect(judged(ctx("slides/imported.tsx"), text("Quarterly revenue")).why).toBe("code");
  });
  test("a text used twice in the file (once where the slide shows it)", () => {
    const j = judged(ctx("slides/code.tsx"), text("Q1"));
    expect(j).toEqual({ why: "shared", words: LOCK_WORDS.shared });
  });
  test("a layout's part set in code", () => {
    const j = judged(ctx("slides/layout.tsx"), { kind: "part", part: "bullets.1" });
    expect(j).toEqual({ why: "partInCode", words: LOCK_WORDS.partInCode });
  });
  test("a chart drawn in code (by another file)", () => {
    const what: HitWhat = { kind: "sized", width: 600, height: 400, nth: 0, of: 1 };
    expect(lockOf(what, answerHit(ctx("slides/chart.tsx"), what))).toBe("chartInCode");
  });
  test("a chart that cannot be told apart from one sized in code", () => {
    const j = judged(ctx("slides/charts.tsx"), { kind: "sized", width: 300, height: 200, nth: 0, of: 2 });
    expect(j).toEqual({ why: "sameSize", words: LOCK_WORDS.sameSize });
  });
  test("a part of a slide with no file of its own", () => {
    const j = judged(ctx(null), { kind: "sized", width: 300, height: 200, nth: 0, of: 1 });
    expect(j).toEqual({ why: "partElsewhere", words: LOCK_WORDS.partElsewhere });
  });
  test("a block built in code", () => {
    const what: HitWhat = { kind: "block", file: "slides/code.tsx", from: 0, to: 10, tag: "p" };
    expect(judged(ctx("slides/code.tsx"), what)).toEqual({ why: "blockInCode", words: LOCK_WORDS.blockInCode });
  });
  test("a text too long to change by hand", () => {
    const j = judged(ctx("slides/code.tsx"), text("x".repeat(4001)));
    expect(j.why).toBe("invalid");
  });
  test("a free layer table, or an item turned, holding words, or a block arrow or brace", () => {
    for (const id of ["turn", "words", "brace", "grid"]) expect(judged(ctx("slides/layer.tsx"), { kind: "part", part: `layer.${id}` })).toEqual({ why: "layerKind", words: LOCK_WORDS.layerKind });
    expect(judged(ctx("slides/layer.tsx"), { kind: "part", part: "layer.box" }).why).toBeNull();
  });
  test("every key's words are the words the editor gives for it", () => {
    expect(LOCK_WORDS.layerKind).toBe(PAGE_WORDS["not-by-hand"]);
    expect(LOCK_WORDS.code).toBe(PAGE_WORDS["from-code"]);
    expect(LOCK_WORDS.elsewhere).toBe(PAGE_WORDS["not-on-slide"]);
    expect(LOCK_WORDS.shared).toBe(PAGE_WORDS.ambiguous);
    expect(LOCK_WORDS.invalid).toBe(PAGE_WORDS.invalid);
    expect(LOCK_WORDS.partInCode).toBe(LAYOUT_WORDS.partInCode);
    expect(LOCK_WORDS.partElsewhere).toBe(LAYOUT_WORDS["not-on-slide"]);
    expect(LOCK_WORDS.sameSize).toBe(LAYOUT_WORDS.ambiguous);
    expect(LOCK_WORDS.blockInCode).toBe(BLOCK_CODE);
    expect(LOCK_KEYS.every(isLockKey)).toBe(true);
    expect(isLockKey("toString")).toBe(false);
  });
});

describe("what is not locked", () => {
  test("a text, a layout's part, a block and a chart that change by hand", () => {
    expect(judged(ctx("slides/code.tsx"), text("Plain words")).why).toBeNull();
    expect(judged(ctx("slides/plain.tsx"), { kind: "part", part: "bullets.1" }).why).toBeNull();
    // A part whose words are code still moves: not locked.
    expect(judged(ctx("slides/layout.tsx"), { kind: "part", part: "title" }).why).toBeNull();
    const src = files["slides/page.mdx"]!;
    const from = src.indexOf("First");
    expect(judged(ctx("slides/page.mdx"), { kind: "block", file: "slides/page.mdx", from, to: from + "First paragraph.".length, tag: "p" }).why).toBeNull();
  });
  test("a slide behind its file says nothing yet", () => {
    const src = files["slides/page.mdx"]!;
    expect(judged(ctx("slides/page.mdx"), { kind: "text", target: { kind: "stamp", file: "slides/page.mdx", from: 0, to: 3, exact: true, original: "Gone" } }).why).toBeNull();
    expect(judged(ctx("slides/page.mdx"), { kind: "block", file: "slides/page.mdx", from: 1, to: src.length - 1, tag: "p" }).why).toBeNull();
    expect(judged(ctx("slides/plain.tsx"), { kind: "part", part: "bullets.7" }).why).toBeNull();
  });
});

describe("slideLocks", () => {
  test("the locked ones by their place in the page's list; nulls left alone", () => {
    const c = ctx("slides/code.tsx");
    expect(slideLocks(c, [text("Plain words"), null, text("Total 3"), text("Q1")])).toEqual({
      locks: [
        { i: 2, why: "code" },
        { i: 3, why: "shared" },
      ],
      keep: [],
    });
  });
  test("at most a survey's worth", () => {
    const many = Array.from({ length: SURVEY_MAX + 5 }, () => text("Total 3"));
    expect(slideLocks(ctx("slides/code.tsx"), many).locks).toHaveLength(SURVEY_MAX);
  });
  test("answered again after a change of the files: a chart it cannot find is kept as the page had it", () => {
    const chart: HitWhat = { kind: "sized", width: 600, height: 400, nth: 0, of: 1 };
    const survey = { seq: 7, slide: 2, targets: [chart, null] };
    expect(locksMessage(ctx("slides/chart.tsx"), survey)).toEqual({ type: "edit-locks", slide: 2, seq: 7, locks: [{ i: 0, why: "chartInCode" }] });
    expect(locksMessage(ctx("slides/chart.tsx"), survey, true)).toEqual({ type: "edit-locks", slide: 2, seq: 7, locks: [], keep: [0] });
    expect(locksMessage(null, survey)).toEqual({ type: "edit-locks", slide: 2, seq: 7, locks: [] });
  });
});

describe("the survey from the page", () => {
  const msg = (extra: Record<string, unknown>) => readFrameEdit({ source: "p", type: "edit-survey", seq: 3, slide: 1, ...extra }, "p");
  test("read as hits are: a shape the editor does not read is null in its place", () => {
    expect(msg({ targets: [{ kind: "part", part: "title" }, { kind: "part", part: "<script>" }, { kind: "sized", width: 10, height: 10, nth: 0, of: 1 }] })).toEqual({
      type: "edit-survey",
      seq: 3,
      slide: 1,
      targets: [{ kind: "part", part: "title" }, null, { kind: "sized", width: 10, height: 10, nth: 0, of: 1 }],
    });
  });
  test("refused: too many parts, no list, no seq, another source", () => {
    expect(msg({ targets: Array.from({ length: SURVEY_MAX + 1 }, () => ({ kind: "part", part: "title" })) })).toBeNull();
    expect(msg({ targets: "title" })).toBeNull();
    expect(msg({ seq: -1, targets: [] })).toBeNull();
    expect(readFrameEdit({ source: "x", type: "edit-survey", seq: 1, slide: 0, targets: [] }, "p")).toBeNull();
  });
  test("the page carries the words for each key, not words of its own", () => {
    const src = editFrameSource({ preview: "p", editor: "e" });
    for (const k of LOCK_KEYS) expect(src).toContain(JSON.stringify(LOCK_WORDS[k]).replace(/</g, "\\u003c"));
  });
});
