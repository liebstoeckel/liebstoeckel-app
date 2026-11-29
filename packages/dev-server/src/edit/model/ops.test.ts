import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import corpus from "./fixtures/assistant-slides.json";
import { partChangeOps, planOp, planOps, readListOp, type ListOp, type Op } from "./ops";
import { MODEL_WORDS, readSlide } from "./read";
import { emptyTextOps } from "./add-text";
import { planPictureChange } from "./picture";

const imp = (layout: string) => `import { ${layout} } from "@liebstoeckel/components";\n\n`;

/** Apply a planned change; its inverse has to give the file back byte for byte. */
function run(src: string, op: ListOp): { text: string; selection: unknown } {
  const p = planOp("slides/s.tsx", src, op);
  if (!p.ok) throw new Error(p.words);
  const r = applySplices(src, p.splices);
  if (!r.ok) throw new Error("splices do not fit");
  const back = applySplices(r.text, r.inverse);
  expect(back.ok && back.text).toBe(src);
  // The result is still a slide the model reads, with no problems.
  expect(readSlide("slides/s.tsx", r.text)?.problems).toEqual([]);
  return { text: r.text, selection: p.selection };
}

const refusal = (src: string, op: ListOp) => {
  const p = planOp("slides/s.tsx", src, op);
  return p.ok ? null : { code: p.code, words: p.words };
};

const BULLETS = `${imp("BulletsSlide")}export default function S() {
  return (
    <BulletsSlide
      title="Plan"
      bullets={[
        "One",
        { text: "Two", detail: "More" },
        "Three",
      ]}
      parts={{ "bullets.1": { x: 10 }, "bullets.1.detail": { tone: "accent" }, "bullets.2": { bold: true }, title: { size: "lg" } }}
    />
  );
}
`;

describe("insert", () => {
  test("a bullet at the top: written in the list's style, keys below it renumbered, its text ready to type", () => {
    const r = run(BULLETS, { op: "insert", list: "bullets", index: 0 });
    expect(r.text).toContain(`bullets={[\n        "New point",\n        "One",`);
    expect(r.text).toContain(`parts={{ "bullets.2": { x: 10 }, "bullets.2.detail": { tone: "accent" }, "bullets.3": { bold: true }, title: { size: "lg" } }}`);
    expect(r.selection).toEqual({ path: "bullets.0", text: { from: 0, to: 9, expect: "New point" } });
  });

  test("a bullet at the end keeps the trailing comma; keys above it stay", () => {
    const r = run(BULLETS, { op: "insert", list: "bullets", index: 3 });
    expect(r.text).toContain(`"Three",\n        "New point",\n      ]}`);
    expect(r.text).toContain(`"bullets.1": { x: 10 }, "bullets.1.detail"`);
  });

  test("single quotes and one-line lists are kept; a template string is never copied", () => {
    expect(run(`${imp("BulletsSlide")}export default () => <BulletsSlide title='x' bullets={['a', 'b']} />;\n`, { op: "insert", list: "bullets", index: 1 }).text).toContain(`bullets={['a', 'New point', 'b']}`);
    expect(run(`${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={[\`a\`]} />;\n`, { op: "insert", list: "bullets", index: 1 }).text).toContain('bullets={[`a`, "New point"]}');
    expect(run(`${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={["a" ,"b"]} />;\n`, { op: "insert", list: "bullets", index: 2 }).text).toContain(`bullets={["a" ,"b" ,"New point"]}`);
  });

  test("a figure is an object, and its label is what is typed into", () => {
    const src = `${imp("BigStatSlide")}export default () => <BigStatSlide stats={[{ value: 12, label: 'Up' }]} parts={{ "stat.0.label": { tone: "muted" } }} />;\n`;
    const r = run(src, { op: "insert", list: "stat", index: 0 });
    expect(r.text).toContain(`stats={[{ value: 0, label: 'New figure' }, { value: 12, label: 'Up' }]}`);
    expect(r.text).toContain(`"stat.1.label": { tone: "muted" }`);
    expect(r.selection).toEqual({ path: "stat.0.label", text: { from: 0, to: 10, expect: "New figure" } });
  });

  test("a column without bullets gets the key", () => {
    const src = `${imp("TwoColumnSlide")}export default () => <TwoColumnSlide title="x" left={{ heading: "A", text: "t" }} right={{}} />;\n`;
    expect(run(src, { op: "insert", list: "left.bullets", index: 0 }).text).toContain(`left={{ heading: "A", text: "t", bullets: ["New point"] }}`);
    expect(run(src, { op: "insert", list: "right.bullets", index: 0 }).text).toContain(`right={{ bullets: ["New point"] }}`);
  });

  test("a list at its maximum refuses, in words", () => {
    const four = `${imp("BigStatSlide")}export default () => <BigStatSlide stats={[{ value: 1, label: "a" }, { value: 2, label: "b" }, { value: 3, label: "c" }, { value: 4, label: "d" }]} />;\n`;
    expect(refusal(four, { op: "insert", list: "stat", index: 4 })).toEqual({ code: "bounds", words: "A big-number slide shows at most four figures." });
    // A pasted figure too, whatever it brings.
    expect(refusal(four, { op: "insert", list: "stat", index: 1, value: { value: 9, label: "pasted" } })).toEqual({ code: "bounds", words: "A big-number slide shows at most four figures." });
  });

  test("a pasted value: checked against the list's item, printed as data in the file's quotes", () => {
    expect(run(BULLETS, { op: "insert", list: "bullets", index: 1, value: { text: "**Pasted**", detail: "x", onClick: "alert(1)" } }).text).toContain(`"One",\n        { text: "**Pasted**", detail: "x" },\n        { text: "Two"`);
    // A string that would start markup or code stays text.
    expect(run(BULLETS, { op: "insert", list: "bullets", index: 0, value: "a\" }" }).text).toContain(`"a\\" }",`);
    expect(refusal(BULLETS, { op: "insert", list: "bullets", index: 0, value: { detail: "no text" } })).toEqual({ code: "invalid", words: "What is on the clipboard does not fit in this list." });
    expect(refusal(BULLETS, { op: "insert", list: "bullets", index: 0, value: 42 })).toEqual({ code: "invalid", words: "What is on the clipboard does not fit in this list." });
  });
});

describe("remove", () => {
  test("a bullet goes with its separator and its overrides; keys below move up; the next one is selected", () => {
    const r = run(BULLETS, { op: "remove", path: "bullets.1" });
    expect(r.text).toContain(`bullets={[\n        "One",\n        "Three",\n      ]}`);
    expect(r.text).toContain(`parts={{ "bullets.1": { bold: true }, title: { size: "lg" } }}`);
    expect(r.selection).toEqual({ path: "bullets.1" });
  });

  test("the last bullet: the one before it is selected; the only override going takes the prop with it", () => {
    const src = `${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={["a", "b"]} parts={{ "bullets.1": { x: 4 } }} />;\n`;
    const r = run(src, { op: "remove", path: "bullets.1" });
    expect(r.text).toContain(`<BulletsSlide title="x" bullets={["a"]} />`);
    expect(r.selection).toEqual({ path: "bullets.0" });
  });

  test("a figure takes its label and note overrides with it", () => {
    const src = `${imp("BigStatSlide")}export default () => <BigStatSlide stats={[{ value: 1, label: "a" }, { value: 2, label: "b", note: "n" }]} parts={{ "stat.0": { bold: true }, "stat.1.label": { tone: "accent" }, "stat.1.note": { size: "sm" } }} />;\n`;
    expect(run(src, { op: "remove", path: "stat.0" }).text).toContain(`parts={{ "stat.0.label": { tone: "accent" }, "stat.0.note": { size: "sm" } }}`);
  });

  test("the only bullet of a column leaves an empty list; the column is selected", () => {
    const src = `${imp("TwoColumnSlide")}export default () => <TwoColumnSlide title="x" left={{ bullets: ["a",] }} right={{ text: "t" }} />;\n`;
    const r = run(src, { op: "remove", path: "left.bullets.0" });
    expect(r.text).toContain(`left={{ bullets: [] }}`);
    expect(r.selection).toEqual({ path: "left" });
  });

  test("a list at its minimum refuses, in words", () => {
    const src = `${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={["a"]} />;\n`;
    expect(refusal(src, { op: "remove", path: "bullets.0" })).toEqual({ code: "bounds", words: "This list keeps at least one bullet. Ask the assistant for another layout." });
  });
});

describe("parts on its own line", () => {
  test("the last override going takes its line with it, no empty line left", () => {
    const src = `${imp("BulletsSlide")}export default () => (\n  <BulletsSlide\n    title="x"\n    bullets={["a", "b"]}\n    parts={{ "bullets.1": { tone: "accent" } }}\n  />\n);\n`;
    expect(run(src, { op: "remove", path: "bullets.1" }).text).toContain(`    bullets={["a"]}\n  />`);
  });
});

describe("listState", () => {
  test("an item, the part around a list, and a piece of an item (which stands for its item, but is no item to delete)", async () => {
    const { listState } = await import("./ops");
    const doc = readSlide("s.tsx", `${imp("BigStatSlide")}export default () => <BigStatSlide stats={[{ value: 1, label: "a" }, { value: 2, label: "b" }]} />;\n`)!;
    expect(listState(doc, "stat.1")).toMatchObject({ list: "stat", index: 1, piece: false, count: 2, noun: "figure", full: null, last: null });
    expect(listState(doc, "stat.1.label")).toMatchObject({ list: "stat", index: 1, piece: true });
    expect(listState(doc, "stats")).toMatchObject({ list: "stat", index: null });
    expect(listState(doc, "stat.1.nope")).toBeNull();
    expect(listState(doc, "title")).toBeNull();
  });
});

describe("move", () => {
  test("down and up within a list: the texts change places, overrides follow their items", () => {
    const down = run(BULLETS, { op: "move", path: "bullets.0", to: { list: "bullets", index: 2 } });
    expect(down.text).toContain(`bullets={[\n        { text: "Two", detail: "More" },\n        "Three",\n        "One",\n      ]}`);
    expect(down.text).toContain(`parts={{ "bullets.0": { x: 10 }, "bullets.0.detail": { tone: "accent" }, "bullets.1": { bold: true }, title: { size: "lg" } }}`);
    expect(down.selection).toEqual({ path: "bullets.2" });
    const up = run(BULLETS, { op: "move", path: "bullets.2", to: { list: "bullets", index: 1 } });
    expect(up.text).toContain(`"One",\n        "Three",\n        { text: "Two", detail: "More" },`);
    expect(up.text).toContain(`"bullets.2": { x: 10 }, "bullets.2.detail": { tone: "accent" }, "bullets.1": { bold: true }`);
  });

  test("to the other column: the item and its overrides go over, both columns renumber", () => {
    const src = `${imp("TwoColumnSlide")}export default () => (
  <TwoColumnSlide
    title="x"
    left={{ heading: "L", bullets: ["a", { text: "b", detail: "d" }, "c"] }}
    right={{ heading: "R", bullets: ["x", "y"] }}
    parts={{ "left.bullets.1": { tone: "accent" }, "left.bullets.1.detail": { italic: true }, "left.bullets.2": { x: 5 }, "right.bullets.0": { bold: true } }}
  />
);
`;
    const r = run(src, { op: "move", path: "left.bullets.1", to: { list: "right.bullets", index: 0 } });
    expect(r.text).toContain(`left={{ heading: "L", bullets: ["a", "c"] }}`);
    expect(r.text).toContain(`right={{ heading: "R", bullets: [{ text: "b", detail: "d" }, "x", "y"] }}`);
    expect(r.text).toContain(`parts={{ "right.bullets.0": { tone: "accent" }, "right.bullets.0.detail": { italic: true }, "left.bullets.1": { x: 5 }, "right.bullets.1": { bold: true } }}`);
    expect(r.selection).toEqual({ path: "right.bullets.0" });
  });

  test("into a column without bullets, and a column with content of its own refuses", () => {
    const src = `${imp("TwoColumnSlide")}export default () => <TwoColumnSlide title="x" left={{ bullets: ["a", "b"] }} right={{ text: "t" }} />;\n`;
    expect(run(src, { op: "move", path: "left.bullets.0", to: { list: "right.bullets", index: 0 } }).text).toContain(`left={{ bullets: ["b"] }} right={{ text: "t", bullets: ["a"] }}`);
    const kids = `${imp("TwoColumnSlide")}export default () => <TwoColumnSlide title="x" left={{ bullets: ["a"] }} right={{ children: <p>hi</p> }} />;\n`;
    expect(refusal(kids, { op: "move", path: "left.bullets.0", to: { list: "right.bullets", index: 0 } })?.code).toBe("code");
  });

  test("not between lists of different items", () => {
    expect(refusal(BULLETS, { op: "move", path: "bullets.0", to: { list: "stat", index: 0 } })?.code).toBe("unknown");
  });
});

describe("refusals", () => {
  test("a list in code, a spread, keys written twice, overrides in code", () => {
    const code = `${imp("BulletsSlide")}const items = ["a", "b"];\nexport default () => <BulletsSlide title="x" bullets={items} />;\n`;
    expect(refusal(code, { op: "insert", list: "bullets", index: 0 })).toEqual({ code: "code", words: MODEL_WORDS.code });
    const spread = `${imp("BulletsSlide")}export default (p) => <BulletsSlide {...p} bullets={["a", "b"]} />;\n`;
    expect(refusal(spread, { op: "remove", path: "bullets.0" })?.words).toBe(MODEL_WORDS.spread);
    const twice = `${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={["a"]} bullets={["b", "c"]} />;\n`;
    expect(refusal(twice, { op: "insert", list: "bullets", index: 0 })?.words).toBe(MODEL_WORDS.twice);
    const parts = `${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={["a", "b"]} parts={look} />;\n`;
    expect(refusal(parts, { op: "remove", path: "bullets.0" })?.words).toBe(MODEL_WORDS.partsCode);
    // Code inside the list (a call in one item) refuses the whole list.
    const inner = `${imp("BulletsSlide")}export default () => <BulletsSlide title="x" bullets={["a", t("b")]} />;\n`;
    expect(refusal(inner, { op: "insert", list: "bullets", index: 0 })?.code).toBe("code");
  });

  test("an item or a list the slide does not have, an index out of range, a slide that is no layout", () => {
    expect(refusal(BULLETS, { op: "remove", path: "bullets.9" })?.code).toBe("unknown");
    expect(refusal(BULLETS, { op: "insert", list: "bullets", index: 9 })?.code).toBe("invalid");
    expect(refusal(BULLETS, { op: "move", path: "bullets.0", to: { list: "bullets", index: 3 } })?.code).toBe("invalid");
    expect(refusal(`export default () => <div />;`, { op: "insert", list: "bullets", index: 0 })?.code).toBe("not-layout");
  });

  test("readListOp keeps only the three shapes, part-like paths and small indices", () => {
    expect(readListOp({ op: "insert", list: "bullets", index: 2 })).toEqual({ op: "insert", list: "bullets", index: 2 });
    expect(readListOp({ op: "insert", list: "bullets", index: 2, value: "`${x}`" })).toEqual({ op: "insert", list: "bullets", index: 2 });
    expect(readListOp({ op: "move", path: "left.bullets.1", to: { list: "right.bullets", index: 0 } })).not.toBeNull();
    for (const bad of [null, "x", { op: "insert", list: "__proto__", index: 0 }, { op: "insert", list: "bullets", index: -1 }, { op: "insert", list: "bullets", index: 1.5 }, { op: "remove", path: "bullets.2.x.y" }, { op: "move", path: "bullets.0" }, { op: "set", path: "title" }])
      expect(readListOp(bad)).toBeNull();
  });
});

describe("on the slides the assistant wrote", () => {
  test("every list takes an item at each end and gives one back, byte for byte", () => {
    let n = 0;
    for (const [name, src] of Object.entries(corpus as Record<string, string>)) {
      const doc = readSlide(`slides/${name}`, src)!;
      for (const list of doc.nodes.filter((x) => x.kind === "list" && x.range && x.list!.count < x.list!.max)) {
        for (const index of [0, list.list!.count]) {
          const p = planOp(`slides/${name}`, src, { op: "insert", list: list.path, index });
          expect(p.ok, `${name} ${list.path}`).toBe(true);
          if (!p.ok) continue;
          const r = applySplices(src, p.splices);
          expect(r.ok && readSlide(`slides/${name}`, r.text)?.problems).toEqual([]);
          if (!r.ok) continue;
          const back = planOp(`slides/${name}`, r.text, { op: "remove", path: `${list.path}.${index}` });
          expect(back.ok && applySplices(r.text, back.splices)).toMatchObject({ ok: true, text: src });
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(20);
  });
});

describe("one entry for every op: refusals in words", () => {
  const SLIDE = `${imp("BigStatSlide")}export default () => <BigStatSlide title="Reach" stats={[{ value: 14, label: "of 18" }, { value: "24/7", label: "Support" }]} />;\n`;
  const no = (op: Op) => {
    const p = planOp("slides/s.tsx", SLIDE, op);
    expect(p.ok).toBe(false);
    if (!p.ok) {
      expect(p.words.length).toBeGreaterThan(10);
      expect(p.words).toMatch(/^[A-Z]/);
    }
    return p.ok ? null : p.code;
  };
  test("each op refuses what does not fit, with words", () => {
    expect(no({ op: "text", path: "stat.5.label", value: "x" })).toBe("unknown");
    expect(no({ op: "text", path: "stat.0.value", value: "x" })).toBe("invalid");
    expect(no({ op: "mark", path: "title", from: 0, to: 5, mark: "tone", value: "red" })).toBe("invalid");
    expect(no({ op: "set", path: "stat.0.figure", value: "" })).toBe("invalid");
    expect(no({ op: "set", path: "stat.7.figure", value: "1" })).toBe("unknown");
    expect(no({ op: "set", path: "title", value: "x" })).toBe("unknown");
    expect(no({ op: "set", path: "image.alt", value: "x" })).toBe("unknown");
    expect(no({ op: "override", path: "stats", patch: { kind: "style", tone: "accent" } })).toBe("invalid");
    expect(no({ op: "override", path: "stat.9", patch: { kind: "hide", hidden: true } })).toBe("unknown");
    expect(no({ op: "override", path: "title", patch: { kind: "move", dx: 1e9, dy: 0 } })).toBe("invalid");
    expect(no({ op: "spin", path: "title" } as never)).toBe("invalid");
    expect(no(null as never)).toBe("invalid");
  });
  test("several ops are one change, planned in order", () => {
    const p = planOps("slides/s.tsx", SLIDE, [
      { op: "text", path: "stat.1.label", value: "Support line", was: "Support" },
      { op: "mark", path: "stat.1.label", from: 8, to: 12, mark: "bold", value: true },
    ]);
    expect(p.ok && p.splices.length).toBe(1);
    const r = p.ok ? applySplices(SLIDE, p.splices) : null;
    expect(r?.ok && r.text).toContain(`label: "Support **line**"`);
    // One refusal stops all of them.
    expect(planOps("slides/s.tsx", SLIDE, [{ op: "text", path: "stat.1.label", value: "x" }, { op: "text", path: "stat.9.label", value: "y" }]).ok).toBe(false);
  });
  test("a part change from the bar: an override, or the figure as a set", () => {
    expect(partChangeOps("stat.0", { kind: "figure", text: "45%" })).toEqual([{ op: "set", path: "stat.0.figure", value: "45%" }]);
    expect(partChangeOps("title", { kind: "hide", hidden: true })).toEqual([{ op: "override", path: "title", patch: { kind: "hide", hidden: true } }]);
  });
});

describe("underline, highlight and the wider tones on layout text", () => {
  const SLIDE = `${imp("TitleSlide")}export default () => <TitleSlide title="Grow fast in Vienna" />;\n`;
  const apply = (src: string, ops: Op[]) => {
    const p = planOps("slides/s.tsx", src, ops);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(src, p.splices);
    if (!r.ok) throw new Error("splices do not fit");
    return r.text;
  };
  test("marks on a range go in, toggle off, and the file reads back as written", () => {
    let src = apply(SLIDE, [{ op: "mark", path: "title", from: 0, to: 4, mark: "underline", value: true }]);
    expect(src).toContain('title="[Grow]{u} fast in Vienna"');
    src = apply(src, [{ op: "mark", path: "title", from: 13, to: 19, mark: "highlight", value: "accent" }]);
    expect(src).toContain('title="[Grow]{u} fast in [Vienna]{hl=accent}"');
    src = apply(src, [{ op: "mark", path: "title", from: 13, to: 19, mark: "tone", value: "primary-soft" }]);
    expect(src).toContain("[Vienna]{tone=primary-soft hl=accent}");
    src = apply(src, [
      { op: "mark", path: "title", from: 0, to: 4, mark: "underline", value: false },
      { op: "mark", path: "title", from: 13, to: 19, mark: "highlight", value: null },
      { op: "mark", path: "title", from: 13, to: 19, mark: "tone", value: null },
    ]);
    expect(src).toBe(SLIDE);
  });
  test("a bold word given a tone keeps both marks; values outside the sets are refused", () => {
    const bold = apply(SLIDE, [
      { op: "mark", path: "title", from: 5, to: 9, mark: "bold", value: true },
      { op: "mark", path: "title", from: 5, to: 9, mark: "tone", value: "viz-2" },
    ]);
    expect(bold).toContain('title="Grow [**fast**]{tone=viz-2} in Vienna"');
    for (const op of [
      { op: "mark", path: "title", from: 0, to: 4, mark: "highlight", value: "muted" },
      { op: "mark", path: "title", from: 0, to: 4, mark: "highlight", value: true },
      { op: "mark", path: "title", from: 0, to: 4, mark: "underline", value: "yes" },
      { op: "mark", path: "title", from: 0, to: 4, mark: "tone", value: "toString" },
    ] as Op[])
      expect(planOp("slides/s.tsx", SLIDE, op).ok).toBe(false);
  });
});

describe("several ops as one change set", () => {
  test("N overrides: one splice, one undo step", () => {
    const ops: Op[] = ["bullets.0", "bullets.2", "title"].map((path) => ({ op: "override", path, patch: { kind: "style", tone: "accent" } }));
    const p = planOps("slides/s.tsx", BULLETS, ops);
    if (!p.ok) throw new Error(p.words);
    expect(p.splices.length).toBe(1);
    const r = applySplices(BULLETS, p.splices);
    expect(r.ok && r.text).toContain(`parts={{ "bullets.1": { x: 10 }, "bullets.1.detail": { tone: "accent" }, "bullets.2": { tone: "accent", bold: true }, title: { tone: "accent", size: "lg" }, "bullets.0": { tone: "accent" } }}`);
  });

  test("N removals from one list, highest first: the keys of the rest renumbered once, onto their items", () => {
    const p = planOps("slides/s.tsx", BULLETS, [{ op: "remove", path: "bullets.2" }, { op: "remove", path: "bullets.0" }]);
    if (!p.ok) throw new Error(p.words);
    // One change set, as a splice per place that changed (each bullet, the keys), never
    // one splice over everything between them.
    expect(p.splices.length).toBe(3);
    expect(p.splices.every((s) => !s.expect.includes("bullets={[") && s.expect.length < 120)).toBe(true);
    const r = applySplices(BULLETS, p.splices);
    expect(r.ok && r.text).toContain(`bullets={[\n        { text: "Two", detail: "More" },\n      ]}`);
    expect(r.ok && r.text).toContain(`parts={{ "bullets.0": { x: 10 }, "bullets.0.detail": { tone: "accent" }, title: { size: "lg" } }}`);
  });
});

describe("Align and Distribute: each part its own move, one change set", () => {
  const SLIDE = `${imp("BulletsSlide")}export default function S() {
  return (
    <BulletsSlide
      title="Plan"
      bullets={["One", "Two"]}
      parts={{ "bullets.1": { x: 8 } }}
      layer={[
        { id: "t1", kind: "text", x: 400, y: 300, w: 320, text: "Note" },
        { id: "s1", kind: "shape", shape: "rect", x: 900, y: 120, w: 200, h: 100 },
      ]}
    />
  );
}
`;

  test("a layout bullet and two layer items move by their own amounts in one change", async () => {
    const { planMany } = await import("./many");
    const p = planMany("slides/s.tsx", SLIDE, ["bullets.1", "layer.t1", "layer.s1"], {
      kind: "place",
      moves: [
        { path: "bullets.1", dx: -40, dy: 0 },
        { path: "layer.t1", dx: -300, dy: 0 },
        { path: "layer.s1", dx: -800, dy: 16 },
      ],
    });
    if (!p.ok) throw new Error(p.words);
    expect(p.applied).toBe(3);
    expect(p.skipped).toBe(0);
    expect(p.selection).toEqual(["bullets.1", "layer.t1", "layer.s1"]);
    const r = applySplices(SLIDE, p.splices);
    if (!r.ok) throw new Error("splices do not fit");
    // One change set: its inverse gives the file back byte for byte (one Undo).
    const back = applySplices(r.text, r.inverse);
    expect(back.ok && back.text).toBe(SLIDE);
    expect(r.text).toContain(`parts={{ "bullets.1": { x: -32 } }}`);
    expect(r.text).toContain(`{ id: "t1", kind: "text", x: 100, y: 300, w: 320, text: "Note" }`);
    expect(r.text).toContain(`{ id: "s1", kind: "shape", shape: "rect", x: 100, y: 136, w: 200, h: 100 }`);
    expect(readSlide("slides/s.tsx", r.text)?.problems).toEqual([]);
  });

  test("a move only for the parts asked for, one each, whole pixels", async () => {
    const { planMany } = await import("./many");
    const words = (paths: string[], moves: Array<{ path: string; dx: number; dy: number }>) => {
      const p = planMany("slides/s.tsx", SLIDE, paths, { kind: "place", moves });
      return p.ok ? null : p.code;
    };
    // A move for a part that is not asked for, one missing, two for one part, half pixels.
    expect(words(["layer.t1"], [{ path: "layer.s1", dx: 1, dy: 0 }])).toBe("invalid");
    expect(words(["layer.t1", "layer.s1"], [{ path: "layer.t1", dx: 1, dy: 0 }])).toBe("invalid");
    expect(words(["layer.t1"], [{ path: "layer.t1", dx: 1, dy: 0 }, { path: "layer.t1", dx: 2, dy: 0 }])).toBe("invalid");
    expect(words(["layer.t1"], [{ path: "layer.t1", dx: 0.5, dy: 0 }])).toBe("invalid");
    expect(words(["layer.t1"], [{ path: "layer.t1", dx: 9000, dy: 0 }])).toBe("invalid");
  });

  test("an item pushed off the slide is kept on it", async () => {
    const { planMany } = await import("./many");
    const p = planMany("slides/s.tsx", SLIDE, ["layer.s1"], { kind: "place", moves: [{ path: "layer.s1", dx: 2000, dy: 0 }] });
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(SLIDE, p.splices);
    // At least 8 px of it stay on the canvas.
    expect(r.ok && r.text).toContain(`{ id: "s1", kind: "shape", shape: "rect", x: 1272, y: 120, w: 200, h: 100 }`);
  });
});

describe("sizes in steps (A- and A+)", () => {
  const TITLE = (title: string, parts = "") => `${imp("TitleSlide")}export default function S() {
  return <TitleSlide title=${JSON.stringify(title)}${parts ? ` parts={${parts}}` : ""} />;
}
`;
  const apply = (src: string, op: Op): string => {
    const p = planOp("slides/s.tsx", src, op);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(src, p.splices);
    if (!r.ok) throw new Error("splices do not fit");
    expect(readSlide("slides/s.tsx", r.text)?.problems).toEqual([]);
    return r.text;
  };
  const step = (from: number, to: number, by: 1 | -1, own?: number): Op => ({ op: "mark", path: "title", from, to, mark: "step", value: by, ...(own ? { own } : {}) });

  test("A+ on plain words: one step up, then another; A- back leaves no step", () => {
    const one = apply(TITLE("Revenue grew"), step(0, 7, 1));
    expect(one).toContain('title="[Revenue]{step=1} grew"');
    const two = apply(one, step(0, 7, 1));
    expect(two).toContain('title="[Revenue]{step=2} grew"');
    expect(apply(apply(two, step(0, 7, -1)), step(0, 7, -1))).toBe(TITLE("Revenue grew"));
  });

  test("A+ on words with a fixed size: the first step past the size they show, the name gone in the same change", () => {
    // 32 px words in a 24 px text: step 3 shows 34 px, the first past 32.
    expect(apply(TITLE("[Revenue]{size=lg} grew"), step(0, 7, 1, 24))).toContain('title="[Revenue]{step=3} grew"');
    // A- goes to the first step under it: step 2 shows 30 px.
    expect(apply(TITLE("[Revenue]{size=lg} grew"), step(0, 7, -1, 24))).toContain('title="[Revenue]{step=2} grew"');
    // Other marks on the words stay.
    expect(apply(TITLE("[Revenue]{tone=accent size=lg} grew"), step(0, 7, 1, 24))).toContain('title="[Revenue]{tone=accent step=3} grew"');
    // Without the text's own size from the page, a fixed size is not guessed at.
    const p = planOp("slides/s.tsx", TITLE("[Revenue]{size=lg} grew"), step(0, 7, 1));
    expect(p.ok ? null : p.words).toBe("The slide has not shown this text's size yet. Try again in a moment.");
  });

  test("at the ends of the range the change is refused in words", () => {
    const big = TITLE("[Revenue]{step=8} grew");
    const p = planOp("slides/s.tsx", big, step(0, 7, 1));
    expect(p.ok ? null : p.words).toBe("These words are as large as a size by hand goes here (8 steps up).");
    const small = planOp("slides/s.tsx", TITLE("[Revenue]{step=-4} grew"), step(0, 7, -1));
    expect(small.ok ? null : small.words).toBe("These words are as small as a size by hand goes here (4 steps down).");
    // A range where some words are at the end: the others still move, those stay.
    expect(apply(TITLE("[Revenue]{step=8} grew"), step(0, 12, 1))).toContain('title="[Revenue]{step=8}[ grew]{step=1}"');
  });

  test("on a range inside a part that has a step of its own: the words step from the part's size", () => {
    const src = TITLE("Revenue grew", '{ title: { step: 2 } }');
    const out = apply(src, step(8, 12, 1));
    expect(out).toContain('title="Revenue [grew]{step=1}"');
    expect(out).toContain("parts={{ title: { step: 2 } }}");
  });

  test("a whole part: steps from its own, a fixed size turned into steps from the page's own size, as the slide sets it takes both off", () => {
    const over = (patch: unknown): Op => ({ op: "override", path: "title", patch } as Op);
    const up = apply(TITLE("Revenue grew"), over({ kind: "step", by: 1 }));
    expect(up).toContain("parts={{ title: { step: 1 } }}");
    const three = apply(apply(up, over({ kind: "step", by: 1 })), over({ kind: "step", by: 1 }));
    expect(three).toContain("parts={{ title: { step: 3 } }}");
    // Back down three times: no step, and no parts prop, left.
    let back = three;
    for (let i = 0; i < 3; i++) back = apply(back, over({ kind: "step", by: -1 }));
    expect(back).toBe(TITLE("Revenue grew"));
    // A 52 px title set to size lg (32 px): A+ is the first step past 32 from 52 (step -3 shows 37).
    expect(apply(TITLE("Revenue grew", '{ title: { size: "lg", bold: true } }'), over({ kind: "step", by: 1, own: 52 }))).toContain("parts={{ title: { step: -3, bold: true } }}");
    expect(apply(TITLE("Revenue grew", '{ title: { size: "lg", step: 2 } }'), over({ kind: "style", size: null }))).toBe(TITLE("Revenue grew"));
    const top = planOp("slides/s.tsx", TITLE("Revenue grew", "{ title: { step: 8 } }"), over({ kind: "step", by: 1 }));
    expect(top.ok ? null : top.words).toBe("This is as large as a size by hand goes here (8 steps up).");
  });
});

describe("a text the slide does not state, added by hand", () => {
  const go = (src: string, op: Op) => {
    const p = planOp("slides/s.tsx", src, op);
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(src, p.splices);
    if (!r.ok) throw new Error("splices do not fit");
    const back = applySplices(r.text, r.inverse);
    expect(back.ok && back.text).toBe(src);
    expect(readSlide("slides/s.tsx", r.text)?.problems).toEqual([]);
    return { text: r.text, selection: p.selection };
  };
  const no = (src: string, op: Op) => {
    const p = planOp("slides/s.tsx", src, op);
    return p.ok ? null : { code: p.code, words: p.words };
  };

  test("into an element with its props on lines of their own: a line of its own, in the schema's order, its words selected", () => {
    const { text, selection } = go(BULLETS, { op: "insert", attr: "kicker" });
    expect(text).toContain(`    <BulletsSlide\n      kicker="A word above the title"\n      title="Plan"\n`);
    expect(selection).toEqual({ path: "kicker", text: { from: 0, to: 22, expect: "A word above the title" } });
    // The layout's placeholder, where it has one.
    const pic = `${imp("ImageSlide")}export default () => (\n  <ImageSlide\n    image={{ src: "/a.png", alt: "" }}\n    title="Hills"\n  />\n);\n`;
    const c = go(pic, { op: "insert", attr: "caption" });
    expect(c.text).toContain(`    title="Hills"\n    caption="A caption for the picture"\n  />`);
  });

  test("into an element on one line: after the prop the schema lists before it, in the file's quote", () => {
    const one = `${imp("BulletsSlide")}export default () => <BulletsSlide title='Plan' bullets={['One']} />;\n`;
    expect(go(one, { op: "insert", attr: "kicker" }).text).toContain(`<BulletsSlide kicker='A word above the title' title='Plan' bullets={['One']} />`);
    const title = `${imp("TitleSlide")}export default () => <TitleSlide title="Talk" date="May" />;\n`;
    expect(go(title, { op: "insert", attr: "subtitle", value: `It's "big" & <new>` }).text).toContain(`<TitleSlide title="Talk" subtitle={"It's \\"big\\" & <new>"} date="May" />`);
  });

  test("refused with a spread, when the slide states it already, and for a prop that is no optional text", () => {
    const spread = `${imp("BulletsSlide")}const p = { title: "x", bullets: ["a"] };\nexport default () => <BulletsSlide {...p} />;\n`;
    expect(no(spread, { op: "insert", attr: "kicker" })).toEqual({ code: "code", words: MODEL_WORDS.spread });
    expect(no(BULLETS, { op: "insert", attr: "title" })?.code).toBe("invalid");
    const kicked = BULLETS.replace(`title="Plan"`, `kicker="Q3"\n      title="Plan"`);
    expect(no(kicked, { op: "insert", attr: "kicker" })).toEqual({ code: "invalid", words: "This slide has that text already. Click it on the slide to change it." });
    expect(no(BULLETS, { op: "insert", attr: "bullets" })?.code).toBe("invalid");
  });

  test("taken out again once its words are all gone, its line with it; refused while it has words", () => {
    const kicked = BULLETS.replace(`title="Plan"`, `kicker=""\n      title="Plan"`);
    expect(go(kicked, { op: "remove", path: "kicker" }).text).toBe(BULLETS);
    const one = `${imp("BulletsSlide")}export default () => <BulletsSlide kicker="" title="Plan" bullets={["One"]} />;\n`;
    expect(go(one, { op: "remove", path: "kicker" }).text).toBe(`${imp("BulletsSlide")}export default () => <BulletsSlide title="Plan" bullets={["One"]} />;\n`);
    expect(no(BULLETS.replace(`title="Plan"`, `kicker="Q3" title="Plan"`), { op: "remove", path: "kicker" })?.code).toBe("invalid");
    // A required text is never taken out.
    expect(no(BULLETS.replace(`title="Plan"`, `title=""`), { op: "remove", path: "title" })?.code).toBe("unknown");
  });

  test("added and emptied: the slide's empty optional texts are the removals an ended typing makes", () => {
    const { text } = go(BULLETS, { op: "insert", attr: "kicker" });
    expect(emptyTextOps("slides/s.tsx", text)).toEqual([]);
    const emptied = text.replace(`kicker="A word above the title"`, `kicker=""`);
    expect(emptyTextOps("slides/s.tsx", emptied)).toEqual([{ op: "remove", path: "kicker" }]);
  });
});

describe("a picture's zoom and focus: on a layout's picture, a picture of the layer and an Image", () => {
  const PHOTO = `import { ImageSlide } from "@liebstoeckel/components";\nimport shop from "../assets/shop.webp";\n\nexport default function S() {\n  return <ImageSlide image={{ src: shop, alt: "The shop" }} caption="Since 1990" />;\n}\n`;
  const LAYER = `import { BulletsSlide } from "@liebstoeckel/components";\nimport shop from "../assets/shop.webp";\n\nexport default function S() {\n  return <BulletsSlide title="Plan" bullets={["One"]} layer={[{ id: "p1", kind: "image", src: shop, alt: "", x: 100, y: 100, w: 300, h: 300 }]} />;\n}\n`;
  const MDX = `import shop from "../assets/shop.webp";\n\n<Image src={shop} alt="The shop" width={400} height={400} />\n`;
  const sized = { kind: "sized", width: 400, height: 400, nth: 0, of: 1 } as const;
  const applied = (src: string, p: ReturnType<typeof planOp>): string => {
    if (!p.ok) throw new Error(p.words);
    const r = applySplices(src, p.splices);
    if (!r.ok) throw new Error("splices do not fit");
    const back = applySplices(r.text, r.inverse);
    expect(back.ok && back.text).toBe(src);
    return r.text;
  };

  test("a layout's picture: set image.zoom and image.focus, a zoom of 1 takes it out", () => {
    const z = applied(PHOTO, planOp("slides/s.tsx", PHOTO, { op: "set", path: "image.zoom", value: 2.5 }));
    expect(z).toContain('image={{ src: shop, alt: "The shop", zoom: 2.5 }}');
    const f = applied(z, planOp("slides/s.tsx", z, { op: "set", path: "image.focus", value: { x: 100, y: 50 } }));
    expect(f).toContain('image={{ src: shop, alt: "The shop", zoom: 2.5, focus: "100% 50%" }}');
    const again = applied(f, planOp("slides/s.tsx", f, { op: "set", path: "image.zoom", value: 1.5 }));
    expect(again).toContain("zoom: 1.5,");
    expect(applied(again, planOp("slides/s.tsx", again, { op: "set", path: "image.zoom", value: 1 }))).toContain('image={{ src: shop, alt: "The shop", focus: "100% 50%" }}');
    // A crop: fill, focus and zoom in one change (one undo step), from a picture that fit.
    const fit = PHOTO.replace('alt: "The shop" }', 'alt: "The shop", fit: "contain" }');
    const crop = planOp("slides/s.tsx", fit, { op: "set", path: "image.crop", value: { x: 100, y: 50, zoom: 1.5 } });
    expect(applied(fit, crop)).toContain('image={{ src: shop, alt: "The shop", fit: "cover", focus: "100% 50%", zoom: 1.5 }}');
  });

  test("a picture of the layer: set zoom and focus on its item", () => {
    const z = applied(LAYER, planOp("slides/s.tsx", LAYER, { op: "set", path: "layer.p1", value: { zoom: 3, focus: { x: 0, y: 100 } } }));
    expect(z).toContain('{ id: "p1", kind: "image", src: shop, alt: "", x: 100, y: 100, w: 300, h: 300, zoom: 3, focus: "0% 100%" }');
    expect(applied(z, planOp("slides/s.tsx", z, { op: "set", path: "layer.p1", value: { zoom: 1 } }))).not.toContain("zoom");
    // The crop as the bar sends it to a layer picture: one change on its item.
    const crop = planPictureChange("slides/s.tsx", LAYER, { kind: "part", part: "layer.p1" }, { kind: "crop", x: 25, y: 75, zoom: 2 });
    expect(applied(LAYER, crop)).toContain('h: 300, focus: "25% 75%", zoom: 2 }');
  });

  test("an Image: its zoom and focus props", () => {
    const z = applied(MDX, planPictureChange("slides/s.mdx", MDX, sized, { kind: "zoom", zoom: 2 }));
    expect(z).toContain('<Image src={shop} alt="The shop" width={400} height={400} zoom={2} />');
    const f = applied(z, planPictureChange("slides/s.mdx", z, sized, { kind: "focus", x: 100, y: 0 }));
    expect(f).toContain('zoom={2} focus="100% 0%" />');
    expect(applied(f, planPictureChange("slides/s.mdx", f, sized, { kind: "zoom", zoom: 1 }))).toContain('height={400} focus="100% 0%" />');
    expect(applied(MDX, planPictureChange("slides/s.mdx", MDX, sized, { kind: "crop", x: 100, y: 50, zoom: 1.25 }))).toContain('height={400} focus="100% 50%" zoom={1.25} />');
    // A picture that fit its frame fills it again for the crop.
    const fit = MDX.replace("height={400}", 'height={400} fit="contain"');
    expect(applied(fit, planPictureChange("slides/s.mdx", fit, sized, { kind: "crop", x: 0, y: 0, zoom: 2 }))).toContain('height={400} fit="cover" focus="0% 0%" zoom={2} />');
  });

  test("a zoom out of range, or not a number, is refused on all three", () => {
    for (const value of [0.5, 4.5, -1, Number.NaN, Infinity, "2", null]) {
      const layout = planOp("slides/s.tsx", PHOTO, { op: "set", path: "image.zoom", value });
      expect(layout.ok).toBe(false);
      // (null takes a layer item's setting out, as for its other settings.)
      if (value !== null) expect(planOp("slides/s.tsx", LAYER, { op: "set", path: "layer.p1", value: { zoom: value } }).ok).toBe(false);
      expect(planPictureChange("slides/s.mdx", MDX, sized, { kind: "zoom", zoom: value as number }).ok).toBe(false);
      expect(planPictureChange("slides/s.mdx", MDX, sized, { kind: "crop", x: 50, y: 50, zoom: value as number }).ok).toBe(false);
    }
    const p = planOp("slides/s.tsx", PHOTO, { op: "set", path: "image.zoom", value: 5 });
    expect(p.ok ? null : p.words).toBe("A zoom goes from 1 (the picture just fills its frame) to 4.");
    // A zoom set in code is the deck's own: not changed by hand.
    const code = MDX.replace("height={400}", "height={400} zoom={big ? 2 : 1}");
    const c = planPictureChange("slides/s.mdx", code, sized, { kind: "crop", x: 50, y: 50, zoom: 2 });
    expect(c.ok ? null : c.code).toBe("code");
  });
});
