import { describe, expect, test } from "bun:test";
import { parseRich } from "@liebstoeckel/components/markup";
import type { CharMarks, Paragraph } from "../model";
import { markupOf } from "./source";

type Run = Paragraph["runs"][number];
const para = (...runs: Run[]): Paragraph => ({ level: 0, runs });
const run = (text: string, marks: Run["marks"] = {}): Run => ({ text, marks });

/** The paragraph read back from its markup, a character at a time with the marks that
 *  show on it (white space shows no bold, italic or strike). */
function shown(runs: ReadonlyArray<{ text: string; marks: CharMarks }>): string[] {
  return runs.flatMap((r) => [...r.text].map((c) => (/\s/.test(c) ? c : `${c}${(["bold", "italic", "strike", "underline"] as const).filter((m) => r.marks[m]).join("+")}`)));
}

function roundTrips(p: Paragraph): string {
  const md = markupOf(p);
  expect(shown(parseRich(md))).toEqual(shown(p.runs));
  return md;
}

describe("runs as markup, read back as they were", () => {
  test("a run of white space alone loses its emphasis, not its place", () => {
    // A bold tab and a bold space: their stars would stay on the slide as text.
    expect(roundTrips(para(run("\t", { bold: true })))).toBe("\t");
    expect(roundTrips(para(run("Siu", {}), run("   ", { bold: true }), run("20", {})))).toBe("Siu   20");
    expect(roundTrips(para(run(" ", { italic: true, tone: "viz-1" }), run("Positioning", { bold: true, tone: "viz-1" })))).toBe("[ **Positioning**]{tone=viz-1}");
  });

  test("spaces at the edges of marked words keep the words' other marks", () => {
    expect(roundTrips(para(run("theory", { underline: true, step: -2 }), run(":", { step: -2 }), run(" ", { bold: true, step: -2 }), run("Meaning", { step: -2 })))).toBe("[theory]{u step=-2}[: Meaning]{step=-2}");
    expect(roundTrips(para(run("Fed PKI ", { bold: true, italic: true }), run(" ", { bold: true }), run("next")))).toBe("***Fed PKI***  next");
  });

  test("literal stars in marked words are escaped and read back", () => {
    expect(roundTrips(para(run("What They Service**", { bold: true, italic: true, step: -1 })))).toBe("[***What They Service\\*\\****]{step=-1}");
    expect(roundTrips(para(run("Password Entropy (Copied From Bill Burr)*", { bold: true, italic: true })))).toBe("***Password Entropy (Copied From Bill Burr)\\****");
    expect(roundTrips(para(run("** Codified in NIST", { bold: true })))).toBe("**\\*\\* Codified in NIST**");
    expect(roundTrips(para(run("5 * 3 [x] ~~ \\")))).toBe("5 \\* 3 \\[x\\] \\~\\~ \\\\");
  });
});
