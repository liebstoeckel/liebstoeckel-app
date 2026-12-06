import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { slideMap, type Files, type SlideMap } from "@liebstoeckel/build/core";
import { findEntryFile } from "@liebstoeckel/cli/migrations";

// Entry resolution lives with the scaffold-migration registry (its detectors
// need it too); re-exported here for existing importers.
export { findEntryFile };

// Slide to source-file attribution for dev mode: the build core's slide map over
// the deck folder (a static parse of the entry's `slides={[...]}` and imports, the
// same one the hosted editor and its assistant use). Best effort by design: an
// unresolvable slide yields null for that slot and the agent falls back to
// reading the entry itself (it gets the deck dir and slide index either way).

/** The deck folder as the build core reads files: "/" is the deck itself. */
function deckFiles(deckDir: string): Files {
  const real = (path: string) => join(deckDir, ...path.split("/").filter(Boolean));
  return {
    stat(path) {
      try {
        const s = statSync(real(path));
        return s.isFile() ? "file" : s.isDirectory() ? "dir" : null;
      } catch {
        return null;
      }
    },
    read(path) {
      try {
        return new Uint8Array(readFileSync(real(path)));
      } catch {
        return null;
      }
    },
    realpath(path) {
      try {
        const root = realpathSync(deckDir);
        const r = realpathSync(real(path));
        if (r === root) return "/";
        return r.startsWith(root + sep) ? `/${r.slice(root.length + 1).split(sep).join("/")}` : `/..${r}`;
      } catch {
        return path;
      }
    },
  };
}

/** The slide at `index`: its own file and the deck files it uses (a hand edit
 *  may change only those), or null when the map cannot tell. */
export function slideFilesOf(deckDir: string, index: number): { file: string; uses: string[] } | null {
  const s = slideMap(deckFiles(deckDir), "/")?.slides[index];
  return s?.file ? { file: s.file, uses: s.uses } : null;
}

/** Ordered slide source files for the deck, null holes where attribution
 *  failed, or null when the entry or slides array could not be found at all. */
export function resolveSlideFiles(deckDir: string): Array<string | null> | null {
  return slideMap(deckFiles(deckDir), "/")?.slides.map((s) => s.file) ?? null;
}

/** The deck folder's whole slide map (each slide's file and the files it uses), or
 *  null when the entry or its slides array cannot be found. */
export function folderSlideMap(deckDir: string): SlideMap | null {
  return slideMap(deckFiles(deckDir), "/");
}
