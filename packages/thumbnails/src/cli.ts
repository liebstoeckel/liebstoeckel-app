#!/usr/bin/env bun
import { defineCommand, runMain } from "citty";
import { basename, join, resolve } from "node:path";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { DEFAULT_PAPER_MARGIN, addThumbnailsToFile, exportDeck, resolveExportPage } from "./index";
import type { ExportFormat, ExportPage, ThumbnailFormat } from "./index";
import { parseSlideRange } from "./export";
import { CliError, fail, usageError, wantsJson, withLogToStderr } from "./output";

export { chromiumRenderer, type RenderRequest, type Rendered, type SlidePage, type SlideRenderer } from "./pptx";

// The machine-output contract as this package states it, for the CLI's test that pins it to its own.
export * as exportOutput from "./output";
export { CliError, withLogToStderr } from "./output";

/** Parse a numeric flag value; undefined when absent or non-numeric (mirrors the
 *  previous CLI's lenient handling). */
function num(v: string | undefined): number | undefined {
  const n = v == null ? NaN : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Coerce a thumbnail format string, ignoring anything unrecognized. */
function thumbFormat(v: string | undefined): ThumbnailFormat | undefined {
  return v === "webp" || v === "jpeg" || v === "png" ? v : undefined;
}

export const thumbsCommand = defineCommand({
  meta: {
    name: "thumbs",
    description: "(re)generate thumbnails for a built deck",
  },
  args: {
    deck: {
      type: "positional",
      required: false,
      description: "built deck .html",
      valueHint: "deck.html",
    },
    format: { type: "string", description: "image format", valueHint: "webp|jpeg|png" },
    width: { type: "string", description: "thumbnail width in px", valueHint: "640" },
    quality: { type: "string", description: "image quality", valueHint: "80" },
    scale: { type: "string", description: "device scale factor", valueHint: "2" },
  },
  async run({ args }) {
    const file = args.deck;
    if (!file) {
      console.error("error: missing <deck.html>, the built deck to thumbnail");
      process.exit(1);
    }
    const abs = resolve(file);
    try {
      if (!statSync(abs).isFile()) throw new Error("not a file");
    } catch {
      console.error(`cannot read deck: ${file}`);
      process.exit(1);
    }

    process.stderr.write(`▶  capturing thumbnails for ${file}\n`);
    try {
      const manifest = await addThumbnailsToFile(abs, {
        width: num(args.width),
        quality: num(args.quality),
        scale: num(args.scale),
        format: thumbFormat(args.format),
        onSlide: (i, n) => process.stderr.write(`\r   slide ${i + 1}/${n}   `),
      });
      process.stderr.write("\n");
      const n = Object.keys(manifest.thumbs).length;
      console.log(`✓ embedded ${n} thumbnail${n === 1 ? "" : "s"} (${manifest.w}×${manifest.h}) into ${file}`);
    } catch (e) {
      // Mirror `export`'s clean handling: a missing Chromium (the common case) should be a
      // one-line actionable error, not an uncaught stack trace that leaks internal paths.
      process.stderr.write("\n");
      console.error(`✕ thumbnails failed: ${(e as Error).message}`);
      process.exit(1);
    }
  },
});

/** Resolve the export format: an explicit `--format` wins, else infer from the
 *  output extension, else PNG. An explicit format that is none of them is a usage error. */
export function inferFormat(explicit: string | undefined, out: string | undefined): ExportFormat | "pptx" {
  if (explicit !== undefined) {
    const f = explicit.toLowerCase();
    if (f === "png" || f === "pdf" || f === "pptx") return f;
    throw usageError(`unknown format "${explicit}"`, "use --format png, pdf or pptx");
  }
  if (out && /\.pdf$/i.test(out)) return "pdf";
  if (out && /\.pptx$/i.test(out)) return "pptx";
  if (out && /\.png$/i.test(out)) return "png";
  return "png";
}

/** The export options a PPTX file has no use for (it is not a picture, nor a page). */
export const PPTX_UNUSED_FLAGS = ["raster", "page-size", "orientation", "margin", "scale", "width", "quality"] as const;

/** The first option given that a PPTX export has no use for, as a usage error. */
export function pptxFlagError(args: Record<string, unknown>): CliError | null {
  const given = PPTX_UNUSED_FLAGS.find((f) => args[f] !== undefined && args[f] !== false);
  return given ? usageError(`--${given} has no meaning for a PPTX export`, `leave --${given} out, or export to PNG or PDF instead`) : null;
}

/** The export options only a PPTX export has a use for. */
export const PPTX_ONLY_FLAGS = ["slide-pictures"] as const;

/** The first PPTX-only option given to a PNG or PDF export, as a usage error. */
export function picturesFlagError(args: Record<string, unknown>): CliError | null {
  const given = PPTX_ONLY_FLAGS.find((f) => args[f] !== undefined && args[f] !== false);
  return given ? usageError(`--${given} has no meaning for a PNG or PDF export`, `leave --${given} out, or export to PPTX`) : null;
}

/** A human-friendly base name for output files: a deck's `index.html` borrows its
 *  directory's name, skipping a build dir (`dist`/`build`/`out`) so a deck built to
 *  `foo/dist/index.html` is named "foo"; anything else uses its own filename stem. */
function deckBaseName(target: string): string {
  const stem = basename(target).replace(/\.html?$/i, "");
  if (stem !== "index") return stem || "deck";
  let dir = resolve(target, "..");
  if (/^(dist|build|out)$/i.test(basename(dir))) dir = resolve(dir, "..");
  return basename(dir) || "deck";
}

/** Resolve the export input to a built deck HTML string. A `.html` file is read
 *  directly; a deck source directory is bundled to a temp dir first (thumbnails
 *  skipped, export does its own rendering), so `export <dir>` works in one shot. */
export async function resolveDeckHtml(target: string): Promise<{ html: string; base: string }> {
  const abs = resolve(target);
  let isFile = false;
  try {
    isFile = statSync(abs).isFile();
  } catch {
    /* not a file */
  }

  if (isFile && /\.html?$/i.test(abs)) {
    return { html: await Bun.file(abs).text(), base: deckBaseName(abs) };
  }

  // treat as a deck source directory → bundle it to a throwaway dir
  const { bundleDeck } = await import("@liebstoeckel/build");
  const outdir = mkdtempSync(join(tmpdir(), "lst-export-"));
  const prev = process.cwd();
  process.chdir(abs);
  try {
    await bundleDeck({ entry: "./index.html", outdir, inlinePackage: false });
  } finally {
    process.chdir(prev);
  }
  return { html: await Bun.file(join(outdir, "index.html")).text(), base: basename(abs) };
}

/** A `--slides` spec resolved against the deck's count; a bad spec is a usage error. */
export function slideSpec(spec: string | undefined): ((count: number) => number[]) | undefined {
  if (spec == null || spec.trim() === "") return undefined;
  return (count) => {
    try {
      return parseSlideRange(spec, count);
    } catch (e) {
      throw usageError((e as Error).message, "pass --slides as e.g. 3, 2-5 or 1,3,5-7");
    }
  };
}

/** Any failure of the PNG or PDF export as a coded error. */
function exportFailure(e: unknown): CliError {
  if (e instanceof CliError) return e;
  const message = e instanceof Error ? e.message : String(e);
  if (/^bad slide (spec|range)|^slide \d+ out of range/i.test(message)) return usageError(message, "pass --slides as e.g. 3, 2-5 or 1,3,5-7");
  if (/No Chromium found/i.test(message)) return new CliError(message, { code: "chromium_missing", hint: "run `liebstoeckel doctor --install-chromium`, or set LIEBSTOECKEL_CHROMIUM to a Chrome/Chromium binary" });
  return new CliError(`export failed: ${message}`, { code: "export_failed" });
}

/** Writes a deck folder to a .pptx. The PPTX writer lives in a package that builds on the
 *  dev server, which already sits above this one, so the CLI hands the step in. */
export type PptxExport = (target: string, out: string | undefined, args: ExportArgs, json: boolean) => Promise<void>;

/** The `export` command, with the PPTX step the CLI hands in; without one, a PPTX export
 *  is refused with a coded error. */
export function exportCommandWith(opts: { pptx?: PptxExport } = {}) {
  return defineCommand({
    meta: {
      name: "export",
      description: "export slides to PNG, PDF or PPTX",
    },
    args: {
      deck: {
        type: "positional",
        required: false,
        description: "deck .html or deck source dir (default: cwd); PPTX needs the source dir",
        valueHint: "deck.html|deck-dir",
      },
      dir: { type: "string", description: "deck directory (alternative to the positional)", valueHint: "deck" },
      format: { type: "string", description: "output format (default: from -o's extension, else png)", valueHint: "png|pdf|pptx" },
      slides: { type: "string", description: "slide selection, e.g. 1,3,5-7", valueHint: "1,3,5-7" },
      out: {
        type: "string",
        alias: "o",
        description: "PNG: output directory (one file per slide); PDF, PPTX: the file",
        valueHint: "path",
      },
      scale: { type: "string", description: "PNG, PDF: device scale factor", valueHint: "2" },
      width: { type: "string", description: "PNG, PDF: render width in px", valueHint: "1280" },
      quality: { type: "string", description: "PNG, PDF: image quality", valueHint: "92" },
      raster: { type: "boolean", description: "PDF: rasterize pages instead of vector (selectable) text" },
      "page-size": {
        type: "string",
        description: "PDF: paper page, slide (default, the 16:9 canvas), a3|a4|a5|letter|legal, or <w>x<h><mm|in> like 210x297mm",
        valueHint: "a4",
      },
      orientation: { type: "string", description: "PDF: paper orientation (default landscape)", valueHint: "landscape|portrait" },
      margin: { type: "string", description: `PDF: paper margin on every side (default ${DEFAULT_PAPER_MARGIN})`, valueHint: "10mm" },
      "slide-pictures": { type: "boolean", description: "PPTX: custom slides as one picture each, as before (layout slides stay native)" },
      json: { type: "boolean", description: "machine-readable JSON output (default when piped)" },
    },
    async run({ args }) {
      const json = wantsJson(args.json);
      try {
        // Deck targeting: a leading positional, else --dir, else cwd.
        const target = args.deck ?? args.dir ?? ".";
        const out = args.out;
        const format = inferFormat(args.format, out);
        if (format === "pptx") {
          if (!opts.pptx) throw new CliError("this export command cannot write PPTX", { code: "pptx_unavailable", hint: "run the export through the liebstoeckel CLI: liebstoeckel export --dir <deck> --format pptx" });
          await opts.pptx(target, out, args, json);
          return;
        }
        const only = picturesFlagError(args);
        if (only) throw only;
        await exportPicturesCommand(target, out, format, args, json);
      } catch (e) {
        fail(json, exportFailure(e));
      }
    },
  });
}

export const exportCommand = exportCommandWith();

export type ExportArgs = Record<string, unknown> & { slides?: string; scale?: string; width?: string; quality?: string; raster?: boolean; "page-size"?: string; orientation?: string; margin?: string; "slide-pictures"?: boolean };

async function exportPicturesCommand(target: string, out: string | undefined, format: ExportFormat, args: ExportArgs, json: boolean): Promise<void> {
  // PNG writes one file per slide into a directory; a `.png`-looking `-o` is almost
  // always a mistake (you'd get a directory literally named "foo.png"), warn.
  if (format === "png" && out && /\.png$/i.test(out)) {
    process.stderr.write(`⚠  --format png writes one file per slide into a DIRECTORY; "-o ${out}" will be a directory (created if needed), not a single PNG.\n`);
  }
  const slides = args.slides;
  const scale = num(args.scale);
  const quality = num(args.quality);
  // PDF text mode: vector (selectable text) by default; --raster forces image pages.
  const pdfMode: "vector" | "raster" = args.raster ? "raster" : "vector";
  // Paper page (A4/Letter/...): the slide is fitted onto it; exclusive with --width.
  let page: ExportPage;
  try {
    page = resolveExportPage({ pageSize: args["page-size"], orientation: args.orientation, margin: args.margin, width: num(args.width), format });
  } catch (e) {
    throw usageError((e as Error).message);
  }
  const width = page.page ? undefined : (num(args.width) ?? 1280);

  let html: string;
  let base: string;
  try {
    ({ html, base } = await withLogToStderr(json, () => resolveDeckHtml(target)));
  } catch (e) {
    throw new CliError(`cannot prepare deck: ${(e as Error).message}`, { code: "deck_build_failed", hint: "run `liebstoeckel build --check` in the deck for the details" });
  }

  const label = format === "pdf" ? `PDF (${pdfMode}${page.label ? `, ${page.label}` : ""})` : "PNG";
  process.stderr.write(`▶  exporting ${base} → ${label}\n`);
  const { written, pages, count } = await exportDeck(html, {
    format,
    slides,
    width,
    scale,
    quality,
    pdfMode,
    page: page.page,
    baseName: base,
    outDir: format === "png" ? out : undefined,
    outFile: format === "pdf" ? out : undefined,
    onSlide: (i, n) => process.stderr.write(`\r   slide ${i + 1}/${n}   `),
  });
  process.stderr.write("\n");
  if (written.length === 0) {
    throw new CliError(`no slides matched${slides ? ` "${slides}"` : ""} (deck has ${count} slide${count === 1 ? "" : "s"})`, { code: "no_slides_matched", hint: "pass --slides with numbers from 1 to the deck's slide count, e.g. --slides 1,3,5-7", exit: 2 });
  }
  const files = written.map((f) => resolve(f));
  if (json) {
    console.log(JSON.stringify({ ok: true, action: "export", format, files, slides: pages, count }));
  } else if (format === "pdf") {
    console.log(`✓ exported ${pages} slide${pages === 1 ? "" : "s"} → ${written[0]}`);
  } else {
    console.log(`✓ exported ${pages} PNG${pages === 1 ? "" : "s"}:`);
    for (const f of written) console.log(`   ${f}`);
  }
}

// Top-level await, never a floating `void runMain()`: on Bun 1.4.0 for Windows a
// rejecting Bun.file() read inside an un-awaited promise drops the event loop's
// last reference, so the process exits 0 mid-command with no output at all.
// Awaiting here keeps module evaluation (and the process) alive for the whole run.
if (import.meta.main) await runMain(thumbsCommand);
