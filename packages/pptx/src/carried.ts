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
import { EMU_PER_PX, pxToEmu } from "./emu";
import { placePicture } from "./source/pictures";
import { hex6 } from "./colors";
import { TABLE_STYLES_MAX, tableStyleXml } from "./table";
import type { CarriedFile, CarriedItem, CarriedPart, CarriedRel, Item, Rect, SectionModel, SlideModel } from "./model";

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
  /** For an element converted into free items (a group into its members): each item by
   *  its key and the digest of its model (`itemDigest`), the first item's key the file's. */
  members?: Array<{ id: string; model: string }>;
}

/** A digest of a free item's model as the export reads it from the slide: what it is,
 *  where, and how it looks, its name and anything kept beside it left out. */
export function itemDigest(item: Item): string {
  const { id: _id, source: _s, sourceOf: _o, group: _g, ...rest } = item as Item & { source?: unknown; sourceOf?: unknown; group?: unknown };
  return sha256(JSON.stringify(rest));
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
  /** A link to another slide of the deck, by its id. */
  slide?: string;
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
      if ("slide" in r.target) return { id: r.id, type: r.type, slide: r.target.slide };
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
  let raw: { version?: unknown; why?: unknown; frame?: unknown; stand?: unknown; members?: unknown; rels?: unknown; files?: unknown };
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
      else if (typeof v.slide === "string" && slideId(v.slide)) out.push({ id: v.id, type: v.type, target: { slide: v.slide } });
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
  if (Array.isArray(raw.members) && raw.members.length > 0 && raw.members.length <= MAX_MEMBERS) {
    const members = (raw.members as Array<{ id?: unknown; model?: unknown }>).filter((m) => m && typeof m.id === "string" && !!itemId(m.id) && typeof m.model === "string" && /^[0-9a-f]{64}$/.test(m.model));
    if (members.length === raw.members.length) meta.members = members.map((m) => ({ id: m.id as string, model: m.model as string }));
  }
  return { part: { xml, rels: top }, meta };
}

const MAX_MEMBERS = 200;

/** What a deck keeps of an imported file beyond its slides (`.liebstoeckel/pptx/deck.json`):
 *  the file's sections when no section slide starts them, and the theme's link colours when
 *  they are not the brand's accent. */
export interface KeptDeck {
  sections?: SectionModel[];
  links?: { hlink: string; folHlink: string };
  /** The file's own table styles its kept and carried tables name. */
  tableStyles?: string[];
}

/** The deck-level file, deck-relative to `KEPT_DIR`. */
export const KEPT_DECK = "deck.json";

export const keptDeckFile = (kept: KeptDeck): string => `${JSON.stringify({ version: 1, ...kept }, null, 1)}\n`;

/** What a deck keeps of an imported file, or nothing (none, or not a file this reader takes). */
export function readKeptDeck(deckDir: string): KeptDeck {
  let path: string;
  try {
    path = under(deckDir, ".liebstoeckel", "pptx", KEPT_DECK);
  } catch {
    return {};
  }
  if (!existsSync(path)) return {};
  const text = readSmall(path, 32 * 2 ** 20);
  if (text === null) return {};
  let raw: { version?: unknown; sections?: unknown; links?: unknown; tableStyles?: unknown };
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (!raw || raw.version !== 1) return {};
  const out: KeptDeck = {};
  if (Array.isArray(raw.sections) && raw.sections.length <= MAX_FILES) {
    const sections = raw.sections.flatMap((s): SectionModel[] => {
      const v = s as { name?: unknown; slides?: unknown };
      if (!v || typeof v.name !== "string" || !Array.isArray(v.slides)) return [];
      return [{ name: v.name.slice(0, 500), slides: v.slides.flatMap((x) => (slideId(x) ? [x as string] : [])).slice(0, MAX_FILES) }];
    });
    if (sections.length) out.sections = sections;
  }
  const l = raw.links as { hlink?: unknown; folHlink?: unknown } | undefined;
  const hlink = hex6(l?.hlink);
  const folHlink = hex6(l?.folHlink);
  if (hlink && folHlink) out.links = { hlink, folHlink };
  const styles = Array.isArray(raw.tableStyles) ? raw.tableStyles.slice(0, TABLE_STYLES_MAX.count).flatMap((x) => tableStyleXml(x) ?? []) : [];
  if (styles.length) out.tableStyles = styles;
  return out;
}

/** The keys of slide-level XML a deck may keep for a slide. */
export const SLIDE_XML_KEYS = { bg: "slide.bg", transition: "slide.transition", timing: "slide.timing", number: "slide.number" } as const;

/** The key of the names a slide's chart series had in the file (`<slide>/slide.charts.json`):
 *  a registry chart's rows hold one series without a name (a bar chart's is "value" in the
 *  deck), so the name the file gave it is kept beside the slide. */
export const CHART_NAMES_KEY = "slide.charts";

const MAX_SERIES = 64;
const MAX_NAME = 500;

/** The deck-relative file keeping a slide's chart series names, by the chart's key on the
 *  slide (`chart`, `aside`, `layer.<id>`). */
export function chartNamesFile(slide: string, names: Record<string, string[]>): Record<string, string> {
  return { [`${keptBase(slide, CHART_NAMES_KEY)}.json`]: `${JSON.stringify({ version: 1, charts: names }, null, 1)}\n` };
}

/** A slide's kept chart series names, or an empty record (none, or not a file this reader
 *  takes: too large, the wrong shape). */
export function readChartNames(deckDir: string, slide: string): Record<string, string[]> {
  if (!slideId(slide)) return {};
  let path: string;
  try {
    path = under(deckDir, ".liebstoeckel", "pptx", slide, `${CHART_NAMES_KEY}.json`);
  } catch {
    return {};
  }
  if (!existsSync(path)) return {};
  const text = readSmall(path, 32 * 2 ** 20);
  if (text === null) return {};
  let raw: { version?: unknown; charts?: unknown };
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (raw?.version !== 1 || !raw.charts || typeof raw.charts !== "object" || Array.isArray(raw.charts)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw.charts as Record<string, unknown>)) {
    if (!itemId(k) || !Array.isArray(v) || v.length > MAX_SERIES || !v.every((n) => typeof n === "string")) continue;
    out[k] = (v as string[]).map((n) => n.slice(0, MAX_NAME));
  }
  return out;
}

/** The slide's charts with the series names the deck kept for them, where a chart still has
 *  as many series as names (rows rewritten since with more or fewer series keep their own). */
function withChartNames(deckDir: string, slide: SlideModel): SlideModel {
  const names = readChartNames(deckDir, slide.id);
  if (!Object.keys(names).length) return slide;
  const named = <C extends { series: Array<{ name: string }> }>(c: C, key: string): C => {
    const n = Object.hasOwn(names, key) ? names[key]! : null;
    return n && n.length === c.series.length ? { ...c, series: c.series.map((x, i) => ({ ...x, name: n[i]! })) } : c;
  };
  return {
    ...slide,
    parts: slide.parts.map((p) => ("chart" in p.content ? { ...p, content: { chart: named(p.content.chart, p.part) } } : p)),
    items: slide.items.map((it) => (it.kind === "chart" ? { ...it, chart: named(it.chart, it.id) } : it)),
  };
}

const pxOf = (emu: number) => Math.round((emu / EMU_PER_PX) * 10000) / 10000;

/** Whether a free layer item is still the stand-in the import wrote: the same kind, in the
 *  same place, showing the same picture. */
function standsIn(item: Item, s: StandIn): boolean {
  const kind = item.kind === "picture" ? "image" : item.kind === "shape" ? "shape" : null;
  if (kind !== s.kind) return false;
  const at = (f: Rect) => pxOf(f.x) === s.x && pxOf(f.y) === s.y && pxOf(f.w) === s.w && pxOf(f.h) === s.h;
  if (item.kind !== "picture") return at(item.frame);
  if (!s.picture || sha256(item.picture.data) !== s.picture) return false;
  if (at(item.frame)) return true;
  // A picture drawn whole inside its box ("contain") reads back at the place it fills, which
  // is smaller than the box where the drawing's proportions differ from the element's.
  const box = { x: pxToEmu(s.x), y: pxToEmu(s.y), w: pxToEmu(s.w), h: pxToEmu(s.h) };
  const f = placePicture(item.picture, box, "contain").frame;
  return !item.crop && f.x === item.frame.x && f.y === item.frame.y && f.w === item.frame.w && f.h === item.frame.h;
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
    .filter((k) => !!itemId(k) && k !== CHART_NAMES_KEY)
    .sort()
    .slice(0, MAX_FILES);
}

/** A slide of the deck with its carried parts put back: a stand-in still untouched becomes
 *  the element it stands for, an element with no place of its own and the slide's own XML
 *  (its background, transition, timing) come back as they were, and its charts' series
 *  the names the file gave them. */
export function restoreKept(deckDir: string, given: SlideModel): SlideModel {
  const slide = withChartNames(deckDir, given);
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
  // Elements converted into free items go out as they came while every item is unchanged
  // and in its place: a group's members one after another, as the import wrote them.
  for (const [, v] of kept) {
    const m = v.meta.members;
    if (!m) continue;
    const at = items.findIndex((i) => i.id === m[0]!.id);
    if (at < 0) continue;
    const run = items.slice(at, at + m.length);
    if (run.length !== m.length || run.some((it, j) => it.kind === "carried" || it.id !== m[j]!.id || itemDigest(it) !== m[j]!.model)) continue;
    items[at] = { ...run[0]!, source: v.part } as Item;
    for (let j = 1; j < m.length; j++) items[at + j] = { ...run[j]!, sourceOf: m[0]!.id } as Item;
  }
  // An element with no place of its own (a slide number, a hidden part) has no stand-in.
  for (const [k, v] of kept) {
    if (v.meta.stand || v.meta.members || !k.startsWith("layer.") || items.some((i) => i.id === k)) continue;
    items.push({ kind: "carried", id: k, frame: v.meta.frame, picture: null, why: v.meta.why, part: v.part });
  }
  const out: SlideModel = { ...slide, items };
  for (const [name, key] of Object.entries(SLIDE_XML_KEYS) as Array<[keyof typeof SLIDE_XML_KEYS, string]>) {
    const v = kept.get(key);
    if (v) out.slideXml = { ...out.slideXml, [name]: v.part };
  }
  return out;
}

/** Slide links of every carried part in `v` (a deck's model, read from a file) pointed at
 *  the ids the slides take in the deck: an import names a slide new to the deck anew. A link
 *  to a slide `ids` does not name is left as it is (the export leaves it out). */
export function relinkSlides(v: unknown, ids: ReadonlyMap<string, string>): void {
  const seen = new Set<object>();
  const walk = (x: unknown): void => {
    if (!x || typeof x !== "object" || x instanceof Uint8Array || seen.has(x)) return;
    seen.add(x);
    if (Array.isArray(x)) return x.forEach(walk);
    const t = (x as { target?: unknown }).target as { slide?: unknown } | undefined;
    if (t && typeof t === "object" && typeof t.slide === "string" && typeof (x as { id?: unknown }).id === "string") {
      const to = ids.get(t.slide);
      if (to) t.slide = to;
    }
    for (const y of Object.values(x)) walk(y);
  };
  walk(v);
}
