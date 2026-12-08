// Ids across the round trip. Four carriers hold a slide's and an item's liebstoeckel id in
// a .pptx, so either side can lose some and still match:
//
//   1. slide tags: a tag list on the slide (`LST_SLIDE_ID`), the mechanism add-ins use;
//   2. names: the slide's name (`lst:<slide>`) and each shape's name (`lst:<slide>/<item>`);
//   3. the deck manifest, a custom XML part: per slide its id and the file's persistent
//      slide id (`p:sldId@id`), per item its id and the shape's id on the slide
//      (`p:cNvPr@id`);
//   4. (items only) the shape name alone suffices.
//
// Matching on import: every carrier present gives a candidate. Candidates that agree win.
// When they disagree a fixed precedence decides (tag, then name, then manifest) and the
// report names the conflict. A copy in the other application copies the carriers too, so
// two slides or shapes may claim one id: the first in document order keeps it and the rest
// are new. A shape whose name names another slide was copied from there: it is new on this
// slide. No carrier means new.
//
// Everything a file says is untrusted: ids are read through a fixed character set, and a
// path is only ever built from such an id, under a root it cannot leave.

import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** The manifest's namespace. */
export const MANIFEST_NS = "https://liebstoeckel.app/ns/deck/1";
/** The slide tag holding the slide's id. */
export const SLIDE_TAG = "LST_SLIDE_ID";
/** The slide tag holding the deck's id. */
export const DECK_TAG = "LST_DECK_ID";

const SLIDE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/;
const ITEM_MAX = 96;

/** A slide or deck id when it is one: letters, digits, `-` and `_`, at most 64. */
export const slideId = (v: unknown): string | null => (typeof v === "string" && SLIDE_ID.test(v) ? v : null);
/** An item id when it is one: dot-separated words of letters, digits, `-` and `_`
 *  (`title`, `bullets.2.detail`, `layer.logo`), at most 96, never `..`. */
export const itemId = (v: unknown): string | null => (typeof v === "string" && v.length <= ITEM_MAX && ITEM_ID.test(v) ? v : null);

/** A slide's id from its file: the stem (`slides/03-bullets.tsx` -> `03-bullets`), every
 *  other character a `-`. */
export function slideIdOfFile(path: string): string | null {
  const stem = path.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, "");
  const id = stem.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[-_]+/, "").slice(0, 64);
  return slideId(id);
}

export const slideName = (slide: string): string => `lst:${slide}`;
export const shapeName = (slide: string, item: string): string => `lst:${slide}/${item}`;

/** The slide id a slide's name carries. */
export function parseSlideName(name: unknown): string | null {
  if (typeof name !== "string" || !name.startsWith("lst:")) return null;
  return slideId(name.slice(4));
}

/** The slide and item ids a shape's name carries. */
export function parseShapeName(name: unknown): { slide: string; item: string } | null {
  if (typeof name !== "string" || !name.startsWith("lst:")) return null;
  const at = name.indexOf("/", 4);
  if (at < 0) return null;
  const slide = slideId(name.slice(4, at));
  const item = itemId(name.slice(at + 1));
  return slide && item ? { slide, item } : null;
}

// ---- matching ----

export type SlideCarrier = "tag" | "name" | "manifest";
export type ItemCarrier = "name" | "manifest";

/** What the carriers of one slide say (null or absent: that carrier is missing). */
export type SlideClaims = Partial<Record<SlideCarrier, string | null>>;
export type ItemClaims = Partial<Record<ItemCarrier, string | null>> & {
  /** The slide a shape name names, when it names one. */
  nameSlide?: string | null;
};

/** One object's id after matching: null when it is new. */
export interface IdMatch<C extends string> {
  id: string | null;
  /** The carrier that decided. */
  via: C | null;
  /** Carriers that named another id, and what they named. */
  conflict?: Partial<Record<C, string>>;
  /** Another object earlier in document order holds this id: this one is new. */
  duplicate?: string;
  /** A shape whose name names another slide: copied from there, new here. */
  copiedFrom?: string;
}

const SLIDE_ORDER: readonly SlideCarrier[] = ["tag", "name", "manifest"];
const ITEM_ORDER: readonly ItemCarrier[] = ["name", "manifest"];

function decide<C extends string>(claims: Partial<Record<C, string | null>>, order: readonly C[], valid: (v: unknown) => string | null, known?: ReadonlySet<string>): IdMatch<C> {
  const said: Array<[C, string]> = [];
  for (const c of order) {
    const v = valid(claims[c]);
    if (v && (!known || known.has(v))) said.push([c, v]);
  }
  if (said.length === 0) return { id: null, via: null };
  const [via, id] = said[0]!;
  const others = said.filter(([, v]) => v !== id);
  return others.length ? { id, via, conflict: Object.fromEntries(others) as Partial<Record<C, string>> } : { id, via };
}

function firstKeeps<C extends string>(matches: IdMatch<C>[]): IdMatch<C>[] {
  const seen = new Set<string>();
  return matches.map((m) => {
    if (m.id === null) return m;
    if (seen.has(m.id)) return { id: null, via: null, duplicate: m.id };
    seen.add(m.id);
    return m;
  });
}

/** The ids of a file's slides, in document order. `known`: only these ids count (an import
 *  into an existing deck); without it, any well-formed id does. */
export function matchSlides(slides: readonly SlideClaims[], opts: { known?: ReadonlySet<string> } = {}): IdMatch<SlideCarrier>[] {
  return firstKeeps(slides.map((c) => decide(c, SLIDE_ORDER, slideId, opts.known)));
}

/** The ids of one slide's shapes, in document order. A shape name counts only when it
 *  names this slide; one naming another slide marks a copy. */
export function matchItems(slide: string | null, items: readonly ItemClaims[], opts: { known?: ReadonlySet<string> } = {}): IdMatch<ItemCarrier>[] {
  return firstKeeps(
    items.map((c) => {
      const named = c.name && c.nameSlide && c.nameSlide !== slide ? null : c.name;
      const m = slide === null ? { id: null, via: null } : decide({ ...c, name: named }, ITEM_ORDER, itemId, opts.known);
      return c.name && c.nameSlide && c.nameSlide !== slide && m.id === null ? { ...m, copiedFrom: c.nameSlide } : m;
    }),
  );
}

// ---- carried sources and files ----

export const sha256 = (text: string | Uint8Array): string => createHash("sha256").update(text).digest("hex");

/** Whether a slide carried in a manifest comes back as its source: only into the deck it
 *  came from, and only when that deck's file for the slide still has the hash the manifest
 *  recorded, so the file is kept as it is. Anything else comes in as its picture. The
 *  manifest's own copy of the source is never written into a deck. */
export function restoreCarried(entry: { deck: string; slide: string; sha256: string }, target: { deck: string; fileHash: (slide: string) => string | null }): "keep" | "picture" {
  if (!slideId(entry.deck) || !slideId(entry.slide) || !/^[0-9a-f]{64}$/.test(entry.sha256)) return "picture";
  if (entry.deck !== target.deck) return "picture";
  return target.fileHash(entry.slide) === entry.sha256 ? "keep" : "picture";
}

/** Where a carried element's XML is kept in a deck: `.liebstoeckel/pptx/<slide>/<item>.xml`
 *  under the deck root, built only from checked ids and refused if it would leave the
 *  root. */
export function carriedXmlPath(root: string, slide: string, item: string): string {
  const s = slideId(slide);
  const i = itemId(item);
  if (!s || !i) throw new Error("a carried part needs a slide id and an item id of the fixed character set");
  return under(root, ".liebstoeckel", "pptx", s, `${i}.xml`);
}

/** A path under `root` from checked segments; throws if it would leave the root. */
export function under(root: string, ...segments: string[]): string {
  const base = resolve(root);
  for (const s of segments) if (!s || s === "." || s === ".." || /[\\/\0]/.test(s) || isAbsolute(s)) throw new Error(`refused a path segment: ${JSON.stringify(s)}`);
  const full = resolve(base, ...segments);
  const rel = relative(base, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) throw new Error("refused a path outside the deck");
  return full;
}
