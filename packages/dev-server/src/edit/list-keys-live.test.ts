// A list key pressed in one editor while another editor types in the same bullet, merged
// the way the live document merges them: both changes made on their own copy of the
// file, then exchanged. The slide's file stays code the layout reads, and the other
// editor's words stay inside the text they typed them into.

import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { layoutElement, layoutStrings } from "./rich";
import type { EditTarget, PlanContext } from "./plan";
import type { ListKey } from "./model";
import { planCommit } from "./page-ops";
import { applySplices, minimalSplice, type Splice } from "./splice";

const FILE = "slides/02-next-steps.tsx";
const SRC = `import { BulletsSlide } from "@liebstoeckel/components";

export default function NextSteps() {
  return (
    <BulletsSlide
      title="Next steps"
      bullets={[
        "Hire four riders",
        "Open the north depot",
        "Train the dispatch team",
        { text: "Launch in May", detail: "Two districts first" },
      ]}
    />
  );
}
`;

const ctx = (src: string): PlanContext => ({ read: (f) => (f === FILE ? src : null), slide: { file: FILE, uses: [] } });
const rich = (original: string): EditTarget => ({ kind: "rich", original, nth: 0, of: 1 });

/** What the layout reads from the file, by path; null when the file is no layout any more. */
function values(src: string): Record<string, string> | null {
  const found = layoutElement(FILE, src);
  return found ? Object.fromEntries(layoutStrings(src, found).map((s) => [s.path, s.value])) : null;
}

/** Splices applied to a live text as the dashboard applies them: from the end, each a
 *  delete and an insert, in one transaction. */
function applyTo(text: Y.Text, splices: readonly Splice[]): void {
  text.doc!.transact(() => {
    for (const s of [...splices].sort((a, b) => b.from - a.from)) {
      expect(text.toString().slice(s.from, s.to)).toBe(s.expect);
      if (s.to > s.from) text.delete(s.from, s.to - s.from);
      if (s.insert) text.insert(s.from, s.insert);
    }
  });
}

/** Two editors on one file: A's splices and B's insertion made at once, then merged. */
function merged(a: readonly Splice[], b: { at: number; insert: string }): string {
  const docA = new Y.Doc();
  docA.getText("f").insert(0, SRC);
  const docB = new Y.Doc();
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
  applyTo(docA.getText("f"), a);
  docB.getText("f").insert(b.at, b.insert);
  const fromA = Y.encodeStateAsUpdate(docA, Y.encodeStateVector(docB));
  const fromB = Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA));
  Y.applyUpdate(docA, fromB);
  Y.applyUpdate(docB, fromA);
  expect(docA.getText("f").toString()).toBe(docB.getText("f").toString());
  return docA.getText("f").toString();
}

/** A's save of `original` typed to `now` with a list key, planned on the file as A has it. */
function keyed(original: string, now: string, key: ListKey, at: number): Splice[] {
  const plan = planCommit(ctx(SRC), { changes: [{ target: rich(original), now }], list: { key, at } });
  if (!plan.ok || !plan.list?.done) throw new Error(`not planned: ${JSON.stringify(plan)}`);
  return plan.splices;
}

/** Where B's caret is: the start (or the end) of a text as the file writes it. */
const startOf = (text: string) => SRC.indexOf(`"${text}"`) + 1;
const endOf = (text: string) => startOf(text) + text.length;

describe("a list key while another editor types in the same bullet", () => {
  test("Tab: the bullet becomes the line under the one above, with the other editor's words in it", () => {
    const a = keyed("Train the dispatch team", "Train the dispatch team XY0", "indent", 27);
    const out = merged(a, { at: startOf("Train the dispatch team"), insert: "Bt0 " });
    expect(values(out)).toMatchObject({ "bullets.1": "Open the north depot", "bullets.1.detail": "Bt0 Train the dispatch team XY0", "bullets.2": "Launch in May" });
    expect(out).toContain(`{ text: "Open the north depot", detail: "Bt0 Train the dispatch team XY0" },`);
    // As one splice over both bullets, the same moment broke the file.
    const one = minimalSplice(0, SRC, (applySplices(SRC, a) as { text: string }).text)!;
    const broken = merged([one], { at: startOf("Train the dispatch team"), insert: "Bt0 " });
    expect(values(broken)?.["bullets.1.detail"]).not.toBe("Bt0 Train the dispatch team XY0");
  });
  test("Tab with the other editor typing at the end of the bullet above", () => {
    const a = keyed("Train the dispatch team", "Train the dispatch team", "indent", 0);
    const out = merged(a, { at: endOf("Open the north depot"), insert: " soon" });
    expect(values(out)).toMatchObject({ "bullets.1": "Open the north depot soon", "bullets.1.detail": "Train the dispatch team" });
  });
  test("Shift+Tab: the second line becomes a bullet, with the other editor's words in it", () => {
    const a = keyed("Two districts first", "Two districts first", "outdent", 0);
    const out = merged(a, { at: startOf("Two districts first"), insert: "Only " });
    expect(values(out)).toMatchObject({ "bullets.3": "Launch in May", "bullets.4": "Only Two districts first" });
  });
  test("Backspace at a bullet's start: it joins the one above, with the other editor's words in it", () => {
    const a = keyed("Train the dispatch team", "Train the dispatch team", "join", 0);
    const out = merged(a, { at: startOf("Train the dispatch team"), insert: "and " });
    expect(values(out)?.["bullets.1"]).toContain("and Train the dispatch team");
    expect(values(out)?.["bullets.2"]).toBe("Launch in May");
  });
  test("Enter in the middle: two bullets, the other editor's words at the start of the first", () => {
    const a = keyed("Train the dispatch team", "Train the dispatch team", "split", 9);
    const out = merged(a, { at: startOf("Train the dispatch team"), insert: "Bt0 " });
    expect(values(out)).toMatchObject({ "bullets.2": "Bt0 Train the", "bullets.3": " dispatch team" });
  });
});
