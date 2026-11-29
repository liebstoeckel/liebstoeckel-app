import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import type { EntryContext, FileChange } from "../entry";
import { planEntryOp, readEntry, slideActionOp, type EntryOp } from "./entry";

// An entry with a comment between items, a trailing comma, a skipped slide, and a
// slide whose import is also used outside the list (a persistent part).
const ENTRY = `import { Present } from "@liebstoeckel/engine";
import Intro from "./slides/01-intro";
import * as agenda from "./slides/02-agenda.mdx";
import Numbers from "./slides/03-numbers";
import Closing from "./slides/04-closing";

export default () => (
  <Present
    persistent={[Closing]}
    slides={[
      Intro,
      /* second */ agenda,
      { slide: Numbers, skip: true },
      // last
      Closing,
    ]}
  />
);
`;

const FILES: Record<string, string> = {
  "main.tsx": ENTRY,
  "slides/01-intro.tsx": "export default () => <h1>Intro</h1>;\n",
  "slides/02-agenda.mdx": "# Agenda\n",
  "slides/03-numbers.tsx": "export default () => <p>1</p>;\n",
  "slides/04-closing.tsx": "export default () => <p>Bye</p>;\n",
};
const SLIDES = ["slides/01-intro.tsx", "slides/02-agenda.mdx", "slides/03-numbers.tsx", "slides/04-closing.tsx"];

const ctx = (files = FILES, slides: (string | null)[] = SLIDES): EntryContext => ({ entry: "main.tsx", read: (f) => files[f] ?? null, exists: (f) => f in files, files: slides });

function run(op: EntryOp, files = FILES, slides?: (string | null)[]) {
  const p = planEntryOp(ctx(files, slides), op);
  if (!p.ok) return { code: p.code, words: p.words } as const;
  const out = { ...files };
  for (const c of p.changes as FileChange[]) {
    if ("create" in c) out[c.file] = c.create;
    else {
      const r = applySplices(out[c.file]!, c.splices);
      if (!r.ok) throw new Error(`did not apply on ${c.file}`);
      out[c.file] = r.text;
    }
  }
  return { files: out, selection: p.selection, file: p.file } as const;
}

const list = (text: string) => text.slice(text.indexOf("slides={["), text.indexOf("]}", text.indexOf("slides={[")) + 2);

describe("the entry as a document", () => {
  test("readEntry names the slides by path, with their names and skips", () => {
    expect(readEntry(ENTRY)!.map((n) => [n.path, n.ident, n.skip])).toEqual([
      ["slides.0", "Intro", false],
      ["slides.1", "agenda", false],
      ["slides.2", "Numbers", true],
      ["slides.3", "Closing", false],
    ]);
    expect(readEntry("export default () => null;\n")).toBeNull();
  });

  test("move keeps the comments, the trailing comma and the skip wrapper where they are", () => {
    const r = run({ op: "move", path: "slides.2", to: { list: "slides", index: 0 } });
    expect(list(r.files!["main.tsx"]!)).toBe("slides={[\n      { slide: Numbers, skip: true },\n      /* second */ Intro,\n      agenda,\n      // last\n      Closing,\n    ]}");
    expect(r.selection).toEqual({ where: "rail", slides: [0] });
    // And back: the entry as it was.
    const back = run({ op: "move", path: "slides.0", to: { list: "slides", index: 2 } }, r.files);
    expect(back.files!["main.tsx"]).toBe(ENTRY);
  });

  test("skip wraps a plain item, show unwraps the wrapper", () => {
    const skipped = run({ op: "set", path: "slides.0.skip", value: true });
    expect(list(skipped.files!["main.tsx"]!)).toContain("      { slide: Intro, skip: true },\n");
    const shown = run({ op: "set", path: "slides.2.skip", value: false });
    expect(list(shown.files!["main.tsx"]!)).toContain("      Numbers,\n      // last");
    // Already so: nothing to change.
    const same = planEntryOp(ctx(), { op: "set", path: "slides.2.skip", value: true });
    expect(same.ok && same.changes).toEqual([]);
  });

  test("remove takes the item and its comma; the comment before the next item stays", () => {
    const r = run({ op: "remove", path: "slides.1" });
    expect(list(r.files!["main.tsx"]!)).toBe("slides={[\n      Intro,\n      /* second */ { slide: Numbers, skip: true },\n      // last\n      Closing,\n    ]}");
    expect(r.files!["main.tsx"]).not.toContain("02-agenda");
    expect(r.selection).toEqual({ where: "rail", slides: [1] });
  });

  test("remove of the last item before a trailing comma, and an import used twice stays", () => {
    const r = run({ op: "remove", path: "slides.3" });
    const e = r.files!["main.tsx"]!;
    // The item and its comma go with their line; the comment before it stays.
    expect(list(e)).toBe("slides={[\n      Intro,\n      /* second */ agenda,\n      { slide: Numbers, skip: true },\n      // last\n    ]}");
    // `Closing` is also persistent: its import stays.
    expect(e).toContain('import Closing from "./slides/04-closing";');
    expect(r.selection).toEqual({ where: "rail", slides: [2] });
  });

  test("a slide that only a comment still names loses its import with it", () => {
    const entry = ENTRY.replace("persistent={[Closing]}", "// Closing stays the last slide").replace("// last\n", "// last: Closing\n");
    const r = run({ op: "remove", path: "slides.3" }, { ...FILES, "main.tsx": entry });
    const e = r.files!["main.tsx"]!;
    expect(e).not.toContain('import Closing from "./slides/04-closing";');
    // The comments stay as written; the list keeps its other slides.
    expect(e).toContain("// Closing stays the last slide");
    expect(list(e)).toBe("slides={[\n      Intro,\n      /* second */ agenda,\n      { slide: Numbers, skip: true },\n      // last: Closing\n    ]}");
    // A name in a string is still a use.
    const quoted = entry.replace("// Closing stays the last slide", 'title={"Closing"} other={Closing}');
    expect(run({ op: "remove", path: "slides.3" }, { ...FILES, "main.tsx": quoted }).files!["main.tsx"]).toContain('import Closing from "./slides/04-closing";');
  });

  test("duplicate copies the file, imports it the same way, and keeps the skip", () => {
    const r = run({ op: "insert", list: "slides", index: 3, value: { copyOf: 2 } });
    expect(r.files!["slides/03-numbers-copy.tsx"]).toBe(FILES["slides/03-numbers.tsx"]);
    expect(r.files!["main.tsx"]).toContain('import Numbers from "./slides/03-numbers";\nimport NumbersCopy from "./slides/03-numbers-copy";\n');
    expect(list(r.files!["main.tsx"]!)).toContain("{ slide: Numbers, skip: true },\n      { slide: NumbersCopy, skip: true },\n      // last");
    expect(r.selection).toEqual({ where: "rail", slides: [3] });
    // A namespace import stays one.
    const ns = run({ op: "insert", list: "slides", index: 2, value: { copyOf: 1 } });
    expect(ns.files!["main.tsx"]).toContain('import * as agendaCopy from "./slides/02-agenda-copy.mdx";');
  });

  test("paste: a copy of a slide after another one, its file next to the original's", () => {
    const r = run(slideActionOp({ kind: "paste", index: 2, from: 0 }));
    expect(r.files!["slides/01-intro-copy.tsx"]).toBe(FILES["slides/01-intro.tsx"]);
    expect(r.files!["main.tsx"]).toContain('import Intro from "./slides/01-intro";\nimport IntroCopy from "./slides/01-intro-copy";\n');
    expect(list(r.files!["main.tsx"]!)).toContain("{ slide: Numbers, skip: true },\n      IntroCopy,\n      // last");
    expect(r.selection).toEqual({ where: "rail", slides: [3] });
    // A slide the list does not have (any more): the list changed since.
    expect(run({ op: "insert", list: "slides", index: 1, value: { copyOf: 9 } }).code).toBe("stale");
  });

  test("a new slide from a template: its file next to the slide before, an import and an item", () => {
    const r = run({ op: "insert", list: "slides", index: 1, value: { file: { suffix: "text", hint: "newText", text: "export default function __NAME__() {\n  return null;\n}\n" } } });
    // The next number is taken by the agenda: the intro's number with a letter.
    expect(r.file).toBe("slides/01a-text.tsx");
    expect(r.files![r.file!]).toBe("export default function NewText() {\n  return null;\n}\n");
    expect(r.files!["main.tsx"]).toContain(`import newText from "./slides/${r.file!.slice("slides/".length).replace(/\.tsx$/, "")}";`);
    expect(list(r.files!["main.tsx"]!)).toContain("      Intro,\n      newText,\n");
    expect(r.selection).toEqual({ where: "rail", slides: [1] });
  });

  test("a new slide never goes into a folder outside the slide's own", () => {
    const files = { ...FILES };
    const slides = ["slides/../01-intro.tsx", ...SLIDES.slice(1)];
    expect(run({ op: "insert", list: "slides", index: 1, value: { file: { suffix: "text", hint: "newText", text: "" } } }, files, slides).code).toBe("invalid");
  });

  test("the rail's actions as ops", () => {
    expect(slideActionOp({ kind: "move", from: 1, to: 0 })).toEqual({ op: "move", path: "slides.1", to: { list: "slides", index: 0 } });
    expect(slideActionOp({ kind: "skip", index: 2, skip: false })).toEqual({ op: "set", path: "slides.2.skip", value: false });
    expect(slideActionOp({ kind: "delete", index: 3 })).toEqual({ op: "remove", path: "slides.3" });
    expect(slideActionOp({ kind: "duplicate", index: 0 })).toEqual({ op: "insert", list: "slides", index: 1, value: { copyOf: 0 } });
    expect(slideActionOp({ kind: "paste", index: 2, from: 0 })).toEqual({ op: "insert", list: "slides", index: 3, value: { copyOf: 0 } });
  });

  test("paths and values that are not the entry's refuse", () => {
    for (const op of [
      { op: "remove", path: "slides" },
      { op: "remove", path: "slides.01" },
      { op: "remove", path: "block.1" },
      { op: "set", path: "slides.1.skip", value: "yes" },
      { op: "set", path: "slides.1.title", value: true },
      { op: "insert", list: "slides", index: 0, value: { copyOf: 0 } },
      { op: "insert", list: "other", index: 1, value: { copyOf: 0 } },
      { op: "move", path: "slides.1", to: { list: "block", index: 0 } },
    ] as unknown as EntryOp[])
      expect(planEntryOp(ctx(), op).ok).toBe(false);
    expect(run({ op: "move", path: "slides.0", to: { list: "slides", index: 4 } }).words).toBe("This slide cannot move further that way.");
    // The list changed since it was shown.
    expect(run({ op: "remove", path: "slides.0" }, FILES, SLIDES.slice(0, 3)).code).toBe("stale");
  });
});

describe("a first slide", () => {
  const NEW = { file: { suffix: "title", hint: "newTitle", text: "export default function __NAME__() { return null; }\n" } };
  const EMPTY = `import { Present } from "@liebstoeckel/engine";\n\nexport default () => <Present slides={[]} />;\n`;

  test("into an empty list: a file in slides/, imported as a namespace in the entry's style, the list's only item", () => {
    const r = run({ op: "insert", list: "slides", index: 0, value: NEW }, { "main.tsx": EMPTY }, []);
    if (!r.files) throw new Error(r.words);
    expect(r.file).toBe("slides/title.tsx");
    expect(r.files["main.tsx"]).toBe(`import { Present } from "@liebstoeckel/engine";\nimport * as newTitle from "./slides/title";\n\nexport default () => <Present slides={[newTitle]} />;\n`);
    expect(r.files["slides/title.tsx"]).toBe("export default function NewTitle() { return null; }\n");
    expect(r.selection).toEqual({ where: "rail", slides: [0] });
    // Brackets on two lines: the item on a line of its own.
    const lines = `import { Present } from '@liebstoeckel/engine'\n\nexport default () => (\n  <Present\n    slides={[\n    ]}\n  />\n);\n`;
    const files: Record<string, string> = { "deck/main.tsx": lines };
    const l = planEntryOp({ entry: "deck/main.tsx", read: (f) => files[f] ?? null, exists: (f) => f in files, files: [] }, { op: "insert", list: "slides", index: 0, value: NEW });
    if (!l.ok) throw new Error(l.words);
    expect(l.file).toBe("deck/slides/title.tsx");
    const c = l.changes[0] as Extract<FileChange, { splices: unknown }>;
    const main = applySplices(lines, c.splices);
    expect(main.ok && main.text).toContain(`import { Present } from '@liebstoeckel/engine'\nimport * as newTitle from './slides/title'\n`);
    expect(main.ok && main.text).toContain(`    slides={[\n      newTitle,\n    ]}\n`);
  });

  test("at the start of a list whose first slide is not named plainly", () => {
    const inline = `import { Present } from "@liebstoeckel/engine";\nimport * as a from "./slides/01-a";\n\nexport default () => <Present slides={[() => <p>hi</p>, a]} />;\n`;
    const r = run({ op: "insert", list: "slides", index: 0, value: NEW }, { "main.tsx": inline, "slides/01-a.tsx": "" }, [null, "slides/01-a.tsx"]);
    if (!r.files) throw new Error(r.words);
    expect(r.files["main.tsx"]).toContain(`import * as a from "./slides/01-a";\nimport * as newTitle from "./slides/title";\n`);
    expect(r.files["main.tsx"]).toContain(`slides={[newTitle, () => <p>hi</p>, a]}`);
  });

  test("refused when the entry has no plain list, or it changed", () => {
    expect(run({ op: "insert", list: "slides", index: 0, value: NEW }, { "main.tsx": `export default () => <Present slides={list} />;\n` }, []).code).toBe("code");
    expect(run({ op: "insert", list: "slides", index: 0, value: NEW }, { "main.tsx": EMPTY }, ["slides/x.tsx"]).code).toBe("stale");
  });
});
