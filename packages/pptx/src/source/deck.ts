// A deck folder as the export reads it: the slides in the entry's order with their source
// files and whether each is skipped (the build core's slide map), the deck's title, the
// brand it presents in, and which backdrop it draws. Nothing here runs the deck's code: the
// entry and the slides are read as text, the way the hand editor reads them. The one
// exception is a brand file of the deck's own (`brands/<name>.ts`, wired through
// `<Present brandThemes>`), which is a module of plain tokens and is imported to read them,
// as building the deck would.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { slideMap, type Files } from "@liebstoeckel/build/slides";
import { brands as knownBrands, type Theme } from "@liebstoeckel/theme";

/** One slide of the entry. */
export interface SourceSlide {
  /** 0-based, in the entry's order. */
  index: number;
  /** The slide's own file, deck-relative, or null when the entry does not name one plainly. */
  file: string | null;
  /** Its text, or null without a file. */
  text: string | null;
  /** Other deck files its module imports (deck-relative). */
  uses: string[];
  /** Written as `{ slide: X, skip: true }` in the entry. */
  skip: boolean;
}

/** The transition a slide's own `transition` export sets: a preset's name, `code` for one set
 *  in code, null when it sets none. */
export function slideTransition(src: string): string | { code: true } | null {
  const m = /^export\s+const\s+transition\b[^=\n]*=\s*(?:(["'])([\w-]{1,32})\1|(.))/m.exec(src);
  if (!m) return null;
  return m[2] ?? { code: true };
}

/** The transition `<Present transition>` sets. */
function deckTransition(entry: string): DeckSource["transition"] {
  const present = /<Present\b[\s\S]*?\/?>/.exec(entry)?.[0] ?? "";
  if (!/\stransition=/.test(present)) return null;
  const name = presentString(entry, "transition");
  return name !== null && /^[\w-]{1,32}$/.test(name) ? name : { code: true };
}

export interface DeckSource {
  /** The deck folder, absolute. */
  dir: string;
  /** The entry module, deck-relative. */
  entry: string;
  entryText: string;
  /** The deck's title: `<Present title>`, else the page's `<title>`, else the folder's name. */
  title: string;
  /** The brand the deck presents in first, its tokens when they could be read. */
  brand: { name: string; theme: Theme | null };
  /** The backdrop: the default one (the brand's atmosphere), none, or one of the deck's own. */
  backdrop: "default" | "none" | "custom";
  /** The transition `<Present transition>` sets for every slide: a preset's name, `code`
   *  for one set in code, null when it sets none (the engine's default). */
  transition: string | { code: true } | null;
  /** False when the entry's slide list is not one the source can be read from (built in
   *  code): the slides are then known only by drawing the deck, and are all carried. */
  listed: boolean;
  slides: SourceSlide[];
}

/** Why a folder cannot be read as a deck, with a stable code. */
export class DeckSourceError extends Error {
  constructor(
    readonly code: "not_a_deck" | "no_slides",
    message: string,
    readonly hint: string,
  ) {
    super(message);
  }
}

/** The deck folder as build-core files: "/" is the deck. */
function folderFiles(dir: string): Files {
  const root = realpathSync(dir);
  const abs = (p: string) => (p === "/" ? root : join(root, ...p.split("/").filter(Boolean)));
  return {
    stat(p) {
      try {
        const s = statSync(abs(p));
        return s.isFile() ? "file" : s.isDirectory() ? "dir" : null;
      } catch {
        return null;
      }
    },
    read(p) {
      try {
        return new Uint8Array(readFileSync(abs(p)));
      } catch {
        return null;
      }
    },
    realpath(p) {
      try {
        const r = realpathSync(abs(p));
        if (r === root) return "/";
        return r.startsWith(root + sep) ? `/${r.slice(root.length + 1).split(sep).join("/")}` : `/..${r}`;
      } catch {
        return p;
      }
    },
  };
}

const MAX_SLIDE_BYTES = 2 * 2 ** 20;

function readSmall(path: string): string | null {
  try {
    const s = statSync(path);
    if (!s.isFile() || s.size > MAX_SLIDE_BYTES) return null;
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

/** A string literal attribute of the `<Present>` element: `title={"..."}` or `title="..."`. */
function presentString(entry: string, name: string): string | null {
  const present = /<Present\b[\s\S]*?\/?>/.exec(entry)?.[0];
  if (!present) return null;
  const m = new RegExp(`\\b${name}=(?:\\{\\s*(["'])((?:\\\\.|(?!\\1).)*)\\1\\s*\\}|(["'])((?:(?!\\3).)*)\\3)`).exec(present);
  if (!m) return null;
  const raw = m[2] ?? m[4] ?? "";
  if (m[2] !== undefined) {
    try {
      return JSON.parse(`"${raw.replace(/^'|'$/g, "").replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);
    } catch {
      return raw;
    }
  }
  return raw;
}

/** The first brand of `<Present brands={["a", ...]}>`. */
function firstBrand(entry: string): string | null {
  const present = /<Present\b[\s\S]*?\/?>/.exec(entry)?.[0];
  const m = present && /\bbrands=\{\s*\[\s*(["'])([\w-]{1,64})\1/.exec(present);
  return m ? m[2]! : null;
}

/** The backdrop `<Present>` draws. */
function backdropOf(entry: string): DeckSource["backdrop"] {
  const present = /<Present\b[\s\S]*?\/?>/.exec(entry)?.[0] ?? "";
  const m = /\bbackdrop=\{\s*([^}]*)\}/.exec(present);
  if (!m) return "default";
  const v = m[1]!.trim();
  if (v === "null") return "none";
  if (v === "undefined" || v === "Atmosphere") return "default";
  return "custom";
}

/** The deck's own brand files `<Present brandThemes>` names, by the import they come from. */
async function deckBrands(dir: string, entry: string, entryText: string): Promise<Theme[]> {
  const present = /<Present\b[\s\S]*?\/?>/.exec(entryText)?.[0] ?? "";
  const list = /\bbrandThemes=\{\s*\[([^\]]*)\]\s*\}/.exec(present)?.[1];
  if (!list) return [];
  const out: Theme[] = [];
  for (const name of list.split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z_$][\w$]*$/.test(s))) {
    const def = new RegExp(`import\\s+${name.replace(/\$/g, "\\$")}\\s+from\\s+(["'])(\\.{1,2}/[^"']+)\\1`).exec(entryText);
    const named = new RegExp(`import\\s*\\{[^}]*\\b(\\w+)\\s+as\\s+${name}\\b[^}]*\\}\\s*from\\s*(["'])(\\.{1,2}/[^"']+)\\2|import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*(["'])(\\.{1,2}/[^"']+)\\4`).exec(entryText);
    const spec = def?.[2] ?? named?.[3] ?? named?.[5];
    if (!spec) continue;
    const base = resolve(dir, entry, "..", spec);
    if (!base.startsWith(resolve(dir) + sep)) continue;
    const file = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`].find((f) => existsSync(f) && statSync(f).isFile());
    if (!file) continue;
    try {
      const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      const exported = def ? mod.default : mod[named?.[1] ?? name];
      if (isTheme(exported)) out.push(exported);
    } catch {
      // A brand file that does not load is left out; the brand falls back.
    }
  }
  return out;
}

function isTheme(v: unknown): v is Theme {
  const t = v as Theme | null;
  return !!t && typeof t === "object" && typeof t.name === "string" && !!t.colors && typeof t.colors.bg === "string" && typeof t.colors.text === "string" && !!t.fonts && typeof t.fonts.heading === "string";
}

/** Read a deck folder. Throws `DeckSourceError` when it is not one. */
export async function readDeckSource(dirIn: string): Promise<DeckSource> {
  const dir = resolve(dirIn);
  if (!existsSync(join(dir, "index.html"))) {
    throw new DeckSourceError("not_a_deck", `${dirIn} is not a deck folder (no index.html)`, "pass the deck folder: liebstoeckel export --dir <deck> --format pptx");
  }
  const map = slideMap(folderFiles(dir), "/");
  const html = readSmall(join(dir, "index.html")) ?? "";
  // Without a slide list to read, the entry is the page's module script.
  const script = /<script\b[^>]*\btype="module"[^>]*\bsrc="\.?\/?([\w./-]{1,200})"/i.exec(html)?.[1];
  const entry = map?.entry ?? (script && !script.includes("..") ? script : null);
  const entryText = entry ? readSmall(join(dir, entry)) : null;
  if (!entry || entryText === null) throw new DeckSourceError("no_slides", `the deck has no entry module with a slide list`, "list the slides in <Present slides={[...]}> in the deck's entry (main.tsx)");
  const title = presentString(entryText, "title") ?? /<title>([^<]{1,300})<\/title>/i.exec(html)?.[1]?.trim() ?? basename(dir);

  const name = firstBrand(entryText) ?? /data-brand="([\w-]{1,64})"/.exec(html)?.[1] ?? "liebstoeckel";
  const own = await deckBrands(dir, entry, entryText);
  const theme = own.find((t) => t.name === name) ?? knownBrands.find((t) => t.name === name) ?? null;

  const slides: SourceSlide[] = (map?.slides ?? []).map((s) => ({
    index: s.index,
    file: s.file,
    text: s.file ? readSmall(join(dir, s.file)) : null,
    uses: s.uses,
    skip: s.skip,
  }));
  return { dir, entry, entryText, title, brand: { name, theme }, backdrop: backdropOf(entryText), transition: deckTransition(entryText), listed: !!map, slides };
}
