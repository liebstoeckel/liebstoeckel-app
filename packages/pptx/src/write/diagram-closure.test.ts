import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { keptFiles, readKept } from "../carried";
import { sampleModel } from "../fixtures/model";
import type { CarriedFile, CarriedItem, DeckModel } from "../model";
import { REL, relsPartOf, resolveTarget } from "../opc";
import { readPptx } from "../read";
import { openZip } from "../zip";
import { renumberDrawingRef, writePptx } from "./deck";

// A SmartArt graphic reaches the drawing that caches its shapes through its data part, by a
// plain `relId` naming a relationship of the slide. The graphic here is written for the test
// from the standard's elements; nothing in it comes from an Office file.

const DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
const DSP = "http://schemas.microsoft.com/office/drawing/2008/diagram";
const DRAWING_REL = "http://schemas.microsoft.com/office/2007/relationships/diagramDrawing";
const enc = new TextEncoder();
const dec = new TextDecoder();

const file = (name: string, type: string, xml: string): CarriedFile => ({ name, contentType: `application/vnd.openxmlformats-officedocument.drawingml.${type}+xml`, data: enc.encode(xml), rels: [] });

function smartArt(): CarriedItem {
  const data = file("ppt/diagrams/data1.xml", "diagramData", `<dgm:dataModel xmlns:dgm="${DGM}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst><dgm:pt modelId="1" type="doc"/></dgm:ptLst><dgm:cxnLst/><dgm:extLst><a:ext uri="${DSP}"><dsp:dataModelExt xmlns:dsp="${DSP}" relId="rId9" minVer="${DGM}"/></a:ext></dgm:extLst></dgm:dataModel>`);
  const layout = file("ppt/diagrams/layout1.xml", "diagramLayout", `<dgm:layoutDef xmlns:dgm="${DGM}" uniqueId="urn:example:layout"/>`);
  const drawing = file("ppt/diagrams/drawing1.xml", "diagramDrawing", `<dsp:drawing xmlns:dsp="${DSP}"><dsp:spTree/></dsp:drawing>`);
  return {
    kind: "carried",
    id: "layer.d",
    frame: { x: 952500, y: 952500, w: 3810000, h: 1905000 },
    picture: null,
    why: "an object the core does not draw (diagram)",
    part: {
      xml: `<p:graphicFrame xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:nvGraphicFramePr><p:cNvPr id="5" name="Diagram"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="952500" y="952500"/><a:ext cx="3810000" cy="1905000"/></p:xfrm><a:graphic><a:graphicData uri="${DGM}"><dgm:relIds xmlns:dgm="${DGM}" r:dm="rId7" r:lo="rId8"/></a:graphicData></a:graphic></p:graphicFrame>`,
      rels: [
        { id: "rId7", type: REL.diagramData, target: { part: data } },
        { id: "rId8", type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramLayout", target: { part: layout } },
        { id: "rId9", type: DRAWING_REL, target: { part: drawing } },
      ],
    },
  };
}

/** Every slide's diagram data in a written file, followed to the drawing its `relId` names. */
function drawingsReached(bytes: Uint8Array): string[] {
  const zip = openZip(bytes);
  const text = (n: string) => dec.decode(zip.read(n)!);
  const out: string[] = [];
  for (const slide of zip.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))) {
    const relsName = relsPartOf(slide);
    if (!zip.names.includes(relsName)) continue;
    const rels = [...text(relsName).matchAll(/<Relationship Id="([^"]+)" Type="([^"]+)" Target="([^"]+)"/g)].map((m) => ({ id: m[1]!, type: m[2]!, part: resolveTarget(slide, m[3]!) }));
    for (const r of rels.filter((x) => x.type === REL.diagramData)) {
      const relId = /dataModelExt\b[^>]*\srelId="([^"]+)"/.exec(text(r.part!))?.[1];
      const to = rels.find((x) => x.id === relId);
      out.push(to?.type === DRAWING_REL && to.part && zip.names.includes(to.part) ? text(to.part) : "(none)");
    }
  }
  return out;
}

describe("a carried SmartArt graphic keeps the drawing its data names", () => {
  const withDiagram = (): DeckModel => {
    const model = sampleModel();
    model.slides[1]!.items.push(smartArt());
    return model;
  };

  test("written, the data part names the drawing by the slide's new relationship id", () => {
    const drawings = drawingsReached(writePptx(withDiagram()).bytes);
    expect(drawings).toHaveLength(1);
    expect(drawings[0]).toContain("<dsp:drawing");
  });

  test("read back, the carried part holds the drawing, and written again it still reaches it", () => {
    const first = writePptx(withDiagram()).bytes;
    const read = readPptx(first);
    const carried = read.deck.slides.flatMap((s) => s.items.filter((i): i is CarriedItem => i.kind === "carried" && !!i.part?.xml.includes(DGM)));
    expect(carried).toHaveLength(1);
    expect(carried[0]!.part!.rels.map((r) => r.type).sort()).toEqual([DRAWING_REL, REL.diagramData, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramLayout"].sort());
    const again = drawingsReached(writePptx(read.deck).bytes);
    expect(again).toHaveLength(1);
    expect(again[0]).toContain("<dsp:drawing");
  });

  test("kept in a deck folder and read back, it still goes out with its drawing", () => {
    const root = mkdtempSync(join(tmpdir(), "lst-diagram-"));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    const read = readPptx(writePptx(withDiagram()).bytes);
    const slide = read.deck.slides.find((s) => s.items.some((i) => i.kind === "carried" && !!i.part?.xml.includes(DGM)))!;
    const item = slide.items.find((i): i is CarriedItem => i.kind === "carried" && !!i.part?.xml.includes(DGM))!;
    for (const [path, text] of Object.entries(keptFiles("02-probe", "layer.d", item.part!, { why: item.why, frame: item.frame }))) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const kept = readKept(root, "02-probe", "layer.d")!;
    const model = sampleModel();
    model.slides[1]!.items.push({ ...item, part: kept.part });
    const drawings = drawingsReached(writePptx(model).bytes);
    expect(drawings).toHaveLength(1);
    expect(drawings[0]).toContain("<dsp:drawing");
  });

  test("only the dataModelExt's relId is renamed", () => {
    const xml = '<d:x relId="rId2"/><dsp:dataModelExt xmlns:dsp="x" relId="rId2" minVer="y"/>';
    expect(renumberDrawingRef(xml, new Map([["rId2", "rId5"]]))).toBe('<d:x relId="rId2"/><dsp:dataModelExt xmlns:dsp="x" relId="rId5" minVer="y"/>');
  });
});
