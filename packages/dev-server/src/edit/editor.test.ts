// The editor's one boundary for every host: answering a hit is what each host's own
// checks answered before (the text check, the block's options, a part's and a chart's
// options), and planning a request is the planner it names, with the same splices.
import { describe, expect, test } from "bun:test";
import { answerHit, partView, planRequest, selectAnswer } from "./editor";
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
