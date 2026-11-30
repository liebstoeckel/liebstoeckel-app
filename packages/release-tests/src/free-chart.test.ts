// A chart placed freely on a slide's layer, in a locally built deck: a bullets slide with
// a registry bar chart beside its bullets (`layer={[{ kind: "chart", chart: BarChart, ...
// }]}`) passes `build --check` and builds to one self-contained file that draws the chart
// at its place, with its rows, offline.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleDeck, checkDeck } from "@liebstoeckel/build";
import { browserSuite, chromiumAvailable, serveHtml, withPage } from "./harness";

// Inside the package, so the deck resolves the workspace's packages.
const dir = mkdtempSync(join(import.meta.dir, "..", ".verify-free-chart-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const quiet = { info: () => {}, warn: () => {} };
const registry = join(import.meta.dir, "../../registry/files");

const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

let html = "";

beforeAll(async () => {
  // The bar chart and its helpers, as the registry vendors them into a deck.
  for (const f of ["charts/BarChart.tsx", "charts/chartText.ts", "charts/useBrandColors.ts"]) write(f, readFileSync(join(registry, f), "utf8"));
  write("package.json", JSON.stringify({ name: "free-chart-deck", version: "0.0.0", private: true, type: "module", files: ["index.html", "main.tsx", "slides", "charts"] }));
  write("index.html", '<!doctype html><html><head><meta charset="utf-8" /><title>Free chart</title></head><body data-brand="nocturne"><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>');
  write(
    "main.tsx",
    `import { createRoot } from "react-dom/client";
import { Present } from "@liebstoeckel/engine";
import "@liebstoeckel/theme/styles.css";
import * as plan from "./slides/01-plan.tsx";
createRoot(document.getElementById("root")!).render(<Present title="Free chart" brands={["nocturne"]} slides={[plan]} />);
`,
  );
  write(
    "slides/01-plan.tsx",
    `import { BulletsSlide } from "@liebstoeckel/components";
import { BarChart } from "../charts/BarChart";

export default function Plan() {
  return (
    <BulletsSlide
      title="Where the year goes"
      bullets={["Cautious case first", "Then the expected one"]}
      layer={[
        { id: "c1", kind: "chart", chart: BarChart, x: 660, y: 200, w: 560, h: 400, data: [{ label: "Cautious", value: 220 }, { label: "Expected", value: 280 }, { label: "Good", value: 330 }] },
      ]}
    />
  );
}
`,
  );
  const { artifact } = await bundleDeck({ entry: join(dir, "index.html"), outdir: join(dir, "dist"), pkgJson: join(dir, "package.json"), inlineLicenses: false, log: quiet });
  html = await Bun.file(artifact).text();
}, 120_000);

describe("a chart placed freely in a locally built deck", () => {
  test("build --check passes", async () => {
    const { ok, diagnostics } = await checkDeck({ entry: join(dir, "index.html"), pkgJson: join(dir, "package.json") });
    expect(diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(ok).toBe(true);
  }, 60_000);

  test("the single file carries the chart and its rows, and nothing from outside", () => {
    expect(html).toContain("Cautious");
    expect(html).toContain("Expected");
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });
});

describe.skipIf(!chromiumAvailable())(browserSuite("a free chart renders from the single file (headless Chromium)"), () => {
  test("the bars draw at the item's place beside the bullets", async () => {
    const server = serveHtml(html);
    try {
      await withPage({}, async (page, errors) => {
        await page.goto(server.url);
        await page.waitForSelector("[data-lst-layer] svg");
        // Let the slide's and the bars' entrance settle.
        await page.waitForTimeout(1500);
        const got = await page.evaluate(() => {
          const layer = document.querySelector("[data-lst-layer]")!;
          const item = layer.firstElementChild as HTMLElement;
          const svg = item.querySelector("svg")!;
          return { left: item.style.left, top: item.style.top, width: item.style.width, height: item.style.height, svgW: svg.getAttribute("width"), labels: [...svg.querySelectorAll("text")].map((t) => t.textContent), bars: svg.querySelectorAll("rect").length };
        });
        expect(got).toMatchObject({ left: "660px", top: "200px", width: "560px", height: "400px", svgW: "560" });
        expect(got.labels.join(" ")).toContain("Cautious");
        expect(got.bars).toBeGreaterThanOrEqual(3);
        expect(errors).toEqual([]);
      });
    } finally {
      server.stop();
    }
  }, 60_000);
});
