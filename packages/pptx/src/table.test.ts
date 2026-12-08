import { describe, expect, test } from "bun:test";
import { BRAND } from "./fixtures/model";
import { layerItems } from "./source/layer";
import { tableStyleIds, tableStyleXml } from "./table";
import { tableGraphicXml } from "./write/table";
import { readPptx } from "./read";
import { writePptx } from "./write/deck";
import type { DeckModel, TableItem } from "./model";
import { parseXml, kids, path } from "./xml";
import { openZip } from "./zip";

const ID = "{11111111-2222-4333-8444-555555555555}";
const tableOf = (v: Record<string, unknown>): TableItem => {
  const { items, problems } = layerItems("", [{ value: { id: "t", kind: "table", x: 0, y: 0, w: 600, ...v } }]);
  expect(problems).toEqual([]);
  return items[0] as TableItem;
};
const deckOf = (items: DeckModel["slides"][number]["items"], extra: Partial<DeckModel> = {}): DeckModel => ({ id: "d", title: "T", brand: BRAND, backdrop: { color: { rgb: BRAND.bg } }, layouts: [], sections: [], slides: [{ id: "s1", layout: null, parts: [], items, hidden: false, notes: "" }], ...extra });

describe("a table written as a native table", () => {
  test("every cell states its fill, its four lines and its words' look; no table style is named", () => {
    const t = tableOf({ header: true, head: "accent", band: "accent-soft", rows: [["A", "B"], [{ text: "wide", span: 2 }, null], ["1", "2"]] });
    const xml = tableGraphicXml(t.table, { brand: BRAND, link: () => "rId1" });
    const tbl = path(parseXml(xml.replace("<a:graphic>", '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">')), "a:graphicData", "a:tbl")!;
    expect(xml).not.toContain("tableStyleId");
    const cells = kids(tbl, "a:tr").flatMap((tr) => kids(tr, "a:tc"));
    expect(cells.length).toBe(6);
    for (const tc of cells) {
      const pr = path(tc, "a:tcPr")!;
      expect(kids(pr).map((k) => k.name).slice(0, 4)).toEqual(["a:lnL", "a:lnR", "a:lnT", "a:lnB"]);
    }
    expect(xml).toContain('gridSpan="2"');
    expect(xml).toContain('hMerge="1"');
  });

  test("a table read back from the file it was written to is the same table", () => {
    const t = tableOf({ header: true, head: "accent", stroke: "text", weight: "thin", tone: "muted", step: 1, align: "center", cols: [3, 1], heights: [1, 2], h: 120, rows: [["**Plan**", "Price"], [{ text: "[off]{tone=accent}", fill: "accent2-soft", align: "end" }, "~~9~~"]] });
    const back = readPptx(writePptx(deckOf([t])).bytes).deck.slides[0]!.items[0]!;
    expect(back.kind).toBe("table");
    expect(JSON.stringify(back)).toBe(JSON.stringify(t));
  });
});

describe("a file's own table styles", () => {
  const style = `<a:tblStyle xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" styleId="${ID}" styleName="Mine"><a:wholeTbl><a:tcStyle><a:tcBdr/></a:tcStyle></a:wholeTbl></a:tblStyle>`;

  test("only an a:tblStyle element standing on its own is kept", () => {
    expect(tableStyleXml(style)).toBe(style);
    for (const bad of [`<?xml version="1.0"?>${style}`, `<!DOCTYPE x>${style}`, style.replace("tblStyle ", "tblStyleX ").replace("</a:tblStyle>", "</a:tblStyleX>"), style.replace(ID, "x"), `${style}<a:tblStyle/>`, style.replace("</a:tblStyle>", ""), `<a:tblStyle xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" styleId="${ID}">${"x".repeat(300_000)}</a:tblStyle>`, 7, null])
      expect(tableStyleXml(bad)).toBeNull();
    expect(tableStyleIds(`<a:tblPr><a:tableStyleId>${ID}</a:tableStyleId></a:tblPr>`)).toEqual([ID]);
  });

  test("they are written into the file's table styles beside the default's name", () => {
    const bytes = writePptx(deckOf([], { tableStyles: [style, "<script/>"] })).bytes;
    const pkgXml = readTableStyles(bytes);
    expect(pkgXml).toContain(`styleId="${ID}"`);
    expect(pkgXml).not.toContain("script");
  });
});

function readTableStyles(bytes: Uint8Array): string {
  return new TextDecoder().decode(openZip(bytes).read("ppt/tableStyles.xml"));
}
