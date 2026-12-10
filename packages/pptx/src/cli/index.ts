// @liebstoeckel/pptx/cli: the export and the import as the CLI runs them. A deck folder in, a .pptx and its
// report out. The CLI's `export --format pptx` calls `exportPptx` and hands in a renderer
// (the PNG export in headless Chromium) for the pictures a deck needs: carried slides and
// the backdrop. The package itself never launches a browser, so a deck of layouts and free
// layer slides exports where no Chromium is installed.

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { writePptx } from "../write/deck";
import { readPptx } from "../read/deck";
import { slideState } from "../state";
import type { DeckModel } from "../model";
import { countSlides, type PptxReport, type ReportFont } from "../report";
import { fontIsCommon } from "../source/brand";
import { DeckSourceError, readDeckSource } from "../source/deck";
import { deckModel, RendererMissing, type SlideRenderer, type WalkSettings } from "../source/model";
import { finishTrace, type MarkedBuild, type Traced } from "../trace/export";

export { reportLines, type PptxReport } from "../report";
export type { RenderRequest, Rendered, SlidePage, SlideRenderer } from "../source/model";
export type { MarkedBuild } from "../trace/export";
export { readDeckSource, type DeckSource } from "../source/deck";
export { deckModel, exportLoop, type WalkSettings } from "../source/model";
export { applyPlan, planFiles, planImport, readInput, PptxImportError, DECKCRAFT_HINT, findDeckcraft, type ImportOptions, type ImportPlan, type PlannedSlide } from "./import";

/** A failed export, with a stable code, the words for the person and how to fix it. */
export class PptxExportError extends Error {
  constructor(
    readonly code: "not_a_deck" | "no_slides" | "pptx_needs_source" | "chromium_missing" | "no_slides_matched",
    message: string,
    readonly hint: string,
  ) {
    super(message);
  }
}

export interface PptxExportOptions {
  /** The deck folder. */
  dir: string;
  /** The .pptx to write (default: `<deck>.pptx` in the working folder). */
  out?: string;
  /** 0-based slides to keep, in deck order (default: every slide), or a function of the
   *  deck's slide count giving them (for a `--slides` spec with open ranges). */
  slides?: readonly number[] | ((count: number) => number[]);
  /** Draws carried slides and the backdrop, and shows slides drawn by their own code to
   *  walk them; null when no Chromium is available. */
  renderer?: SlideRenderer | null;
  /** Slides drawn by their own code as one picture each, as before (`--slide-pictures`);
   *  by default they leave as what the browser draws (text boxes, shapes, pictures of
   *  single elements). */
  slidePictures?: boolean;
  /** The deck's in-memory build with some files read as other text, for the tracing of
   *  drawn slides (default: the deck's own build). */
  markedBuild?: MarkedBuild;
  /** How those slides are walked (for tools that measure the walk): the loop after the plan,
   *  and a call per walked slide. By default the package's rules and the self-check. */
  walk?: WalkSettings;
}

export interface PptxExportResult {
  file: string;
  bytes: Uint8Array;
  report: PptxReport;
}

/** The file of a deck model. A drawn slide's items go out as elements written as they are,
 *  so the state its manifest records (what an import compares against) is what a reader
 *  reads back of it: the file is written, read back, and written again with those states
 *  and, for each drawn slide, its trace (where its words come from in its code, and its
 *  items as read back). */
export function writeDeck(deck: DeckModel, traces?: ReadonlyMap<string, Traced>): Uint8Array {
  const first = writePptx(deck).bytes;
  const drawn = new Set(deck.slides.filter((s) => s.carried?.walked).map((s) => s.id));
  if (!drawn.size) return first;
  const back = readPptx(first).deck.slides.filter((s) => drawn.has(s.id));
  const states = new Map(back.map((s) => [s.id, slideState(s)] as const));
  const traced = new Map(back.flatMap((s) => (traces?.get(s.id) ? [[s.id, finishTrace(traces.get(s.id)!, s)] as const] : [])));
  const final = traced.size ? { ...deck, slides: deck.slides.map((s) => (traced.has(s.id) && s.carried ? { ...s, carried: { ...s.carried, trace: traced.get(s.id)! } } : s)) } : deck;
  return writePptx(final, { states }).bytes;
}

/** Whether a path names a built deck rather than its source. */
export const isBuiltDeck = (target: string): boolean => /\.html?$/i.test(target);

/** Export a deck folder as a .pptx file. Throws `PptxExportError`. */
export async function exportPptx(opts: PptxExportOptions): Promise<PptxExportResult> {
  if (isBuiltDeck(opts.dir)) {
    throw new PptxExportError("pptx_needs_source", `${opts.dir} is a built deck; the .pptx export reads the deck's source (its layouts, parts, ids and notes)`, "pass the deck folder: liebstoeckel export --dir <deck> --format pptx");
  }
  let source;
  try {
    source = await readDeckSource(opts.dir);
  } catch (e) {
    if (e instanceof DeckSourceError) throw new PptxExportError(e.code, e.message, e.hint);
    throw e;
  }
  const only = typeof opts.slides === "function" ? opts.slides(source.slides.length) : opts.slides;
  if (only && only.filter((i) => i >= 0 && i < source.slides.length).length === 0) {
    throw new PptxExportError("no_slides_matched", `no slides matched (the deck has ${source.slides.length})`, "pass --slides with numbers from 1 to the deck's slide count, e.g. --slides 1,3,5-7");
  }
  let built;
  try {
    built = await deckModel(source, { renderer: opts.renderer ?? null, walk: opts.slidePictures ? false : (opts.walk ?? true), ...(only ? { only } : {}), ...(opts.markedBuild ? { markedBuild: opts.markedBuild } : {}) });
  } catch (e) {
    if (e instanceof RendererMissing) {
      throw new PptxExportError("chromium_missing", e.message, "run `liebstoeckel doctor --install-chromium`, or set LIEBSTOECKEL_CHROMIUM to a Chrome/Chromium binary");
    }
    throw e;
  }
  const bytes = writeDeck(built.deck, built.traces);
  const file = resolve(opts.out ?? `${basename(source.dir) || "deck"}.pptx`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);

  const fonts: ReportFont[] = [...new Set([built.deck.brand.fonts.heading, built.deck.brand.fonts.body, built.deck.brand.fonts.mono])].map((family) => ({ family, needed: true, available: fontIsCommon(family) }));
  const warnings = [...built.warnings];
  for (const f of fonts) if (!f.available) warnings.push({ code: "font-missing", message: `${f.family} must be installed where the file is opened, or the text shows in another font` });
  const report: PptxReport = {
    ok: true,
    action: "export",
    file,
    deck: source.dir,
    slides: built.slides,
    brand: { name: built.deck.brand.name, proposed: false },
    fonts,
    counts: countSlides(built.slides),
    warnings,
  };
  return { file, bytes, report };
}
