import { describe, expect, test } from "bun:test";
import { applySplices } from "./splice";
import { slideActionable, skippedInEntry, type EntryContext, type FileChange, type SlideAction } from "./entry";
import { planEntryOp, slideActionOp } from "./model";

// The entry as `liebstoeckel new` scaffolds it, grown to four slides, with a
// comment and the hosted assistant's namespace imports mixed in.
const ENTRY = `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Present } from "@liebstoeckel/engine";
import Intro from "./slides/01-intro";
import * as agenda from "./slides/02-agenda.mdx";
import { Numbers as Figures } from "./slides/03-numbers";
import Closing from "./slides/04-closing";

const root = (import.meta.hot.data.root ??= createRoot(document.getElementById("root")!));
root.render(
  <StrictMode>
    <Present
      title="Deck"
      slides={[
        Intro,
        // the agenda, short
        agenda,
        Figures,
        Closing,
      ]}
    />
  </StrictMode>,
);
import.meta.hot.accept();
`;

const FILES: Record<string, string> = {
  "main.tsx": ENTRY,
  "slides/01-intro.tsx": "export default () => <h1>Intro</h1>;\n",
  "slides/02-agenda.mdx": "# Agenda\n",
  "slides/03-numbers.tsx": "export const Numbers = () => <p>1</p>;\n",
  "slides/04-closing.tsx": "export default () => <p>Bye</p>;\n",
};
const SLIDE_FILES = ["slides/01-intro.tsx", "slides/02-agenda.mdx", "slides/03-numbers.tsx", "slides/04-closing.tsx"];

function ctx(files: Record<string, string> = FILES, slideFiles: (string | null)[] = SLIDE_FILES): EntryContext {
  return { entry: "main.tsx", read: (f) => files[f] ?? null, exists: (f) => f in files, files: slideFiles };
}

/** Apply a plan to a copy of the files. */
function run(action: SlideAction, files = FILES, slideFiles?: (string | null)[]) {
  const plan = planEntryOp(ctx(files, slideFiles), slideActionOp(action));
  if (!plan.ok) return { refused: plan.code, words: plan.words } as const;
  const out = { ...files };
  for (const c of plan.changes as FileChange[]) {
    if ("create" in c) out[c.file] = c.create;
    else {
      const r = applySplices(out[c.file]!, c.splices);
      if (!r.ok) throw new Error(`did not apply on ${c.file}`);
      out[c.file] = r.text;
    }
  }
  return { files: out, focus: plan.selection.slides[0], changes: plan.changes } as const;
}

const arrayOf = (text: string) => text.slice(text.indexOf("slides={["), text.indexOf("]}") + 2);

describe("slide actions on the entry", () => {
  test("move keeps the formatting and the comment in place", () => {
    const r = run({ kind: "move", from: 3, to: 0 });
    expect(arrayOf(r.files!["main.tsx"]!)).toBe("slides={[\n        Closing,\n        // the agenda, short\n        Intro,\n        agenda,\n        Figures,\n      ]}");
    expect(r.focus).toBe(0);
    // Nothing outside the array changed.
    expect(r.files!["main.tsx"]!.replace(arrayOf(r.files!["main.tsx"]!), "")).toBe(ENTRY.replace(arrayOf(ENTRY), ""));
  });

  test("skip wraps the item, show unwraps it", () => {
    const skipped = run({ kind: "skip", index: 1, skip: true });
    expect(arrayOf(skipped.files!["main.tsx"]!)).toContain("        { slide: agenda, skip: true },\n");
    expect(skippedInEntry(skipped.files!["main.tsx"]!)).toEqual([false, true, false, false]);
    const shown = run({ kind: "skip", index: 1, skip: false }, skipped.files!);
    expect(shown.files!["main.tsx"]).toBe(ENTRY);
  });

  test("delete removes the item and its import, and keeps the slide's file", () => {
    const r = run({ kind: "delete", index: 3 });
    const e = r.files!["main.tsx"]!;
    expect(arrayOf(e)).toBe("slides={[\n        Intro,\n        // the agenda, short\n        agenda,\n        Figures,\n      ]}");
    expect(e).not.toContain("04-closing");
    expect(r.files!["slides/04-closing.tsx"]).toBeDefined();
    expect(r.focus).toBe(2);
  });

  test("deleting the first item leaves the comment that belongs to the next", () => {
    const r = run({ kind: "delete", index: 0 });
    expect(arrayOf(r.files!["main.tsx"]!)).toBe("slides={[\n        // the agenda, short\n        agenda,\n        Figures,\n        Closing,\n      ]}");
  });

  test("an import still used elsewhere in the entry stays", () => {
    const files = { ...FILES, "main.tsx": ENTRY.replace('title="Deck"', 'title="Deck" persistent={[Intro]}') };
    const r = run({ kind: "delete", index: 0 }, files);
    expect(r.files!["main.tsx"]).toContain('import Intro from "./slides/01-intro";');
  });

  test("duplicate copies the file next to it with a free name and imports it the same way", () => {
    const r = run({ kind: "duplicate", index: 1 });
    expect(r.files!["slides/02-agenda-copy.mdx"]).toBe("# Agenda\n");
    const e = r.files!["main.tsx"]!;
    expect(e).toContain('import * as agenda from "./slides/02-agenda.mdx";\nimport * as agendaCopy from "./slides/02-agenda-copy.mdx";\n');
    expect(arrayOf(e)).toContain("        agenda,\n        agendaCopy,\n        Figures,");
    expect(r.focus).toBe(2);
    // Again: the names move on instead of colliding.
    const again = run({ kind: "duplicate", index: 1 }, r.files!, [...SLIDE_FILES.slice(0, 2), "slides/02-agenda-copy.mdx", ...SLIDE_FILES.slice(2)]);
    expect(again.files!["slides/02-agenda-copy-2.mdx"]).toBe("# Agenda\n");
    expect(again.files!["main.tsx"]).toContain('import * as agendaCopy2 from "./slides/02-agenda-copy-2.mdx";');
  });

  test("duplicate keeps a default or a named import's form and a skipped slide stays skipped", () => {
    const named = run({ kind: "duplicate", index: 2 });
    expect(named.files!["main.tsx"]).toContain('import { Numbers as FiguresCopy } from "./slides/03-numbers-copy";');
    const files = run({ kind: "skip", index: 3, skip: true }).files!;
    const dup = run({ kind: "duplicate", index: 3 }, files);
    expect(dup.files!["main.tsx"]).toContain('import ClosingCopy from "./slides/04-closing-copy";');
    expect(arrayOf(dup.files!["main.tsx"]!)).toContain("{ slide: Closing, skip: true },\n        { slide: ClosingCopy, skip: true },");
  });

  test("a one-line array keeps its style", () => {
    const files = { ...FILES, "main.tsx": ENTRY.replace(/slides=\{\[[\s\S]*?\]\}/, "slides={[Intro, agenda, Figures, Closing]}") };
    expect(arrayOf(run({ kind: "duplicate", index: 0 }, files).files!["main.tsx"]!)).toBe("slides={[Intro, IntroCopy, agenda, Figures, Closing]}");
    expect(arrayOf(run({ kind: "delete", index: 3 }, files).files!["main.tsx"]!)).toBe("slides={[Intro, agenda, Figures]}");
    expect(arrayOf(run({ kind: "move", from: 0, to: 1 }, files).files!["main.tsx"]!)).toBe("slides={[agenda, Intro, Figures, Closing]}");
  });

  test("slides the entry does not name plainly are refused", () => {
    const files = { ...FILES, "main.tsx": ENTRY.replace("Figures,\n", "<Section title=\"x\" />,\n") };
    expect(slideActionable(files["main.tsx"]!, 4)).toEqual([true, true, false, true]);
    expect(run({ kind: "delete", index: 2 }, files, [SLIDE_FILES[0]!, SLIDE_FILES[1]!, null, SLIDE_FILES[3]!]).refused).toBe("code");
    expect(run({ kind: "duplicate", index: 2 }, files, [SLIDE_FILES[0]!, SLIDE_FILES[1]!, null, SLIDE_FILES[3]!]).refused).toBe("code");
  });

  test("a list that changed since it was shown is refused", () => {
    expect(run({ kind: "delete", index: 0 }, FILES, SLIDE_FILES.slice(0, 3)).refused).toBe("stale");
    expect(slideActionable(ENTRY, 3)).toEqual([false, false, false]);
  });
});
