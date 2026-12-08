// Pictures of carried elements, drawn by DeckCraft's headless CLI when it is on the PATH
// (as Chromium draws carried slides on export). Every carried element of the file (on a slide,
// or on a master or slide layout for the backdrop) goes on a
// slide of its own in one file of ours, DeckCraft draws them all in one run, and each is
// cut out where it sits. Without the CLI, or when it fails, an element has no picture and
// the import marks its place instead.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CarriedItem, DeckModel, Item, Picture, SlideModel } from "../model";
import { CANVAS_PX, EMU_PER_PX } from "../emu";
import { writePptx } from "../write/deck";
import { cropRaster, readPng, writePng, type Raster } from "./png";

/** The names the CLI goes by. */
const NAMES = ["deckcraft-cli", "deckcraft"];

/** The DeckCraft CLI on the PATH (or `LIEBSTOECKEL_DECKCRAFT`), or null. */
export function findDeckcraft(env: Record<string, string | undefined> = process.env): string | null {
  const own = env.LIEBSTOECKEL_DECKCRAFT;
  if (own) return own;
  for (const n of NAMES) {
    const hit = Bun.which(n, { PATH: env.PATH ?? "" });
    if (hit) return hit;
  }
  return null;
}

/** The words an import's report gives where nothing drew a carried element. */
export const DECKCRAFT_HINT = "put DeckCraft's command line (deckcraft-cli) on the PATH, or set LIEBSTOECKEL_DECKCRAFT to it, and import again to get its picture";

/** A drawer of carried elements over one DeckCraft binary: the first call draws them all. */
export function deckcraftDrawer(bin: string, opts: { timeoutMs?: number } = {}): (deck: DeckModel, slide: string, item: CarriedItem) => Picture | null {
  let drawn: Map<CarriedItem, Picture | null> | null = null;
  return (deck, _slide, item) => {
    drawn ??= drawAll(bin, deck, opts.timeoutMs ?? 120_000);
    return drawn.get(item) ?? null;
  };
}

function uniform(r: Raster): boolean {
  const c = r.channels;
  for (let i = c; i < r.data.length; i += c) for (let k = 0; k < c; k++) if (r.data[i + k] !== r.data[k]) return false;
  return true;
}

function drawAll(bin: string, deck: DeckModel, timeoutMs: number): Map<CarriedItem, Picture | null> {
  const out = new Map<CarriedItem, Picture | null>();
  const drawable = (i: Item): i is CarriedItem => i.kind === "carried" && !!i.part && i.frame.w !== 0 && i.frame.h !== 0;
  // The slides' carried elements, and those of the layouts' drawing (the backdrop's).
  const items = [...deck.slides.flatMap((s) => s.items.filter(drawable)), ...deck.layouts.flatMap((l) => (l.drawing ?? []).filter(drawable))];
  if (!items.length) return out;
  const slides: SlideModel[] = items.map((it, k) => ({ id: `carried-${k + 1}`, layout: null, parts: [], items: [{ ...it, id: "part" }], hidden: false, notes: "" }));
  const model: DeckModel = { ...deck, layouts: [], sections: [], slides };
  const dir = mkdtempSync(join(tmpdir(), "lst-pptx-draw-"));
  try {
    const file = join(dir, "carried.pptx");
    writeFileSync(file, writePptx(model).bytes);
    const outDir = join(dir, "png");
    const p = Bun.spawnSync([bin, "render", file, "--all", "--transparent", "--scale", String(CANVAS_PX.w / 960), outDir], { stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
    if (p.exitCode !== 0) return out;
    const pngs = readdirSync(outDir).filter((f) => /\.png$/i.test(f)).sort((a, b) => Number(/(\d+)/.exec(a)?.[1] ?? 0) - Number(/(\d+)/.exec(b)?.[1] ?? 0));
    items.forEach((it, k) => {
      const name = pngs[k];
      const raster = name ? readPng(new Uint8Array(readFileSync(join(outDir, name)))) : null;
      if (!raster) return out.set(it, null);
      const scale = raster.width / CANVAS_PX.w;
      const x = Math.min(it.frame.x, it.frame.x + it.frame.w) / EMU_PER_PX;
      const y = Math.min(it.frame.y, it.frame.y + it.frame.h) / EMU_PER_PX;
      const cut = cropRaster(raster, x * scale, y * scale, (Math.abs(it.frame.w) / EMU_PER_PX) * scale, (Math.abs(it.frame.h) / EMU_PER_PX) * scale);
      // A cut of one colour drew nothing (an element DeckCraft cannot draw): no picture.
      out.set(it, cut && !uniform(cut) ? { contentType: "image/png", data: writePng(cut) } : null);
    });
    return out;
  } catch {
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
