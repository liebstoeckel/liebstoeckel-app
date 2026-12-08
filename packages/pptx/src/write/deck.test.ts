import { describe, expect, test } from "bun:test";
import type { CarriedItem, DeckModel } from "../model";
import { sampleModel, BRAND, PNG, PNG2 } from "../fixtures/model";
import { openZip, writeZip } from "../zip";
import { readPptx } from "../read/deck";
import { openPackage } from "../read/package";
import { attr, kid, kids, parseXml, path } from "../xml";
import { CT, REL } from "../opc";
import { renumber, writePptx } from "./deck";

const dec = new TextDecoder();
const enc = new TextEncoder();

function files(bytes: Uint8Array): Map<string, Uint8Array> {
  const z = openZip(bytes);
  return new Map(z.names.map((n) => [n, z.read(n)]));
}
const xmlOf = (f: Map<string, Uint8Array>, part: string) => parseXml(dec.decode(f.get(part)!));
const rezip = (f: Map<string, Uint8Array>) => writeZip([...f].map(([name, data]) => ({ name, data })));
const edit = (f: Map<string, Uint8Array>, part: string, change: (s: string) => string) => {
  const before = dec.decode(f.get(part)!);
  const after = change(before);
  if (after === before) throw new Error(`the edit of ${part} changed nothing`);
  f.set(part, enc.encode(after));
};

describe("the writer", () => {
  test("the model comes back from its file unchanged", () => {
    const model = sampleModel();
    const { deck, report } = readPptx(writePptx(model).bytes);
    expect(deck).toEqual(model);
    expect(report.notes).toEqual([]);
    expect(report.slides.every((s) => s.match.via === "tag" && !s.match.conflict)).toBe(true);
  });

  test("writes the same bytes for the same deck", () => {
    expect(writePptx(sampleModel()).bytes).toEqual(writePptx(sampleModel()).bytes);
  });

  test("every relationship resolves, every part has a content type and is reached", () => {
    const bytes = writePptx(sampleModel()).bytes;
    const pkg = openPackage(bytes);
    const reached = new Set<string>();
    const walk = (rels: ReturnType<typeof pkg.rels>) => {
      for (const r of rels) {
        if (r.external !== null) {
          expect(r.type).toBe(REL.hyperlink);
          continue;
        }
        expect(r.part).not.toBeNull();
        expect(pkg.has(r.part!)).toBe(true);
        if (reached.has(r.part!)) continue;
        reached.add(r.part!);
        walk(pkg.rels(r.part!));
      }
    };
    walk(pkg.rootRels());
    const parts = pkg.names.filter((n) => !n.includes("_rels/"));
    for (const p of parts) {
      expect(pkg.contentType(p)).not.toBeNull();
      expect(reached.has(p)).toBe(true);
    }
    // Every XML part parses, and every r:id an XML part uses is one of its relationships.
    for (const p of parts.filter((n) => n.endsWith(".xml"))) {
      const { src } = pkg.xml(p);
      const ids = new Set(pkg.rels(p).map((r) => r.id));
      for (const m of src.matchAll(/\sr:(?:id|embed|link|pict)="([^"]+)"/g)) expect(ids.has(m[1]!)).toBe(true);
    }
    expect(pkg.contentType("ppt/presentation.xml")).toBe(CT.presentation);
  });

  test("one master, one layout per layout, placeholders named after the parts", () => {
    const model = sampleModel();
    const f = files(writePptx(model).bytes);
    expect([...f.keys()].filter((n) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(n))).toEqual(["ppt/slideMasters/slideMaster1.xml"]);
    const layouts = [...f.keys()].filter((n) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(n));
    expect(layouts.length).toBe(model.layouts.length + 1);
    const bullets = layouts.map((n) => xmlOf(f, n)).find((x) => attr(kid(x, "p:cSld"), "name") === "BulletsSlide")!;
    const names = kids(path(bullets, "p:cSld", "p:spTree"), "p:sp").map((sp) => attr(path(sp, "p:nvSpPr", "p:cNvPr"), "name"));
    expect(names).toEqual(["kicker", "title", "bullets"]);
    // The slide states its value and inherits the place: no xfrm where nothing is overridden.
    const s1 = xmlOf(f, "ppt/slides/slide1.xml");
    const sps = kids(path(s1, "p:cSld", "p:spTree"), "p:sp");
    expect(sps.map((sp) => attr(path(sp, "p:nvSpPr", "p:cNvPr"), "name"))).toEqual(["lst:01-title/kicker", "lst:01-title/title", "lst:01-title/subtitle"]);
    expect(sps.every((sp) => !path(sp, "p:spPr", "a:xfrm"))).toBe(true);
    expect(attr(path(sps[1]!, "p:nvSpPr", "p:nvPr", "p:ph"), "type")).toBe("ctrTitle");
  });

  test("the theme carries the brand's colours and fonts; the master its type scale", () => {
    const f = files(writePptx(sampleModel()).bytes);
    const theme = xmlOf(f, "ppt/theme/theme1.xml");
    const scheme = path(theme, "a:themeElements", "a:clrScheme")!;
    const slot = (n: string) => attr(path(scheme, n, "a:srgbClr"), "val");
    expect([slot("a:dk1"), slot("a:lt1"), slot("a:accent1"), slot("a:accent2"), slot("a:accent3")]).toEqual([BRAND.bg, BRAND.tones.text, BRAND.tones.primary, BRAND.tones.accent, BRAND.tones.accent2]);
    expect(attr(path(theme, "a:themeElements", "a:fontScheme", "a:majorFont", "a:latin"), "typeface")).toBe(BRAND.fonts.heading);
    const master = xmlOf(f, "ppt/slideMasters/slideMaster1.xml");
    expect(attr(path(master, "p:txStyles", "p:titleStyle", "a:lvl1pPr", "a:defRPr"), "sz")).toBe(String(BRAND.typeScale.title * 75));
    expect(attr(kid(master, "p:clrMap"), "bg1")).toBe("dk1");
    // The backdrop is the master's background, drawn once.
    expect(path(master, "p:cSld", "p:bg", "p:bgPr", "a:blipFill")).toBeDefined();
    // Text in a slotted tone is the theme's colour, so a theme change reaches it.
    const quote = dec.decode(f.get("ppt/slides/slide8.xml")!);
    expect(quote).toContain('<a:schemeClr val="accent1"/>');
  });

  test("ids ride along four ways; sections and hidden slides are the file's own", () => {
    const f = files(writePptx(sampleModel()).bytes);
    const s3 = xmlOf(f, "ppt/slides/slide3.xml");
    expect(attr(s3, "show")).toBe("0");
    expect(attr(kid(s3, "p:cSld"), "name")).toBe("lst:03-section");
    expect(dec.decode(f.get("ppt/tags/tag3.xml")!)).toContain('name="LST_SLIDE_ID" val="03-section"');
    const manifest = xmlOf(f, "customXml/item1.xml");
    expect(manifest.name).toBe("lst:deck");
    expect(kids(manifest, "lst:slide").map((s) => attr(s, "id"))).toEqual(sampleModel().slides.map((s) => s.id));
    const pres = dec.decode(f.get("ppt/presentation.xml")!);
    expect(pres).toContain('<p14:section name="Numbers"');
  });
});

describe("ids through edits in another application", () => {
  test("a lost carrier is made up by the others; a copied slide is new", () => {
    const f = files(writePptx(sampleModel()).bytes);
    // Slide 2 loses its tag list and its name; slide 4 loses its shape names.
    edit(f, "ppt/slides/slide2.xml", (s) => s.replace(/<p:custDataLst>.*?<\/p:custDataLst>/, "").replace('name="lst:02-bullets"', 'name=""'));
    edit(f, "ppt/slides/slide4.xml", (s) => s.replace(/name="lst:04-chart\/[^"]*"/g, 'name="Shape"'));
    // Slide 7 becomes a copy of slide 1 (same tag, same names).
    f.set("ppt/slides/slide7.xml", f.get("ppt/slides/slide1.xml")!);
    f.set("ppt/slides/_rels/slide7.xml.rels", f.get("ppt/slides/_rels/slide1.xml.rels")!);
    const { deck, report } = readPptx(rezip(f));
    expect(report.slides[1]!.match).toEqual({ id: "02-bullets", via: "manifest" });
    expect(report.slides[3]!.items.map((i) => [i.id, i.match.via])).toEqual([
      ["title", "manifest"],
      ["chart", "manifest"],
      ["insight", "manifest"],
    ]);
    expect(report.slides[6]!.match).toEqual({ id: null, via: null, duplicate: "01-title" });
    expect(deck.slides[6]!.id).toBe("new-1");
  });

  test("a new shape without ids is a new item; a moved one keeps its id", () => {
    const f = files(writePptx(sampleModel()).bytes);
    edit(f, "ppt/slides/slide6.xml", (s) =>
      s
        .replace(/(name="lst:06-free\/layer.e1"[\s\S]*?<a:off x=")(\d+)/, (_m, head: string, x: string) => `${head}${Number(x) + 127000}`)
        .replace("</p:spTree>", '<p:sp><p:nvSpPr><p:cNvPr id="900" name="Star"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp></p:spTree>'),
    );
    const { deck } = readPptx(rezip(f));
    const model = sampleModel();
    const items = deck.slides[5]!.items;
    const e1 = items.find((i) => i.id === "layer.e1")!;
    expect(e1.frame.x).toBe(model.slides[5]!.items.find((i) => i.id === "layer.e1")!.frame.x + 127000);
    expect(items.at(-1)).toMatchObject({ id: "layer.n1", kind: "shape", shape: "rect", fill: { rgb: "FF0000" } });
    expect(items.length).toBe(model.slides[5]!.items.length + 1);
  });
});

describe("carried parts", () => {
  const foreign = (): CarriedItem => ({
    kind: "carried",
    id: "layer.x",
    frame: { x: 0, y: 0, w: 952500, h: 952500 },
    picture: null,
    why: "an object the core does not draw",
    part: {
      xml: '<p:graphicFrame xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:nvGraphicFramePr><p:cNvPr id="77" name="Diagram"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></p:xfrm><a:graphic><a:graphicData uri="urn:example:diagram"><t:ref xmlns:t="urn:example:diagram" rel:dm="rId7" rel:lo="rId8" other="rId7"/></a:graphicData></a:graphic></p:graphicFrame>',
      rels: [
        { id: "rId7", type: "urn:example:data", target: { part: { name: "ppt/diagrams/data1.xml", contentType: "application/vnd.example.data+xml", data: enc.encode("<d/>"), rels: [{ id: "rId1", type: REL.image, target: { part: { name: "ppt/media/image9.png", contentType: "image/png", data: PNG2.data, rels: [] } } }] } } },
        { id: "rId8", type: "urn:example:layout", target: { external: "https://example.com/layout" } },
      ],
    },
  });

  test("an element with its closure comes back with its parts, ids renumbered", () => {
    const model: DeckModel = sampleModel();
    model.slides[5]!.items.push(foreign());
    const first = readPptx(writePptx(model).bytes).deck;
    const back = first.slides[5]!.items.find((i) => i.id === "layer.x") as CarriedItem;
    expect(back.kind).toBe("carried");
    const [dm, lo] = back.part!.rels;
    expect(back.part!.xml).toContain(`rel:dm="${dm!.id}"`);
    expect(back.part!.xml).toContain(`rel:lo="${lo!.id}"`);
    expect(back.part!.xml).toContain('other="rId7"');
    expect(lo!.target).toEqual({ external: "https://example.com/layout" });
    const data = (dm!.target as { part: { data: Uint8Array; rels: Array<{ target: unknown }> } }).part;
    expect(dec.decode(data.data)).toBe("<d/>");
    expect((data.rels[0]!.target as { part: { data: Uint8Array } }).part.data).toEqual(PNG2.data);
    // A second round trip is the identity.
    expect(readPptx(writePptx(first).bytes).deck).toEqual(first);
  });

  test("slide-level XML is carried in place, and a carried slide keeps its source in the manifest", () => {
    const model = sampleModel();
    model.slides[0]!.slideXml = { transition: { xml: '<p:transition xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" spd="slow"><p:wipe dir="r"/></p:transition>', rels: [] } };
    const { deck } = readPptx(writePptx(model).bytes);
    expect(deck.slides[0]!.slideXml?.transition?.xml).toContain("<p:wipe dir=\"r\"/>");
    expect(deck.slides[10]!.carried).toEqual(model.slides[10]!.carried!);
    expect(deck.slides[10]!.carried!.picture).toEqual(PNG);
  });

  test("renumbering touches only attributes in the relationships namespace", () => {
    const xml = '<x xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1" id="rId1"><y r:embed="rId2">rId1</y></x>';
    expect(renumber(xml, new Map([["rId1", "rId5"], ["rId2", "rId6"]]))).toBe('<x xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId5" id="rId1"><y r:embed="rId6">rId1</y></x>');
  });
});
