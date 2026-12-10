// `liebstoeckel export`: the thumbnails package's PNG/PDF export, with the PPTX step handed
// in here. The PPTX writer reads a deck's source with the dev server's readers, and the dev
// server sits above the thumbnails package, so only the CLI can join the two.

import { basename, resolve } from "node:path";
import { CliError, chromiumRenderer, exportCommandWith, pptxFlagError, resolveDeckHtml, slideSpec, withLogToStderr, type ExportArgs } from "@liebstoeckel/thumbnails/cli";

async function exportPptxCommand(target: string, out: string | undefined, args: ExportArgs, json: boolean): Promise<void> {
  const flag = pptxFlagError(args);
  if (flag) throw flag;
  const { exportPptx, isBuiltDeck, PptxExportError, reportLines } = await import("@liebstoeckel/pptx/cli");
  if (isBuiltDeck(target)) {
    throw new CliError(`${target} is a built deck; the PPTX export reads the deck's source (its layouts, parts, ids and notes)`, { code: "pptx_needs_source", hint: "pass the deck folder: liebstoeckel export --dir <deck> --format pptx" });
  }
  const dir = resolve(target);
  process.stderr.write(`▶  exporting ${basename(dir)} → PPTX\n`);
  let drew = false;
  const renderer = chromiumRenderer(async () => (await withLogToStderr(true, () => resolveDeckHtml(dir))).html, {
    onSlide: (i, n) => {
      drew = true;
      process.stderr.write(`\r   picture ${i + 1}/${n}   `);
    },
  });
  try {
    const result = await withLogToStderr(json, () => exportPptx({ dir, ...(out ? { out } : {}), ...(args.slides ? { slides: slideSpec(args.slides)! } : {}), ...(args["slide-pictures"] ? { slidePictures: true } : {}), renderer }));
    if (drew) process.stderr.write("\n");
    if (json) console.log(JSON.stringify(result.report));
    else for (const line of reportLines(result.report)) console.log(line);
  } catch (e) {
    if (e instanceof PptxExportError) throw new CliError(e.message, { code: e.code, hint: e.hint, exit: e.code === "no_slides_matched" ? 2 : 1 });
    throw e;
  }
}

export const exportCommand = exportCommandWith({ pptx: exportPptxCommand });
