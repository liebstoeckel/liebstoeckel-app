// A deck built in memory with some of its files read as other text: the deck's page for a
// tool that wants to see what a change to a file would draw before it writes anything (the
// PowerPoint import checks a patched slide this way), or a build of the deck with its files
// marked up for a reading of where its words come from. Nothing is written to disk, and the
// result is a page to show, not a deck to ship: no source package, notices or plugin
// manifest is embedded.
import { resolve } from "node:path";
import { buildDeck } from "./core/build.ts";
import type { Files } from "./core/files.ts";
import { esbuild } from "./esbuild-native.ts";
import { deckTree } from "./profile.ts";

export interface BuildWithOptions {
  /** Deck-relative paths (`slides/02-stats.tsx`) to the text they are read as. */
  overrides?: ReadonlyMap<string, string>;
  /** Minify the bundle (default true). */
  minify?: boolean;
  /** Stamp the deck's own MDX with where each text node sits in its file (the edit stamps
   *  a dev server adds), so a reading of the page can map its words back to the source.
   *  The page is for reading only: a stamped page is never a deck to ship. */
  stamps?: boolean;
}

/** The deck's built page (one self-contained HTML string) with `overrides` in place of
 *  those files. Throws `DeckBuildError` when the deck does not build, and an Error when an
 *  override names a file outside the project. */
export async function buildDeckWith(dir: string, opts: BuildWithOptions = {}): Promise<string> {
  const tree = deckTree(resolve(dir));
  const swap = new Map<string, Uint8Array>();
  for (const [rel, text] of opts.overrides ?? []) {
    const v = tree.disk.virtual(resolve(dir, rel));
    if (v === null) throw new Error(`${rel} is outside the project`);
    swap.set(v, new TextEncoder().encode(text));
  }
  const base = tree.files;
  const files: Files = {
    stat: (p) => (swap.has(p) ? "file" : base.stat(p)),
    read: (p) => swap.get(p) ?? base.read(p),
    realpath: (p) => base.realpath(p),
    ...(base.paths ? { paths: () => base.paths!() } : {}),
  };
  const html = tree.disk.virtual(resolve(dir, "index.html"));
  if (html === null) throw new Error(`${dir} has no index.html inside the project`);
  const result = await buildDeck({ files, esbuild, html, minify: opts.minify ?? true, resolver: tree.resolver, ...(opts.stamps ? { editStamps: true } : {}) });
  return result.html;
}
