// The walk in the export and back: a slide drawn by its own code leaves as what the browser
// drew (here a captured visx-showcase slide, handed in by a fake renderer, no browser), its
// source carried beside its items, and comes back into its deck as that source.
import { BRAND } from "../fixtures/model";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportPptx, planImport, reportLines, type SlidePage, type SlideRenderer } from "../cli";
import { readPptx } from "../read";
import { openZip, writeZip } from "../zip";
import { isPictureReason, type PptxReport } from "../report";
import { slideState } from "../state";
import { capturePage, IN_PAGE, layoutSignature, relayoutSvg, settled } from "./capture";
import { nodeIds, pictureReason, walkReport } from "./export";
import { planSlide } from "./plan";
import { putEcho, takeEcho } from "./echo";
import { writePng } from "../import/png";
import type { Capture } from "./types";

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
/** The slide as a page draws it at device scale 2: one flat colour (the self-check's render
 *  and its echo agree, so the loop turns nothing). */
const SLIDE = writePng({ width: 2560, height: 1440, channels: 3, data: new Uint8Array(2560 * 1440 * 3).fill(40) });
const fixture = async (name: string): Promise<Capture> => Bun.file(join(import.meta.dir, "fixtures", `${name}.json`)).json();

let root: string;
let cap: Capture;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "lst-pptx-walk-"));
  cap = await fixture("visx-showcase-02");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TITLE = `import { TitleSlide } from "@liebstoeckel/components";
export default () => <TitleSlide title="Field notes" subtitle="Spring" />;
`;
const CUSTOM = `export default () => <div className="grid"><h2>Our own drawing</h2></div>;
`;
const PLUGIN = `import { Plugin } from "@liebstoeckel/engine";
export default () => <Plugin id="poll" props={{ question: "Which?" }} />;
`;

function deck(name: string, slides: Record<string, string>): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "slides"), { recursive: true });
  writeFileSync(join(dir, "index.html"), '<!doctype html><html><head><title>t</title></head><body data-brand="liebstoeckel"><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>');
  const files = Object.keys(slides);
  const imports = files.map((f, i) => `import S${i} from "./slides/${f.replace(/\.tsx$/, "")}";`);
  writeFileSync(join(dir, "main.tsx"), `import { createRoot } from "react-dom/client";\nimport { Present } from "@liebstoeckel/engine";\n${imports.join("\n")}\ncreateRoot(document.getElementById("root")!).render(<Present title="Field notes" brands={["liebstoeckel"]} slides={[${files.map((_, i) => `S${i}`).join(", ")}]} />);\n`);
  for (const [f, src] of Object.entries(slides)) writeFileSync(join(dir, "slides", f), src);
  return dir;
}

/** The slide at device scale 2 with a box of another colour (canvas pixels). */
function slideWith(box: { x: number; y: number; w: number; h: number }): Uint8Array {
  const data = new Uint8Array(2560 * 1440 * 3).fill(40);
  for (let y = box.y * 2; y < (box.y + box.h) * 2; y++) for (let x = box.x * 2; x < (box.x + box.w) * 2; x++) data.set([250, 200, 20], (y * 2560 + x) * 3);
  return writePng({ width: 2560, height: 1440, channels: 3, data });
}

/** How the self-check's echo of the file comes out: the slide drawn differently (a PNG), or
 *  the same as the slide (null). */
type Echo = (html: string) => Uint8Array | null;

/** A page that answers the walk's in-page functions with a captured slide. */
function fakePage(c: Capture, shots: Array<{ clip?: unknown; transparent?: boolean }>, echo: Echo = () => null): SlidePage {
  let shown: Uint8Array | null = null;
  return {
    async evaluate(fn, arg) {
      if (fn === (putEcho as unknown)) shown = echo((arg as { html: string }).html);
      if (fn === (takeEcho as unknown)) shown = null;
      if (fn === (capturePage as unknown)) return { ...c, origin: { x: 0, y: 0 }, k: 1 } as never;
      if (fn === (settled as unknown)) return true as never;
      if (fn === (layoutSignature as unknown)) return "still" as never;
      if (fn === (relayoutSvg as unknown)) return 0 as never;
      return true as never;
    },
    async screenshot(o = {}) {
      shots.push(o);
      return o.transparent ? PNG : (shown ?? SLIDE);
    },
    wait: async () => {},
    advance: async () => {},
  };
}

/** A renderer that draws every picture asked for as a tiny PNG and shows every slide as the capture. */
function fakeRenderer(c: Capture, echo?: Echo): SlideRenderer & { asked: number[]; visited: number[]; shots: Array<{ clip?: unknown; transparent?: boolean }> } {
  const asked: number[] = [];
  const visited: number[] = [];
  const shots: Array<{ clip?: unknown; transparent?: boolean }> = [];
  return {
    asked,
    visited,
    shots,
    count: async () => 0,
    async render(requests) {
      for (const r of requests) if (r.slide) asked.push(r.index);
      return new Map(requests.map((r) => [r.index, { ...(r.slide ? { slide: PNG } : {}), ...(r.backdrop ? { backdrop: PNG } : {}) }]));
    },
    async visit(indices, fn) {
      for (const i of indices) {
        visited.push(i);
        await fn(i, fakePage(c, shots, echo));
      }
    },
  };
}

const MANIFEST = "customXml/item1.xml";
/** No deck build in these tests: the tracing says so and the slide stays untraced. */
const noBuild = async (): Promise<string> => {
  throw new Error("no build here");
};
const manifestOf = (bytes: Uint8Array) => new TextDecoder().decode(openZip(bytes).read(MANIFEST));

describe("the walk in the export", () => {
  test("a custom slide leaves drawn: its words as text boxes, charts as pictures, its source carried", async () => {
    const dir = deck("drawn", { "01-title.tsx": TITLE, "02-custom.tsx": CUSTOM, "03-poll.tsx": PLUGIN });
    const renderer = fakeRenderer(cap);
    const { report, bytes } = await exportPptx({ dir, out: join(root, "drawn.pptx"), renderer, markedBuild: noBuild });
    expect(renderer.visited).toEqual([1]);
    // Only the plugin slide is drawn as a picture of the whole slide.
    expect(renderer.asked).toEqual([2]);
    expect(report.counts).toEqual({ native: 1, free: 0, drawn: 1, carried: 1 });
    const s = report.slides[1]!;
    expect(s.became).toBe("drawn");
    expect(s.carried).toEqual([]);
    expect(s.walk!.share.words).toBeGreaterThan(0.9);
    expect(s.walk!.share.area).toBeGreaterThan(0);
    expect(s.walk!.pictures.length).toBeGreaterThan(0);
    expect(s.walk!.pictures.every((p) => isPictureReason(p.reason) && /^walk\.[tspg]\d+(\.[tspg]\d+)*$/.test(p.item))).toBe(true);
    expect(s.walk!.pictures.some((p) => p.reason === "chart")).toBe(true);
    expect(report.slides[2]).toMatchObject({ became: "picture", carried: [{ part: "slide", reason: "plugin" }] });
    // Its h2 is its title: the title placeholder, on the title-only layout. Its colours (a
    // capture of another brand's slide in this deck's brand) stay literal, each listed once.
    expect(s.outline).toEqual({ title: "placeholder", item: "walk.t3" });
    expect(s.walk!.colors.literal).toContain("#CAFF4D");
    expect(new Set(s.walk!.colors.literal).size).toBe(s.walk!.colors.literal.length);
    expect(reportLines(report)).toContain(`   ${s.walk!.colors.literal.length} colors kept literal, not brand tones`);
    const zip = openZip(bytes);
    const slideXml = new TextDecoder().decode(zip.read("ppt/slides/slide2.xml"));
    expect(slideXml.match(/<p:ph type="title"\/>/g)?.length).toBe(1);
    expect(slideXml).toMatch(/name="lst:02-custom\/walk\.t3"\/><p:cNvSpPr><a:spLocks noGrp="1"\/><\/p:cNvSpPr><p:nvPr><p:ph type="title"\/>/);
    const rel = new TextDecoder().decode(zip.read("ppt/slides/_rels/slide2.xml.rels")).match(/slideLayouts\/(slideLayout\d+\.xml)/)![1]!;
    expect(new TextDecoder().decode(zip.read(`ppt/slideLayouts/${rel}`))).toContain('<p:cSld name="Title Only">');
    // Pictures of single elements on a transparent ground; the self-check's two renders of
    // the whole slide (its own drawing and the echo of what the file holds).
    expect(renderer.shots.filter((o) => o.transparent && o.clip).length).toBeGreaterThan(0);
    expect(renderer.shots.filter((o) => !o.transparent)).toEqual([{ clip: { x: 0, y: 0, width: 1280, height: 720 } }, { clip: { x: 0, y: 0, width: 1280, height: 720 } }]);

    const xml = manifestOf(bytes);
    expect(xml).toContain('<lst:carried walk="1" why="drawn by the slide&apos;s own code" file="slides/02-custom.tsx"');
    const back = readPptx(bytes).deck;
    const drawn = back.slides[1]!;
    expect(drawn.carried?.walked).toBe(true);
    expect(drawn.carried?.picture).toBeNull();
    expect(drawn.carried?.source?.text).toBe(CUSTOM);
    expect(drawn.items.length).toBeGreaterThan(5);
    expect(drawn.items.every((it) => it.id.startsWith("walk."))).toBe(true);
    // Its trace: why its words are not traced here, and every item's print.
    expect(xml).toContain('<lst:trace version="1" tracer="tsx-literals" untraced="build">');
    expect(drawn.carried?.trace?.items.map((i) => i.id)).toEqual(drawn.items.map((i) => i.id));
    expect(drawn.layout).toBeNull();
    expect(drawn.parts).toEqual([]);
    const words = JSON.stringify(drawn.items);
    expect(words).toContain("A strong quarter, at a glance.");
    // The state the manifest records is what a reader reads back of the slide.
    const recorded = [...xml.matchAll(/<lst:slide id="02-custom"[\s\S]*?<\/lst:slide>/g)][0]![0];
    for (const [k, h] of slideState(drawn)) expect(recorded).toContain(`<lst:state key="${k}" hash="${h}"/>`);
  });

  test("the terminal report counts drawn slides and charts, one line only for other pictures", async () => {
    const dir = deck("lines", { "01-custom.tsx": CUSTOM });
    const { report } = await exportPptx({ dir, out: join(root, "lines.pptx"), renderer: fakeRenderer(cap), markedBuild: noBuild });
    const lines = reportLines(report);
    expect(lines[0]).toMatch(/\(0 native, 0 free layer, 1 drawn, 0 as pictures\); \d+ charts? as pictures$/);
    const other = report.slides[0]!.walk!.pictures.filter((p) => p.reason !== "chart");
    expect(lines.filter((l) => l.startsWith("   slide 1: drawn")).length).toBe(other.length ? 1 : 0);
  });

  test("--slide-pictures: today's whole-slide pictures and today's report", async () => {
    const dir = deck("pictures", { "01-title.tsx": TITLE, "02-custom.tsx": CUSTOM });
    const renderer = fakeRenderer(cap);
    const { report, bytes } = await exportPptx({ dir, out: join(root, "pictures.pptx"), renderer, slidePictures: true });
    expect(renderer.visited).toEqual([]);
    expect(renderer.asked).toEqual([1]);
    expect(report.slides[1]).toEqual({ n: 2, id: "02-custom", title: "", became: "picture", hidden: false, carried: [{ part: "slide", reason: "custom-component", detail: "drawn by the slide's own code" }] });
    expect(manifestOf(bytes)).not.toContain('walk="1"');
    expect(readPptx(bytes).deck.slides[1]!.carried?.picture).not.toBeNull();
  });

  test("a slide that cannot be walked is the whole slide as one picture, said as walk-floor", async () => {
    const dir = deck("floor", { "01-custom.tsx": CUSTOM });
    const renderer = fakeRenderer(cap);
    renderer.visit = async (indices, fn) => {
      for (const i of indices) await fn(i, { ...fakePage(cap, []), evaluate: async () => { throw new Error("the page went away"); } });
    };
    const { report } = await exportPptx({ dir, out: join(root, "floor.pptx"), renderer });
    expect(report.slides[0]).toMatchObject({ became: "picture", carried: [{ part: "slide", reason: "walk-floor" }] });
    expect(report.slides[0]!.carried[0]!.detail).toContain("the page went away");
    expect(reportLines(report).some((l) => l.includes("slide 1: one picture (walk-floor)") && l.includes("--slide-pictures"))).toBe(true);
  });
});

describe("a drawn slide back into its deck", () => {
  async function exported(name: string) {
    const dir = deck(name, { "01-title.tsx": TITLE, "02-custom.tsx": CUSTOM });
    const file = join(root, `${name}.pptx`);
    const { bytes } = await exportPptx({ dir, out: file, renderer: fakeRenderer(cap), markedBuild: noBuild });
    return { dir, file, bytes };
  }

  test("untouched, it comes back as its source and the import writes nothing", async () => {
    const { dir, file } = await exported("back");
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    expect(plan.write.size).toBe(0);
    expect(plan.slides.map((s) => s.change)).toEqual(["keep", "keep"]);
  });

  test("edited in the file, its source stays byte for byte and the change is said", async () => {
    const { dir, file, bytes } = await exported("edited");
    const zip = openZip(bytes);
    const part = zip.names.find((n) => /^ppt\/slides\/slide2\.xml$/.test(n))!;
    const edited = writeZip(zip.names.map((name) => ({ name, data: name === part ? new TextEncoder().encode(new TextDecoder().decode(zip.read(name)).replace("A strong quarter", "A great quarter")) : zip.read(name) })));
    writeFileSync(file, edited);
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null });
    expect(plan.slides.map((s) => s.change)).toEqual(["keep", "keep"]);
    expect(plan.write.size).toBe(0);
    const report = plan.report as PptxReport;
    // The marked build failed here, so its words are not traced: the edit is said, not taken.
    expect(report.findings).toEqual([{ slide: 2, item: "walk.t3", kind: "text-computed", next: expect.stringContaining("not traced (build)") }]);
    expect(readFileSync(join(dir, "slides", "02-custom.tsx"), "utf8")).toBe(CUSTOM);
  });

  test("into a new deck, it comes in as its drawn text and shapes", async () => {
    const { bytes } = await exported("fresh-src");
    const file = join(root, "fresh.pptx");
    writeFileSync(file, bytes);
    const plan = await planImport({ file, target: { kind: "new", dir: join(root, "fresh"), name: "fresh" }, deckcraft: null });
    const s = (plan.report as PptxReport).slides[1]!;
    expect(s.became).toBe("free");
    expect(s.carried[0]!.reason).toBe("custom-component");
    expect(s.carried[0]!.detail).toContain("drawn text, shapes and pictures");
    // Its groups come in as carried elements, as any file's groups do.
    expect(s.carried.slice(1).every((c) => c.reason === "unsupported-element:group" || c.reason === "no-renderer")).toBe(true);
  });
});

describe("the walk's report pieces", () => {
  test("picture reasons: charts, the rule that sent an element to a picture", () => {
    expect(pictureReason("chart")).toBe("chart");
    expect(pictureReason("filter")).toBe("rule:filter");
    expect(pictureReason("replaced:img")).toBe("rule:replaced-img");
    expect(isPictureReason("rule:replaced-img")).toBe(true);
    expect(isPictureReason("rule:")).toBe(false);
    expect(isPictureReason("picture")).toBe(false);
  });

  test("ids follow the writer's: walk.<kind><n>, a group's children under it", () => {
    const nodes = planSlide(cap);
    const ids = [...nodeIds(nodes).values()];
    expect(ids.length).toBe(new Set(ids).size);
    expect(ids.every((id) => /^walk\.[tspg]\d+(\.[tspg]\d+)*$/.test(id))).toBe(true);
    const r = walkReport(nodes, cap, BRAND);
    for (const v of Object.values(r.share)) expect(v >= 0 && v <= 1 && Math.round(v * 100) === v * 100).toBe(true);
  });
});

describe("the self-check in the export", () => {
  test("words drawn differently become a picture of their own, reported as self-check", async () => {
    const dir = deck("checked", { "01-custom.tsx": CUSTOM });
    // The headline draws differently while the file holds it as words.
    const renderer = fakeRenderer(cap, (html) => (html.includes("A strong quarter") ? slideWith({ x: 96, y: 191, w: 686, h: 63 }) : null));
    const { report } = await exportPptx({ dir, out: join(root, "checked.pptx"), renderer });
    const s = report.slides[0]!;
    expect(s.became).toBe("drawn");
    const checked = s.walk!.pictures.filter((p) => p.reason === "self-check");
    expect(checked).toHaveLength(1);
    expect(checked[0]!.item).toMatch(/^walk\.p\d+$/);
    expect(checked[0]!.detail).toBe("drew differently from the slide in the export's own check");
    expect(s.walk!.share.words).toBeLessThan(1);
    expect(s.walk!.share.words).toBeGreaterThan(0.5);
    expect(reportLines(report)[1]).toBe("   slide 1: drawn, 1 picture (self-check), 70% of words native");
  });

  test("a difference nothing native explains leaves the whole slide one picture (walk-floor)", async () => {
    const dir = deck("floored", { "01-custom.tsx": CUSTOM });
    const renderer = fakeRenderer(cap, () => slideWith({ x: 1000, y: 600, w: 270, h: 110 }));
    const { report } = await exportPptx({ dir, out: join(root, "floored.pptx"), renderer });
    expect(report.slides[0]).toMatchObject({ became: "picture", carried: [{ part: "slide", reason: "walk-floor" }] });
    expect(report.slides[0]!.carried[0]!.detail).toContain("the export's own check");
    expect(report.slides[0]!.walk).toBeUndefined();
    expect(renderer.asked).toEqual([0]);
    expect(reportLines(report).join("\n")).toContain("slide 1: one picture (walk-floor)");
  });

  test("the rules the package ships send nothing to a picture once text/italic is native", async () => {
    const dir = deck("ruled", { "01-custom.tsx": CUSTOM });
    const { report } = await exportPptx({ dir, out: join(root, "ruled.pptx"), renderer: fakeRenderer(cap) });
    expect(report.slides[0]!.walk!.pictures.every((p) => p.reason === "chart")).toBe(true);
  });
});

describe("the functions that run in the page", () => {
  // They are sent as source: each must stand on its own, with nothing from this module.
  test("each one runs from its source alone", () => {
    const doc = { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, getAnimations: () => [], head: { appendChild() {} }, body: { appendChild() {} }, fonts: { ready: Promise.resolve() }, createElement: () => ({ remove() {}, style: {}, querySelectorAll: () => [] }) };
    class Observer {
      observe() {}
    }
    for (const [name, fn] of Object.entries(IN_PAGE)) {
      const fresh = new Function("document", "MutationObserver", `"use strict"; return (${fn.toString()});`)(doc, Observer) as (arg?: unknown) => unknown;
      expect(() => fresh({ i: 1, scope: "tree" }), name).not.toThrow();
    }
  });
});
