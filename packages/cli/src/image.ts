// `liebstoeckel image add <file>`: put a picture into the deck the way the deck
// should carry it. A photo straight off a phone is several megabytes, may lie on its
// side behind an orientation tag, and records where, when and with what it was taken;
// every image travels inside the one built file. So the picture is made upright,
// capped at 2560 pixels on its long edge, encoded again (WebP, or PNG when it has
// transparency) without its metadata, written to `assets/`, and the command prints
// the import line and the `Image` element that show it.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { defineCommand } from "citty";
import { CliError, reporting, usageError, wantsJson } from "./output";

/** Largest file `image add` reads, before promotion makes it small. */
export const MAX_INPUT_BYTES = 25 * 1024 * 1024;

/** The size the printed element shows the picture at: it fits this frame on the 1280x720 slide. */
const SHOW_W = 640;
const SHOW_H = 480;

const RESERVED = new Set(
  "break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval".split(" "),
);

/** A file name for the picture: one path segment, lowercase letters, digits and dashes. */
export function imageSlug(name: string): string {
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, "");
  const slug = base
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "image";
}

/** The import's local name for a slug: `bakery-counter` becomes `bakeryCounter`. */
export function importName(slug: string): string {
  let id = slug.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  if (/^[0-9]/.test(id)) id = `image${id[0]!.toUpperCase()}${id.slice(1)}`;
  return RESERVED.has(id) ? `${id}Image` : id;
}

/** The size to show a picture at: its shape, fitted into the default frame, whole pixels. */
export function showSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(SHOW_W / width, SHOW_H / height, 1);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

const within = (path: string, root: string) => path === root || path.startsWith(root + sep);

async function runImageAdd(args: { file?: string; name?: string; dir?: string }, json: boolean): Promise<void> {
  if (!args.file) throw usageError("no picture given: liebstoeckel image add <file> [--name <name>] [--dir <deck>]", "for example: liebstoeckel image add ~/Downloads/IMG_2041.jpg --name counter");
  const deckDir = resolve(args.dir ?? ".");
  if (!existsSync(join(deckDir, "index.html"))) {
    throw new CliError(`no deck here: ${deckDir}`, { code: "not_a_deck", hint: "run this in a deck directory (one with an index.html), or pass --dir <deck>" });
  }
  const input = resolve(args.file);
  if (!existsSync(input) || !statSync(input).isFile()) throw new CliError(`no such file: ${args.file}`, { code: "not_found" });
  const size = statSync(input).size;
  if (size > MAX_INPUT_BYTES) throw new CliError(`${basename(input)} is ${mb(size)}; image add reads files up to 25 MB`, { code: "too_large", hint: "make the picture smaller first" });

  const { promoteImage } = await import("@liebstoeckel/build/image");
  const promoted = await promoteImage(new Uint8Array(readFileSync(input)));
  if (!promoted.ok) throw new CliError(promoted.error, { code: promoted.code });

  const slug = imageSlug(args.name ?? basename(input, extname(input)));
  const rel = `assets/${slug}${promoted.ext}`;
  // The folder must be the deck's own: an assets/ that links elsewhere is not written through.
  const assets = join(deckDir, "assets");
  mkdirSync(assets, { recursive: true });
  if (!within(realpathSync(assets), realpathSync(deckDir))) {
    throw new CliError("assets/ points outside the deck; image add writes only inside it", { code: "outside_deck" });
  }
  const target = join(assets, `${slug}${promoted.ext}`);
  let unchanged = false;
  if (existsSync(target) || lstatSync(target, { throwIfNoEntry: false })) {
    const same = lstatSync(target).isFile() && Buffer.from(readFileSync(target)).equals(Buffer.from(promoted.bytes));
    if (!same) throw new CliError(`${rel} exists already and holds another picture`, { code: "file_exists", hint: `pick another name: --name ${slug}-2` });
    unchanged = true;
  } else {
    writeFileSync(target, promoted.bytes, { flag: "wx" });
  }

  const name = importName(slug);
  const shown = showSize(promoted.width, promoted.height);
  const importLine = `import ${name} from "../${rel}";`;
  const element = `<Image src={${name}} alt="TODO: what the picture shows" width={${shown.width}} height={${shown.height}} />`;
  if (json) {
    console.log(
      JSON.stringify({
        ok: true,
        path: rel,
        import: importLine,
        element,
        width: promoted.width,
        height: promoted.height,
        bytes: promoted.bytes.length,
        type: promoted.type,
        from: promoted.from,
        unchanged,
      }),
    );
    return;
  }
  const from = promoted.from;
  console.log(
    unchanged
      ? `✓ ${rel} is already in the deck (the same picture)`
      : `✓ ${rel}  ${mb(from.bytes)} ${from.type.toUpperCase()} ${from.width}x${from.height} -> ${mb(promoted.bytes.length)} ${promoted.ext.slice(1).toUpperCase()} ${promoted.width}x${promoted.height}, metadata (location, time, camera) not kept`,
  );
  console.log(`\n  In a slide under slides/ (a .tsx slide also imports Image from "@liebstoeckel/components"; MDX needs no import for it):\n\n  ${importLine}\n  ${element}\n`);
  console.log(`  Write the alt text: what the picture shows, for people who cannot see it ("" for a decorative picture).`);
  if (relative(process.cwd(), deckDir) !== "") console.log(`  (deck: ${deckDir})`);
}

export const imageAddCommand = defineCommand({
  meta: { name: "add", description: "add a picture to the deck's assets/: upright, at most 2560 px, WebP or PNG, without its metadata" },
  args: {
    file: { type: "positional", required: false, description: "the picture (JPEG, PNG, WebP or GIF)", valueHint: "file" },
    name: { type: "string", description: "file name in assets/ (default: the picture's own name)", valueHint: "name" },
    dir: { type: "string", description: "deck directory (default: cwd)", valueHint: "deck" },
    json: { type: "boolean", description: "machine-readable JSON output (default when piped)" },
  },
  run({ args }) {
    const json = wantsJson(args.json);
    return reporting(json, () => runImageAdd(args, json));
  },
});

export const imageCommand = defineCommand({
  meta: { name: "image", description: "pictures in the deck" },
  subCommands: { add: imageAddCommand },
});
