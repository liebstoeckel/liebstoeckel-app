// The files of the slide on the stage, from the deck's slide map: the slide's own
// file and the deck files it uses. A hand edit may only change those. Works over
// any map of deck-relative paths to text (a live document, a folder on disk).

import { slideMap, type Files, type SlideMap } from "@liebstoeckel/build/slides";
import type { SlideFiles } from "./plan";

const encoder = new TextEncoder();

/** Deck files as the build core reads them: "/" is the deck itself. */
export function deckTextFiles(read: (rel: string) => string | null, list: () => Iterable<string>): Files {
  const rel = (path: string) => path.replace(/^\/+/, "");
  return {
    stat(path) {
      const r = rel(path);
      if (r === "") return "dir";
      if (read(r) !== null) return "file";
      const prefix = r + "/";
      for (const p of list()) if (p.startsWith(prefix)) return "dir";
      return null;
    },
    read(path) {
      const t = read(rel(path));
      return t === null ? null : encoder.encode(t);
    },
    realpath: (path) => path,
  };
}

/** The slide at `index`: its file and the files it uses, or null when the map
 *  cannot tell (then nothing on it is changed by hand). */
export function slideFilesAt(files: Files, index: number): SlideFiles | null {
  const map = slideMap(files, "/");
  const s = map?.slides[index];
  if (!s || !s.file) return null;
  return { file: s.file, uses: s.uses };
}

/** The deck's slide map, from files where "/" is the deck. */
export function deckSlideMap(files: Files): SlideMap | null {
  return slideMap(files, "/");
}
