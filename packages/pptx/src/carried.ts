// Carried parts kept in a deck folder. An element an import could not convert (a group, a
// table, a SmartArt graphic, a slide's transition) is kept under `.liebstoeckel/pptx/`: its
// XML as it was (`<slide>/<key>.xml`) and beside it (`<slide>/<key>.json`) the parts it
// reaches through its relationships, and what stands in for it on the slide. The export
// puts the XML back, byte for byte, while the stand-in is untouched; a stand-in moved,
// resized or replaced since comes back as what it is now (the part flattened).
//
// Every path is built from checked ids under the deck root (see `under` in ids.ts), and a
// deck folder is read like any other input: sizes capped, shapes checked, nothing run.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { carriedXmlPath, itemId, sha256, slideId, under } from "./ids";
import { EMU_PER_PX } from "./emu";
import type { CarriedFile, CarriedItem, CarriedPart, CarriedRel, Item, Rect, SlideModel } from "./model";

/** The folder of carried parts, deck-relative. */
export const KEPT_DIR = ".liebstoeckel/pptx";

/** What stands in for a carried element on the slide: the free layer item, as the import
 *  wrote it (its place in canvas pixels, a picture's digest). */
export interface StandIn {
  kind: "image" | "shape";
  x: number;
  y: number;
  w: number;
  h: number;
  /** SHA-256 of the picture drawn for it, when it is a picture. */
  picture?: string;
}

export interface KeptMeta {
  /** Why it is carried, in words. */
  why: string;
  /** Its place in the file, in EMU. */
  frame: Rect;
  /** The stand-in, for an element on the slide; none for slide-level XML. */
  stand?: StandIn;
}

export interface Kept {
  part: CarriedPart;
  meta: KeptMeta;
}

const MAX_XML = 16 * 2 ** 20;
const MAX_JSON = 96 * 2 ** 20;
const MAX_FILES = 2000;

interface RelJson {
  id: string;
  type: string;
  external?: string;
  file?: number;
}
interface FileJson {
  name: string;
  contentType: string;
  data: string;
  rels: RelJson[];
}

/** The deck-relative files that keep a carried part: `{ xml, json }` paths and contents. */
export function keptFiles(slide: string, key: string, part: CarriedPart, meta: KeptMeta): Record<string, string> {
  const files: CarriedFile[] = [];
  const index = new Map<CarriedFile, number>();
  const rels = (list: readonly CarriedRel[]): RelJson[] =>
    list.map((r) => {
      if ("external" in r.target) return { id: r.id, type: r.type, external: r.target.external };
      const f = r.target.part;
      let n = index.get(f);
      if (n === undefined) {
        n = files.length;
        index.set(f, n);
        files.push(f);
      }
      return { id: r.id, type: r.type, file: n };
    });
  const top = rels(part.rels);
  // Files are numbered as they are reached; their own relationships may reach more.
  const out: FileJson[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i]!;
    out.push({ name: f.name, contentType: f.contentType, data: Buffer.from(f.data).toString("base64"), rels: rels(f.rels) });
  }
  const base = keptBase(slide, key);
  return {
    [`${base}.xml`]: part.xml,
    [`${base}.json`]: `${JSON.stringify({ version: 1, ...meta, rels: top, files: out }, null, 1)}\n`,
  };
}

/** `.liebstoeckel/pptx/<slide>/<key>`, from checked ids. */
export function keptBase(slide: string, key: string): string {
  if (!slideId(slide) || !itemId(key)) throw new Error("a carried part needs a slide id and a key of the fixed character set");
  return `${KEPT_DIR}/${slide}/${key}`;
}

const isRect = (v: unknown): v is Rect => {
  const r = v as Rect;
  return !!r && typeof r === "object" && [r.x, r.y, r.w, r.h].every((n) => typeof n === "number" && Number.isFinite(n));
};

function readSmall(path: string, max: number): string | null {
  try {
    const s = statSync(path);
    if (!s.isFile() || s.size > max) return null;
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

/** A carried part kept in a deck, or null when there is none (or it is not one this
 *  reader takes: too large, the wrong shape). */
export function readKept(deckDir: string, slide: string, key: string): Kept | null {
  if (!slideId(slide) || !itemId(key)) return null;
  let xmlPath: string;
  let jsonPath: string;
  try {
    xmlPath = carriedXmlPath(deckDir, slide, key);
    jsonPath = under(deckDir, ".liebstoeckel", "pptx", slide, `${key}.json`);
  } catch {
    return null;
  }
  if (!existsSync(xmlPath) || !existsSync(jsonPath)) return null;
  const xml = readSmall(xmlPath, MAX_XML);
  const text = readSmall(jsonPath, MAX_JSON);
  if (xml === null || text === null) return null;
  let raw: { version?: unknown; why?: unknown; frame?: unknown; stand?: unknown; rels?: unknown; files?: unknown };
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw.version !== 1 || !isRect(raw.frame) || !Array.isArray(raw.rels) || !Array.isArray(raw.files) || raw.files.length > MAX_FILES) return null;
  const filesIn = raw.files as unknown[];
  const files: CarriedFile[] = [];
  for (const f of filesIn) {
    const v = f as FileJson;
    if (!v || typeof v.name !== "string" || typeof v.contentType !== "string" || typeof v.data !== "string" || !Array.isArray(v.rels)) return null;
    files.push({ name: v.name.slice(0, 300), contentType: v.contentType.slice(0, 200), data: new Uint8Array(Buffer.from(v.data, "base64")), rels: [] });
  }
  const relsOf = (list: unknown[]): CarriedRel[] | null => {
    const out: CarriedRel[] = [];
    for (const r of list) {
      const v = r as RelJson;
      if (!v || typeof v.id !== "string" || typeof v.type !== "string" || !/^[\w.-]{1,64}$/.test(v.id)) return null;
      if (typeof v.external === "string") out.push({ id: v.id, type: v.type, target: { external: v.external } });
      else if (typeof v.file === "number" && Number.isInteger(v.file) && v.file >= 0 && v.file < files.length) out.push({ id: v.id, type: v.type, target: { part: files[v.file]! } });
      else return null;
    }
    return out;
  };
  for (let i = 0; i < files.length; i++) {
    const r = relsOf((filesIn[i] as FileJson).rels);
    if (!r) return null;
    files[i]!.rels = r;
  }
  const top = relsOf(raw.rels as unknown[]);
  if (!top) return null;
  const meta: KeptMeta = { why: typeof raw.why === "string" ? raw.why.slice(0, 500) : "", frame: raw.frame };
  const s = raw.stand as StandIn | undefined;
  if (s && (s.kind === "image" || s.kind === "shape") && [s.x, s.y, s.w, s.h].every((n) => typeof n === "number" && Number.isFinite(n))) {
    meta.stand = { kind: s.kind, x: s.x, y: s.y, w: s.w, h: s.h, ...(typeof s.picture === "string" && /^[0-9a-f]{64}$/.test(s.picture) ? { picture: s.picture } : {}) };
  }
  return { part: { xml, rels: top }, meta };
}

/** The keys of slide-level XML a deck may keep for a slide. */
export const SLIDE_XML_KEYS = { bg: "slide.bg", transition: "slide.transition", timing: "slide.timing" } as const;

const pxOf = (emu: number) => Math.round((emu / EMU_PER_PX) * 10000) / 10000;

/** Whether a free layer item is still the stand-in the import wrote: the same kind, in the
 *  same place, showing the same picture. */
function standsIn(item: Item, s: StandIn): boolean {
  const kind = item.kind === "picture" ? "image" : item.kind === "shape" ? "shape" : null;
  if (kind !== s.kind) return false;
  const f = item.frame;
  if (pxOf(f.x) !== s.x || pxOf(f.y) !== s.y || pxOf(f.w) !== s.w || pxOf(f.h) !== s.h) return false;
  if (item.kind === "picture") return !!s.picture && sha256(item.picture.data) === s.picture;
  return true;
}

/** The keys a deck keeps carried parts under for a slide. */
function keptKeys(deckDir: string, slide: string): string[] {
  let dir: string;
  try {
    dir = under(deckDir, ".liebstoeckel", "pptx", slide);
  } catch {
    return [];
  }
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .filter((k) => !!itemId(k))
    .sort()
    .slice(0, MAX_FILES);
}

/** A slide of the deck with its carried parts put back: a stand-in still untouched becomes
 *  the element it stands for, an element with no place of its own and the slide's own XML
 *  (its background, transition, timing) come back as they were. */
export function restoreKept(deckDir: string, slide: SlideModel): SlideModel {
  const keys = keptKeys(deckDir, slide.id);
  if (!keys.length) return slide;
  const kept = new Map(keys.flatMap((k) => {
    const v = readKept(deckDir, slide.id, k);
    return v ? [[k, v] as const] : [];
  }));
  const items: Item[] = slide.items.map((it) => {
    const k = kept.get(it.id);
    if (!k?.meta.stand || !standsIn(it, k.meta.stand)) return it;
    const back: CarriedItem = { kind: "carried", id: it.id, frame: k.meta.frame, picture: it.kind === "picture" ? it.picture : null, why: k.meta.why, part: k.part };
    if (it.behind) back.behind = true;
    return back;
  });
  // An element with no place of its own (a slide number, a hidden part) has no stand-in.
  for (const [k, v] of kept) {
    if (v.meta.stand || !k.startsWith("layer.") || items.some((i) => i.id === k)) continue;
    items.push({ kind: "carried", id: k, frame: v.meta.frame, picture: null, why: v.meta.why, part: v.part });
  }
  const out: SlideModel = { ...slide, items };
  for (const [name, key] of Object.entries(SLIDE_XML_KEYS) as Array<[keyof typeof SLIDE_XML_KEYS, string]>) {
    const v = kept.get(key);
    if (v) out.slideXml = { ...out.slideXml, [name]: v.part };
  }
  return out;
}
