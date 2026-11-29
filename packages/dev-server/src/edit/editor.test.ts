// The editor's one boundary for every host: answering a hit is what each host's own
// checks answered before (the text check, the block's options, a part's and a chart's
// options), and planning a request is the planner it names, with the same splices.
import { describe, expect, test } from "bun:test";
import { answerHit, partView, pasteCommit, planRequest, readRequest, selectAnswer, wordsOf } from "./editor";
import { applySplices } from "./splice";
import { blockOptions } from "./blocks";
import { layoutOptions } from "./layout";
import { checkTarget } from "./plan";
import { planBlockAction, planCommit, planDrag, planSlideOps } from "./page-ops";
import { partChangeOps } from "./model";
import type { HitWhat } from "./messages";

const LAYOUT = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default () => <BulletsSlide title="Plan" bullets={["One", "Two", "Three"]} parts={{ "bullets.1": { tone: "accent" } }} />;\n`;
const MDX = "# Hello deck\n\nFirst paragraph.\n\n- One\n- Two\n";
const files: Record<string, string> = { "slides/01.tsx": LAYOUT, "slides/02.mdx": MDX };
const ctx = (file: string) => ({ read: (f: string) => files[f] ?? null, slide: { file, uses: [] as string[] } });
const at = (src: string, text: string) => ({ from: src.indexOf(text), to: src.indexOf(text) + text.length });

describe("answerHit gives what each host's own checks gave", () => {
  test("a text: the text check", () => {
    for (const [file, target] of [
      ["slides/01.tsx", { kind: "rich", original: "Two", nth: 0, of: 1, part: "bullets.1" }],
      ["slides/01.tsx", { kind: "rich", original: "Plan", nth: 0, of: 1 }],
      ["slides/02.mdx", { kind: "stamp", file: "slides/02.mdx", ...at(MDX, "First paragraph."), exact: true, original: "First paragraph." }],
      ["slides/02.mdx", { kind: "stamp", file: "slides/02.mdx", from: 0, to: 4, exact: true, original: "Gone" }],
    ] as const) {
      const old = checkTarget(ctx(file), target);
      const a = answerHit(ctx(file), { kind: "text", target });
      expect(a.ok).toBe(old.ok);
      if (old.ok && a.ok && a.kind === "text") expect({ marks: a.marks, list: a.list }).toEqual({ marks: old.marks, list: old.list });
      if (!old.ok && !a.ok) expect(a.refusal).toEqual(old.refusal);
    }
  });
  test("a block: its options", () => {
    for (const text of ["First paragraph.", "- Two", "# Hello deck"]) {
      const what = { kind: text.startsWith("- ") ? "item" : "block", file: "slides/02.mdx", ...at(MDX, text), tag: "p" } as HitWhat & { kind: "block" | "item" };
      const a = answerHit(ctx("slides/02.mdx"), what);
      expect(a).toMatchObject({ kind: "block", ok: true, options: blockOptions(ctx("slides/02.mdx"), { kind: what.kind, file: what.file, from: what.from, to: what.to }) });
    }
  });
  test("a layout's part: its options and its state as the file has it", () => {
    for (const part of ["title", "bullets.1", "bullets.9", "nope"]) {
      const old = layoutOptions(ctx("slides/01.tsx"), { kind: "part", part });
      const a = answerHit(ctx("slides/01.tsx"), { kind: "part", part });
      expect(a.ok).toBe(!("ok" in old));
      if (a.ok && a.kind === "part") {
        expect(a.part).toEqual(partView("slides/01.tsx", LAYOUT, part)!);
        expect(selectAnswer(4, a)).toEqual({ type: "edit-select", seq: 4, ok: true, move: true, resize: true });
      } else expect(selectAnswer(4, a)).toEqual({ type: "edit-select", seq: 4, ok: false, move: false, resize: false });
    }
    expect(partView("slides/01.tsx", LAYOUT, "bullets.1")).toMatchObject({ noun: "bullet 2", current: { tone: "accent" }, list: { list: "bullets", index: 1, count: 3 } });
  });
});

describe("planRequest is the planner it names", () => {
  test("typed text, with a mark", () => {
    const commit = { changes: [{ target: { kind: "rich" as const, original: "Two", nth: 0, of: 1, part: "bullets.1" }, now: "Two more" }], op: { op: "wrap" as const, a: 0, b: 3, with: { kind: "format" as const, format: "bold" as const } } };
    expect(planRequest(ctx("slides/01.tsx"), { kind: "text", commit })).toEqual(planCommit(ctx("slides/01.tsx"), commit));
  });
  test("a drag, a part change, a list change, a block move", () => {
    const c1 = ctx("slides/01.tsx");
    const c2 = ctx("slides/02.mdx");
    expect(planRequest(c1, { kind: "drag", target: { kind: "part", part: "title" }, change: { dx: 16, dy: -8 } })).toEqual(planDrag(c1, { kind: "part", part: "title" }, { dx: 16, dy: -8 }));
    expect(planRequest(c1, { kind: "part", part: "title", change: { kind: "style", tone: "primary" } })).toEqual(planSlideOps(c1, partChangeOps("title", { kind: "style", tone: "primary" })));
    expect(planRequest(c1, { kind: "list", op: { op: "remove", path: "bullets.0" } })).toEqual(planSlideOps(c1, [{ op: "remove", path: "bullets.0" }]));
    const block = { kind: "block" as const, file: "slides/02.mdx", ...at(MDX, "First paragraph.") };
    expect(planRequest(c2, { kind: "block", target: block, action: "down" })).toEqual(planBlockAction(c2, block, "down"));
    expect(planRequest(c2, { kind: "drag", target: block, change: { dx: 40, dy: 0 } })).toEqual(planDrag(c2, block, { dx: 40, dy: 0 }));
  });
});

describe("paste", () => {
  const rich = (original: string, part: string) => ({ kind: "rich" as const, original, nth: 0, of: 1, part });
  test("while typing: the typing and the pasted words at the caret, one change; the text opens again after them", () => {
    const commit = pasteCommit({ commit: { changes: [{ target: rich("Two", "bullets.1"), now: "Two more" }] }, sel: { for: 1, a: 8, b: 8 } }, ["**bold**"]);
    const p = planRequest(ctx("slides/01.tsx"), { kind: "text", commit: commit! });
    if (!p.ok) throw new Error(p.refusal.words);
    expect(applySplices(LAYOUT, p.splices)).toMatchObject({ ok: true, text: LAYOUT.replace('"Two"', '"Two more**bold**"') });
    expect(p.list).toEqual({ done: true, selection: { path: "bullets.1", text: { from: 12, to: 12, expect: "Two morebold" } } });
  });
  test("several lines while typing in a bullet: bullets of their own after it, the overrides below renumbered", () => {
    const commit = pasteCommit({ commit: { changes: [{ target: rich("One", "bullets.0"), now: "One" }] }, sel: { for: 1, a: 3, b: 3 } }, ["a", "b"]);
    const p = planRequest(ctx("slides/01.tsx"), { kind: "text", commit: commit! });
    if (!p.ok) throw new Error(p.refusal.words);
    const r = applySplices(LAYOUT, p.splices);
    expect(r.ok && r.text).toContain(`bullets={["One", "a", "b", "Two", "Three"]} parts={{ "bullets.3": { tone: "accent" } }}`);
  });
  test("an MDX text takes a paste as typing on the page: no commit here", () => {
    expect(pasteCommit({ commit: { changes: [{ target: { kind: "stamp", file: "slides/02.mdx", from: 2, to: 12, exact: true, original: "Hello deck" }, now: "Hello deck" }] }, sel: { for: 1, a: 0, b: 0 } }, ["x"])).toBeNull();
  });
  test("the dev route reads Place freely and Put back, the page's box checked; the heading placed freely is selected as its text box", () => {
    const box = { x: 96.5, y: 200, w: 900, h: 80, own: 56, words: { x: 96.5, y: 200, w: 900, h: 80 } };
    expect(readRequest({ kind: "part", part: "title", change: { kind: "free", box } })).toEqual({ kind: "part", part: "title", change: { kind: "free", box } });
    // The one order, and Delete on a text box placed freely (its part hidden with it).
    expect(readRequest({ kind: "ops", ops: [{ op: "order", path: "layer.s1", to: "back" }] })).toEqual({ kind: "ops", ops: [{ op: "order", path: "layer.s1", to: "back" }] });
    expect(readRequest({ kind: "ops", ops: [{ op: "order", path: "layer.s1", to: "under" }] })).toBeNull();
    expect(readRequest({ kind: "ops", ops: [{ op: "remove", path: "layer.title" }, { op: "override", path: "title", patch: { kind: "hide", hidden: true } }] })).toEqual({ kind: "ops", ops: [{ op: "remove", path: "layer.title" }, { op: "override", path: "title", patch: { kind: "hide", hidden: true } }] });
    expect(readRequest({ kind: "ops", ops: [{ op: "override", path: "title", patch: { kind: "move", dx: 4, dy: 0 } }] })).toBeNull();
    expect(readRequest({ kind: "ops", ops: [{ op: "override", path: "title", patch: { kind: "hide", hidden: false } }] })).toBeNull();
    expect(readRequest({ kind: "part", part: "chart", change: { kind: "order", z: -1 } })).toEqual({ kind: "part", part: "chart", change: { kind: "order", z: -1 } });
    expect(readRequest({ kind: "part", part: "chart", change: { kind: "order", z: 2 } })).toBeNull();
    expect(readRequest({ kind: "part", part: "title", change: { kind: "free", box: { ...box, x: "1" } } })).toBeNull();
    expect(readRequest({ kind: "part", part: "title", change: { kind: "free", box: { ...box, w: 1e9 } } })).toBeNull();
    expect(readRequest({ kind: "part", part: "layer.title", change: { kind: "putBack" } })).toEqual({ kind: "part", part: "layer.title", change: { kind: "putBack" } });
    const p = planRequest(ctx("slides/01.tsx"), { kind: "part", part: "title", change: { kind: "free", box } });
    expect(p.ok && p.selection).toEqual({ path: "layer.title" });
    expect(partView("slides/01.tsx", LAYOUT, "title")!.free).toBeNull();
    expect(partView("slides/01.tsx", LAYOUT, "bullets.1")!.free).toContain("belongs to its list");
  });
  test("the dev route reads paste and duplicate requests, the clipboard checked again", () => {
    expect(readRequest({ kind: "paste", path: "bullets.1", clip: { kind: "text", lines: ["a"] } })).toEqual({ kind: "paste", path: "bullets.1", clip: { kind: "text", lines: ["a"] } });
    expect(readRequest({ kind: "paste", path: "bullets.1", clip: { kind: "code", value: "x" } })).toBeNull();
    expect(readRequest({ kind: "paste", path: "../x", clip: { kind: "text", lines: ["a"] } })).toBeNull();
    expect(readRequest({ kind: "duplicate", path: "bullets.1" })).toEqual({ kind: "duplicate", path: "bullets.1" });
    // A typed commit with a paste: its lines read again as markup.
    const r = readRequest({ kind: "text", commit: { changes: [{ target: rich("Two", "bullets.1"), now: "Two" }], op: { op: "paste", a: 0, b: 0, lines: ["x\ny"] } } });
    expect(r).toEqual({ kind: "text", commit: { changes: [{ target: rich("Two", "bullets.1"), now: "Two" }], op: { op: "paste", a: 0, b: 0, lines: ["x y"] } } });
    const dup = planRequest(ctx("slides/01.tsx"), { kind: "duplicate", path: "bullets.1" });
    expect(dup.ok && applySplices(LAYOUT, dup.splices)).toMatchObject({ text: expect.stringContaining(`["One", "Two", "Two", "Three"]} parts={{ "bullets.1": { tone: "accent" }, "bullets.2": { tone: "accent" } }}`) });
  });
});

describe("copying words while typing: their clip from the file", () => {
  const WORDS_SRC = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default () => <BulletsSlide title="Plan" bullets={["Open [**two**]{tone=accent} [depots](https://x.org) soon", "Two"]} layer={[{ id: "t1", kind: "text", x: 10, y: 10, w: 300, text: "A *big* [day]{tone=accent2}" }]} />;\n`;
  const c = { read: (f: string) => (f === "slides/w.tsx" ? WORDS_SRC : null), slide: { file: "slides/w.tsx", uses: [] as string[] } };
  const rich = (original: string, part: string) => ({ kind: "rich" as const, original, nth: 0, of: 1, part });
  test("a layout's text: the selected words with their marks, colour and link, as the file has them", () => {
    expect(wordsOf(c, rich("Open two depots soon", "bullets.0"), 5, 15)).toEqual({ kind: "text", lines: ["[**two**]{tone=accent} [depots](https://x.org)"] });
    // Part of a marked word keeps its marks; plain words are plain.
    expect(wordsOf(c, rich("Open two depots soon", "bullets.0"), 6, 8)).toEqual({ kind: "text", lines: ["[**wo**]{tone=accent}"] });
    expect(wordsOf(c, rich("Open two depots soon", "bullets.0"), 0, 4)).toEqual({ kind: "text", lines: ["Open"] });
  });
  test("a text box of the layer by its id", () => {
    expect(wordsOf(c, rich("A big day", "layer.t1"), 2, 9)).toEqual({ kind: "text", lines: ["*big* [day]{tone=accent2}"] });
  });
  test("a text the file does not show as the page said (typing not saved, someone else's change), or no words: none", () => {
    expect(wordsOf(c, rich("Open two depots later", "bullets.0"), 5, 8)).toBeNull();
    expect(wordsOf(c, rich("A big night", "layer.t1"), 2, 5)).toBeNull();
    expect(wordsOf(c, rich("Open two depots soon", "bullets.0"), 5, 5)).toBeNull();
    expect(wordsOf(c, rich("Open two depots soon", "bullets.0"), 5, 99)).toBeNull();
    expect(wordsOf({ ...c, slide: { file: null as unknown as string, uses: [] } }, rich("Two", "bullets.1"), 0, 3)).toBeNull();
  });
});
