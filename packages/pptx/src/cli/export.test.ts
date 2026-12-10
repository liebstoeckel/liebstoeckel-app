import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPptx } from "../read";
import { exportPptx, PptxExportError, reportLines, type RenderRequest, type SlideRenderer } from ".";
import { reasonOfCode } from "../source/model";
import { figureText, headingPx } from "../source/layouts";
import { fontFamily } from "../source/brand";

// A 2x2 PNG (the pictures a fake renderer draws, and a deck's own photo).
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

let root: string;
const deck = (name: string, slides: Record<string, string>, list: string[] | string, extra = "") => {
  const dir = join(root, name);
  mkdirSync(join(dir, "slides"), { recursive: true });
  mkdirSync(join(dir, "charts"), { recursive: true });
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), '<!doctype html><html><head><title>t</title></head><body data-brand="liebstoeckel"><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>');
  writeFileSync(join(dir, "charts", "BarChart.tsx"), "export function BarChart() { return null; }\n");
  writeFileSync(join(dir, "assets", "photo.png"), PNG);
  const imports = Object.keys(slides).map((f, i) => `import S${i} from "./slides/${f.replace(/\.tsx$/, "")}";`);
  const items = typeof list === "string" ? null : list.map((entry) => entry.replace(/\$(\d+)/g, "S$1"));
  writeFileSync(join(dir, "main.tsx"), `import { createRoot } from "react-dom/client";\nimport { Present } from "@liebstoeckel/engine";\n${imports.join("\n")}\n${extra}\ncreateRoot(document.getElementById("root")!).render(<Present title="Field notes" brands={["liebstoeckel"]} slides={${items ? `[${items.join(", ")}]` : list}} />);\n`);
  for (const [f, src] of Object.entries(slides)) writeFileSync(join(dir, "slides", f), src);
  return dir;
};

const TITLE = `import { TitleSlide } from "@liebstoeckel/components";
export default () => <TitleSlide kicker="Spring" title="Field notes" subtitle="What the **meadow** told us" byline="The survey team" date="May 2026" />;
export const notes = "Welcome. One minute of context.";
`;
const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";
export default () => <BulletsSlide title="Three findings" bullets={[{ text: "Bees came back", detail: "twice as many as last year" }, "Clover spread", "The pond held"]} />;
`;
const SECTION = `import { SectionSlide } from "@liebstoeckel/components";
export default () => <SectionSlide index={2} title="Counts" />;
`;
const CHART = `import { ChartSlide } from "@liebstoeckel/components";
import { BarChart } from "../charts/BarChart";
const data = [{ "label": "Mon", "value": 3 }, { "label": "Tue", "value": 5 }];
export default () => <ChartSlide title="Visits by day" insight="Tuesday wins"><BarChart data={data} /></ChartSlide>;
`;
const IMAGE = `import { ImageSlide } from "@liebstoeckel/components";
import photo from "../assets/photo.png";
export default () => <ImageSlide title="The pond" image={{ src: photo, alt: "A pond at dawn" }} caption="Early light" />;
`;
const LAYER = `import { Layer } from "@liebstoeckel/components";
export default () => <Layer items={[{ id: "hello", kind: "text", x: 100, y: 100, w: 400, text: "Hello **there**" }, { id: "box", kind: "shape", shape: "rect", x: 600, y: 300, w: 200, h: 100 }]} />;
`;
const CUSTOM = `export default () => <div className="grid">Our own drawing</div>;
`;
const PLUGIN = `import { Plugin } from "@liebstoeckel/engine";
export default () => <Plugin id="poll" props={{ question: "Which?" }} />;
`;

/** A renderer that draws every picture asked for as the 2x2 PNG, and remembers the asks. */
function fakeRenderer(count = 0): SlideRenderer & { asked: RenderRequest[] } {
  const asked: RenderRequest[] = [];
  return {
    asked,
    async count() {
      return count;
    },
    async render(requests) {
      asked.push(...requests);
      return new Map(requests.map((r) => [r.index, { ...(r.slide ? { slide: PNG } : {}), ...(r.backdrop ? { backdrop: PNG } : {}) }]));
    },
  };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lst-pptx-export-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("exportPptx", () => {
  test("a deck of layouts and free layer slides: native, with sections, hidden slides, levels, charts and notes", async () => {
    const dir = deck("core", { "01-title.tsx": TITLE, "02-bullets.tsx": BULLETS, "03-section.tsx": SECTION, "04-chart.tsx": CHART, "05-image.tsx": IMAGE, "06-layer.tsx": LAYER }, ["$0", "{ slide: $1, skip: true }", "$2", "$3", "$4", "$5"]);
    const renderer = fakeRenderer();
    const { report, bytes } = await exportPptx({ dir, out: join(root, "core.pptx"), renderer });
    expect(report).toMatchObject({ ok: true, action: "export", brand: { name: "liebstoeckel", proposed: false }, counts: { native: 5, free: 1, carried: 0 } });
    expect(report.slides.map((s) => [s.id, s.became, s.hidden])).toEqual([
      ["01-title", "layout:TitleSlide", false],
      ["02-bullets", "layout:BulletsSlide", true],
      ["03-section", "section", false],
      ["04-chart", "layout:ChartSlide", false],
      ["05-image", "layout:ImageSlide", false],
      ["06-layer", "free", false],
    ]);
    // Only the backdrop was drawn, once; the layout slides' parts were measured.
    expect(renderer.asked.filter((r) => r.slide || r.backdrop)).toEqual([{ index: 0, slide: false, backdrop: true, parts: true }]);
    expect(renderer.asked.filter((r) => r.parts).map((r) => r.index)).toEqual([0, 1, 2, 3, 4]);
    expect(report.warnings.filter((w) => w.code === "backdrop-flat")).toEqual([]);

    const back = readPptx(bytes).deck;
    expect(back.slides.map((s) => s.id)).toEqual(report.slides.map((s) => s.id));
    expect(back.slides[1]!.hidden).toBe(true);
    expect(back.sections).toEqual([
      { name: "Field notes", slides: ["01-title", "02-bullets"] },
      { name: "Counts", slides: ["03-section", "04-chart", "05-image", "06-layer"] },
    ]);
    expect(back.layouts.map((l) => l.name).sort()).toEqual(["BulletsSlide", "ChartSlide", "ImageSlide", "SectionSlide", "TitleSlide"]);
    expect(back.backdrop.picture).toBeDefined();
    const title = back.slides[0]!;
    expect(title.notes).toBe("Welcome. One minute of context.");
    expect(title.parts.map((p) => p.part)).toEqual(["kicker", "title", "subtitle", "byline"]);
    // Slides state their values, never the places their layout already gives.
    for (const s of back.slides) for (const p of s.parts) if (p.part !== "image") expect(p.frame).toBeUndefined();
    const bullets = back.slides[1]!.parts.find((p) => p.part === "bullets")!;
    expect("paragraphs" in bullets.content && bullets.content.paragraphs.map((p) => [p.level, p.runs.map((r) => r.text).join("")])).toEqual([
      [0, "Bees came back"],
      [1, "twice as many as last year"],
      [0, "Clover spread"],
      [0, "The pond held"],
    ]);
    const chart = back.slides[3]!.parts.find((p) => p.part === "chart")!;
    expect("chart" in chart.content && chart.content.chart).toMatchObject({ kind: "bar", categories: ["Mon", "Tue"], series: [{ values: [3, 5] }] });
    const image = back.slides[4]!.parts.find((p) => p.part === "image")!;
    expect("picture" in image.content && image.content.alt).toBe("A pond at dawn");
    expect(back.slides[5]!.items.map((i) => i.id)).toEqual(["layer.hello", "layer.box"]);
  });

  test("carried slides become their picture with their source, and the report says why", async () => {
    const dir = deck("carried", { "01-title.tsx": TITLE, "02-custom.tsx": CUSTOM, "03-poll.tsx": PLUGIN }, ["$0", "$1", "$2"]);
    const renderer = fakeRenderer();
    const { report, bytes } = await exportPptx({ dir, out: join(root, "carried.pptx"), renderer });
    expect(report.ok).toBe(true);
    expect(report.counts).toEqual({ native: 1, free: 0, drawn: 0, carried: 2 });
    expect(report.slides[1]).toMatchObject({ became: "picture", carried: [{ part: "slide", reason: "custom-component" }] });
    expect(report.slides[2]).toMatchObject({ became: "picture", carried: [{ part: "slide", reason: "plugin" }] });
    expect(reportLines(report).some((l) => l.includes("slide 3: carried (plugin)"))).toBe(true);
    const back = readPptx(bytes).deck;
    expect(back.slides[1]!.carried?.picture).not.toBeNull();
    expect(back.slides[1]!.carried?.source?.text).toBe(CUSTOM);
    expect(back.slides[2]!.carried?.source?.file).toBe("slides/03-poll.tsx");
  });

  test("without Chromium: an all-core deck exports with a flat backdrop, a carried slide fails with the hint", async () => {
    const core = deck("nochrome", { "01-title.tsx": TITLE }, ["$0"]);
    const { report } = await exportPptx({ dir: core, out: join(root, "nochrome.pptx"), renderer: null });
    expect(report.warnings.map((w) => w.code)).toContain("backdrop-flat");
    const carried = deck("nochrome-carried", { "01-title.tsx": TITLE, "02-custom.tsx": CUSTOM }, ["$0", "$1"]);
    const err = await exportPptx({ dir: carried, out: join(root, "x.pptx"), renderer: null }).catch((e) => e);
    expect(err).toBeInstanceOf(PptxExportError);
    expect(err).toMatchObject({ code: "chromium_missing" });
    expect(err.hint).toContain("liebstoeckel doctor --install-chromium");
  });

  test("a backdrop of the deck's own that changes from slide to slide: a slide whose backdrop differs carries its own", async () => {
    const dir = deck("sky", { "01-title.tsx": TITLE, "02-bullets.tsx": BULLETS, "03-section.tsx": SECTION }, ["$0", "$1", "$2"], "const Sky = () => null;");
    writeFileSync(join(dir, "main.tsx"), readFileSync(join(dir, "main.tsx"), "utf8").replace("slides={", "backdrop={Sky} slides={"));
    // The backdrop is drawn behind slides 1 and 3 alike, and otherwise behind slide 2.
    const other = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const asked: RenderRequest[] = [];
    const renderer: SlideRenderer = {
      count: async () => 0,
      async render(requests) {
        asked.push(...requests);
        return new Map(requests.map((r) => [r.index, r.backdrop ? { backdrop: r.index === 1 ? other : PNG } : {}]));
      },
    };
    const { bytes } = await exportPptx({ dir, out: join(root, "sky.pptx"), renderer });
    expect(asked.filter((r) => r.backdrop).map((r) => r.index)).toEqual([0, 1, 2]);
    const back = readPptx(bytes).deck;
    expect(back.slides.map((s) => !!s.background?.picture)).toEqual([false, true, false]);
  });

  test("--slides keeps a selection, numbered anew", async () => {
    const dir = deck("some", { "01-title.tsx": TITLE, "02-bullets.tsx": BULLETS, "03-section.tsx": SECTION }, ["$0", "$1", "$2"]);
    const { report } = await exportPptx({ dir, out: join(root, "some.pptx"), slides: (n) => [n - 1], renderer: null });
    expect(report.slides.map((s) => [s.n, s.id])).toEqual([[1, "03-section"]]);
  });

  test("a slide list built in code is drawn and carried whole", async () => {
    const dir = deck("coded", { "01-title.tsx": TITLE }, "makeSlides()", "const makeSlides = () => [S0, S0];");
    const { report } = await exportPptx({ dir, out: join(root, "coded.pptx"), renderer: fakeRenderer(2) });
    expect(report.slides.map((s) => s.became)).toEqual(["picture", "picture"]);
  });

  test("refuses a built deck and a folder that is not a deck", async () => {
    await expect(exportPptx({ dir: join(root, "deck.html") })).rejects.toMatchObject({ code: "pptx_needs_source", hint: "pass the deck folder: liebstoeckel export --dir <deck> --format pptx" });
    await expect(exportPptx({ dir: root })).rejects.toMatchObject({ code: "not_a_deck" });
  });
});

describe("the mapping's pieces", () => {
  test("why code is carried", () => {
    expect(reasonOfCode('<Plugin id="qa" />').reason).toBe("plugin");
    expect(reasonOfCode('import { CodeMagic } from "@liebstoeckel/engine/code";').reason).toBe("animated-code");
    expect(reasonOfCode("<Magic id='x'>hi</Magic>").reason).toBe("motion");
    expect(reasonOfCode("<div/>").reason).toBe("custom-component");
  });
  test("heading sizes follow the layouts' scale", () => {
    expect(headingPx("Short", "hero")).toBe(112);
    expect(headingPx("A".repeat(40), "large")).toBe(56);
    expect(headingPx("A".repeat(70), "medium")).toBe(34);
  });
  test("a figure shows its prefix, decimals and suffix", () => {
    expect(figureText({ value: 3.14159, decimals: 2, prefix: "~", suffix: "%" })).toBe("~3.14%");
    expect(figureText({ value: 12 })).toBe("12");
  });
  test("font families lose the variable suffix", () => {
    expect(fontFamily('"Schibsted Grotesk Variable", system-ui, sans-serif')).toBe("Schibsted Grotesk");
  });
});
