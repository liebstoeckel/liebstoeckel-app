// The import as the CLI runs it: a .pptx file in, a deck folder out (a new one, or the deck
// the file was exported from), and the shared report. Input is checked before it is read
// (the format by its first bytes, not its name), read only through the hardened reader,
// and every path written is built from our own ids under the deck root.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { slideIdOfFile, under } from "../ids";
import { KEPT_DIR } from "../carried";
import { readPptx, TooManyShapes } from "../read/deck";
import { PptxError } from "../read/package";
import { DeckSourceError, readDeckSource } from "../source/deck";
import { deckModel, type SlideRenderer } from "../source/model";
import { deckcraftDrawer, DECKCRAFT_HINT, findDeckcraft } from "../import/deckcraft";
import { planNewDeck, planUpdate, PptxImportError, type ImportPlan } from "../import/plan";
import { chartFits } from "../import/source";
import { settleWalked, TraceMismatch } from "../trace/import";
import type { MarkedBuild } from "../trace/export";

export { PptxImportError, type ImportPlan, type PlannedSlide } from "../import/plan";
export { DECKCRAFT_HINT, findDeckcraft } from "../import/deckcraft";

/** The most bytes a .pptx may have to be read at all (the zip's own limits apply inside). */
export const PPTX_MAX = 512 * 2 ** 20;

const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const OTHER: Record<string, string> = { ".ppt": "a PowerPoint 97-2003 file", ".pptm": "a presentation with macros", ".potm": "a template with macros", ".ppsm": "a slide show with macros", ".key": "a Keynote file", ".odp": "an OpenDocument presentation", ".pps": "a PowerPoint 97-2003 slide show", ".pot": "a PowerPoint 97-2003 template" };
const SAVE_AS = "open it in its application and save it as a .pptx (a PowerPoint presentation), then import that";

/** The file's bytes, refused with a stable code when they are no .pptx this import reads. */
export function readInput(file: string): Uint8Array {
  const ext = extname(file).toLowerCase();
  if (OTHER[ext]) throw new PptxImportError("unsupported_format", `${file} is ${OTHER[ext]}, not a .pptx`, SAVE_AS);
  let st;
  try {
    st = statSync(file);
  } catch {
    throw new PptxImportError("invalid_pptx", `no such file: ${file}`, "pass the path of a .pptx file");
  }
  if (!st.isFile()) throw new PptxImportError("invalid_pptx", `${file} is not a file`, "pass the path of a .pptx file");
  if (st.size > PPTX_MAX) throw new PptxImportError("invalid_pptx", `${file} is larger than ${PPTX_MAX / 2 ** 20} MB`, "make the file smaller (fewer or smaller pictures and videos) and import again");
  const bytes = new Uint8Array(readFileSync(file));
  if (CFB.every((b, i) => bytes[i] === b)) {
    // An Office container: a password-protected .pptx, or a 97-2003 file.
    const text = new TextDecoder("utf-16le").decode(bytes.subarray(0, Math.min(bytes.length, 1 << 20)));
    if (text.includes("EncryptedPackage") || text.includes("EncryptionInfo")) throw new PptxImportError("encrypted", `${file} is protected with a password`, "open it, remove the password (save it without encryption) and import that copy");
    throw new PptxImportError("unsupported_format", `${file} is a PowerPoint 97-2003 file, not a .pptx`, SAVE_AS);
  }
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    if (ext !== ".pptx" && ext !== ".potx" && ext !== ".ppsx") throw new PptxImportError("unsupported_format", `${file} is not a .pptx`, SAVE_AS);
    throw new PptxImportError("invalid_pptx", `${file} is not a valid .pptx (not a zip package)`, "the file is damaged or not a presentation; save it again as .pptx and import that");
  }
  return bytes;
}

/** Read a file with the hardened reader; a file it refuses is an `invalid_pptx`. */
function read(file: string, bytes: Uint8Array, knownSlides?: ReadonlySet<string>) {
  try {
    return readPptx(bytes, { coreChart: chartFits, ...(knownSlides ? { knownSlides } : {}) });
  } catch (e) {
    if (e instanceof PptxError) {
      if (/macros|ActiveX/.test(e.message)) throw new PptxImportError("unsupported_format", `${file}: ${e.message}`, SAVE_AS);
      if (e instanceof TooManyShapes) throw new PptxImportError("invalid_pptx", `${file} could not be read: ${e.message}`, "split the slide or simplify its drawing in PowerPoint, then import it again");
      throw new PptxImportError("invalid_pptx", `${file} could not be read: ${e.message}`, "the file is damaged or not a presentation; save it again as .pptx and import that");
    }
    throw e;
  }
}

export interface ImportOptions {
  /** The .pptx. */
  file: string;
  /** Where the deck is: a new deck at `dir` (refused when it exists), or the deck at `dir`
   *  the file was exported from. */
  target: { kind: "new"; dir: string; name: string } | { kind: "update"; dir: string };
  /** A new deck's brand: a bundled brand, or `nearest`; default a proposal from the theme. */
  brand?: string;
  /** The DeckCraft CLI that draws carried elements; default the one on the PATH, `null` none. */
  deckcraft?: string | null;
  /** Shows a slide of the deck built with a patched file (headless Chromium), to check that
   *  an edit of a drawn slide's words shows before it is taken. Without one, such an edit is
   *  reported (`patch_unverified`) and the source kept. */
  renderer?: SlideRenderer | null;
  /** The deck's in-memory build for that check (default: the deck's own build). */
  build?: MarkedBuild;
}

/** A renderer that draws nothing: an update compares the deck's model, not its pictures. */
const NO_PICTURES: SlideRenderer = {
  async render() {
    return new Map();
  },
  async count() {
    return 0;
  },
};

/** The plan of an import, written nowhere yet. Throws `PptxImportError`. */
export async function planImport(opts: ImportOptions): Promise<ImportPlan> {
  const bytes = readInput(opts.file);
  const bin = opts.deckcraft === undefined ? findDeckcraft() : opts.deckcraft;
  const draw = bin ? deckcraftDrawer(bin) : undefined;
  const common = { file: resolve(opts.file), dir: resolve(opts.target.dir), ...(opts.brand ? { brand: opts.brand } : {}), ...(draw ? { drawCarried: draw } : {}), rendererHint: DECKCRAFT_HINT };
  if (opts.target.kind === "new") {
    if (existsSync(opts.target.dir)) throw new PptxImportError("exists", `${resolve(opts.target.dir)} already exists`, "pass another --name or --dir, or import into the deck the file came from with --dir <deck>");
    return planNewDeck(read(opts.file, bytes), opts.target.name, common);
  }
  let source;
  try {
    source = await readDeckSource(opts.target.dir);
  } catch (e) {
    if (e instanceof DeckSourceError) throw new PptxImportError("not_a_deck", e.message.replace("export --dir <deck> --format pptx", "import <file.pptx> --dir <deck>"), "pass the deck folder the file was exported from: liebstoeckel import <file.pptx> --dir <deck>");
    throw e;
  }
  const model = await deckModel(source, { renderer: NO_PICTURES });
  const dir = source.dir;
  const fileHash = (rel: string) => {
    try {
      return createHash("sha256").update(readFileSync(under(dir, ...rel.split("/")), "utf-8")).digest("hex");
    } catch {
      return null;
    }
  };
  const fileBytes = (rel: string): Uint8Array | null => {
    let path: string;
    try {
      path = under(dir, ...rel.split("/"));
    } catch {
      return null;
    }
    if (!existsSync(path)) return null;
    try {
      return statSync(path).isFile() ? new Uint8Array(readFileSync(path)) : new Uint8Array(0);
    } catch {
      // There but not readable: taken all the same.
      return new Uint8Array(0);
    }
  };
  const plan = planUpdate(read(opts.file, bytes, new Set(model.deck.slides.map((s) => s.id))), { source, model, id: model.deck.id, fileHash, fileBytes }, common);
  const walked = plan.walked;
  delete plan.walked;
  if (!walked?.length) return plan;
  // Slides drawn by their own code: the file's trace is checked against the deck, each
  // change reported, and an edit of words within one literal patched where it shows.
  let settled;
  try {
    settled = await settleWalked(walked, { dir, renderer: opts.renderer ?? null, ...(opts.build ? { build: opts.build } : {}) });
  } catch (e) {
    if (e instanceof TraceMismatch) throw new PptxImportError("pptx_trace_mismatch", `${e.message}; nothing was written`, "export the deck again and redo the file's edits in that file", { slide: e.slide, reason: e.reason });
    throw e;
  }
  for (const [rel, text] of settled.write) plan.write.set(rel, text);
  for (const p of plan.slides) if (settled.patched.has(p.id)) p.change = "change";
  plan.report.findings = settled.findings;
  return plan;
}

/** The deck-relative files a plan's removals delete: each file it names, and the carried
 *  parts kept for the slide it held (`.liebstoeckel/pptx/<slide>/`) that the plan does not
 *  write again. A slide rewritten into another file (an MDX slide coming back as TSX) keeps
 *  the parts its new file needs: the plan writes those. */
function removals(plan: ImportPlan, root: string): { files: string[]; dirs: string[] } {
  const out = new Set<string>();
  const dirs: string[] = [];
  for (const rel of plan.remove) {
    if (!plan.write.has(rel) && existsSync(under(root, ...rel.split("/")))) out.add(rel);
    // A slide's carried parts go with it.
    const id = slideIdOfFile(rel);
    if (!id) continue;
    const kept = under(root, ...KEPT_DIR.split("/"), id);
    if (!existsSync(kept)) continue;
    dirs.push(kept);
    const walk = (abs: string, at: string): void => {
      for (const e of readdirSync(abs, { withFileTypes: true })) {
        const r = `${at}/${e.name}`;
        if (e.isDirectory()) walk(join(abs, e.name), r);
        else if (!plan.write.has(r)) out.add(r);
      }
    };
    walk(kept, `${KEPT_DIR}/${id}`);
  }
  return { files: [...out].sort(), dirs };
}

/** A folder's empty folders removed, and the folder itself when that leaves it empty. */
function pruneEmpty(abs: string): void {
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) if (e.isDirectory()) pruneEmpty(join(abs, e.name));
  try {
    if (readdirSync(abs).length === 0) rmdirSync(abs);
  } catch {
    // not ours to remove
  }
}

/** Write a plan into its deck folder. Every path is checked to stay under the folder. What
 *  the plan removes goes first, so nothing it writes is deleted after. */
export function applyPlan(plan: ImportPlan, dir: string): void {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });
  const gone = removals(plan, root);
  for (const rel of gone.files) rmSync(under(root, ...rel.split("/")), { force: true });
  for (const dir of gone.dirs) pruneEmpty(dir);
  for (const [rel, content] of plan.write) {
    const path = under(root, ...rel.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

/** What an import changes, as lists of deck-relative paths: what `applyPlan` does. */
export function planFiles(plan: ImportPlan, dir: string): { add: string[]; change: string[]; remove: string[] } {
  const root = resolve(dir);
  const add: string[] = [];
  const change: string[] = [];
  for (const rel of [...plan.write.keys()].sort()) (existsSync(join(root, rel)) ? change : add).push(rel);
  return { add, change, remove: removals(plan, root).files };
}
