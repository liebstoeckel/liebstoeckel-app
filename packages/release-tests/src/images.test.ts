// Pictures in a locally built deck: a photo made ready with the same promotion as
// `liebstoeckel image add`, shown by the Image component and by a markdown image in an
// MDX slide, both inlined into the single file and rendered from it offline. An
// outside URL builds but is named by the check; a markdown image whose file is
// missing fails the build naming the slide.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleDeck, checkDeck } from "@liebstoeckel/build";
import { promoteImage } from "@liebstoeckel/build/image";
import { browserSuite, chromiumAvailable, serveHtml, withPage } from "./harness";

// Inside the package, so the deck resolves the workspace's packages.
const dir = mkdtempSync(join(import.meta.dir, "..", ".verify-images-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const quiet = { info: () => {}, warn: () => {} };

const write = (path: string, text: string | Uint8Array) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

let html = "";

beforeAll(async () => {
  // A photo-like picture with grain, bigger than the slide: promotion keeps it within 2560 px.
  const w = 1600, h = 1000;
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) rgb.set([(i % w) / 7, (i / w) / 5, (i * 37) % 255], i * 3);
  const bmp = new Uint8Array(54 + rgb.length);
  const dv = new DataView(bmp.buffer);
  bmp.set([0x42, 0x4d]);
  dv.setUint32(2, bmp.length, true);
  dv.setUint32(10, 54, true);
  dv.setUint32(14, 40, true);
  dv.setInt32(18, w, true);
  dv.setInt32(22, -h, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 24, true);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y * w + x) * 3;
    bmp.set([rgb[s + 2]!, rgb[s + 1]!, rgb[s]!], 54 + s);
  }
  const promoted = await promoteImage(await new Bun.Image(bmp).jpeg({ quality: 92 }).bytes());
  if (!promoted.ok) throw new Error(promoted.error);
  write("assets/loaves.webp", promoted.bytes);
  write("package.json", JSON.stringify({ name: "images-deck", version: "0.0.0", private: true, type: "module", files: ["index.html", "main.tsx", "slides", "assets"] }));
  write("index.html", '<!doctype html><html><head><meta charset="utf-8" /><title>Images</title></head><body data-brand="nocturne"><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>');
  write(
    "main.tsx",
    `import { createRoot } from "react-dom/client";
import { Present } from "@liebstoeckel/engine";
import "@liebstoeckel/theme/styles.css";
import * as pictures from "./slides/01-pictures.mdx";
import * as outside from "./slides/02-outside.tsx";
createRoot(document.getElementById("root")!).render(<Present title="Images" brands={["nocturne"]} slides={[pictures, outside]} />);
`,
  );
  write(
    "slides/01-pictures.mdx",
    `import loaves from "../assets/loaves.webp";

## Fresh today

![Loaves cooling on the counter](../assets/loaves.webp)

<Image data-testid="framed" src={loaves} alt="Loaves, cropped" width={320} height={160} focus="50% 30%" rounded />
`,
  );
  write("slides/02-outside.tsx", `export default function Outside() {\n  return <img src="https://example.com/team.jpg" alt="The team" />;\n}\n`);
  const { artifact } = await bundleDeck({ entry: join(dir, "index.html"), outdir: join(dir, "dist"), pkgJson: join(dir, "package.json"), inlineLicenses: false, log: quiet });
  html = await Bun.file(artifact).text();
}, 120_000);

describe("images in a locally built deck", () => {
  test("the markdown image and the Image are inlined as data URLs", () => {
    // One copy in the bundle (both imports name the same file) and one in the embedded source.
    expect(html).toContain("data:image/webp;base64,");
    expect(html).not.toContain('"../assets/loaves.webp"');
  });

  test("a picture the files list leaves out is named: an ejected copy would miss it", async () => {
    const pkg = join(dir, "package.json");
    const before = await Bun.file(pkg).text();
    write("package.json", JSON.stringify({ ...JSON.parse(before), files: ["index.html", "main.tsx", "slides"] }));
    try {
      const { warnings } = await bundleDeck({ entry: join(dir, "index.html"), outdir: join(dir, "dist"), pkgJson: pkg, inlineLicenses: false, log: quiet });
      expect(warnings.join("\n")).toContain('assets/loaves.webp not in the deck\'s "files"');
    } finally {
      write("package.json", before);
    }
  }, 60_000);

  test("build --check names the outside URL as a warning and still passes", async () => {
    const { ok, diagnostics } = await checkDeck({ entry: join(dir, "index.html"), pkgJson: join(dir, "package.json") });
    expect(ok).toBe(true);
    expect(diagnostics).toContainEqual(expect.objectContaining({ level: "warning", code: "outside_url", file: "slides/02-outside.tsx", line: 2 }));
  }, 60_000);

  test("a markdown image whose file is missing fails the check, naming the slide", async () => {
    write("slides/01-pictures.mdx", "## Gone\n\n![Not there](../assets/missing.webp)\n");
    try {
      const { ok, diagnostics } = await checkDeck({ entry: join(dir, "index.html"), pkgJson: join(dir, "package.json") });
      expect(ok).toBe(false);
      expect(diagnostics.map((d) => `${d.file} ${d.message}`).join("\n")).toMatch(/slides\/01-pictures\.mdx.*missing\.webp/);
    } finally {
      write("slides/01-pictures.mdx", "## Back\n");
    }
  }, 60_000);
});

describe.skipIf(!chromiumAvailable())(browserSuite("images render from the single file (headless Chromium)"), () => {
  test("both pictures decode; the Image keeps its frame and crops", async () => {
    const server = serveHtml(html);
    try {
      await withPage({}, async (page, errors) => {
        await page.goto(server.url);
        await page.waitForSelector('img[alt="Loaves cooling on the counter"]');
        const shown = await page.evaluate(() =>
          [...document.querySelectorAll("img")].map((img) => ({ alt: img.alt, natural: img.naturalWidth, w: Math.round(img.getBoundingClientRect().width), h: Math.round(img.getBoundingClientRect().height), fit: getComputedStyle(img).objectFit, data: img.src.startsWith("data:image/webp") })),
        );
        const md = shown.find((s) => s.alt === "Loaves cooling on the counter")!;
        const framed = shown.find((s) => s.alt === "Loaves, cropped")!;
        expect(md).toMatchObject({ data: true });
        expect(md.natural).toBe(1600);
        expect(framed).toMatchObject({ data: true, fit: "cover" });
        // The frame keeps its 2:1 shape at whatever scale the stage has.
        expect(Math.abs(framed.w / framed.h - 2)).toBeLessThan(0.05);
        expect(errors).toEqual([]);
      });
    } finally {
      server.stop();
    }
  }, 60_000);
});
