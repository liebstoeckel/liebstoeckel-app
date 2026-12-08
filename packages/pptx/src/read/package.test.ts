import { describe, expect, test } from "bun:test";
import { writeZip } from "../zip";
import { writePptx } from "../write/deck";
import { sampleModel } from "../fixtures/model";
import { openPackage, PptxError, safeHref } from "./package";
import { readPptx } from "./deck";
import { openZip } from "../zip";

const enc = new TextEncoder();
const dec = new TextDecoder();
const zipOf = (files: Record<string, string | Uint8Array>) => writeZip(Object.entries(files).map(([name, d]) => ({ name, data: typeof d === "string" ? enc.encode(d) : d })));
const TYPES = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>';
const rels = (...r: string[]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join("")}</Relationships>`;

/** The sample deck's file with some parts replaced. */
function sampleWith(change: (files: Map<string, Uint8Array>) => void): Uint8Array {
  const z = openZip(writePptx(sampleModel()).bytes);
  const files = new Map(z.names.map((n) => [n, z.read(n)]));
  change(files);
  return writeZip([...files].map(([name, data]) => ({ name, data })));
}
const edit = (files: Map<string, Uint8Array>, part: string, f: (s: string) => string) => files.set(part, enc.encode(f(dec.decode(files.get(part)!))));

describe("the package reader", () => {
  test("never follows an outside relationship, and keeps it as written", () => {
    const pkg = openPackage(zipOf({ "[Content_Types].xml": TYPES, "_rels/.rels": rels('<Relationship Id="rId1" Type="t" Target="file:///etc/passwd" TargetMode="External"/>', '<Relationship Id="rId2" Type="t" Target="\\\\server\\share\\x.png" TargetMode="External"/>') }));
    expect(pkg.rootRels()).toEqual([
      { id: "rId1", type: "t", part: null, external: "file:///etc/passwd" },
      { id: "rId2", type: "t", part: null, external: "\\\\server\\share\\x.png" },
    ]);
  });

  test("normalises targets and refuses ones that leave the package", () => {
    const pkg = openPackage(
      zipOf({
        "[Content_Types].xml": TYPES,
        "ppt/a.xml": "<a/>",
        "ppt/slides/s.xml": "<s/>",
        "ppt/slides/_rels/s.xml.rels": rels('<Relationship Id="rId1" Type="t" Target="../a.xml"/>', '<Relationship Id="rId2" Type="t" Target="../../../../etc/passwd"/>', '<Relationship Id="rId3" Type="t" Target="/ppt/a.xml"/>', '<Relationship Id="rId4" Type="t" Target="http://example.com/x"/>', '<Relationship Id="rId5" Type="t" Target="..%2f..%2fx"/>'),
      }),
    );
    expect(pkg.rels("ppt/slides/s.xml").map((r) => r.part)).toEqual(["ppt/a.xml", null, "ppt/a.xml", null, null]);
  });

  test("refuses macros and ActiveX", () => {
    for (const ct of ["application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml", "application/vnd.ms-office.vbaProject", "application/vnd.ms-office.activeX+xml"]) {
      const types = TYPES.replace("</Types>", `<Override PartName="/ppt/x.bin" ContentType="${ct}"/></Types>`);
      expect(() => openPackage(zipOf({ "[Content_Types].xml": types }))).toThrow(PptxError);
    }
  });

  test("refuses a part with a document type declaration", () => {
    const bad = sampleWith((f) => edit(f, "ppt/slides/slide1.xml", (s) => s.replace("<p:sld ", '<!DOCTYPE p:sld [<!ENTITY x SYSTEM "file:///etc/passwd">]><p:sld ')));
    expect(() => readPptx(bad)).toThrow(/document type/);
  });

  test("a zip bomb in a part fails the read, not the machine", () => {
    const bomb = sampleWith((f) => f.set("ppt/slides/slide1.xml", new Uint8Array(64 << 20)));
    expect(() => readPptx(bomb, { limits: { entries: 10_000, part: 8 << 20, total: 64 << 20, ratio: 200 } })).toThrow(PptxError);
  });

  test("keeps only web and mail links", () => {
    expect(safeHref("https://liebstoeckel.app")).toBe("https://liebstoeckel.app");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "\\\\server\\x", "data:text/html,x", "ms-word:ofe|u|x", "https://x y"]) expect(safeHref(bad)).toBeNull();
    const file = sampleWith((f) => {
      const rel = "ppt/slides/_rels/slide6.xml.rels";
      edit(f, rel, (s) => s.replace("https://liebstoeckel.app", "javascript:alert(1)"));
    });
    const { deck, report } = readPptx(file);
    const runs = deck.slides[5]!.items.flatMap((i) => (i.kind === "text" ? i.paragraphs.flatMap((p) => p.runs) : []));
    // The words stay, as plain text merged with their neighbours; the link is gone.
    expect(runs.some((r) => r.text.includes("a link") && r.marks.href === undefined)).toBe(true);
    expect(runs.some((r) => r.marks.href?.startsWith("javascript"))).toBe(false);
    expect(report.notes.some((n) => /link/.test(n))).toBe(true);
  });

  test("not a presentation", () => {
    expect(() => readPptx(zipOf({ "[Content_Types].xml": TYPES, "_rels/.rels": rels() }))).toThrow(/not a presentation/);
    expect(() => readPptx(enc.encode("nope"))).toThrow(PptxError);
  });
});
