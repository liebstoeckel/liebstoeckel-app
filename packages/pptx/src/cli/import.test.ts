import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { applyPlan, exportPptx, planImport, PptxImportError, readDeckSource, deckModel, type ImportPlan } from ".";
import { readPptx } from "../read";
import { renderDeck, type DeckShape, type SlideSpec } from "../spec";
import { slideState } from "../state";
import { openZip, writeZip } from "../zip";
import { writePptx } from "../write/deck";
import { sampleModel } from "../fixtures/model";
import type { DeckModel } from "../model";
import { carriedKind } from "../import/plan";
import { chartFits, slideSource, type SlideOut } from "../import/source";
import { readKept } from "../carried";

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lst-pptx-import-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
const fresh = (name: string) => join(root, `${name}-${++n}`);

/** A seeded random source (mulberry32), so a failing deck can be named by its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T,>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!;
  const maybe = <T,>(v: () => T): T | undefined => (next() < 0.5 ? v() : undefined);
  return { next, int, pick, maybe };
}

const WORDS = ["meadow", "clover", "bees", "pond", "light", "survey", "spring", "count", "field", "notes", "river", "stone"];

/** A random deck of the core: every layout, bullets with details, charts, notes. */
function randomDeck(seed: number): DeckShape {
  const r = rng(seed);
  const words = (lo: number, hi: number) => {
    const out = Array.from({ length: r.int(lo, hi) }, () => r.pick(WORDS));
    if (out.length > 1 && r.next() < 0.3) out[1] = `**${out[1]}**`;
    out[0] = out[0]!.replace(/^\w/, (c) => c.toUpperCase());
    return out.join(" ");
  };
  const bullets = () => Array.from({ length: r.int(1, 5) }, () => (r.next() < 0.3 ? { text: words(2, 5), detail: words(3, 7) } : words(2, 6)));
  const values = (k: number) => Array.from({ length: k }, (_, i) => ({ label: `${WORDS[i]!.slice(0, 3)}`, value: r.int(1, 90) }));
  const slides: SlideSpec[] = Array.from({ length: r.int(2, 7) }, (): SlideSpec => {
    const notes = r.maybe(() => words(3, 8));
    const common = notes ? { notes } : {};
    switch (r.int(0, 8)) {
      case 0:
        return { layout: "title", title: words(1, 4), ...(r.maybe(() => ({ subtitle: words(2, 6) })) ?? {}), ...(r.maybe(() => ({ kicker: words(1, 2) })) ?? {}), ...common };
      case 1:
        return { layout: "section", title: words(1, 3), ...(r.maybe(() => ({ subtitle: words(2, 5) })) ?? {}), ...common };
      case 2:
        return { layout: "bullets", title: words(2, 5), bullets: bullets(), ...(r.maybe(() => ({ kicker: words(1, 2) })) ?? {}), ...common };
      case 3:
        return { layout: "two-column", title: words(2, 4), left: { heading: words(1, 2), bullets: bullets() }, right: { heading: words(1, 2), bullets: bullets() }, ...common };
      case 4:
        return { layout: "quote", quote: words(4, 12), ...(r.maybe(() => ({ attribution: words(2, 3) })) ?? {}), ...common };
      case 5:
        return { layout: "big-stat", title: words(2, 4), stats: [{ value: r.int(1, 999), label: words(1, 3), ...(r.maybe(() => ({ suffix: "%" })) ?? {}) }], ...common };
      case 6:
        return { layout: "chart", chart: r.pick(["bar", "horizontal-bar", "donut"] as const), title: words(2, 4), data: values(r.int(2, 5)), ...(r.maybe(() => ({ insight: words(3, 6) })) ?? {}), ...common };
      case 7:
        return { layout: "chart", chart: "area", title: words(2, 4), data: Array.from({ length: r.int(2, 6) }, (_, i) => ({ x: i + 1, y: r.int(0, 50) })), ...common };
      default:
        return { layout: "closing", title: words(1, 3), ...(r.maybe(() => ({ subtitle: words(2, 4) })) ?? {}), ...common };
    }
  });
  return { title: words(2, 4), slides };
}

const INDEX = '<!doctype html><html><head><title>t</title></head><body data-brand="liebstoeckel"><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>';

/** Chart components the slides import, as stubs: the model reads the data, not the chart. */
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

async function modelOf(dir: string) {
  return (await deckModel(await readDeckSource(dir), { renderer: null })).deck;
}

/** A deck as the round trip compares it: each slide's id and its pieces' hashes. */
const shape = (d: DeckModel) => ({ slides: d.slides.map((s) => ({ id: s.id, state: Object.fromEntries(slideState(s)) })) });

async function exported(dir: string): Promise<{ file: string; bytes: Uint8Array }> {
  const file = join(dir, "..", `${basename(dir)}.pptx`);
  const { bytes } = await exportPptx({ dir, out: file, renderer: null });
  return { file, bytes };
}

async function importNew(file: string, name = "imported"): Promise<{ dir: string; plan: ImportPlan }> {
  const dir = fresh(name);
  const plan = await planImport({ file, target: { kind: "new", dir, name }, deckcraft: null });
  applyPlan(plan, dir);
  chartStubs(dir);
  writeFileSync(join(dir, "index.html"), INDEX);
  return { dir, plan };
}

/** A file's parts, one replaced (an edit made in another application). */
function editPart(bytes: Uint8Array, part: string, edit: (xml: string) => string): Uint8Array {
  const zip = openZip(bytes);
  return writeZip(zip.names.map((name) => ({ name, data: name === part ? new TextEncoder().encode(edit(new TextDecoder().decode(zip.read(name)))) : zip.read(name) })));
}

/** A file without its deck manifest: a file from elsewhere. */
function stripManifest(bytes: Uint8Array): Uint8Array {
  const zip = openZip(bytes);
  return writeZip(zip.names.filter((n) => !n.startsWith("customXml/")).map((name) => ({ name, data: zip.read(name) })));
}

const slidePart = (bytes: Uint8Array, k: number) => `ppt/slides/slide${k}.xml`;

describe("import(export(deck)) is the deck", () => {
  for (const seed of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233]) {
    test(`generated deck ${seed}`, async () => {
      const spec = randomDeck(seed);
      const dir = fresh(`seed-${seed}`);
      writeDeck(dir, renderDeck(spec).files);
      const before = await modelOf(dir);
      const { file } = await exported(dir);
      const { dir: back, plan } = await importNew(file);
      expect(plan.report.warnings.filter((w) => w.code === "simplified")).toEqual([]);
      const after = await modelOf(back);
      expect(shape(after)).toEqual(shape(before));
      expect(after.title).toBe(before.title);
      expect(plan.report.brand).toEqual({ name: before.brand.name, proposed: false });
    });
  }

  test("a free layer slide of every kind comes back item for item", async () => {
    const dir = fresh("layer");
    const LAYER = `import { Layer } from "@liebstoeckel/components";
import photo from "../assets/photo.png";
export default () => <Layer items={[
  { id: "hello", kind: "text", x: 100, y: 100, w: 400, text: "Hello **there**", look: "title", tone: "accent" },
  { id: "note", kind: "text", x: 100, y: 300, w: 300, h: 120, text: "Two\\nlines", step: 1, align: "center", italic: true },
  { id: "box", kind: "shape", shape: "rect", x: 600, y: 300, w: 200, h: 100, fill: "surface", stroke: "muted", weight: "bold", radius: "round" },
  { id: "rule", kind: "shape", shape: "line", x: 100, y: 600, w: 900 },
  { id: "pic", kind: "image", src: photo, alt: "A pond", x: 800, y: 40, w: 300, h: 200, focus: "20% 80%", zoom: 1.5 },
  { id: "plans", kind: "table", x: 100, y: 720, w: 900, header: true, head: "accent", band: "accent-soft", stroke: "text", weight: "thin", step: -1, cols: [2, 1, 1], rows: [["Plan", "Seats", "Price"], ["Free", "1", { text: "0", align: "end" }], [{ text: "Team **wide**", span: 2 }, null, { text: "40", tone: "accent" }]] },
]} />;
`;
    const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAAASFvFNAAAAE0lEQVR4nGP4z8DwHwoYGBgYGAA3Bwf5mMgOWAAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    writeDeck(dir, {
      "slides/01-layer.tsx": LAYER,
      "assets/photo.png": PNG,
      "main.tsx": `import { Present } from "@liebstoeckel/engine";\nimport S0 from "./slides/01-layer";\n<Present title="Layer" brands={["liebstoeckel"]} slides={[S0]} />;\n`,
    });
    const before = await modelOf(dir);
    const { file } = await exported(dir);
    const { dir: back, plan } = await importNew(file);
    expect(shape(await modelOf(back))).toEqual(shape(before));
    expect(before.slides[0]!.items.some((i) => i.kind === "table")).toBe(true);
    const src = String(plan.write.get(`slides/${plan.report.slides[0]!.id}.tsx`));
    expect(src).toContain('kind: "table"');
    expect(src).toContain('[{"text":"Team **wide**","span":2},null,{"text":"40","tone":"accent"}]');
    expect(src).toContain('band: "accent-soft", stroke: "text", weight: "thin"');
  });
});

describe("export(import(file)) keeps the file's core and every carried part", () => {
  test("a file of ours with carried elements and slide XML", async () => {
    const model = sampleModel();
    const enc = new TextEncoder();
    // A diagram with its own parts, and a transition: both outside the core.
    model.slides[5]!.items.push({
      kind: "carried",
      id: "layer.x",
      frame: { x: 952500, y: 952500, w: 1905000, h: 952500 },
      picture: null,
      why: "an object the core does not draw (urn:example:diagram)",
      part: {
        xml: '<p:graphicFrame xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:nvGraphicFramePr><p:cNvPr id="77" name="Diagram"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/></p:xfrm><a:graphic><a:graphicData uri="urn:example:diagram"><t:ref xmlns:t="urn:example:diagram" rel:dm="rId7"/></a:graphicData></a:graphic></p:graphicFrame>',
        rels: [{ id: "rId7", type: "urn:example:data", target: { part: { name: "ppt/diagrams/data1.xml", contentType: "application/vnd.example.data+xml", data: enc.encode("<d/>"), rels: [] } } }],
      },
    });
    model.slides[0]!.slideXml = { transition: { xml: '<p:transition xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" spd="slow"><p:wipe dir="r"/></p:transition>', rels: [] } };
    // Not from a deck: no manifest, so every slide is foreign to the import.
    const bytes = stripManifest(writePptx(model).bytes);
    const file = join(root, "sample.pptx");
    writeFileSync(file, bytes);
    const first = readPptx(bytes);
    const { dir, plan } = await importNew(file, "sample");
    const carried = first.deck.slides.flatMap((s) => s.items.filter((i) => i.kind === "carried" && i.part));
    expect(carried.length).toBeGreaterThan(0);
    // Every carried element's XML is kept, beside the slide it is on.
    const kept = plan.report.slides.flatMap((s) => s.carried.filter((c) => c.reason.startsWith("unsupported-element:")).map((c) => readKept(dir, s.id, c.part)));
    expect(kept.every((k) => k !== null)).toBe(true);
    // Exported again, the file holds each carried part's XML unchanged.
    const again = await exportPptx({ dir, out: join(root, "sample-again.pptx"), renderer: null });
    const back = readPptx(again.bytes);
    // The writer numbers shapes and relationships per slide; the rest is byte for byte.
    const xmlOf = (d: DeckModel) => d.slides.flatMap((s) => s.items.flatMap((i) => (i.kind === "carried" && i.part ? [i.part.xml.replace(/ id="\d+"/g, ' id="N"').replace(/"rId\d+"/g, '"rIdN"')] : []))).sort();
    expect(xmlOf(back.deck)).toEqual(xmlOf(first.deck));
    expect(back.deck.slides[0]!.slideXml?.transition?.xml).toContain("<p:wipe dir=\"r\"/>");
    // And the core: the same words on each slide (a line break inside a paragraph may come
    // back as a new paragraph).
    const words = (d: DeckModel) => d.slides.map((s) => [...s.parts.flatMap((p) => ("paragraphs" in p.content ? p.content.paragraphs.map((q) => q.runs.map((r) => r.text).join("")) : [])), ...s.items.flatMap((i) => (i.kind === "text" ? i.paragraphs.map((q) => q.runs.map((r) => r.text).join("")) : []))].join(" ").split(/\s+/).filter(Boolean).sort());
    expect(words(back.deck)).toEqual(words(first.deck));
  });
});

/** A file of the bench's third-party corpus (Apache POI's test presentations), where the bench
 *  fetched it: the corpus is never committed, so these cases skip where it is not cached. */
function corpusFile(name: string): string | null {
  const cache = process.env.LIEBSTOECKEL_BENCH_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "liebstoeckel-pptx-bench");
  const dir = join(cache, "corpus");
  if (!existsSync(dir)) return null;
  for (const commit of readdirSync(dir)) if (existsSync(join(dir, commit, name))) return join(dir, commit, name);
  return null;
}

describe("export(import(file)) on files from other applications (the bench's corpus, where cached)", () => {
  // Charts of kinds the deck draws and of others, 4:3 slides, groups, footers and slide
  // numbers, timings, bold tabs and literal stars in marked titles.
  for (const name of ["bar-chart.pptx", "aascu.org_workarea_downloadasset.aspx_id=5864.pptx", "alterman_security.pptx", "ae.ac.uaeu.faculty_nafaachbili_GeomLec1.pptx", "ca.ubc.cs.people_~emhill_presentations_HowWeRefactor.pptx", "aascu.org_hbcu_leadershipsummit_cooper_.pptx"]) {
    const path = corpusFile(name);
    test.skipIf(!path)(name, async () => {
      const first = readPptx(new Uint8Array(readFileSync(path!)), { coreChart: chartFits });
      const { dir } = await importNew(path!, "corpus");
      const back = readPptx((await exportPptx({ dir, out: join(root, `corpus-${++n}.pptx`), renderer: null })).bytes, { coreChart: chartFits });
      expect(back.deck.slides.length).toBe(first.deck.slides.length);
      // Every carried part's XML on its slide (the writer numbers shapes and relationships).
      const carried = (d: DeckModel) => d.slides.map((s) => s.items.flatMap((i) => (i.kind === "carried" && i.part ? [i.part.xml.replace(/ id="\d+"/g, ' id="N"').replace(/"rId\d+"/g, '"rIdN"')] : [])).sort());
      expect(carried(back.deck)).toEqual(carried(first.deck));
      // The words on each slide, no markup character added or lost.
      const words = (d: DeckModel) => d.slides.map((s) => [...s.parts.flatMap((p) => ("paragraphs" in p.content ? p.content.paragraphs : [])), ...s.items.flatMap((i) => (i.kind === "text" ? i.paragraphs : []))].map((p) => p.runs.map((r) => r.text).join("")).join(" ").split(/\s+/).filter(Boolean).sort().join(" "));
      expect(words(back.deck)).toEqual(words(first.deck));
      // The theme's link colours and each chart's series names.
      expect(back.deck.brand.links).toEqual(first.deck.brand.links);
      const series = (d: DeckModel) => d.slides.map((s) => [...s.parts.flatMap((p) => ("chart" in p.content ? [p.content.chart] : [])), ...s.items.flatMap((i) => (i.kind === "chart" ? [i.chart] : []))].map((c) => c.series.map((x) => x.name)));
      expect(series(back.deck)).toEqual(series(first.deck));
    });
  }
});

describe("import into the deck it came from", () => {
  async function exportedDeck() {
    const dir = fresh("origin");
    writeDeck(dir, renderDeck({ title: "Field notes", slides: [
      { layout: "title", title: "Field notes", subtitle: "Spring survey" },
      { layout: "bullets", title: "Three findings", bullets: ["Bees came back", "Clover spread", "The pond held"] },
      { layout: "quote", quote: "The meadow keeps time", attribution: "A visitor" },
    ] }).files);
    const { file, bytes } = await exported(dir);
    return { dir, file, bytes };
  }
  const update = (file: string, dir: string, dry = false) => planImport({ file, target: { kind: "update", dir }, deckcraft: null }).then((p) => (dry ? p : (applyPlan(p, dir), p)));

  test("only the slide edited in the file changes", async () => {
    const { dir, file, bytes } = await exportedDeck();
    const before = await modelOf(dir);
    const slides = readdirSync(join(dir, "slides")).sort();
    const untouched = Object.fromEntries(slides.map((f) => [f, readFileSync(join(dir, "slides", f), "utf8")]));
    writeFileSync(file, editPart(bytes, slidePart(bytes, 2), (x) => x.replace("Clover spread", "Clover spread fast")));
    const plan = await update(file, dir);
    expect(plan.slides.filter((s) => s.change !== "keep").map((s) => [s.id, s.change])).toEqual([[before.slides[1]!.id, "change"]]);
    const after = await modelOf(dir);
    expect(JSON.stringify(after.slides[1]!.parts)).toContain("Clover spread fast");
    expect(shape({ ...after, slides: [after.slides[0]!, after.slides[2]!] })).toEqual(shape({ ...before, slides: [before.slides[0]!, before.slides[2]!] }));
    for (const f of [slides[0]!, slides[2]!]) expect(readFileSync(join(dir, "slides", f), "utf8")).toBe(untouched[f]!);
  });

  test("an unchanged file changes nothing", async () => {
    const { dir, file } = await exportedDeck();
    const plan = await update(file, dir, true);
    expect(plan.write.size).toBe(0);
    expect(plan.remove).toEqual([]);
  });

  test("a slide deleted in the file leaves the deck, and the plan lists it", async () => {
    const { dir, file, bytes } = await exportedDeck();
    const before = await modelOf(dir);
    // Drop the third slide from the presentation's list.
    writeFileSync(file, editPart(bytes, "ppt/presentation.xml", (x) => x.replace(/<p:sldId [^>]*r:id="(rId\d+)"\/>(?![\s\S]*<p:sldId )/, "")));
    const plan = await update(file, dir);
    expect(plan.slides.filter((s) => s.change === "remove").map((s) => s.id)).toEqual([before.slides[2]!.id]);
    const after = await modelOf(dir);
    expect(after.slides.map((s) => s.id)).toEqual(before.slides.slice(0, 2).map((s) => s.id));
    expect(readFileSync(join(dir, "main.tsx"), "utf8")).not.toContain(before.slides[2]!.id);
  });

  test("the same piece edited on both sides refuses with `conflict`, naming it", async () => {
    const { dir, file, bytes } = await exportedDeck();
    writeFileSync(file, editPart(bytes, slidePart(bytes, 2), (x) => x.replace("Three findings", "Four findings")));
    const f = readdirSync(join(dir, "slides")).sort()[1]!;
    writeFileSync(join(dir, "slides", f), readFileSync(join(dir, "slides", f), "utf8").replace("Three findings", "Five findings"));
    const err = await update(file, dir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PptxImportError);
    expect((err as PptxImportError).code).toBe("conflict");
    expect(JSON.stringify((err as PptxImportError).details)).toContain("part:title");
  });

  test("a file from another deck refuses with `deck_mismatch`", async () => {
    const a = await exportedDeck();
    const other = fresh("other");
    writeDeck(other, renderDeck({ title: "Other", slides: [{ layout: "title", title: "Other" }] }).files);
    const err = await update(a.file, other).catch((e: unknown) => e);
    expect((err as PptxImportError).code).toBe("deck_mismatch");
  });

  test("a new deck refuses a folder that exists with `exists`", async () => {
    const a = await exportedDeck();
    const err = await planImport({ file: a.file, target: { kind: "new", dir: a.dir, name: "x" }, deckcraft: null }).catch((e: unknown) => e);
    expect((err as PptxImportError).code).toBe("exists");
  });
});

describe("a picture or chart moved in the file comes back as its part's override", () => {
  // A 2x2 PNG: square, so the picture slide shows it whole in a square inside its place.
  const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const image = (fit: string) => `import { ImageSlide } from "@liebstoeckel/components";
import photo from "../assets/photo.png";
export default () => <ImageSlide title="The pond" image={{ src: photo, alt: "A pond at dawn"${fit} }} caption="Early light" />;
`;
  async function slotDeck() {
    const dir = fresh("slots");
    const { files } = renderDeck({ title: "Field notes", slides: [
      { layout: "chart", chart: "donut", title: "Where the bees went", data: [{ label: "Clover", value: 6 }, { label: "Thyme", value: 3 }] },
      { layout: "big-stat", title: "Visits", stats: [{ value: 42, label: "bees a day" }], trend: [3, 5, 4, 8, 9] },
      { layout: "title", title: "Pictures" },
      { layout: "title", title: "More pictures" },
    ] });
    writeDeck(dir, { ...files, "assets/photo.png": PNG });
    const slides = readdirSync(join(dir, "slides")).sort();
    // The two title slides become picture slides: one cut to fill its place, one shown whole.
    writeFileSync(join(dir, "slides", slides[2]!), image(""));
    writeFileSync(join(dir, "slides", slides[3]!), image(', fit: "contain"'));
    const { file, bytes } = await exported(dir);
    return { dir, file, bytes, slides };
  }
  const update = (file: string, dir: string) => planImport({ file, target: { kind: "update", dir }, deckcraft: null }).then((p) => (applyPlan(p, dir), p));
  /** The frame of the element named `lst:<slide>/<part>` in a slide part. */
  const frameOf = (xml: string, part: string) => {
    const m = new RegExp(`name="lst:[^"]*/${part}"[\\s\\S]*?<a:off x="(-?\\d+)" y="(-?\\d+)"/><a:ext cx="(\\d+)" cy="(\\d+)"/>`).exec(xml);
    return m ? m.slice(1, 5).map(Number) : null;
  };
  /** Moves the element named `lst:<slide>/<part>` by `dx` EMU, giving it a frame of its own when it has none. */
  const move = (xml: string, part: string, dx: number, own?: [number, number, number, number]) => {
    if (own) return xml.replace(new RegExp(`(name="lst:[^"]*/${part}"[\\s\\S]*?<p:spPr)(/>|>)`), (_m, head: string) => `${head}><a:xfrm><a:off x="${own[0] + dx}" y="${own[1]}"/><a:ext cx="${own[2]}" cy="${own[3]}"/></a:xfrm>${_m.endsWith("/>") ? "</p:spPr>" : ""}`);
    return xml.replace(new RegExp(`(name="lst:[^"]*/${part}"[\\s\\S]*?<a:off x=")(-?\\d+)`), (_m, head: string, x: string) => `${head}${Number(x) + dx}`);
  };

  test("a moved chart, sparkline and picture each come back as parts.<part>, and go out where the file put them", async () => {
    const { dir, file, bytes, slides } = await slotDeck();
    const chart = new TextDecoder().decode(openZip(bytes).read(slidePart(bytes, 1)));
    const before = frameOf(chart, "chart")!;
    expect(before).not.toBeNull();
    let edited = editPart(bytes, slidePart(bytes, 1), (x) => move(x, "chart", -190500));
    edited = editPart(edited, slidePart(edited, 2), (x) => move(x, "aside", 95250));
    // The picture cut to fill its place has no frame of its own: the file gives it one.
    edited = editPart(edited, slidePart(edited, 3), (x) => move(x, "image", 190500, [914400, 1962150, 10363200, 3600450]));
    // The picture shown whole sits in the middle of its place: moved left from there.
    const whole = frameOf(new TextDecoder().decode(openZip(bytes).read(slidePart(bytes, 4))), "image")!;
    expect(whole[2]).toBe(whole[3]);
    edited = editPart(edited, slidePart(edited, 4), (x) => move(x, "image", -95250));
    writeFileSync(file, edited);
    const plan = await update(file, dir);
    expect(plan.slides.filter((s) => s.change !== "keep").length).toBe(4);
    expect(plan.report.warnings.filter((w) => w.code === "simplified")).toEqual([]);
    const src = slides.map((f) => readFileSync(join(dir, "slides", f), "utf8"));
    expect(src[0]).toMatch(/parts=\{\{\s*"chart": \{\s*"x": -20\s*\}\s*\}\}/);
    expect(src[1]).toMatch(/parts=\{\{\s*"aside": \{\s*"x": 10\s*\}\s*\}\}/);
    expect(src[2]).toMatch(/parts=\{\{\s*"image": \{\s*"x": 20\s*\}\s*\}\}/);
    expect(src[2]).not.toContain("contain");
    expect(src[3]).toContain('fit: "contain"');
    // Measured from the layout's place for the picture: moved and sized to the picture's own proportions.
    expect(src[3]).toMatch(/"image": \{\s*"x": 345,\s*"w": 378\s*\}/);
    // Out again, each sits where the file put it.
    const again = (await exported(dir)).bytes;
    const at = (b: Uint8Array, k: number, part: string) => frameOf(new TextDecoder().decode(openZip(b).read(slidePart(b, k))), part);
    expect(at(again, 1, "chart")).toEqual([before[0] - 190500, before[1], before[2], before[3]]);
    expect(at(again, 1, "chart")).toEqual(at(edited, 1, "chart"));
    expect(at(again, 2, "aside")).toEqual(at(edited, 2, "aside"));
    expect(at(again, 3, "image")).toEqual(at(edited, 3, "image"));
    expect(at(again, 4, "image")).toEqual(at(edited, 4, "image"));
    // And in again, nothing changes.
    writeFileSync(file, again);
    const still = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    expect(still.write.size).toBe(0);
  });

  test("a picture shown whole and a chart left in place write no override", async () => {
    const { dir, file } = await slotDeck();
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    expect(plan.write.size).toBe(0);
  });

  test("a slot moved where the slide holds nothing for it is reported, not lost", () => {
    const brand = sampleModel().brand;
    const moved: SlideOut = {
      id: "stat",
      layout: "BigStatSlide",
      own: true,
      parts: [
        { part: "title", content: { paragraphs: [{ level: 0, runs: [{ text: "Visits", marks: {} }] }] } },
        // A chart the sparkline cannot draw (no rows), moved off its place.
        { part: "aside", content: { chart: { kind: "line", categories: [], series: [] } as never }, frame: { x: 6553200 + 190500, y: 3228975, w: 4724400, h: 1714500 } },
      ],
      items: [],
      notes: "",
      hidden: false,
    };
    const w = slideSource(moved, { brand, pictures: new Map(), files: new Map(), chartItems: new Set() });
    expect(w.text).not.toContain("parts=");
    expect(w.simplified.some((m) => m.includes("aside"))).toBe(true);
  });
});

describe("hostile and wrong input", () => {
  const codeOf = (file: string) => planImport({ file, target: { kind: "new", dir: fresh("bad"), name: "bad" }, deckcraft: null }).then(() => "ok", (e: unknown) => (e instanceof PptxImportError ? e.code : String(e)));

  test("other formats, encrypted files and broken packages each have their code", async () => {
    const ppt = join(root, "old.ppt");
    writeFileSync(ppt, new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]));
    expect(await codeOf(ppt)).toBe("unsupported_format");
    const key = join(root, "talk.key");
    writeFileSync(key, "PK");
    expect(await codeOf(key)).toBe("unsupported_format");
    const enc = join(root, "locked.pptx");
    const header = new Uint8Array(4096);
    header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    header.set(new Uint8Array(new TextEncoder().encode("EncryptedPackage").buffer.byteLength * 2), 512);
    const name = "EncryptedPackage";
    for (let i = 0; i < name.length; i++) header[1024 + i * 2] = name.charCodeAt(i);
    writeFileSync(enc, header);
    expect(await codeOf(enc)).toBe("encrypted");
    const broken = join(root, "broken.pptx");
    writeFileSync(broken, "not a zip at all");
    expect(await codeOf(broken)).toBe("invalid_pptx");
    const notPres = join(root, "empty.pptx");
    writeFileSync(notPres, writeZip([{ name: "hello.txt", data: new TextEncoder().encode("hi") }]));
    expect(await codeOf(notPres)).toBe("invalid_pptx");
  });

  test("a foreign manifest naming paths outside the deck and carrying TSX writes neither", async () => {
    const model = sampleModel();
    const bytes = writePptx(model).bytes;
    // The manifest claims slide ids that climb out of the deck and a source of code.
    const evil = editPart(bytes, "customXml/item1.xml", (x) => x.replace(/id="[^"]*"/, 'id="../../evil"').replace(/<lst:source[^>]*>[\s\S]*?<\/lst:source>/, '<lst:source file="../../../evil.tsx" sha256="' + "b".repeat(64) + '"><![CDATA[import fs from "node:fs"; fs.rmSync("/");]]></lst:source>'));
    const file = join(root, "evil.pptx");
    writeFileSync(file, evil);
    const { dir, plan } = await importNew(file, "evil");
    for (const path of plan.write.keys()) {
      expect(path.startsWith("/")).toBe(false);
      expect(path.split(/[\\/]/)).not.toContain("..");
    }
    expect(existsSync(join(root, "evil.tsx"))).toBe(false);
    const all = [...plan.write.values()].filter((v): v is string => typeof v === "string").join("\n");
    expect(all).not.toContain("fs.rmSync");
    expect(readdirSync(join(dir, "slides")).every((f) => /^[A-Za-z0-9][A-Za-z0-9-]*\.tsx$/.test(f))).toBe(true);
  });

  test("a part name that climbs out of the package is refused", async () => {
    const bytes = writePptx(sampleModel()).bytes;
    const zip = openZip(bytes);
    const entries = zip.names.map((name) => ({ name, data: zip.read(name) }));
    entries.push({ name: "../../escape.xml", data: new TextEncoder().encode("<x/>") });
    const file = join(root, "escape.pptx");
    writeFileSync(file, writeZip(entries));
    expect(["invalid_pptx", "ok"]).toContain(await codeOf(file));
    expect(existsSync(join(root, "..", "escape.xml"))).toBe(false);
  });

  test("duplicate ids: the first in document order keeps its id", async () => {
    const model = sampleModel();
    const twin = structuredClone(model.slides[1]!);
    model.slides.splice(2, 0, twin);
    const file = join(root, "twins.pptx");
    writeFileSync(file, writePptx(model).bytes);
    const { plan } = await importNew(file, "twins");
    const ids = plan.report.slides.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("piece hashes", () => {
  test("a part's measured offset and how its runs are split do not count as a change", () => {
    const slide = { id: "s", layout: "QuoteSlide", hidden: false, notes: "", items: [], parts: [{ part: "attribution", content: { paragraphs: [{ level: 0 as const, runs: [{ text: "Elder", marks: {} }, { text: " Forager", marks: {} }] }] } }] };
    const other = { ...slide, parts: [{ part: "attribution", offset: 12, content: { paragraphs: [{ level: 0 as const, runs: [{ text: "Elder Forager", marks: {} }] }] } }] };
    expect(slideState(other)).toEqual(slideState(slide));
  });
});

describe("carried reasons", () => {
  test("the reader's words name the element kind", () => {
    expect(carriedKind("a group of shapes")).toBe("group");
    expect(carriedKind("a rotation")).toBe("rotation");
    expect(carriedKind("a table with a background or an effect")).toBe("table");
    expect(carriedKind("an empty table")).toBe("table");
    expect(carriedKind("a shape with text in it")).toBe("shape-text");
    expect(carriedKind("an object the core does not draw (mc:AlternateContent)")).toBe("alternatecontent");
  });
});

describe("a file from elsewhere", () => {
  // Our sample file without its manifest, made into another application's: a 4:3 slide, a
  // band drawn on the slide master, Calibri as the theme's fonts, a soft return in a title, a
  // group of shapes.
  async function foreignFile(): Promise<string> {
    let bytes = stripManifest(writePptx(sampleModel()).bytes);
    bytes = editPart(bytes, "ppt/presentation.xml", (x) => x.replace(/<p:sldSz[^>]*\/>/, '<p:sldSz cx="9144000" cy="6858000"/>'));
    bytes = editPart(bytes, "ppt/theme/theme1.xml", (x) => x.replace(/(<a:(?:major|minor)Font><a:latin typeface=")[^"]*"/g, '$1Calibri"'));
    const band = '<p:sp><p:nvSpPr><p:cNvPr id="90" name="band"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="6400800"/><a:ext cx="9144000" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="E07020"/></a:solidFill></p:spPr></p:sp>';
    bytes = editPart(bytes, "ppt/slideMasters/slideMaster1.xml", (x) => x.replace("</p:spTree>", `${band}</p:spTree>`));
    // A group (carried: a star is no shape of the core's) one inch in from the slide's top left.
    const rect = '<p:sp><p:nvSpPr><p:cNvPr id="92" name="r"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="star5"><a:avLst/></a:prstGeom></p:spPr></p:sp>';
    const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="91" name="grp"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="914400" cy="914400"/><a:chOff x="914400" y="914400"/><a:chExt cx="914400" cy="914400"/></a:xfrm></p:grpSpPr>${rect}</p:grpSp>`;
    bytes = editPart(bytes, slidePart(bytes, 2), (x) => x.replace("</p:spTree>", `${group}</p:spTree>`));
    bytes = editPart(bytes, slidePart(bytes, 1), (x) => x.replace("</a:r>", '</a:r><a:br><a:rPr lang="en-US"/></a:br><a:r><a:rPr lang="en-US"/><a:t>second line</a:t></a:r>'));
    const file = join(root, `foreign-${++n}.pptx`);
    writeFileSync(file, bytes);
    return file;
  }

  test("the master's drawing is the backdrop, once, and not a copy on every slide", async () => {
    const { plan } = await importNew(await foreignFile(), "foreign");
    const backdrop = plan.write.get("components/backdrop.tsx");
    expect(typeof backdrop).toBe("string");
    expect(backdrop as string).toContain("<Layer");
    // The band along the master's foot, in canvas pixels within the 4:3 slide's place.
    expect(backdrop as string).toContain('kind: "shape", x: 160, y: 672, w: 960, h: 48, shape: "rect"');
    const slides = [...plan.write].filter(([p]) => p.startsWith("slides/")).map(([, v]) => String(v));
    expect(slides.length).toBeGreaterThan(0);
    for (const s of slides) expect(s).not.toContain("E07020");
    // A slide's own background is handed to its look, which draws it under the band.
    expect(slides.some((s) => /export const backdropProps = \{ (?:look: "[^"]+", )?ground: "#[0-9a-f]{6}" \};/.test(s))).toBe(true);
    expect(slides.some((s) => /id: "background"/.test(s))).toBe(false);
    expect(backdrop as string).toContain("background: ground ?? ");
  });

  test("a 4:3 file keeps its proportions: the backdrop's ground covers the canvas, the slide its middle", async () => {
    const { plan } = await importNew(await foreignFile(), "foreign");
    const backdrop = String(plan.write.get("components/backdrop.tsx"));
    // 960 of the canvas's 1280 pixels, centred.
    expect(backdrop).toMatch(/left: 160\b/);
    expect(backdrop).toMatch(/width: 960\b/);
  });

  test("a carried element's stand-in sits where the fitted slide shows it", async () => {
    const { plan } = await importNew(await foreignFile(), "foreign");
    const slides = [...plan.write].filter(([p]) => p.startsWith("slides/")).map(([, v]) => String(v)).join("\n");
    // 96 pixels in on the 960-pixel slide, which starts 160 pixels into the canvas.
    expect(slides).toContain('kind: "shape", x: 256, y: 96, w: 96, h: 96, shape: "rect", stroke: "muted", weight: "thin"');
  });

  test("Calibri is set with its open twin, as a dependency, and the report names the fallback", async () => {
    const { plan } = await importNew(await foreignFile(), "foreign");
    expect(plan.dependencies["@fontsource/carlito"]).toBeDefined();
    expect(String(plan.write.get("fonts.css"))).toContain("@fontsource/carlito/files/carlito-latin-400-normal.woff2");
    expect(String(plan.write.get("main.tsx"))).toContain('import "./fonts.css";');
    const calibri = plan.report.fonts?.find((f) => f.family === "Calibri");
    expect(calibri?.fallback?.family).toBe("Carlito");
  });

  /** The sample file without its manifest, its parts edited as another application would. */
  async function edited(edits: Record<string, (xml: string) => string>): Promise<{ file: string; bytes: Uint8Array }> {
    let bytes = stripManifest(writePptx(sampleModel()).bytes);
    for (const [part, edit] of Object.entries(edits)) bytes = editPart(bytes, part, edit);
    const file = join(root, `foreign-${++n}.pptx`);
    writeFileSync(file, bytes);
    return { file, bytes };
  }
  const again = async (dir: string) => readPptx((await exportPptx({ dir, out: join(root, `again-${++n}.pptx`), renderer: null })).bytes);
  const wordsOf = (s: DeckModel["slides"][number]) => [...s.parts.flatMap((p) => ("paragraphs" in p.content ? p.content.paragraphs : [])), ...s.items.flatMap((i) => (i.kind === "text" ? i.paragraphs : []))].map((p) => p.runs.map((r) => r.text).join("")).join(" ").split(/\s+/).filter(Boolean).sort();

  test("a chart slide whose chart the deck does not draw comes in as a free layer slide and goes out with the chart's XML", async () => {
    // A 3-D bar chart: carried, as no registry chart draws it.
    const { file, bytes } = await edited({ "ppt/charts/chart1.xml": (x) => x.replace(/c:barChart>/g, "c:bar3DChart>") });
    const first = readPptx(bytes);
    const { dir, plan } = await importNew(file, "foreign");
    const slide = plan.report.slides[3]!;
    expect(slide.became).toBe("free");
    expect(String(plan.write.get(`slides/${slide.id}.tsx`))).toContain("<Layer items={[");
    const back = await again(dir);
    const out = back.deck.slides[3]!;
    // Not a chart slide without a chart, carried whole as a picture: its words stay words and
    // the chart's XML comes back.
    expect(out.carried).toBeUndefined();
    const xml = (s: DeckModel["slides"][number]) => s.items.flatMap((i) => (i.kind === "carried" && i.part ? [i.part.xml.replace(/ id="\d+"/g, "").replace(/"rId\d+"/g, "")] : []));
    expect(xml(out)).toEqual(xml(first.deck.slides[3]!));
    expect(xml(out)[0]).toContain("<p:graphicFrame");
    expect(wordsOf(out)).toEqual(wordsOf(first.deck.slides[3]!));
  });

  test("what deck source has no place for goes out again: a series name, the theme's link colours, the file's sections", async () => {
    const { file, bytes } = await edited({
      "ppt/charts/chart1.xml": (x) => x.replace("<c:v>value</c:v>", "<c:v>Sales</c:v>"),
      "ppt/theme/theme1.xml": (x) => x.replace(/<a:hlink>.*?<\/a:hlink>/, '<a:hlink><a:srgbClr val="0563C1"/></a:hlink>').replace(/<a:folHlink>.*?<\/a:folHlink>/, '<a:folHlink><a:srgbClr val="954F72"/></a:folHlink>'),
    });
    const first = readPptx(bytes);
    expect(first.deck.brand.links).toEqual({ hlink: "0563C1", folHlink: "954F72" });
    const { dir, plan } = await importNew(file, "foreign");
    // Kept beside the deck: the names with the slide, the colours and sections with the deck.
    const kept = JSON.parse(String(plan.write.get(".liebstoeckel/pptx/deck.json")));
    expect(kept.links).toEqual({ hlink: "0563C1", folHlink: "954F72" });
    expect(kept.sections.map((s: { name: string }) => s.name)).toEqual(["Opening", "Numbers", "Close"]);
    expect(JSON.parse(String(plan.write.get(`.liebstoeckel/pptx/${plan.report.slides[3]!.id}/slide.charts.json`)))).toEqual({ version: 1, charts: { chart: ["Sales"] } });
    const back = await again(dir);
    expect(back.deck.brand.links).toEqual({ hlink: "0563C1", folHlink: "954F72" });
    const chart = back.deck.slides[3]!.parts.find((p) => p.part === "chart")!.content;
    expect("chart" in chart && chart.chart.series.map((x) => x.name)).toEqual(["Sales"]);
    const sections = (d: DeckModel) => d.sections.map((x) => [x.name, x.slides.length]);
    expect(sections(back.deck)).toEqual(sections(first.deck));
  });

  test("a date placeholder kept from the file goes out as itself, not into the content placeholder of its index", async () => {
    // Another application's date placeholder on the bullets slide, with the index of our
    // bullets placeholder: no place of its own, so it is carried and put back as it was.
    let idx = "";
    const { file, bytes } = await edited({
      "ppt/slides/slide2.xml": (x) => {
        idx = /<p:ph type="body"[^>]*idx="(\d+)"/.exec(x)![1]!;
        const dt = `<p:sp><p:nvSpPr><p:cNvPr id="95" name="Date Placeholder 4"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="dt" sz="half" idx="${idx}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>23 May</a:t></a:r></a:p></p:txBody></p:sp>`;
        return x.replace("</p:spTree>", `${dt}</p:spTree>`);
      },
    });
    const bulletsOf = (d: DeckModel) => d.slides[1]!.parts.filter((p) => p.part === "bullets").length;
    const dateOf = (d: DeckModel) => d.slides[1]!.items.filter((i) => i.kind === "carried" && i.part?.xml.includes("Date Placeholder 4")).length;
    const first = readPptx(bytes);
    expect(idx).not.toBe("");
    expect([bulletsOf(first.deck), dateOf(first.deck)]).toEqual([1, 1]);
    const { dir } = await importNew(file, "foreign");
    const back = await again(dir);
    expect([bulletsOf(back.deck), dateOf(back.deck)]).toEqual([1, 1]);
    expect(wordsOf(back.deck.slides[1]!)).toEqual(wordsOf(first.deck.slides[1]!));
  });

  test("a slide number the layout places is drawn by the backdrop, numbered per slide, and goes out as the slide's own field", async () => {
    // The master places the slide number at the foot, right; every layout inherits it, and
    // the second slide shows it as "Page <n>" (no place of its own).
    const num = (id: number, xfrm: string, text: string) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Slide Number Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="1400"/></a:lvl1pPr></a:lstStyle><a:p>${text}<a:fld id="{00000000-0000-0000-0000-000000000001}" type="slidenum"><a:rPr lang="en-US"/><a:t>2</a:t></a:fld></a:p></p:txBody></p:sp>`;
    const zip = openZip(stripManifest(writePptx(sampleModel()).bytes));
    const edits: Record<string, (xml: string) => string> = {
      "ppt/slideMasters/slideMaster1.xml": (x) => x.replace("</p:spTree>", `${num(97, '<a:xfrm><a:off x="10668000" y="6248400"/><a:ext cx="1219200" cy="457200"/></a:xfrm>', "")}</p:spTree>`),
      "ppt/slides/slide2.xml": (x) => x.replace("</p:spTree>", `${num(98, "", '<a:r><a:rPr lang="en-US"/><a:t>Page </a:t></a:r>')}</p:spTree>`),
    };
    for (const name of zip.names) if (/^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(name)) edits[name] = (x) => x.replace("</p:spTree>", `${num(96, "", "")}</p:spTree>`);
    const { file, bytes } = await edited(edits);
    const first = readPptx(bytes);
    expect(first.deck.slides[1]!.number).toEqual({ place: "sldNum", before: "Page ", after: "" });
    expect(first.deck.slides[1]!.items.some((i) => i.kind === "carried")).toBe(false);
    const { dir, plan } = await importNew(file, "foreign");
    // Not carried: the backdrop draws it in the layout's place, the slide asks for it.
    expect(plan.report.slides[1]!.carried).toEqual([]);
    const backdrop = String(plan.write.get("components/backdrop.tsx"));
    expect(backdrop).toContain('data-lst-field="slide-number"');
    expect(backdrop).toContain("text: number.text");
    expect(backdrop).toContain('align: "end"');
    expect(backdrop).toContain("${slide + 1}");
    expect(String(plan.write.get(`slides/${plan.report.slides[1]!.id}.tsx`))).toContain('export const backdropProps = { number: { before: "Page " } };');
    expect(String(plan.write.get(`slides/${plan.report.slides[0]!.id}.tsx`))).not.toContain("number");
    // The field goes out as the slide's own, as it came.
    const back = await again(dir);
    expect(back.deck.slides[1]!.number).toEqual({ place: "sldNum", before: "Page ", after: "" });
    expect(back.deck.slides[1]!.slideXml?.number?.xml.replace(/ id="\d+"/g, "")).toBe(first.deck.slides[1]!.slideXml?.number?.xml.replace(/ id="\d+"/g, ""));
  });

  test("words in a shape, a turn, block arrows and braces, and a group come in as items and go out as they came", async () => {
    const sp = (id: number, name: string, xfrm: string, prst: string, rest: string) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm}<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${rest}</p:spPr>`;
    const at = (x: number, y: number, w: number, h: number, more = "") => `<a:xfrm${more}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
    // A theme colour: words in a shape and a group come in only in the brand's tones as they are.
    const fill = '<a:solidFill><a:schemeClr val="accent2"/></a:solidFill>';
    const words = (t: string) => `<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="1800"/><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`;
    const empty = "<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>";
    // A themed ellipse holding words (its fill, outline and words' colour from the theme's style).
    const styled = `<p:sp><p:nvSpPr><p:cNvPr id="94" name="Oval"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${at(4572000, 3200400, 1828800, 914400)}<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom></p:spPr><p:style><a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>${words("Themed")}`;
    const tree = [
      sp(90, "Boxed", at(914400, 914400, 1828800, 914400), "rect", fill) + words("Inside"),
      sp(91, "Turned", at(3657600, 914400, 1828800, 914400, ' rot="1800000"'), "rect", fill) + empty,
      sp(92, "Arrow", at(6400800, 914400, 1371600, 914400), "rightArrow", fill) + words("Go"),
      sp(93, "Brace", at(8229600, 914400, 457200, 1828800), "leftBrace", '<a:noFill/><a:ln w="19050"><a:solidFill><a:srgbClr val="202020"/></a:solidFill></a:ln>') + empty,
      styled,
      `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="95" name="Pair"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="914400" y="4572000"/><a:ext cx="1828800" cy="914400"/><a:chOff x="0" y="0"/><a:chExt cx="3657600" cy="1828800"/></a:xfrm></p:grpSpPr>${sp(96, "One", at(0, 0, 1828800, 1828800), "rect", fill)}${empty}${sp(97, "Two", at(1828800, 0, 1828800, 1828800), "ellipse", fill)}${empty}</p:grpSp>`,
    ].join("");
    const { file, bytes } = await edited({ "ppt/slides/slide2.xml": (x) => x.replace("</p:spTree>", `${tree}</p:spTree>`) });
    const first = readPptx(bytes);
    const own = first.deck.slides[1]!.items;
    expect(own.some((i) => i.kind === "carried")).toBe(false);
    const { dir, plan } = await importNew(file, "foreign");
    expect(plan.report.slides[1]!.carried).toEqual([]);
    const src = String(plan.write.get(`slides/${plan.report.slides[1]!.id}.tsx`));
    expect(src).toMatch(/shape: "rect", fill: "[^"]+", text: "Inside"/);
    expect(src).toContain("rotate: 30");
    expect(src).toMatch(/shape: "right-arrow"[^}]*text: "Go"/);
    expect(src).toContain('shape: "left-brace"');
    expect(src).toMatch(/shape: "ellipse"[^}]*text: "Themed"/);
    // The group's members at their places on the slide: half size, one inch in.
    expect(src).toContain('x: 96, y: 480, w: 96, shape: "rect"');
    expect(src).toContain('x: 192, y: 480, w: 96, shape: "ellipse"');
    // Untouched, every element goes out as it came; the group whole.
    const back = await again(dir);
    // Read again, each element is its items once more, with the element kept beside them.
    const xmlOf = (d: DeckModel) => [...new Set(d.slides[1]!.items.flatMap((i) => (i.kind === "carried" ? [] : [i.source?.xml ?? i.group?.part.xml ?? ""])))];
    expect(back.deck.slides[1]!.items.map((i) => i.kind)).toEqual(own.map((i) => i.kind));
    const xml = xmlOf(back.deck).join("");
    for (const name of ["Boxed", "Turned", "Arrow", "Brace", "Oval", "Pair"]) expect(xml).toContain(`name="${name}"`);
    expect(xml).toContain('rot="1800000"');
    expect(xml).toContain("<p:grpSp ");
    // One item changed by hand: written as it is now; the group's other member keeps the group from going out whole.
    const path = join(dir, `slides/${plan.report.slides[1]!.id}.tsx`);
    writeFileSync(path, readFileSync(path, "utf8").replace('text: "Inside"', 'text: "Changed"').replace('x: 96, y: 480', 'x: 100, y: 480'));
    const edited2 = await again(dir);
    const xml2 = xmlOf(edited2.deck).join("");
    expect(xml2).not.toContain('name="Boxed"');
    expect(xml2).not.toContain('name="Pair"');
    const shapes = edited2.deck.slides[1]!.items.filter((i) => i.kind === "shape");
    expect(shapes.some((i) => i.kind === "shape" && i.text?.paragraphs[0]?.runs[0]?.text === "Changed")).toBe(true);
    expect(shapes.filter((i) => i.kind === "shape" && i.shape === "ellipse").length).toBeGreaterThan(0);
  });

  test("a table in the brand's tones comes in as a table item and goes out as it came; one in other colours stays carried", async () => {
    const ln = (side: string) => `<a:${side} w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:${side}>`;
    const lines = ["lnL", "lnR", "lnT", "lnB"].map(ln).join("");
    const cell = (t: string, fill: string, more = "") => `<a:tc${more}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${t}</a:t></a:r></a:p></a:txBody><a:tcPr>${lines}${fill}</a:tcPr></a:tc>`;
    const scheme = '<a:solidFill><a:schemeClr val="accent2"/></a:solidFill>';
    const off = '<a:solidFill><a:srgbClr val="E07021"/></a:solidFill>';
    const frame = (id: number, name: string, y: number, tbl: string) =>
      `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${name}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="914400" y="${y}"/><a:ext cx="3657600" cy="740000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${tbl}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const grid = '<a:tblGrid><a:gridCol w="2438400"/><a:gridCol w="1219200"/></a:tblGrid>';
    const explicit = frame(90, "Prices", 914400, `<a:tblPr firstRow="1"/>${grid}<a:tr h="370000">${cell("Plan", scheme)}${cell("Price", scheme)}</a:tr><a:tr h="370000">${cell("Team", "<a:noFill/>", ' gridSpan="2"')}<a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr/></a:tc></a:tr>`);
    // A table drawn by a style of the file's own: lines in the text colour, a filled header row.
    const styleId = "{11111111-2222-4333-8444-555555555555}";
    const bdr = ["left", "right", "top", "bottom", "insideH", "insideV"].map((e) => `<a:${e}><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln></a:${e}>`).join("");
    const style = `<a:tblStyle styleId="${styleId}" styleName="Test lines"><a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"/></a:tcTxStyle><a:tcStyle><a:tcBdr>${bdr}</a:tcBdr><a:fill><a:noFill/></a:fill></a:tcStyle></a:wholeTbl><a:firstRow><a:tcTxStyle b="on"/><a:tcStyle><a:tcBdr/><a:fill>${scheme}</a:fill></a:tcStyle></a:firstRow></a:tblStyle>`;
    const bare = (t: string) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${t}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
    const styled = frame(91, "Styled", 2286000, `<a:tblPr firstRow="1"><a:tableStyleId>${styleId}</a:tableStyleId></a:tblPr>${grid}<a:tr h="370000">${bare("Seat")}${bare("Count")}</a:tr><a:tr h="370000">${bare("Free")}${bare("1")}</a:tr>`);
    const offTone = frame(92, "Orange", 3657600, `<a:tblPr/>${grid}<a:tr h="370000">${cell("A", off)}${cell("B", off)}</a:tr>`);
    const bulleted = frame(94, "Bulleted", 6400800, `<a:tblPr/>${grid}<a:tr h="370000">${cell("A", scheme).replace("<a:p>", '<a:p><a:pPr marL="342900" indent="-342900"><a:buChar char="•"/></a:pPr>')}${cell("B", scheme)}</a:tr>`);
    const unknown = frame(93, "Unknown", 5029200, `<a:tblPr><a:tableStyleId>{99999999-2222-4333-8444-555555555555}</a:tableStyleId></a:tblPr>${grid}<a:tr h="370000">${bare("C")}${bare("D")}</a:tr>`);
    const { file, bytes } = await edited({
      "ppt/slides/slide2.xml": (x) => x.replace("</p:spTree>", `${explicit}${styled}${offTone}${unknown}${bulleted}</p:spTree>`),
      "ppt/tableStyles.xml": (x) => x.replace(/<a:tblStyleLst([^>]*)\/>/, `<a:tblStyleLst$1>${style}</a:tblStyleLst>`),
    });
    const first = readPptx(bytes).deck.slides[1]!.items;
    const tables = first.filter((i) => i.kind === "table");
    expect(tables.length).toBe(2);
    const [a, b] = tables.map((t) => (t.kind === "table" ? t.table : null));
    expect(a!.header).toBe(true);
    expect(a!.rows[1]!.cells[0]!.span).toBe(2);
    expect(a!.rows[1]!.cells[1]).toBeNull();
    expect(b!.fills.head).toEqual(a!.fills.head);
    expect(b!.rows[0]!.cells[0]!.paragraphs[0]!.runs[0]!.text).toBe("Seat");
    expect(first.filter((i) => i.kind === "carried").map((i) => (i.kind === "carried" ? i.why : ""))).toEqual(["a table in colours between the brand's tones", "a table in a style the file does not hold", "a table with bullets or indented levels in a cell"]);
    const { dir, plan } = await importNew(file, "foreign");
    expect(plan.report.slides[1]!.carried.filter((c) => c.reason.startsWith("unsupported")).map((c) => [c.reason, c.detail])).toEqual([
      ["unsupported-element:table", "a table in colours between the brand's tones"],
      ["unsupported-element:table", "a table in a style the file does not hold"],
      ["unsupported-element:table", "a table with bullets or indented levels in a cell"],
    ]);
    const id = plan.report.slides[1]!.id;
    const src = String(plan.write.get(`slides/${id}.tsx`));
    expect(src.match(/kind: "table"/g)?.length).toBe(2);
    expect(src).toContain('[{"text":"Team","span":2},null]');
    // Untouched, both go out as they came.
    const back = await again(dir);
    const xml = back.deck.slides[1]!.items.flatMap((i) => (i.kind === "table" ? [i.source?.xml ?? ""] : [])).join("");
    expect(xml).toContain('name="Prices"');
    expect(xml).toContain('name="Styled"');
    // A cell changed by hand: that table is written as it is now, the other still as it came.
    const path = join(dir, `slides/${id}.tsx`);
    writeFileSync(path, readFileSync(path, "utf8").replace('"Seat"', '"Seats"'));
    const changed = (await again(dir)).deck.slides[1]!.items.filter((i) => i.kind === "table");
    expect(changed.map((i) => (i.kind === "table" ? !!i.source : null))).toEqual([true, false]);
    const seats = changed[1]!;
    expect(seats.kind === "table" && seats.table.rows[0]!.cells[0]!.paragraphs[0]!.runs[0]!.text).toBe("Seats");
  });

  test("words in a shape or a group in colours between the brand's tones stay carried", async () => {
    const off = '<a:solidFill><a:srgbClr val="E07021"/></a:solidFill>';
    const xf = (x: number) => `<a:xfrm><a:off x="${x}" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm>`;
    const words = '<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Words</a:t></a:r></a:p></p:txBody>';
    const sp = (id: number, x: number, body: string) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="S${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xf(x)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${off}</p:spPr>${body}</p:sp>`;
    // A theme colour made darker is only near the tone it is read as.
    const shaded = `<p:sp><p:nvSpPr><p:cNvPr id="93" name="Shaded"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xf(5486400)}<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></p:spPr>${words}</p:sp>`;
    const tree = shaded + sp(90, 914400, words) + `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="91" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="914400" y="3657600"/><a:ext cx="1828800" cy="914400"/><a:chOff x="914400" y="914400"/><a:chExt cx="1828800" cy="914400"/></a:xfrm></p:grpSpPr>${sp(92, 914400, '<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>')}</p:grpSp>`;
    const { bytes } = await edited({ "ppt/slides/slide2.xml": (x) => x.replace("</p:spTree>", `${tree}</p:spTree>`) });
    const carried = readPptx(bytes).deck.slides[1]!.items.filter((i) => i.kind === "carried");
    expect(carried.length).toBe(3);
  });

  test("a soft return stays a line break in its paragraph", async () => {
    const { dir, plan } = await importNew(await foreignFile(), "foreign");
    const all = [...plan.write.values()].filter((v): v is string => typeof v === "string").join("\n");
    expect(all).toContain("\\u2028second line");
    const back = await modelOf(dir);
    const inItems = back.slides.flatMap((s) => s.items).flatMap((it) => (it.kind === "text" ? it.paragraphs : []));
    const inParts = back.slides.flatMap((s) => s.parts).flatMap((p) => ("paragraphs" in p.content ? p.content.paragraphs : []));
    // One paragraph holding both lines, not two paragraphs.
    expect([...inItems, ...inParts].some((p) => p.runs.map((r) => r.text).join("").includes("\nsecond line"))).toBe(true);
  });
});

describe("steps and transitions", () => {
  const STEPS = `import { BulletsSlide } from "@liebstoeckel/components";
export default () => <BulletsSlide title="Three findings" bullets={["Bees", "Clover"]} layer={[
  { id: "box", kind: "shape", shape: "rect", x: 880, y: 430, w: 320, h: 104, reveal: 2 },
  { id: "note", kind: "text", x: 904, y: 452, w: 272, text: "First", reveal: 5 },
  { id: "arrow", kind: "shape", shape: "arrow", x: 870, y: 470, w: -110, h: -70, reveal: 5 },
  { id: "last", kind: "text", x: 100, y: 600, w: 272, text: "Last", reveal: 9 },
  { id: "always", kind: "text", x: 100, y: 40, w: 272, text: "Always" },
]} />;
`;
  const free = (transition: string | null, text: string) => `import { Layer } from "@liebstoeckel/components";
${transition ? `export const transition = ${JSON.stringify(transition)};\n` : ""}export default () => <Layer items={[{ id: "t", kind: "text", x: 100, y: 100, w: 400, text: ${JSON.stringify(text)}, reveal: 1 }]} />;
`;
  function stepsDeck(deckTransition: string | null = "slide") {
    const dir = fresh("steps");
    writeDeck(dir, {
      "slides/01-steps.tsx": STEPS,
      "slides/02-fade.tsx": free("fade", "Fades in"),
      "slides/03-cut.tsx": free("none", "Cuts in"),
      "slides/04-zoom.tsx": free("zoom", "Zooms in"),
      "main.tsx": `import { Present } from "@liebstoeckel/engine";\nimport * as S1 from "./slides/01-steps";\nimport * as S2 from "./slides/02-fade";\nimport * as S3 from "./slides/03-cut";\nimport * as S4 from "./slides/04-zoom";\n<Present title="Steps" brands={["liebstoeckel"]}${deckTransition ? ` transition="${deckTransition}"` : ""} slides={[S1, S2, S3, S4]} />;\n`,
    });
    return dir;
  }

  test("steps go out as on-click builds in their order, transitions as fade and push; a zoom is reported as dropped", async () => {
    const dir = stepsDeck();
    const r = await exportPptx({ dir, out: join(dir, "..", "steps.pptx"), renderer: null });
    const zip = openZip(r.bytes);
    const xml = (k: number) => new TextDecoder().decode(zip.read(`ppt/slides/slide${k}.xml`));
    // Three steps (2, 5 and 9), the arrow with the note.
    expect(xml(1).match(/<p:cond delay="indefinite"\/>/g)).toHaveLength(3);
    expect(xml(1).match(/nodeType="clickEffect"/g)).toHaveLength(3);
    expect(xml(1).match(/nodeType="withEffect"/g)).toHaveLength(1);
    expect(xml(1)).toContain('<p:push dir="l"/>');
    expect(xml(2)).toContain("<p:fade/>");
    expect(xml(3)).not.toContain("<p:transition");
    expect(xml(4)).not.toContain("<p:transition");
    expect(r.report.warnings.filter((w) => w.code === "dropped").map((w) => w.slide)).toEqual([4]);
  });

  test("they come back the same, into a new deck and into the deck they came from", async () => {
    const dir = stepsDeck();
    const before = await modelOf(dir);
    expect(before.slides[0]!.items.map((i) => i.reveal)).toEqual([1, 2, 2, 3, undefined]);
    const { file } = await exported(dir);
    const { dir: back, plan } = await importNew(file);
    expect(shape(await modelOf(back))).toEqual(shape(before));
    // The deck's own transition is the one most slides have: the cut (the zoom left none).
    expect(String(plan.write.get("main.tsx"))).toContain('transition="none"');
    const slides = plan.report.slides.map((s) => String(plan.write.get(`slides/${s.id}.tsx`)));
    expect(slides[0]).toContain('export const transition = "slide";');
    expect(slides[0]).toContain('{ id: "note", kind: "text", x: 904, y: 452, w: 272, reveal: 2, text: "First" }');
    expect(slides[1]).toContain('export const transition = "fade";');
    expect(slides[2]).not.toContain("export const transition");
    // Into the deck it came from: nothing changed, nothing to write.
    const same = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    expect(same.write.size).toBe(0);
  });

  test("a transition and a step changed in the file come back into the deck; the other slides keep their source", async () => {
    const dir = stepsDeck(null);
    const { file, bytes } = await exported(dir);
    const kept = readFileSync(join(dir, "slides/04-zoom.tsx"), "utf8");
    // The second slide pushes now; the first slide's last step comes with the one before.
    let edited = editPart(bytes, "ppt/slides/slide2.xml", (x) => x.replace("<p:fade/>", '<p:push dir="l"/>'));
    // The last click's effect moved into the click before it, with it.
    edited = editPart(edited, "ppt/slides/slide1.xml", (x) =>
      x.replace(/(<\/p:childTnLst><\/p:cTn><\/p:par><\/p:childTnLst><\/p:cTn><\/p:par>)<p:par><p:cTn id="\d+" fill="hold"><p:stCondLst><p:cond delay="indefinite"\/><\/p:stCondLst><p:childTnLst><p:par><p:cTn id="\d+" fill="hold"><p:stCondLst><p:cond delay="0"\/><\/p:stCondLst><p:childTnLst>(<p:par>(?:(?!<p:cond delay="indefinite").)*?)<\/p:childTnLst><\/p:cTn><\/p:par><\/p:childTnLst><\/p:cTn><\/p:par>(<\/p:childTnLst><\/p:cTn><p:prevCondLst>)/, (_m, close: string, effect: string, tail: string) => `${effect.replace('nodeType="clickEffect"', 'nodeType="withEffect"')}${close}${tail}`),
    );
    writeFileSync(file, edited);
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    applyPlan(plan, dir);
    expect(plan.slides.filter((s) => s.change !== "keep").map((s) => s.file)).toEqual(["slides/01-steps.tsx", "slides/02-fade.tsx"]);
    const after = await modelOf(dir);
    expect(after.slides[0]!.items.map((i) => i.reveal)).toEqual([1, 2, 2, 2, undefined]);
    expect(after.slides[1]!.transition).toEqual({ kind: "push" });
    expect(readFileSync(join(dir, "slides/02-fade.tsx"), "utf8")).toContain('export const transition = "slide";');
    // The first slide kept the transition it stated, the zoom slide its source.
    expect(readFileSync(join(dir, "slides/01-steps.tsx"), "utf8")).not.toContain("export const transition");
    expect(readFileSync(join(dir, "slides/04-zoom.tsx"), "utf8")).toBe(kept);
  });
});
