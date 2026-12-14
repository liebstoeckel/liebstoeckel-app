// The import: a read .pptx as deck files. A new deck gets every file (its slides, entry,
// brand, backdrop and the carried parts); the deck a file of ours came from gets only what
// changed in the file since it left, piece by piece, and refuses when the deck changed the
// same piece too. Nothing here writes to disk: the plan lists what to write and remove, so
// `--dry` can show it and the caller decides.

import { plainText } from "@liebstoeckel/components/markup";
import type { BrandModel, CarriedItem, Color, DeckModel, Item, LayoutModel, PartValue, Picture, SlideModel } from "../model";
import { CANVAS_EMU, EMU_PER_PX } from "../emu";
import { restoreCarried, sha256, slideId } from "../ids";
import { chartNamesFile, KEPT_DECK, keptDeckFile, keptFiles, KEPT_DIR, readKeptDeck, relinkSlides, SLIDE_XML_KEYS, type KeptDeck } from "../carried";
import { TABLE_STYLES_MAX } from "../table";
import type { CarriedEntry, CarriedReason, PptxReport, ReportFont, ReportSlide, ReportWarning } from "../report";
import { countSlides } from "../report";
import type { ReadResult } from "../read/deck";
import { slidePieces, stable, stateHash } from "../state";
import type { DeckSource } from "../source/deck";
import type { ModelResult } from "../source/model";
import { brandId, brandSource, bundledBrand, nearestBrand, sameBrand, twinsCss, type Twin } from "./brand";
import { mapLayout, type LayoutMap } from "./layouts";
import { LAYOUTS } from "../source/layouts";
import { backdropSource, slideSource, type BackdropLook, type SlideOut, type WriteEnv } from "./source";
import { deckTransition, transitionOfDeck } from "../animation";
import { slideTransition } from "../source/deck";
import { printsOf } from "../trace/format";
import type { WalkedSlideIn } from "../trace/import";

/** Why an import stops, with a stable code. */
export class PptxImportError extends Error {
  constructor(
    readonly code: "unsupported_format" | "encrypted" | "invalid_pptx" | "deck_mismatch" | "exists" | "conflict" | "not_a_deck" | "unknown_brand" | "unsupported_deck" | "pptx_trace_mismatch",
    message: string,
    readonly hint: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** One slide of the plan: what it became and what happens to its file. */
export interface PlannedSlide {
  n: number;
  id: string;
  file: string;
  change: "add" | "change" | "keep" | "remove";
}

export interface ImportPlan {
  report: PptxReport;
  /** Deck-relative path to contents. */
  write: Map<string, string | Uint8Array>;
  /** Deck-relative paths to delete. */
  remove: string[];
  slides: PlannedSlide[];
  /** Registry items the slides use (`bar-chart`); the caller vendors the missing ones. */
  chartItems: string[];
  /** npm packages the deck's files import (the open faces its brand falls back to), with
   *  their ranges; the caller adds them to the deck's package.json. */
  dependencies: Record<string, string>;
  /** Slides drawn by their own code that the file brings back with a trace: the caller
   *  checks them and settles their changes (see trace/import.ts) before the plan is final. */
  walked?: WalkedSlideIn[];
}

export interface PlanOptions {
  /** The .pptx, for the report. */
  file: string;
  /** The deck folder written or updated. */
  dir: string;
  /** A brand for a new deck: a bundled brand's name, or `nearest`; default a proposal. */
  brand?: string;
  /** Draws a carried element (DeckCraft); without it carried elements are marked boxes. */
  drawCarried?: (deck: DeckModel, slide: string, item: CarriedItem) => Picture | null;
  /** Says how carried elements were drawn when nothing could: the report's hint. */
  rendererHint?: string;
}

// ---- carried reasons ----

/** The element kind a reader's words name, for the report's reason code. */
export function carriedKind(why: string): string {
  const m = /\(([^)]+)\)\s*$/.exec(why);
  const named = m ? m[1]!.toLowerCase().replace(/^.*:/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) : "";
  if (/^an? (empty )?table\b/.test(why)) return "table";
  if (/group/.test(why)) return "group";
  if (/rotation/.test(why)) return "rotation";
  if (/effect/.test(why)) return "effect";
  if (/3-D/.test(why)) return "3d";
  if (/fill/.test(why)) return "fill";
  if (/video or sound/.test(why)) return "media";
  if (/text in it/.test(why)) return "shape-text";
  if (/place of its own/.test(why)) return "placeholder";
  if (/connector/.test(why)) return "connector";
  if (/chart/.test(why)) return "chart";
  if (/picture/.test(why)) return "picture";
  if (/object the core/.test(why)) return named || "object";
  if (/shape the core/.test(why)) return "shape";
  return named || "element";
}

const reasonOf = (why: string): CarriedReason => `unsupported-element:${carriedKind(why)}`;

// ---- the file's slides as ours ----

const norm = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();

/** A slide's id for a new deck: its own when the file carries one, else `NN-<words>`. */
function newIds(deck: DeckModel, keep: (s: SlideModel) => boolean, titled: ReadonlyArray<PartValue[]>): string[] {
  const taken = new Set<string>(deck.slides.filter(keep).map((s) => s.id));
  return deck.slides.map((s, i) => {
    if (keep(s)) return s.id;
    const title = titled[i]!.find((p) => p.part === "title" || p.part === "quote") ?? s.parts.find((p) => /title/i.test(p.part));
    const words = title && "paragraphs" in title.content ? norm(title.content.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ")).slice(0, 32).replace(/-+$/, "") : "";
    const base = `${String(i + 1).padStart(2, "0")}-${words || "slide"}`;
    let id = slideId(base) ?? `${String(i + 1).padStart(2, "0")}-slide`;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`.slice(0, 64);
    taken.add(id);
    return id;
  });
}

/** A part the slide's layout does not hold, on the free layer where the file placed it. */
/** Whether a part's content is of the kind our layout's part holds: a picture in a
 *  placeholder of the file that ours fills with text goes on the free layer instead. */
function fitsPart(v: PartValue, layout: string, part: string): boolean {
  const type = LAYOUTS[layout]?.placeholders.find((p) => p.part === part)?.type;
  if (!type) return true;
  if ("picture" in v.content) return type === "pic";
  if ("chart" in v.content) return type === "chart";
  return type !== "pic" && type !== "chart";
}

function partAsItem(v: PartValue, layout: LayoutModel | null, id: string): Item | null {
  const holder = layout?.placeholders.find((p) => p.part === v.part);
  const frame = v.frame ?? holder?.frame;
  if (!frame) return null;
  const c = v.content;
  if ("paragraphs" in c) {
    if (!c.paragraphs.some((p) => p.runs.some((r) => r.text.trim()))) return null;
    const base = holder?.levels[0] ?? { size: 24, font: "body" as const };
    return { kind: "text", id, frame, style: { ...base, ...(v.style ?? {}), bullet: undefined } as never, paragraphs: c.paragraphs };
  }
  if ("picture" in c) return { kind: "picture", id, frame, picture: c.picture, alt: c.alt };
  return { kind: "chart", id, frame, chart: c.chart };
}

/** Where a file's slide sits on the 16:9 canvas: scaled to fit, centred. */
export interface Fit {
  k: number;
  dx: number;
  dy: number;
}

const fitRect = (r: { x: number; y: number; w: number; h: number }, fit: Fit) => (fit.k === 1 && !fit.dx && !fit.dy ? r : { x: Math.round(r.x * fit.k) + fit.dx, y: Math.round(r.y * fit.k) + fit.dy, w: Math.round(r.w * fit.k), h: Math.round(r.h * fit.k) });

/** Frames of a file whose slide is not the 16:9 canvas, placed onto it. Carried elements
 *  keep the places their kept XML gives them. */
function scaleItems(items: Item[], fit: Fit): Item[] {
  if (fit.k === 1 && !fit.dx && !fit.dy) return items;
  const s = (n: number) => Math.round(n * fit.k);
  return items.map((it) => (it.kind === "carried" ? it : { ...it, frame: { x: s(it.frame.x) + fit.dx, y: s(it.frame.y) + fit.dy, w: s(it.frame.w), h: s(it.frame.h) } }));
}

/** The slide as ours: our layout and parts, the rest on its free layer. */
function asOurs(s: SlideModel, id: string, layouts: Map<string, LayoutModel>, maps: Map<string, LayoutMap | null>, scale: Fit, ground: string | null = null, brand?: BrandModel, size: { w: number; h: number } = CANVAS_EMU, under = false): SlideOut {
  const layout = s.layout ? (layouts.get(s.layout) ?? null) : null;
  let map = layout ? (maps.get(layout.name) ?? null) : null;
  // A chart slide is its chart: when the file's chart is not one the deck draws (it is
  // carried) or the slide has none in the chart's place, the slide is a free layer slide,
  // its text boxes text and the carried chart in its own place, not a chart slide without
  // a chart (which the export could only carry whole, as a picture).
  if (map?.layout === "ChartSlide" && !s.parts.some((v) => map!.parts.get(v.part) === "chart" && "chart" in v.content)) map = null;
  const parts: PartValue[] = [];
  const extra: Item[] = [];
  const used = new Set(s.items.map((i) => i.id));
  for (const v of s.parts) {
    const ours = map?.parts.get(v.part);
    if (ours && !parts.some((p) => p.part === ours) && fitsPart(v, map!.layout, ours)) {
      if (map!.own) parts.push({ ...v, part: ours });
      else {
        // A foreign layout's part keeps where the file put it and how large its text is,
        // as the overrides of ours.
        const holder = layout?.placeholders.find((p) => p.part === v.part);
        const frame = v.frame ?? holder?.frame;
        const base = holder?.levels[0];
        const st = { ...(base ?? {}), ...(v.style ?? {}) };
        const style: PartValue["style"] = {};
        const size = v.style?.size ?? base?.size;
        if (size !== undefined) style.size = Math.round(size * scale.k * 100) / 100;
        if (st.color) style.color = st.color;
        if (st.align) style.align = st.align;
        if (st.bold !== undefined) style.bold = st.bold;
        if (st.italic !== undefined) style.italic = st.italic;
        parts.push({ part: ours, content: v.content, ...(frame ? { frame: fitRect(frame, scale) } : {}), ...(Object.keys(style).length ? { style } : {}) });
      }
      continue;
    }
    let iid = `layer.${norm(v.part).slice(0, 24) || "part"}`;
    for (let n = 2; used.has(iid); n++) iid = `layer.${norm(v.part).slice(0, 20) || "part"}-${n}`;
    used.add(iid);
    const it = partAsItem(v, layout, iid);
    if (it) extra.push(it);
  }
  // A foreign slide's own background, behind everything on its free layer, where it is not
  // the ground of its look (its layout's background is the backdrop's).
  const bg = ground !== null ? s.background : undefined;
  const whole = { x: 0, y: 0, w: size.w, h: size.h };
  // With a backdrop of looks (`under`), the look draws it in place of its own background,
  // under its master's and layout's drawing, as the file shows it.
  let own: SlideOut["ground"];
  if (under && bg?.picture) own = { picture: bg.picture };
  else if (under && bg?.color && brand && hexOf(bg.color, brand) !== ground) own = { color: `#${hexOf(bg.color, brand).toLowerCase()}` };
  else if (under) own = undefined;
  else if (bg?.picture) extra.unshift({ kind: "picture", id: "layer.background", frame: whole, picture: bg.picture, alt: "", behind: true });
  else if (bg?.color && brand && hexOf(bg.color, brand) !== ground) extra.unshift({ kind: "shape", id: "layer.background", shape: "rect", frame: whole, fill: bg.color, stroke: null, weight: 0, radius: 0, behind: true });
  return { id, layout: map?.layout ?? null, own: !!map, ...(map && !map.own ? { foreign: true } : {}), parts, items: scaleItems([...extra, ...s.items], scale), notes: s.notes, hidden: s.hidden, ...(own ? { ground: own } : {}) };
}

// ---- the backdrop's looks ----

/** A colour as `RRGGBB`. */
const hexOf = (c: Color, brand: BrandModel): string => ("tone" in c ? brand.tones[c.tone] : c.rgb).toUpperCase();

/** The looks of a foreign file's backdrop and the look of each slide. */
interface Looks {
  looks: BackdropLook[];
  /** Per slide of the deck, its look's name (null: a slide carried as a picture). */
  bySlide: Array<string | null>;
  /** Per slide, its look's ground (`RRGGBB`). */
  ground: Array<string | null>;
  /** Per slide, the slide number it shows in a place of its look's. */
  numbered: Array<SlideOut["number"] | null>;
}

/** What each slide layout of another application's file draws under its slides (its own
 *  background or its master's, its master's drawing and its own), as looks of the deck's
 *  backdrop: one per distinct drawing, named after the first layout that draws it, the
 *  look of the most slides first. Never a copy per slide. */
function looksOf(deck: DeckModel, fit: Fit, draw?: (slide: string, item: CarriedItem) => Picture | null): Looks {
  const layouts = new Map(deck.layouts.map((l) => [l.name, l]));
  const toCanvas = (r: { x: number; y: number; w: number; h: number }) => ({ x: Math.round(r.x * fit.k) + fit.dx, y: Math.round(r.y * fit.k) + fit.dy, w: Math.round(r.w * fit.k), h: Math.round(r.h * fit.k) });
  const digest = (v: unknown) => stable(v);
  const byKey = new Map<string, BackdropLook & { slides: number; first: number }>();
  const pictures = new Map<CarriedItem, Picture | null>();
  const drawn = (it: CarriedItem) => {
    if (!pictures.has(it)) pictures.set(it, draw?.("backdrop", it) ?? null);
    return pictures.get(it)!;
  };
  const keys: Array<string | null> = [];
  const grounds: Array<string | null> = [];
  const numbered: Array<SlideOut["number"] | null> = [];
  deck.slides.forEach((s, i) => {
    const place = !s.carried && s.number && s.layout ? layouts.get(s.layout)?.number?.[s.number.place] : undefined;
    numbered.push(place && s.number ? { at: s.number.place, before: s.number.before, after: s.number.after } : null);
    if (s.carried) {
      keys.push(null);
      grounds.push(null);
      return;
    }
    const l = s.layout ? layouts.get(s.layout) : undefined;
    const bg = l?.background ?? { color: deck.backdrop.color, ...(deck.backdrop.picture ? { picture: deck.backdrop.picture } : {}) };
    const ground = bg.color ? hexOf(bg.color, deck.brand) : deck.brand.bg.toUpperCase();
    // An element only DeckCraft draws is drawn where the file has it, then placed.
    const items = s.hidesDrawing ? [] : (l?.drawing ?? []).map((it) => ({ ...it, frame: toCanvas(it.frame), ...(it.kind === "carried" ? { picture: it.picture ?? drawn(it) } : {}) }) as Item);
    // The layout's slide number, on the canvas at the canvas's scale.
    const number = l?.number ? Object.fromEntries(Object.entries(l.number).map(([k, n]) => [k, { frame: toCanvas(n.frame), style: { ...n.style, size: Math.round(n.style.size * fit.k * 100) / 100 }, ...(n.anchor ? { anchor: n.anchor } : {}), start: n.start }])) : undefined;
    const key = digest({ ground, picture: bg.picture?.data ?? null, items, number: number ?? null });
    let look = byKey.get(key);
    if (!look) {
      look = { name: "", ground, ...(bg.picture ? { picture: bg.picture } : {}), items, ...(number ? { number } : {}), slides: 0, first: i };
      byKey.set(key, look);
      const base = norm(l?.name ?? "master").slice(0, 40).replace(/-+$/, "") || "look";
      let name = base;
      for (let n = 2; [...byKey.values()].some((x) => x.name === name); n++) name = `${base}-${n}`;
      look.name = name;
    }
    look.slides++;
    keys.push(key);
    grounds.push(ground);
  });
  const looks = [...byKey.values()].sort((a, b) => b.slides - a.slides || a.first - b.first);
  return {
    looks: looks.map(({ slides: _s, first: _f, ...l }) => l),
    bySlide: keys.map((k) => (k === null ? null : byKey.get(k)!.name)),
    ground: grounds,
    numbered,
  };
}

// ---- the entry ----

/** The transition most slides of a file come in with, as the deck's preset (`fade` on a
 *  tie with it, the engine's default): what the deck sets once for all of them. Slides with
 *  a transition kept from the file do not count. */
function commonTransition(deck: DeckModel): string {
  const count = new Map<string, number>();
  for (const s of deck.slides) if (!s.slideXml?.transition) count.set(deckTransition(s.transition), (count.get(deckTransition(s.transition)) ?? 0) + 1);
  let best = "fade";
  for (const [k, v] of count) if (v > (count.get(best) ?? 0)) best = k;
  return best;
}

/** The transition preset a slide writes for itself: none where it comes in as the deck's
 *  `deckPreset` does, or keeps one from the file. */
function ownTransition(s: SlideModel, deckPreset: string): string | undefined {
  if (s.slideXml?.transition) return undefined;
  const preset = deckTransition(s.transition);
  const deckModel = transitionOfDeck(deckPreset).model;
  return (deckModel?.kind ?? null) === (s.transition?.kind ?? null) ? undefined : preset;
}

/** The report's words for what a slide of the file has that the deck does not show. */
const droppedWarnings = (read: ReadResult, id: string, n: number): ReportWarning[] =>
  (read.report.slides.find((r) => r.id === id)?.dropped ?? []).map((d) => ({ code: "dropped" as const, slide: n, message: `${d}: kept for the next export, not shown in the deck` }));

function entrySource(title: string, brand: { id: string; file: string | null }, backdrop: "default" | "none" | "picture", slides: Array<{ id: string; hidden: boolean }>, styles: readonly string[] = [], transition = "fade"): string {
  const binding = (i: number) => `Slide${String(i + 1).padStart(2, "0")}`;
  // Each slide as its module, so its `notes` and `backdropProps` reach the deck.
  const imports = slides.map((s, i) => `import * as ${binding(i)} from "./slides/${s.id}";`).join("\n");
  const list = slides.map((s, i) => (s.hidden ? `{ slide: ${binding(i)}, skip: true }` : binding(i))).join(", ");
  const brandImport = brand.file ? `import importedBrand from "./brands/${brand.id}";\n` : "";
  const backdropImport = backdrop === "picture" ? `import Backdrop from "./components/backdrop";\n` : "";
  const props = [`title={${JSON.stringify(title)}}`, `brands={[${JSON.stringify(brand.id)}]}`, ...(brand.file ? ["brandThemes={[importedBrand]}"] : []), ...(backdrop === "none" ? ["backdrop={null}"] : backdrop === "picture" ? ["backdrop={Backdrop}"] : []), ...(transition !== "fade" ? [`transition=${JSON.stringify(transition)}`] : []), `slides={[${list}]}`];
  return `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Present } from "@liebstoeckel/engine";
import "@liebstoeckel/theme/styles.css";
${styles.map((x) => `import ${JSON.stringify(x)};\n`).join("")}${brandImport}${backdropImport}${imports}

// Hot-module boundary: a slide edit re-runs this entry into the SAME React root,
// so the deck keeps its state (current slide, step) across dev-server hot
// reloads instead of jumping back to slide 1. A built deck has no hot reload:
// the build gives it an inert import.meta.hot, so this runs once, as written.
const root = (import.meta.hot.data.root ??= createRoot(document.getElementById("root")!));
root.render(
  <StrictMode>
    <Present ${props.join(" ")} />
  </StrictMode>,
);
import.meta.hot.accept();
`;
}


// ---- shared ----

function fontsOf(brand: BrandModel, own: Array<{ family: string; inCatalog: boolean; twin?: string; exact?: boolean }> | null): { fonts: ReportFont[]; warnings: ReportWarning[] } {
  const list = own ?? [...new Set([brand.fonts.heading, brand.fonts.body])].map((family) => ({ family, inCatalog: true }) as { family: string; inCatalog: boolean; twin?: string; exact?: boolean });
  const fonts: ReportFont[] = list.map((f) => ({ family: f.family, needed: true, available: f.inCatalog, ...(f.twin ? { fallback: { family: f.twin, metric: !!f.exact } } : {}) }));
  const warnings: ReportWarning[] = list
    .filter((f) => !f.inCatalog)
    .map((f) => ({
      code: "font-missing" as const,
      message: f.twin
        ? `${f.family} is not a font the deck bundles; where a viewer lacks it, the deck draws ${f.twin}${f.exact ? `, an open face with its metrics (the same widths and line breaks)` : `, the open face of the format's default font (other widths: lines may break elsewhere)`}`
        : `${f.family} is not a font the deck bundles; it shows in the viewer's system font unless the deck adds a webfont for it`,
    }));
  return { fonts, warnings };
}

function writeSlide(out: SlideOut, n: number, env: WriteEnv, became: ReportSlide["became"], extra: CarriedEntry[], hint: string | undefined): { text: string; file: string; report: ReportSlide; warnings: ReportWarning[] } {
  const w = slideSource(out, env);
  const carried: CarriedEntry[] = [...extra];
  for (const c of w.carried) {
    const key = c.id;
    carried.push({ part: key, reason: reasonOf(c.why), detail: c.why });
    if (!c.drawn && c.stand) carried.push({ part: key, reason: "no-renderer", detail: `shown as a marked box${hint ? `; ${hint}` : ""}` });
    if (c.item.part) {
      const meta = { why: c.why, frame: c.item.frame, ...(c.stand ? { stand: c.stand } : {}) };
      for (const [path, text] of Object.entries(keptFiles(out.id, key, c.item.part, meta))) env.files.set(path, text);
    }
  }
  for (const k of w.sourced) for (const [path, text] of Object.entries(keptFiles(out.id, k.id, k.part, { why: "", frame: k.frame, members: k.members }))) env.files.set(path, text);
  if (Object.keys(w.chartNames).length) for (const [path, text] of Object.entries(chartNamesFile(out.id, w.chartNames))) env.files.set(path, text);
  const title = out.parts.find((p) => p.part === "title" || p.part === "quote");
  const titleText = title && "paragraphs" in title.content ? plainText(title.content.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ")) : "";
  return {
    text: w.text,
    file: w.file,
    report: { n, id: out.id, title: titleText, became, hidden: out.hidden, carried },
    warnings: w.simplified.map((message) => ({ code: "simplified" as const, message, slide: n })),
  };
}

function keepSlideXml(slide: SlideModel, id: string, env: WriteEnv): void {
  for (const [k, key] of Object.entries(SLIDE_XML_KEYS) as Array<[keyof typeof SLIDE_XML_KEYS, string]>) {
    const part = slide.slideXml?.[k];
    if (part) for (const [path, text] of Object.entries(keptFiles(id, key, part, { why: `the slide's ${k === "bg" ? "background" : k}`, frame: { x: 0, y: 0, w: 0, h: 0 } }))) env.files.set(path, text);
  }
}

/** A slide carried as a picture in the file's manifest, coming in as that picture, where
 *  the file has it (moved or resized there, it keeps that place). */
function pictureSlide(s: SlideModel, id: string): SlideOut {
  const items: Item[] = [];
  const pic = s.carried?.picture;
  if (pic) items.push({ kind: "picture", id: "layer.picture", frame: s.carried?.frame ?? { x: 0, y: 0, w: CANVAS_EMU.w, h: CANVAS_EMU.h }, picture: pic, alt: s.carried?.why ?? "" });
  return { id, layout: null, own: true, parts: [], items: [...items, ...s.items], notes: s.notes, hidden: s.hidden };
}

function scaleOf(r: ReadResult): Fit {
  const { w, h } = r.report.size;
  if (!w || !h || (w === CANVAS_EMU.w && h === CANVAS_EMU.h)) return { k: 1, dx: 0, dy: 0 };
  const k = Math.min(CANVAS_EMU.w / w, CANVAS_EMU.h / h);
  return { k, dx: Math.round((CANVAS_EMU.w - w * k) / 2), dy: Math.round((CANVAS_EMU.h - h * k) / 2) };
}

const becameOf = (o: SlideOut): ReportSlide["became"] => (o.layout === "SectionSlide" ? "section" : o.layout ? `layout:${o.layout}` : "free");

// ---- a new deck ----

/** The files of a new deck from a read file. */
export function planNewDeck(read: ReadResult, name: string, opts: PlanOptions): ImportPlan {
  const deck = read.deck;
  const warnings: ReportWarning[] = [];
  const scale = scaleOf(read);
  if (scale.k !== 1 || scale.dx || scale.dy) warnings.push({ code: "simplified", message: `the file's slides are ${Math.round(read.report.size.w / 9525)}x${Math.round(read.report.size.h / 9525)} px; their free content was fitted onto the 16:9 slide and centred, and the layouts' parts take the deck's own places (carried elements keep the places their XML gives them)` });
  for (const note of read.report.notes) warnings.push({ code: "simplified", message: note });

  // The brand.
  let brand: { id: string; file: string | null; model: BrandModel; proposed: boolean };
  let fontList: Array<{ family: string; inCatalog: boolean; twin?: string; exact?: boolean }> | null = null;
  let twins: Twin[] = [];
  if (opts.brand && opts.brand !== "nearest") {
    const t = bundledBrand(opts.brand);
    if (!t) throw new PptxImportError("unknown_brand", `there is no bundled brand "${opts.brand}"`, `pass one of the bundled brands or --brand nearest, or leave --brand out for a proposal from the file's theme`);
    brand = { id: t.name, file: null, model: deck.brand, proposed: false };
  } else if (opts.brand === "nearest") {
    brand = { id: nearestBrand(deck.brand).name, file: null, model: deck.brand, proposed: false };
  } else {
    const known = read.report.manifest ? bundledBrand(deck.brand.name) : null;
    if (known && sameBrand(deck.brand, known)) brand = { id: known.name, file: null, model: deck.brand, proposed: false };
    else {
      let id = brandId(slideId(deck.brand.name) && deck.brand.name !== "imported" ? deck.brand.name : name);
      if (bundledBrand(id)) id = `${id}-imported`;
      const src = brandSource(id, deck.brand);
      fontList = src.fonts;
      twins = src.twins;
      brand = { id, file: `brands/${id}.ts`, model: deck.brand, proposed: true };
    }
  }

  const files = new Map<string, string | Uint8Array>();
  if (brand.file) files.set(brand.file, brandSource(brand.id, deck.brand).source);
  // The open faces the brand falls back to, bundled with the deck.
  const fontStyles = twins.length ? ["./fonts.css"] : [];
  if (twins.length) files.set("fonts.css", twinsCss(twins));
  const dependencies = Object.fromEntries(twins.map((t) => [t.pkg, t.range]));
  const env: WriteEnv = { brand: deck.brand, pictures: new Map(), files, chartItems: new Set(), ...(opts.drawCarried ? { drawCarried: (slide, item) => opts.drawCarried!(deck, slide, item) } : {}) };
  if (scale.k !== 1 || scale.dx || scale.dy) env.fit = (r) => fitRect(r, scale);

  // The backdrop: the default one for a file of ours; else the file's masters and layouts,
  // each look once (see looksOf), or none when they draw nothing but the brand's ground.
  let backdrop: "default" | "none" | "picture" = "default";
  const size = read.report.manifest || !read.report.size.w || !read.report.size.h ? CANVAS_EMU : read.report.size;
  const looks = read.report.manifest ? null : looksOf(deck, scale, env.drawCarried);
  if (looks) {
    const plain = looks.looks.length === 1 && !looks.looks[0]!.picture && !looks.looks[0]!.items.length && looks.looks[0]!.ground === deck.brand.bg.toUpperCase() && !looks.numbered.some(Boolean);
    if (plain) backdrop = "none";
    else {
      backdrop = "picture";
      const area = { x: scale.dx / EMU_PER_PX, y: scale.dy / EMU_PER_PX, w: (size.w * scale.k) / EMU_PER_PX, h: (size.h * scale.k) / EMU_PER_PX };
      const b = backdropSource(looks.looks.map((l) => ({ ...l, ground: `#${l.ground.toLowerCase()}` })), area, env);
      files.set("components/backdrop.tsx", b.text);
      for (const m of b.simplified) warnings.push({ code: "simplified", message: `the backdrop: ${m}` });
      for (const why of [...new Set(b.left)]) warnings.push({ code: "simplified", message: `the backdrop leaves out an element of a master or layout that nothing could draw (${why})${opts.rendererHint ? `; ${opts.rendererHint}` : ""}` });
    }
  }

  const layouts = new Map(deck.layouts.map((l) => [l.name, l]));
  const maps = new Map(deck.layouts.map((l) => [l.name, mapLayout(l)]));
  const own = (s: SlideModel) => !!read.report.manifest && read.report.slides.find((r) => r.id === s.id)?.match.id === s.id;
  const firstLook = looks?.looks[0]?.name;
  const mapped = deck.slides.map((s, i) => {
    if (s.carried) return null;
    const out = asOurs(s, "", layouts, maps, scale, looks ? looks.ground[i]! : null, deck.brand, size, backdrop === "picture");
    const look = looks?.bySlide[i];
    const shown = backdrop === "picture" && look && look !== firstLook ? { ...out, look } : out;
    const number = backdrop === "picture" ? looks?.numbered[i] : null;
    return number ? { ...shown, number } : shown;
  });
  const ids = newIds(deck, own, mapped.map((o) => o?.parts ?? []));
  // A carried slide link names the slide by the id it takes in the deck.
  relinkSlides(deck, new Map(deck.slides.map((s, i) => [s.id, ids[i]!])));
  const reportSlides: ReportSlide[] = [];
  const planned: PlannedSlide[] = [];
  const deckPreset = commonTransition(deck);
  deck.slides.forEach((s, i) => {
    const id = ids[i]!;
    const n = i + 1;
    let out: SlideOut;
    const extra: CarriedEntry[] = [];
    let became: ReportSlide["became"];
    if (s.carried?.walked) {
      // A slide of code that left as what the browser drew comes into a new deck as that:
      // its text boxes, shapes and pictures on the free layer (its source returns only
      // into the deck it came from).
      out = pictureSlide(s, id);
      became = "free";
      extra.push({ part: "slide", reason: "custom-component", detail: `${s.carried.why || "a slide drawn by code"}; it comes in as its drawn text, shapes and pictures (its source returns only into the deck it came from)` });
    } else if (s.carried) {
      // Our own carried slide comes into a new deck as its picture: its source is in the
      // manifest, which is never written into a deck.
      out = pictureSlide(s, id);
      became = "picture";
      extra.push({ part: "slide", reason: "custom-component", detail: `${s.carried.why || "a slide drawn by code"}; it comes in as its picture (its source returns only into the deck it came from)` });
      if (!s.carried.picture) extra.push({ part: "slide", reason: "no-renderer", detail: "the file holds no picture of it" });
    } else {
      out = { ...mapped[i]!, id };
      became = becameOf(out);
    }
    const own = ownTransition(s, deckPreset);
    if (own) out.transition = own;
    warnings.push(...droppedWarnings(read, s.id, n));
    keepSlideXml(s, id, env);
    const w = writeSlide(out, n, env, became, extra, opts.rendererHint);
    files.set(w.file, w.text);
    reportSlides.push(w.report);
    warnings.push(...w.warnings);
    planned.push({ n, id, file: w.file, change: "add" });
  });

  files.set("main.tsx", entrySource(deck.title, brand, backdrop, reportSlides.map((r) => ({ id: r.id, hidden: r.hidden })), fontStyles, deckPreset));

  // Sections: a section slide starts each, or the names are kept for the export.
  const sectionSlides = deck.sections.map((sec) => {
    const k = deck.slides.findIndex((x) => x.id === sec.slides[0]);
    return k >= 0 ? reportSlides[k] : undefined;
  });
  const byStart = deck.sections.length > 0 && sectionSlides.every((r, k) => r?.became === "section" && r.title === deck.sections[k]!.name);
  // What the deck's own source cannot hold, kept beside it for the export: the section
  // names (when no section slide starts them) and a proposed brand's link colours.
  const kept: KeptDeck = {};
  if (deck.sections.length && !byStart) {
    const idOf = new Map(deck.slides.map((s, i) => [s.id, ids[i]!]));
    kept.sections = deck.sections.map((sec) => ({ name: sec.name, slides: sec.slides.flatMap((x) => idOf.get(x) ?? []) }));
  }
  if (brand.proposed && deck.brand.links) kept.links = deck.brand.links;
  if (deck.tableStyles?.length) kept.tableStyles = deck.tableStyles;
  if (Object.keys(kept).length) files.set(`${KEPT_DIR}/${KEPT_DECK}`, keptDeckFile(kept));

  const { fonts, warnings: fontWarnings } = fontsOf(brand.model, fontList);
  const report: PptxReport = {
    ok: true,
    action: "import",
    file: opts.file,
    deck: opts.dir,
    slides: reportSlides,
    brand: { name: brand.id, proposed: brand.proposed },
    fonts,
    counts: countSlides(reportSlides),
    warnings: [...fontWarnings, ...dedupe(warnings)],
  };
  return { report, write: files, remove: [], slides: planned, chartItems: [...env.chartItems].sort(), dependencies };
}

function dedupe(ws: ReportWarning[]): ReportWarning[] {
  const seen = new Set<string>();
  return ws.filter((w) => {
    const k = `${w.code}|${w.slide ?? ""}|${w.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---- the deck it came from ----

const ABSENT = "-";
const hashes = (s: SlideModel | undefined) => new Map([...(s ? slidePieces(s) : new Map())].map(([k, v]) => [k, stateHash(v)]));

/** The slides list of the entry's `<Present>`: where it is, and its elements' text. */
function entryList(text: string): { from: number; to: number; elements: string[] } | null {
  const present = /<Present\b/.exec(text);
  if (!present) return null;
  const at = text.indexOf("slides={[", present.index);
  if (at < 0) return null;
  const from = at + "slides={[".length;
  let depth = 1;
  let inStr: string | null = null;
  const elements: string[] = [];
  let start = from;
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") inStr = ch;
    else if (ch === "[" || ch === "{" || ch === "(") depth++;
    else if (ch === "]" || ch === "}" || ch === ")") {
      depth--;
      if (depth === 0) {
        const last = text.slice(start, i).trim();
        if (last) elements.push(last);
        return { from, to: i, elements };
      }
    } else if (ch === "," && depth === 1) {
      elements.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return null;
}

const bindingOf = (el: string): string | null => /^([A-Za-z_$][\w$]*)$/.exec(el)?.[1] ?? /^\{\s*slide\s*:\s*([A-Za-z_$][\w$]*)\s*(?:,[^}]*)?\}$/.exec(el)?.[1] ?? null;

/** The deck's model and source, as the export reads them, handed in by the caller. */
export interface CurrentDeck {
  source: DeckSource;
  model: ModelResult;
  /** The deck's id, as the export writes it into the manifest. */
  id: string;
  /** SHA-256 of a deck file's text, or null when it is not there. */
  fileHash: (rel: string) => string | null;
  /** A deck file's bytes, or null when nothing is there. */
  fileBytes: (rel: string) => Uint8Array | null;
}

/** The changes of a file of ours to the deck it came from. */
export function planUpdate(read: ReadResult, current: CurrentDeck, opts: PlanOptions): ImportPlan {
  const m = read.report.manifest;
  if (!m) throw new PptxImportError("deck_mismatch", "the file was not exported from a deck (it carries no deck manifest)", "import it as a new deck: liebstoeckel import <file.pptx> [--dir <parent>]");
  if (m.deck !== current.id) throw new PptxImportError("deck_mismatch", `the file was exported from the deck "${m.deck}", not from "${current.id}"`, "import it into the deck it came from, or as a new deck: liebstoeckel import <file.pptx> [--dir <parent>]");
  if (!current.source.listed) throw new PptxImportError("unsupported_deck", "the deck's slide list is built in code, so the import cannot place slides in it", "list the slides in <Present slides={[...]}> in the deck's entry");
  const list = entryList(current.source.entryText);
  if (!list || list.elements.length !== current.source.slides.length) throw new PptxImportError("unsupported_deck", "the deck's slide list could not be read element by element", "list the slides in <Present slides={[...]}> as imported names");

  const deck = read.deck;
  const deckSlides = current.model.deck.slides;
  const deckById = new Map(deckSlides.map((s, i) => [s.id, { model: s, source: current.source.slides[i]!, binding: bindingOf(list.elements[i]!) }]));
  const base = new Map(m.slides.map((s) => [s.id, s.state]));
  const files = new Map<string, string | Uint8Array>();
  const env: WriteEnv = { brand: current.model.deck.brand, pictures: new Map(), files, chartItems: new Set(), onDisk: current.fileBytes, ...(opts.drawCarried ? { drawCarried: (slide, item) => opts.drawCarried!(deck, slide, item) } : {}) };
  const layouts = new Map(deck.layouts.map((l) => [l.name, l]));
  const maps = new Map(deck.layouts.map((l) => [l.name, mapLayout(l)]));
  const conflicts: Array<{ slide: string; piece: string }> = [];
  const warnings: ReportWarning[] = read.report.notes.map((message) => ({ code: "simplified" as const, message }));
  const reportSlides: ReportSlide[] = [];
  const planned: PlannedSlide[] = [];
  const remove: string[] = [];
  const walked: WalkedSlideIn[] = [];
  const fileIds = new Set(deck.slides.map((s) => s.id));
  // The deck's own transition: a slide written anew states its own only where it differs.
  const deckPreset = typeof current.source.transition === "string" ? current.source.transition : "fade";
  /** The transition a rewritten slide states: the file's, where the file changed the slide's
   *  settings; else the one its file already states, as it stands. */
  const transitionOf = (fileSlide: SlideModel, before: string | null, fromFile: boolean): string | undefined => {
    if (fromFile) return ownTransition(fileSlide, deckPreset);
    const own = before ? slideTransition(before) : null;
    return typeof own === "string" ? own : undefined;
  };

  // Slides the file no longer has: deleted on the other side, unless the deck changed them.
  for (const [id, state] of base) {
    if (fileIds.has(id)) continue;
    const d = deckById.get(id);
    if (!d) continue;
    const now = hashes(d.model);
    const changed = [...new Set([...state.keys(), ...now.keys()])].filter((k) => (state.get(k) ?? ABSENT) !== (now.get(k) ?? ABSENT) && k !== "carried");
    const carriedChanged = d.model.carried?.source && d.source.file ? restoreCarried({ deck: m.deck, slide: id, sha256: d.model.carried.source.sha256 }, { deck: current.id, fileHash: () => (d.source.file ? current.fileHash(d.source.file) : null) }) === "picture" : false;
    if (changed.length || carriedChanged) conflicts.push({ slide: id, piece: "deleted in the file, changed in the deck" });
  }

  // The id each slide takes in the deck: its own, or a fresh one for a slide new in the file
  // (or one the deck has since deleted). A carried slide link names the slide by it.
  const isNew = (s: SlideModel) => !deckById.has(s.id) || !base.has(s.id);
  const finalIds: string[] = [];
  deck.slides.forEach((s, i) => finalIds.push(isNew(s) ? freshId(s, i + 1, new Set([...deckById.keys(), ...finalIds])) : s.id));
  relinkSlides(deck, new Map(deck.slides.map((s, i) => [s.id, finalIds[i]!])));

  type Final = { id: string; binding: string | null; file: string; hidden: boolean; fresh: boolean };
  const order: Final[] = [];
  let n = 0;
  deck.slides.forEach((s) => {
    n++;
    const d = deckById.get(s.id);
    const state = base.get(s.id);
    if (!d || !state) {
      // A slide new in the file (or one the deck has since deleted): added.
      const id = finalIds[n - 1]!;
      const out = s.carried ? pictureSlide(s, id) : asOurs(s, id, layouts, maps, { k: 1, dx: 0, dy: 0 });
      const t = transitionOf(s, null, true);
      if (t) out.transition = t;
      warnings.push(...droppedWarnings(read, s.id, n));
      keepSlideXml(s, id, env);
      const w = writeSlide(out, n, env, s.carried ? "picture" : becameOf(out), [], opts.rendererHint);
      files.set(w.file, w.text);
      reportSlides.push(w.report);
      warnings.push(...w.warnings);
      planned.push({ n, id, file: w.file, change: "add" });
      order.push({ id, binding: null, file: w.file, hidden: out.hidden, fresh: true });
      return;
    }
    const filePieces = slidePieces(s);
    const fileHash = new Map([...filePieces].map(([k, v]) => [k, stateHash(v)]));
    const deckHash = hashes(d.model);
    const keys = [...new Set([...state.keys(), ...fileHash.keys(), ...deckHash.keys()])];
    const fromFile: string[] = [];
    for (const k of keys) {
      const b = state.get(k) ?? ABSENT;
      const f = fileHash.get(k) ?? ABSENT;
      const dv = deckHash.get(k) ?? ABSENT;
      // A carried slide's picture is drawn anew on export, and so are a drawn slide's items:
      // the deck side is its source.
      const deckChanged = k === "carried" || (s.carried?.walked && k !== "slide") ? false : dv !== b;
      if (f !== b && deckChanged && f !== dv) conflicts.push({ slide: s.id, piece: k });
      else if (f !== b) fromFile.push(k);
    }
    const hidden = fromFile.includes("slide") ? s.hidden : d.model.hidden;
    const current_ = reportOf(d.model, n);
    if (d.model.carried && s.carried?.walked && s.carried.trace && s.carried.source) {
      // A slide of code that left as what the browser drew, with its trace: its source stays
      // as it is unless an edit of its words goes back into one literal (settled by the
      // caller, which checks the trace first); every other change is reported.
      reportSlides.push({ ...current_, hidden: d.model.hidden });
      planned.push({ n, id: s.id, file: d.source.file ?? "", change: "keep" });
      order.push({ id: s.id, binding: d.binding, file: d.source.file ?? "", hidden: d.model.hidden, fresh: false });
      walked.push({ n, id: s.id, index: d.source.index, deckFile: d.source.file, deckText: d.source.text, carried: s.carried.source, trace: s.carried.trace, now: printsOf(s) });
      if (fromFile.includes("slide")) warnings.push({ code: "dropped", slide: n, message: "the slide is drawn by its code, and the file's changes to its settings (hidden, notes, background) were not taken; its source is kept as it is" });
      return;
    }
    if (!fromFile.length) {
      reportSlides.push({ ...current_, hidden });
      planned.push({ n, id: s.id, file: d.source.file ?? "", change: "keep" });
      order.push({ id: s.id, binding: d.binding, file: d.source.file ?? "", hidden, fresh: false });
      return;
    }
    if (d.model.carried && s.carried?.walked) {
      // A slide of code that left as what the browser drew, changed on the other side: its
      // source stays as it is, and the change is said, piece by piece.
      reportSlides.push({ ...current_, hidden: d.model.hidden });
      planned.push({ n, id: s.id, file: d.source.file ?? "", change: "keep" });
      order.push({ id: s.id, binding: d.binding, file: d.source.file ?? "", hidden: d.model.hidden, fresh: false });
      const what = fromFile.map((k) => (k === "slide" ? "its settings" : k.replace(/^(item|part):/, ""))).join(", ");
      const why = s.carried.traceProblem ? ` (the file's trace of it is not one this version reads: ${s.carried.traceProblem})` : "";
      warnings.push({ code: "dropped", slide: n, message: `the slide is drawn by its code, and the file's changes to it (${what}) were not taken${why}; its source is kept as it is` });
      return;
    }
    if (d.model.carried) {
      // A slide of code, changed on the other side: it comes back flattened, unless the
      // deck changed its source too.
      const deckChanged = !d.source.file || restoreCarried({ deck: m.deck, slide: s.id, sha256: d.model.carried.source?.sha256 ?? "" }, { deck: current.id, fileHash: () => (d.source.file ? current.fileHash(d.source.file) : null) }) === "picture";
      if (deckChanged && d.model.carried.source) conflicts.push({ slide: s.id, piece: "slide" });
      const out = pictureSlide(s, s.id);
      const t = transitionOf(s, d.source.text, fromFile.includes("slide"));
      if (t) out.transition = t;
      const w = writeSlide(out, n, env, "free", [{ part: "slide", reason: "edited-carried-flattened", detail: "a slide drawn by code, edited in the file: it comes back as its picture with the edits on its free layer" }], opts.rendererHint);
      const target = retarget(d.source.file, s.id, w.file, remove);
      files.set(target, w.text);
      reportSlides.push({ ...w.report, title: current_.title });
      warnings.push(...w.warnings);
      planned.push({ n, id: s.id, file: target, change: "change" });
      order.push({ id: s.id, binding: d.binding, file: target, hidden: out.hidden, fresh: target !== d.source.file });
      return;
    }
    const merged = merge(d.model, s, fromFile);
    const out: SlideOut = { id: s.id, layout: merged.layout, own: true, parts: merged.parts, items: merged.items, notes: merged.notes, hidden: merged.hidden };
    const t = transitionOf(s, d.source.text, fromFile.includes("slide"));
    if (t) out.transition = t;
    warnings.push(...droppedWarnings(read, s.id, n));
    keepSlideXml(s, s.id, env);
    const w = writeSlide(out, n, env, becameOf(out), [], opts.rendererHint);
    const target = retarget(d.source.file, s.id, w.file, remove);
    files.set(target, w.text);
    reportSlides.push(w.report);
    warnings.push(...w.warnings);
    planned.push({ n, id: s.id, file: target, change: "change" });
    order.push({ id: s.id, binding: d.binding, file: target, hidden: out.hidden, fresh: target !== d.source.file });
  });

  if (conflicts.length) {
    const slides = [...new Set(conflicts.map((c) => c.slide))];
    throw new PptxImportError("conflict", `the deck and the file both changed ${conflicts.length === 1 ? "one piece" : `${conflicts.length} pieces`} since the export (slide${slides.length === 1 ? "" : "s"} ${slides.join(", ")})`, "keep one side: export the deck again and redo the file's edits there, or undo the deck's changes to those pieces and import again", { conflicts });
  }

  // Slides deleted in the file leave the deck.
  for (const [id] of base) {
    if (fileIds.has(id)) continue;
    const d = deckById.get(id);
    if (!d?.source.file) continue;
    remove.push(d.source.file);
    planned.push({ n: 0, id, file: d.source.file, change: "remove" });
  }
  // Slides the deck has that the file never held (added after the export, or left out of
  // it) stay where they were: after the slide they followed.
  const inFile = new Set(order.map((o) => o.id));
  deckSlides.forEach((s, i) => {
    if (inFile.has(s.id) || base.has(s.id)) return;
    const d = deckById.get(s.id)!;
    const prev = deckSlides.slice(0, i).reverse().find((x) => order.some((o) => o.id === x.id));
    const at = prev ? order.findIndex((o) => o.id === prev.id) + 1 : 0;
    order.splice(at, 0, { id: s.id, binding: d.binding, file: d.source.file ?? "", hidden: s.hidden, fresh: false });
  });

  // Table styles of the file's own that tables it brings in name, beside those the deck keeps.
  const keptStyles = current.model.deck.tableStyles ?? [];
  const idOf = (x: string) => /styleId="([^"]*)"/.exec(x)?.[1];
  const have = new Set(keptStyles.map(idOf));
  const added = (deck.tableStyles ?? []).filter((x) => !have.has(idOf(x)));
  if (added.length) files.set(`${KEPT_DIR}/${KEPT_DECK}`, keptDeckFile({ ...readKeptDeck(opts.dir), tableStyles: [...keptStyles, ...added].slice(0, TABLE_STYLES_MAX.count) }));

  // The entry, when its list changed.
  const entry = editEntry(current.source.entryText, list, order, deckSlides.map((s) => deckById.get(s.id)!.binding), remove, current.source.entry);
  if (entry !== current.source.entryText) files.set(current.source.entry, entry);

  if (stateHash(deck.brand.tones) !== stateHash(current.model.deck.brand.tones) || deck.brand.fonts.heading !== current.model.deck.brand.fonts.heading || deck.brand.fonts.body !== current.model.deck.brand.fonts.body) {
    warnings.push({ code: "simplified", message: "the file's theme differs from the deck's brand; the brand was left as it is (change brands/ or the theme package to follow it)" });
  }
  const { fonts } = fontsOf(current.model.deck.brand, null);
  const report: PptxReport = {
    ok: true,
    action: "import",
    file: opts.file,
    deck: opts.dir,
    slides: reportSlides.map((r, k) => ({ ...r, n: k + 1 })),
    brand: { name: current.model.deck.brand.name, proposed: false },
    fonts,
    counts: countSlides(reportSlides),
    warnings: dedupe(warnings),
  };
  return { report, write: files, remove, slides: planned, chartItems: [...env.chartItems].sort(), dependencies: {}, ...(walked.length ? { walked } : {}) };
}

function reportOf(s: SlideModel, n: number): ReportSlide {
  const title = s.parts.find((p) => p.part === "title" || p.part === "quote");
  const text = title && "paragraphs" in title.content ? title.content.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ") : "";
  return { n, id: s.id, title: text, became: s.carried ? "picture" : s.layout === "SectionSlide" ? "section" : s.layout ? `layout:${s.layout}` : "free", hidden: s.hidden, carried: [] };
}

function freshId(s: SlideModel, n: number, taken: Set<string>): string {
  const title = s.parts.find((p) => /title/.test(p.part));
  const words = title && "paragraphs" in title.content ? norm(title.content.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ")).slice(0, 32).replace(/-+$/, "") : "";
  const base = `${String(n).padStart(2, "0")}-${words || "slide"}`;
  let id = slideId(base) ?? `${String(n).padStart(2, "0")}-slide`;
  for (let k = 2; taken.has(id); k++) id = `${base}-${k}`.slice(0, 64);
  return id;
}

/** A rewritten slide keeps its file when that is a TSX file of the deck; an MDX or other
 *  slide is replaced by a new TSX file (the old one removed). */
function retarget(file: string | null, id: string, fallback: string, remove: string[]): string {
  if (file && /\.tsx$/.test(file)) return file;
  if (file) remove.push(file);
  return fallback.replace(/[^/]+\.tsx$/, `${id}.tsx`);
}

/** The deck's slide with the pieces the file changed taken from the file. */
function merge(deckSlide: SlideModel, fileSlide: SlideModel, fromFile: readonly string[]): SlideModel {
  const take = new Set(fromFile);
  const out: SlideModel = { ...deckSlide, parts: [...deckSlide.parts], items: [...deckSlide.items] };
  if (take.has("slide")) {
    out.layout = fileSlide.layout;
    out.hidden = fileSlide.hidden;
    out.notes = fileSlide.notes;
    if (fileSlide.background) out.background = fileSlide.background;
    else delete out.background;
    if (fileSlide.transition) out.transition = fileSlide.transition;
    else delete out.transition;
  }
  const parts = new Map(out.parts.map((p) => [p.part, p]));
  for (const k of take) {
    if (!k.startsWith("part:")) continue;
    const name = k.slice(5);
    const f = fileSlide.parts.find((p) => p.part === name);
    if (f) parts.set(name, f);
    else parts.delete(name);
  }
  out.parts = [...parts.values()];
  // Items in the file's order, the deck's own new ones after them.
  const deckItems = new Map(out.items.map((i) => [i.id, i]));
  const items: Item[] = [];
  for (const f of fileSlide.items) {
    const k = `item:${f.id}`;
    if (take.has(k)) items.push(f);
    else if (deckItems.has(f.id)) items.push(deckItems.get(f.id)!);
  }
  for (const d of out.items) if (!fileSlide.items.some((f) => f.id === d.id) && !take.has(`item:${d.id}`)) items.push(d);
  out.items = items;
  return out;
}

/** The entry with the slides list in its new order, imports added and removed. */
function editEntry(text: string, list: { from: number; to: number; elements: string[] }, order: ReadonlyArray<{ id: string; binding: string | null; file: string; hidden: boolean; fresh: boolean }>, before: ReadonlyArray<string | null>, removed: readonly string[], entry: string): string {
  const fresh: string[] = [];
  const taken = new Set([...text.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)].map((m) => m[1]!));
  const entryDir = entry.includes("/") ? entry.slice(0, entry.lastIndexOf("/") + 1) : "";
  const elements = order.map((o) => {
    let b = o.fresh ? null : o.binding;
    if (!b) {
      const name = `Slide${o.id.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? "").toUpperCase()).replace(/^[^A-Za-z]+/, "").replace(/^./, (c) => c.toUpperCase())}`;
      b = name;
      for (let k = 2; taken.has(b); k++) b = `${name}${k}`;
      taken.add(b);
      const rel = relativeSpec(entryDir, o.file.replace(/\.tsx$/, ""));
      fresh.push(`import * as ${b} from "${rel}";`);
    }
    return o.hidden ? `{ slide: ${b}, skip: true }` : b;
  });
  const canon = (el: string) => {
    const b = bindingOf(el);
    return b && /\bskip\s*:\s*true\b/.test(el) ? `{ slide: ${b}, skip: true }` : (b ?? el);
  };
  const sameList = elements.join(", ") === list.elements.map(canon).join(", ");
  let out = text;
  if (!sameList) out = `${text.slice(0, list.from)}${elements.join(", ")}${text.slice(list.to)}`;
  // Imports of slides that left the list go when nothing else uses them.
  const kept = new Set(order.map((o) => o.binding).filter(Boolean) as string[]);
  for (const b of before) {
    if (!b || kept.has(b)) continue;
    const uses = [...out.matchAll(new RegExp(`\\b${b.replace(/\$/g, "\\$")}\\b`, "g"))].length;
    if (uses <= 1) out = out.replace(new RegExp(`^[ \\t]*import\\s+(?:\\*\\s*as\\s+)?${b.replace(/\$/g, "\\$")}\\s+from\\s+["'][^"'\\n]+["'];?[ \\t]*\\n`, "m"), "");
  }
  // Imports of files replaced by a new one (an MDX slide rewritten as TSX).
  for (const f of removed) {
    const spec = relativeSpec(entryDir, f.replace(/\.(tsx|mdx?|jsx?)$/, ""));
    out = out.replace(new RegExp(`^[ \\t]*import\\s+(?:\\*\\s*as\\s+)?[A-Za-z_$][\\w$]*\\s+from\\s+["']${spec.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?:\\.(?:tsx|mdx?|jsx?))?["'];?[ \\t]*\\n`, "m"), "");
  }
  if (fresh.length) {
    const imports = [...out.matchAll(/^[ \t]*import\b[^\n]*\n/gm)];
    const at = imports.length ? imports[imports.length - 1]!.index! + imports[imports.length - 1]![0].length : 0;
    out = `${out.slice(0, at)}${fresh.join("\n")}\n${out.slice(at)}`;
  }
  return out;
}

function relativeSpec(fromDir: string, target: string): string {
  const from = fromDir.split("/").filter(Boolean);
  const to = target.split("/").filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  const up = from.length - i;
  const rest = to.slice(i).join("/");
  return up ? `${"../".repeat(up)}${rest}` : `./${rest}`;
}

