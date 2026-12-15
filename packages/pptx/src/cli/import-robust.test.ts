// An import against the files a real presentation (or a hostile one) brings: slide links,
// a shape tree too large to read, an MDX slide rewritten as TSX, and a picture name the deck
// already uses.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { applyPlan, exportPptx, planFiles, planImport, PptxImportError } from ".";
import { readKept } from "../carried";
import { sampleModel, PNG } from "../fixtures/model";
import type { CarriedFile, CarriedRel, DeckModel, Item } from "../model";
import { readPptx } from "../read";
import { PptxError } from "../read/package";
import { SHAPES_MAX } from "../read/deck";
import { renderDeck } from "../spec";
import { stateHash } from "../state";
import { writePptx } from "../write/deck";
import { openZip, writeZip } from "../zip";

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lst-pptx-robust-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
const fresh = (name: string) => join(root, `${name}-${++n}`);
const enc = new TextEncoder();
const dec = new TextDecoder();

const INDEX = '<!doctype html><html><head><title>t</title></head><body data-brand="liebstoeckel"><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>';

function chartStubs(dir: string) {
  mkdirSync(join(dir, "charts"), { recursive: true });
  for (const c of ["BarChart", "HorizontalBarChart", "LineChart", "AreaChart", "DonutChart", "Sparkline"]) writeFileSync(join(dir, "charts", `${c}.tsx`), `export function ${c}() { return null; }\n`);
}

function writeDeck(dir: string, files: Record<string, string | Uint8Array>) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  if (!existsSync(join(dir, "index.html"))) writeFileSync(join(dir, "index.html"), INDEX);
  chartStubs(dir);
}

/** A file's parts with some replaced or added. */
function withParts(bytes: Uint8Array, edits: Record<string, (xml: string) => string>, added: Record<string, Uint8Array> = {}): Uint8Array {
  const zip = openZip(bytes);
  const out = zip.names.map((name) => ({ name, data: edits[name] ? enc.encode(edits[name]!(dec.decode(zip.read(name)))) : zip.read(name) }));
  for (const [name, data] of Object.entries(added)) out.push({ name, data });
  return writeZip(out);
}

/** A file without its deck manifest: a file from elsewhere. */
function stripManifest(bytes: Uint8Array): Uint8Array {
  const zip = openZip(bytes);
  return writeZip(zip.names.filter((x) => !x.startsWith("customXml/")).map((name) => ({ name, data: zip.read(name) })));
}

/** Every file under a folder, deck-relative with "/" as the plan writes it (on Windows too), with its bytes' hash. */
function tree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (abs: string) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const p = join(abs, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(relative(dir, p).split(sep).join("/"), stateHash(new Uint8Array(readFileSync(p))));
    }
  };
  walk(dir);
  return out;
}

const SLIDE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** An action button: a styled shape (kept with its XML) that jumps to another slide. */
const button = (id: number, rid: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Button ${id}"><a:hlinkClick r:id="${rid}" action="ppaction://hlinksldjump"/></p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="100000" y="100000"/><a:ext cx="900000" cy="400000"/></a:xfrm><a:prstGeom prst="actionButtonForwardNext"><a:avLst/></a:prstGeom></p:spPr><p:style><a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style></p:sp>`;

/** An agenda: a shape whose words link to other slides, one entry per link. */
const agenda = (id: number, rids: string[]) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Agenda"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1000000" y="1500000"/><a:ext cx="6000000" cy="2000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${rids.map((rid, k) => `<a:p><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="${rid}" action="ppaction://hlinksldjump"/></a:rPr><a:t>Part ${k + 1}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;

/** The sample file from elsewhere, its first slide with an action button to its last slide and
 *  an agenda linking to the second and the last. */
function linkedFile(): { bytes: Uint8Array; slides: string[] } {
  const bytes = stripManifest(writePptx(sampleModel()).bytes);
  const zip = openZip(bytes);
  const slides = zip.names.filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const last = slides[slides.length - 1]!.split("/").pop()!;
  const second = slides[1]!.split("/").pop()!;
  const out = withParts(bytes, {
    "ppt/slides/slide1.xml": (x) => x.replace("</p:spTree>", `${button(9001, "rIdJump")}${agenda(9002, ["rIdAg1", "rIdAg2"])}</p:spTree>`),
    "ppt/slides/_rels/slide1.xml.rels": (x) => x.replace("</Relationships>", `<Relationship Id="rIdJump" Type="${SLIDE}" Target="${last}"/><Relationship Id="rIdAg1" Type="${SLIDE}" Target="${second}"/><Relationship Id="rIdAg2" Type="${SLIDE}" Target="${last}"/></Relationships>`),
  });
  return { bytes: out, slides };
}

const sourceOf = (it: Item) => (it.kind === "carried" ? it.part : it.source);
const slideTargets = (rels: readonly CarriedRel[]) => rels.flatMap((r) => ("slide" in r.target ? [[r.id, r.target.slide]] : []));

describe("slide links", () => {
  test("an action button and an agenda link read as links to the slides, with no part of them taken along", () => {
    const { bytes } = linkedFile();
    const read = readPptx(bytes);
    const ids = read.deck.slides.map((s) => s.id);
    const first = read.deck.slides[0]!;
    const links = first.items.flatMap((it) => slideTargets(sourceOf(it)?.rels ?? []));
    expect(links).toContainEqual(["rIdJump", ids[ids.length - 1]!]);
    expect(links).toContainEqual(["rIdAg1", ids[1]!]);
    expect(links).toContainEqual(["rIdAg2", ids[ids.length - 1]!]);
    // Nothing of the linked slides (their layouts, the master, the theme) is carried along.
    const parts = first.items.flatMap((it) => (sourceOf(it)?.rels ?? []).flatMap((r) => ("part" in r.target ? [r.target.part.name] : [])));
    expect(parts.filter((p) => /slides\/|slideLayouts\/|slideMasters\/|theme\//.test(p))).toEqual([]);
  });

  test("a new deck keeps them as links to the slides it names, and its export points them at those slides", async () => {
    const { bytes } = linkedFile();
    const file = join(root, "linked.pptx");
    writeFileSync(file, bytes);
    const dir = fresh("linked");
    const plan = await planImport({ file, target: { kind: "new", dir, name: "linked" }, deckcraft: null });
    applyPlan(plan, dir);
    chartStubs(dir);
    writeFileSync(join(dir, "index.html"), INDEX);
    const ids = plan.slides.map((s) => s.id);
    const first = ids[0]!;
    // The kept button names the deck's id of the last slide (the import names new slides anew).
    const keptLinks = readdirSync(join(dir, ".liebstoeckel/pptx", first))
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => slideTargets(readKept(dir, first, f.replace(/\.json$/, ""))?.part.rels ?? []));
    expect(keptLinks).toContainEqual(["rIdJump", ids[ids.length - 1]!]);
    // The agenda's words have no slide links in the deck's text: the report says so, once.
    expect(plan.report.warnings.filter((w) => /a link to another slide in a text was left out/.test(w.message)).length).toBe(1);

    const out = await exportPptx({ dir, out: join(root, "linked-again.pptx"), renderer: null });
    const zip = openZip(out.bytes);
    const rels = dec.decode(zip.read("ppt/slides/_rels/slide1.xml.rels"));
    const xml = dec.decode(zip.read("ppt/slides/slide1.xml"));
    const jump = /<a:hlinkClick r:id="(rId\d+)" action="ppaction:\/\/hlinksldjump"\/>/.exec(xml);
    expect(jump).not.toBeNull();
    const rel = new RegExp(`<Relationship [^>]*Id="${jump![1]}"[^>]*/>`).exec(rels)![0];
    expect(rel).toContain(`Type="${SLIDE}"`);
    expect(rel).toContain(`Target="slide${ids.length}.xml"`);
    // And the file reads again.
    expect(readPptx(out.bytes).deck.slides.length).toBe(ids.length);
  });

  test("a link to a slide the deck no longer has is left out of the export, with its hyperlink", () => {
    const model = sampleModel();
    const xml = `<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ${NS}><p:nvSpPr><p:cNvPr id="5" name="b"><a:hlinkClick r:id="rId3" action="ppaction://hlinksldjump"/></p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="10" cy="10"/></a:xfrm><a:prstGeom prst="star5"><a:avLst/></a:prstGeom></p:spPr></p:sp>`;
    model.slides[1]!.items.push({ kind: "carried", id: "layer.b", frame: { x: 0, y: 0, w: 10, h: 10 }, picture: null, why: "a shape", part: { xml, rels: [{ id: "rId3", type: SLIDE, target: { slide: "gone" } }] } });
    model.slides[2]!.items.push({ kind: "carried", id: "layer.c", frame: { x: 0, y: 0, w: 10, h: 10 }, picture: null, why: "a shape", part: { xml, rels: [{ id: "rId3", type: SLIDE, target: { slide: model.slides[0]!.id } }] } });
    const zip = openZip(writePptx(model).bytes);
    const two = dec.decode(zip.read("ppt/slides/slide2.xml"));
    expect(two).toContain('name="b"');
    expect(two).not.toContain("hlinkClick");
    expect(dec.decode(zip.read("ppt/slides/_rels/slide2.xml.rels"))).not.toContain(`Type="${SLIDE}"`);
    const three = dec.decode(zip.read("ppt/slides/slide3.xml"));
    expect(three).toContain("hlinkClick");
    expect(dec.decode(zip.read("ppt/slides/_rels/slide3.xml.rels"))).toMatch(new RegExp(`Type="${SLIDE}" Target="slide1.xml"`));
  });

  test("parts that reach each other are carried once, and hash and group without end", () => {
    const a: CarriedFile = { name: "ppt/x/a.xml", contentType: "application/xml", data: enc.encode("<a/>"), rels: [] };
    const b: CarriedFile = { name: "ppt/x/b.xml", contentType: "application/xml", data: enc.encode("<b/>"), rels: [{ id: "rId1", type: "urn:x", target: { part: a } }] };
    a.rels.push({ id: "rId1", type: "urn:x", target: { part: b } });
    const item: Item = { kind: "carried", id: "layer.x", frame: { x: 0, y: 0, w: 1, h: 1 }, picture: null, why: "x", part: { xml: "<p:sp/>", rels: [{ id: "rId1", type: "urn:x", target: { part: a } }] } };
    expect(stateHash(item)).toMatch(/^[0-9a-f]{32}$/);
    const model: DeckModel = sampleModel();
    model.slides[1]!.items.push(item);
    // The writer gives each part one name, however often it is reached.
    const zip = openZip(writePptx(model).bytes);
    expect(zip.names.filter((x) => /^ppt\/x\/[^_]/.test(x)).length).toBe(2);
  });
});

describe("a hostile file", () => {
  test("a slide of 100,000 empty shapes is refused within the time a slide takes, with what to do", async () => {
    const bytes = withParts(writePptx(sampleModel()).bytes, { "ppt/slides/slide1.xml": (x) => x.replace("</p:spTree>", `${"<p:sp/>".repeat(100_000)}</p:spTree>`) });
    const t0 = performance.now();
    let error: unknown = null;
    try {
      readPptx(bytes);
    } catch (e) {
      error = e;
    }
    const ms = performance.now() - t0;
    expect(error).toBeInstanceOf(PptxError);
    expect((error as Error).message).toContain(`more than ${SHAPES_MAX} shapes`);
    expect((error as Error).message).toContain("ppt/slides/slide1.xml");
    expect(ms).toBeLessThan(2000);

    const file = join(root, "hostile.pptx");
    writeFileSync(file, bytes);
    const refused = await planImport({ file, target: { kind: "new", dir: fresh("hostile"), name: "hostile" }, deckcraft: null }).catch((e) => e);
    expect(refused).toBeInstanceOf(PptxImportError);
    expect((refused as PptxImportError).code).toBe("invalid_pptx");
    expect((refused as PptxImportError).hint).toContain("split the slide");
  });

  test("shapes in nested groups count too, and a slide at the cap still reads", () => {
    const group = (inner: string) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="2" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:grpSp>`;
    const over = withParts(writePptx(sampleModel()).bytes, { "ppt/slides/slide1.xml": (x) => x.replace("</p:spTree>", `${group(group("<p:sp/>".repeat(SHAPES_MAX)))}</p:spTree>`) });
    expect(() => readPptx(over)).toThrow(PptxError);
    const at = withParts(writePptx(sampleModel()).bytes, { "ppt/slides/slide1.xml": (x) => x.replace("</p:spTree>", `${"<p:sp/>".repeat(SHAPES_MAX - 50)}</p:spTree>`) });
    expect(readPptx(at).deck.slides.length).toBe(sampleModel().slides.length);
  });
});

describe("an update", () => {
  /** A deck exported, its second slide rewritten in MDX since. */
  async function mdxDeck() {
    const dir = fresh("mdx");
    const files = renderDeck({
      title: "Field notes",
      slides: [
        { layout: "title", title: "Field notes", subtitle: "Spring survey" },
        { layout: "bullets", title: "Three findings", bullets: ["Bees came back"] },
        { layout: "quote", quote: "The meadow keeps time", attribution: "A visitor" },
      ],
    }).files;
    writeDeck(dir, files);
    const file = join(root, `mdx-${n}.pptx`);
    const { bytes } = await exportPptx({ dir, out: file, renderer: null });
    // The slide rewritten in MDX since (an export of an MDX slide needs a browser to draw it).
    rmSync(join(dir, "slides/02-bullets.tsx"));
    writeFileSync(join(dir, "main.tsx"), files["main.tsx"]!.replace('from "./slides/02-bullets"', 'from "./slides/02-bullets.mdx"'));
    writeFileSync(join(dir, "slides/02-bullets.mdx"), "# Three findings\n\nBees came back.\n");
    return { dir, file, bytes };
  }

  test("an MDX slide that comes back as TSX keeps the parts it carries, and the dry run lists what the run does", async () => {
    const { dir, file, bytes } = await mdxDeck();
    // A star on the MDX slide in the file: the slide comes back flattened, the star carried.
    const star = '<p:sp><p:nvSpPr><p:cNvPr id="92" name="star"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="star5"><a:avLst/></a:prstGeom></p:spPr></p:sp>';
    writeFileSync(file, withParts(bytes, { "ppt/slides/slide2.xml": (x) => x.replace("</p:spTree>", `${star}</p:spTree>`) }));
    // A part kept from an earlier import of that slide, which the rewritten slide no longer has.
    mkdirSync(join(dir, ".liebstoeckel/pptx/02-bullets"), { recursive: true });
    writeFileSync(join(dir, ".liebstoeckel/pptx/02-bullets/layer.old.xml"), "<p:sp/>");

    const before = tree(dir);
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    expect(plan.remove).toEqual(["slides/02-bullets.mdx"]);
    const kept = [...plan.write.keys()].filter((k) => k.startsWith(".liebstoeckel/pptx/02-bullets/"));
    expect(kept.length).toBeGreaterThan(0);
    const dry = planFiles(plan, dir);
    applyPlan(plan, dir);
    const after = tree(dir);

    // Every kept part the plan wrote is there, and readable.
    for (const k of kept) expect(existsSync(join(dir, k))).toBe(true);
    const key = kept.find((k) => k.endsWith(".json"))!.split("/").pop()!.replace(/\.json$/, "");
    expect(readKept(dir, "02-bullets", key)).not.toBeNull();
    expect(existsSync(join(dir, "slides/02-bullets.tsx"))).toBe(true);
    // The dry run's lists are what changed on disk.
    const added = [...after.keys()].filter((k) => !before.has(k)).sort();
    const removed = [...before.keys()].filter((k) => !after.has(k)).sort();
    const changed = [...after.keys()].filter((k) => before.has(k) && before.get(k) !== after.get(k)).sort();
    expect(dry.add).toEqual(added);
    expect(dry.remove).toEqual(removed);
    expect(removed).toEqual([".liebstoeckel/pptx/02-bullets/layer.old.xml", "slides/02-bullets.mdx"]);
    for (const c of changed) expect(dry.change).toContain(c);
  });

  test("a picture never takes a name another slide's picture has in the deck", async () => {
    // A deck with a picture slide, made by importing the sample file and exporting it again.
    const sample = join(root, "pictures.pptx");
    writeFileSync(sample, stripManifest(writePptx(sampleModel()).bytes));
    const dir = fresh("pictures");
    applyPlan(await planImport({ file: sample, target: { kind: "new", dir, name: "pictures" }, deckcraft: null }), dir);
    chartStubs(dir);
    writeFileSync(join(dir, "index.html"), INDEX);
    const file = join(root, "pictures-out.pptx");
    const { bytes } = await exportPptx({ dir, out: file, renderer: null });

    // The picture of the image slide replaced in the file.
    const zip = openZip(bytes);
    const report = readPptx(bytes).deck.slides;
    const k = report.findIndex((s) => s.parts.some((p) => "picture" in p.content));
    expect(k).toBeGreaterThanOrEqual(0);
    const rels = dec.decode(zip.read(`ppt/slides/_rels/slide${k + 1}.xml.rels`));
    const media = /Target="\.\.\/media\/([^"]+)"/.exec(rels)![1]!;
    writeFileSync(file, rewriteMedia(bytes, `ppt/media/${media}`, PNG.data));

    const assets = (d: string) => new Map(readdirSync(join(d, "assets")).map((f) => [f, stateHash(new Uint8Array(readFileSync(join(d, "assets", f))))]));
    const was = assets(dir);
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    const written = [...plan.write.keys()].filter((p) => p.startsWith("assets/"));
    expect(written.length).toBe(1);
    // A name the deck has is never written over: the new picture takes a free one.
    expect(was.has(written[0]!.slice("assets/".length))).toBe(false);
    applyPlan(plan, dir);
    const now = assets(dir);
    for (const [name, hash] of was) expect(now.get(name)).toBe(hash);
    const slideFile = plan.slides.find((s) => s.change === "change")!.file;
    expect(readFileSync(join(dir, slideFile), "utf8")).toContain(written[0]!.slice("assets/".length));

    // Imported again, the picture the deck now has under that name is used as it is.
    const again = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    expect([...again.write.keys()].filter((p) => p.startsWith("assets/"))).toEqual([]);
    expect(statSync(join(dir, written[0]!)).size).toBe(PNG.data.length);
  });
});

/** A file with one part's bytes replaced. */
function rewriteMedia(bytes: Uint8Array, part: string, data: Uint8Array): Uint8Array {
  const zip = openZip(bytes);
  return writeZip(zip.names.map((name) => ({ name, data: name === part ? data : zip.read(name) })));
}
