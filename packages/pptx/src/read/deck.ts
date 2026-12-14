// Reading a .pptx into the deck model: the core both sides share (layouts and their
// placeholders, text, pictures, shapes, charts, notes, the theme, the master's styles and
// background, sections and hidden slides), the ids from their four carriers, and every
// element outside the core carried with its relationship closure. Nothing here follows an
// outside link, writes a file or runs anything a file says; the manifest is data, read
// through the same fixed character sets as everything else.

import { revealRanks, rotateOf, TABLE_MAX, TABLE_WEIGHT_PX, TEXT_TONES, type CharMarks, type PartAlign, type TextTone } from "@liebstoeckel/components/markup";
import { BLANK_LAYOUT, TITLE_ONLY_LAYOUT, LAYOUT_TYPES, type LayoutType, type BrandModel, type CarriedFile, type CarriedPart, type CarriedRel, type ChartModel, type Color, type DeckModel, type Item, type LayoutModel, type Paragraph, type PartValue, type Picture, type PlaceholderModel, type Rect, type Run, type SectionModel, type SlideModel, type SlideNumber, type NumberPlace, type ShapeKind, type TableCellModel, type TableItem, type TableModel, type TextStyle } from "../model";
import { normalizeTable, orderedStyle, TABLE_STYLES_MAX, tableStyleIds, tableStyleXml } from "../table";
import { alphaOf, hex6, toneOfHex, toneOfSlot } from "../colors";
import { CANVAS_EMU, emuToPx, szToPx } from "../emu";
import { readTrace, type SlideTrace } from "../trace/format";
import { itemId, matchItems, matchSlides, parseShapeName, parseSlideName, SLIDE_TAG, slideId, type IdMatch, type ItemCarrier, type SlideCarrier } from "../ids";
import { dropLinks, REL, relKind, STRUCTURE_RELS } from "../opc";
import { STATE_KEY } from "../state";
import { attr, intAttr, kid, kids, path, rawElement, textOf, type XmlEl } from "../xml";
import { openPackage, PptxError, safeHref, type PackageReader, type Rel } from "./package";
import { lineHeightOf, trackingOf } from "../write/text";
import { textShift } from "../fonts";
import { sizeMarks } from "./size";
import type { ZipLimits } from "../zip";
import { readBuilds, readTransition, timingRefsByKey } from "../animation";

/** What reading found that the model does not show: how each id was matched, what was
 *  carried and why, and what was left out. */
export interface ReadReport {
  /** The file's slide size in EMU (the canvas is 12192000x6858000). */
  size: { w: number; h: number };
  /** Whether the file carries a manifest of ours: the deck it came from, and per slide it
   *  held then the state of its pieces (see state.ts), all of it untrusted. */
  manifest: { deck: string; slides: Array<{ id: string; state: Map<string, string> }> } | null;
  slides: Array<{
    id: string;
    /** How the slide's id was found; null: a new slide. */
    match: IdMatch<SlideCarrier>;
    items: Array<{ id: string; match: IdMatch<ItemCarrier> }>;
    carried: Array<{ id: string; why: string }>;
    /** A transition or animations the deck does not show, in words: kept for the export. */
    dropped: string[];
  }>;
  /** Things read in a simpler form or left out, in words. */
  notes: string[];
}

export interface ReadResult {
  deck: DeckModel;
  report: ReadReport;
}

/** The manifest's own record of a slide, as read (all of it untrusted). */
interface ManifestSlide {
  id: string;
  sldId: number | null;
  layout: string;
  items: Map<number, string>;
  state: Map<string, string>;
  carried: { why: string; file: string; sha256: string; text: string; walked: boolean; trace: SlideTrace | { problem: string } | null } | null;
}

interface Manifest {
  deck: string;
  title: string;
  brand: { name: string | null; bg: string | null; surface: string | null; mono: string | null; kicker: number | null; tones: Partial<Record<TextTone, string>> };
  slides: ManifestSlide[];
  sections: SectionModel[];
}

const TONES = new Set<string>(TEXT_TONES);
const CARRIED_TEXT_MAX = 2 * 2 ** 20;
const NAME_MAX = 200;
const ALIGN: Record<string, PartAlign> = { l: "start", ctr: "center", r: "end" };
const cap = (s: string | undefined, n = NAME_MAX): string => (s ?? "").slice(0, n);

function readManifest(root: XmlEl): Manifest | null {
  if (root.name !== "lst:deck") return null;
  const deck = slideId(attr(root, "id"));
  if (!deck) return null;
  const b = kid(root, "lst:brand");
  const tones: Partial<Record<TextTone, string>> = {};
  for (const t of kids(b, "lst:tone")) {
    const name = attr(t, "name");
    const rgb = hex6(attr(t, "rgb"));
    if (name && TONES.has(name) && rgb) tones[name as TextTone] = rgb;
  }
  const kicker = Number(attr(b, "kicker"));
  const slides: ManifestSlide[] = [];
  for (const s of kids(root, "lst:slide")) {
    const id = slideId(attr(s, "id"));
    if (!id) continue;
    const items = new Map<number, string>();
    for (const it of kids(s, "lst:item")) {
      const iid = itemId(attr(it, "id"));
      const shape = intAttr(it, "shape");
      if (iid && shape !== undefined && shape > 0) items.set(shape, iid);
    }
    const state = new Map<string, string>();
    for (const st of kids(s, "lst:state")) {
      const key = attr(st, "key") ?? "";
      const hash = attr(st, "hash") ?? "";
      if (STATE_KEY.test(key) && /^[0-9a-f]{32}$/.test(hash) && state.size < 10_000) state.set(key, hash);
    }
    const c = kid(s, "lst:carried");
    // The source is the element's own text; a child element (the trace, or a later writer's
    // addition) is not part of it.
    const sum = attr(c, "sha256") ?? "";
    const tr = kid(c, "lst:trace");
    slides.push({
      id,
      sldId: intAttr(s, "sldId") ?? null,
      layout: cap(attr(s, "layout"), 64),
      items,
      state,
      carried: c ? { why: cap(attr(c, "why"), 500), file: cap(attr(c, "file"), 300), sha256: /^[0-9a-f]{64}$/.test(sum) ? sum : "", text: c.children.filter((x): x is string => typeof x === "string").join("").slice(0, CARRIED_TEXT_MAX), walked: attr(c, "walk") === "1", trace: tr ? readTrace(tr) : null } : null,
    });
  }
  const sections: SectionModel[] = kids(root, "lst:section").map((sec) => ({ name: cap(attr(sec, "name")), slides: kids(sec, "lst:in").flatMap((x) => slideId(attr(x, "slide")) ?? []) }));
  const fontName = (v: string | undefined) => (v && v.length <= 128 ? v : null);
  return {
    deck,
    title: cap(attr(root, "title"), 500),
    brand: { name: slideId(attr(b, "name")), bg: hex6(attr(b, "bg")), surface: hex6(attr(b, "surface")), mono: fontName(attr(b, "mono")), kicker: Number.isFinite(kicker) && kicker > 0 && kicker < 400 ? kicker : null, tones },
    slides,
    sections,
  };
}

const relOf = (rels: readonly Rel[], id: string | undefined): Rel | undefined => (id ? rels.find((r) => r.id === id) : undefined);
const relByType = (rels: readonly Rel[], type: string): Rel | undefined => rels.find((r) => r.type === type && r.part);

function rectOf(xfrm: XmlEl | undefined): Rect | null {
  const off = kid(xfrm, "a:off");
  const ext = kid(xfrm, "a:ext");
  const x = intAttr(off, "x");
  const y = intAttr(off, "y");
  const w = intAttr(ext, "cx");
  const h = intAttr(ext, "cy");
  if (x === undefined || y === undefined || w === undefined || h === undefined) return null;
  const fh = attr(xfrm, "flipH") === "1";
  const fv = attr(xfrm, "flipV") === "1";
  return { x: fh ? x + w : x, y: fv ? y + h : y, w: fh ? -w : w, h: fv ? -h : h };
}

/** Everything the reader needs while reading one deck. */
interface Ctx {
  pkg: PackageReader;
  brand: BrandModel;
  clrMap: Record<string, string>;
  /** Another master's own colour scheme (slot to `RRGGBB`), when its theme is not the
   *  deck's: its scheme colours are read as their colours, not as the brand's tones. */
  scheme?: Record<string, string>;
  /** The theme's background fills (`a:bgFillStyleLst`), for a background by reference. */
  bgFills?: XmlEl[];
  /** The theme's shape fills and lines (`a:fillStyleLst`, `a:lnStyleLst`), for a shape's
   *  theme style. */
  fills?: XmlEl[];
  lines?: XmlEl[];
  /** The size of words in a shape that states none: the presentation's default text. */
  wordsPx?: number;
  /** The file's table styles (`ppt/tableStyles.xml`) by id, each with its XML standing on its own. */
  tableStyles?: Map<string, { el: XmlEl; xml: string }>;
  notes: string[];
  /** Whether a chart is one the reader's caller keeps as a chart (else it is carried). */
  coreChart?: (chart: ChartModel) => boolean;
  /** The id each slide of the presentation is read as, by its part: a carried slide link
   *  names the slide by it. Filled before the slides are read; shared by every context. */
  slideIds?: Map<string, string>;
}

/** Colours read from an element that changes them (a tint, a shade, a lighter or darker
 *  step of a theme colour): the colour they are read as is only near the one drawn. */
const NEAR = new WeakSet<Color>();
const changed = (el: XmlEl | undefined): boolean => kids(el).some((k) => k.name !== "a:alpha");

function colorOf(fill: XmlEl | undefined, c: Ctx): Color | null {
  const withAlpha = (col: Color, el: XmlEl): Color => {
    const a = alphaOf(attr(kid(el, "a:alpha"), "val"));
    const out = a === undefined ? col : { ...col, alpha: a };
    if (changed(el)) NEAR.add(out);
    return out;
  };
  const sch = kid(fill, "a:schemeClr");
  if (sch && c.scheme) {
    const v = attr(sch, "val") ?? "";
    const h = c.scheme[c.clrMap[v] ?? v] ?? c.scheme[v];
    if (h) return withAlpha(toneOfHex(h, c.brand), sch);
  }
  if (sch) return withAlpha(toneOfSlot(attr(sch, "val") ?? "", c.brand, c.clrMap), sch);
  const rgb = kid(fill, "a:srgbClr");
  if (rgb) return withAlpha(toneOfHex(attr(rgb, "val") ?? "", c.brand), rgb);
  const sys = kid(fill, "a:sysClr");
  if (sys) return withAlpha(toneOfHex(attr(sys, "lastClr") ?? "", c.brand), sys);
  return null;
}

/** A style read from `a:lvlNpPr` (or `a:defRPr` alone). */
function styleOf(ppr: XmlEl | undefined, c: Ctx): Partial<TextStyle> {
  const d = kid(ppr, "a:defRPr");
  const s: Partial<TextStyle> = {};
  const sz = intAttr(d, "sz");
  if (sz !== undefined) s.size = szToPx(sz);
  const face = attr(kid(d, "a:latin"), "typeface");
  if (face !== undefined) s.font = face === "+mj-lt" ? "heading" : face === "+mn-lt" ? "body" : face === c.brand.fonts.mono ? "mono" : "body";
  const b = attr(d, "b");
  if (b !== undefined) s.bold = b === "1" || b === "true";
  const i = attr(d, "i");
  if (i !== undefined) s.italic = i === "1" || i === "true";
  const capv = attr(d, "cap");
  if (capv !== undefined) s.caps = capv === "all";
  const col = colorOf(kid(d, "a:solidFill"), c);
  if (col) s.color = col;
  const algn = attr(ppr, "algn");
  if (algn && ALIGN[algn]) s.align = ALIGN[algn];
  if (kid(ppr, "a:buChar") || kid(ppr, "a:buAutoNum")) s.bullet = true;
  else if (kid(ppr, "a:buNone")) s.bullet = false;
  const pts = intAttr(kid(kid(ppr, "a:lnSpc"), "a:spcPts"), "val");
  if (pts !== undefined && pts > 0 && s.size) s.lineHeight = lineHeightOf(pts, s.size);
  const spc = intAttr(d, "spc");
  if (spc && s.size) s.tracking = trackingOf(spc, s.size);
  const bef = intAttr(kid(kid(ppr, "a:spcBef"), "a:spcPts"), "val");
  if (bef) s.spaceBefore = Math.round((bef / 75) * 100) / 100;
  // A level's indent, when it is not the one its size gives (see levelIndent).
  const hang = s.bullet ? -(intAttr(ppr, "indent") ?? 0) : s.bullet === false ? (intAttr(ppr, "marL") ?? 0) : 0;
  if (hang > 0 && emuToPx(hang) !== Math.round((s.size ?? 24) * 1.25)) s.indent = emuToPx(hang);
  return s;
}

const full = (s: Partial<TextStyle>, fallback: TextStyle): TextStyle => ({ ...s, size: s.size ?? fallback.size, font: s.font ?? fallback.font });

function levelsOf(lst: XmlEl | undefined, c: Ctx): Array<Partial<TextStyle> | undefined> {
  return [kid(lst, "a:lvl1pPr"), kid(lst, "a:lvl2pPr")].map((p) => (p ? styleOf(p, c) : undefined));
}

export { sizeMarks };

function marksOf(rpr: XmlEl | undefined, base: number, rels: readonly Rel[], c: Ctx): CharMarks {
  const m: CharMarks = {};
  if (!rpr) return m;
  const on = (v: string | undefined) => v === "1" || v === "true";
  if (on(attr(rpr, "b"))) m.bold = true;
  if (on(attr(rpr, "i"))) m.italic = true;
  const u = attr(rpr, "u");
  if (u && u !== "none") m.underline = true;
  const st = attr(rpr, "strike");
  if (st && st !== "noStrike") m.strike = true;
  const sz = intAttr(rpr, "sz");
  if (sz !== undefined) Object.assign(m, sizeMarks(szToPx(sz), base));
  const col = colorOf(kid(rpr, "a:solidFill"), c);
  if (col) {
    if ("tone" in col) m.tone = col.tone;
    else c.notes.push(`a text colour (#${col.rgb}) that is no brand tone was left out`);
  }
  const hl = colorOf(kid(rpr, "a:highlight"), c);
  if (hl && "tone" in hl) {
    const t = hl.tone.replace(/-soft$/, "");
    if (t === "primary" || t === "accent" || t === "accent2") m.highlight = t;
  }
  const link = relOf(rels, attr(kid(rpr, "a:hlinkClick"), "r:id"));
  if (link) {
    const href = safeHref(link.external);
    if (href) m.href = href;
    else if (link.external) c.notes.push("a link that is not a web or mail address was left out");
    else if (link.part && relKind(link.type) === "slide") note(c, "a link to another slide in a text was left out (the deck's text links only to web and mail addresses)");
  }
  return m;
}

const sameMarks = (a: CharMarks, b: CharMarks) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

function paragraphsOf(tx: XmlEl | undefined, base: (lvl: number) => number, rels: readonly Rel[], c: Ctx): Paragraph[] {
  const out: Paragraph[] = [];
  const ps = kids(tx, "a:p");
  for (const p of ps) {
    const ppr = kid(p, "a:pPr");
    const level = (intAttr(ppr, "lvl") ?? 0) > 0 ? 1 : 0;
    const runs: Run[] = [];
    const push = (text: string, marks: CharMarks) => {
      if (!text) return;
      const last = runs[runs.length - 1];
      if (last && sameMarks(last.marks, marks)) last.text += text;
      else runs.push({ text, marks });
    };
    for (const k of kids(p)) {
      if (k.name === "a:r" || k.name === "a:fld") push(textOf(kid(k, "a:t")), marksOf(kid(k, "a:rPr"), base(level), rels, c));
      else if (k.name === "a:br") {
        const last = runs[runs.length - 1];
        if (last) last.text += "\n";
        else push("\n", marksOf(kid(k, "a:rPr"), base(level), rels, c));
      }
    }
    const para: Paragraph = { level, runs };
    const algn = attr(ppr, "algn");
    if (algn && ALIGN[algn]) para.align = ALIGN[algn];
    out.push(para);
  }
  // An empty body is one empty paragraph in the file and none in the model.
  if (out.length === 1 && out[0]!.runs.length === 0 && !out[0]!.align && out[0]!.level === 0) return [];
  return out;
}

// ---- carried parts ----

function rIdsIn(el: XmlEl, out = new Set<string>()): Set<string> {
  for (const [k, v] of Object.entries(el.attrs)) if (k.startsWith("r:")) out.add(v);
  for (const ch of el.children) if (typeof ch !== "string") rIdsIn(ch, out);
  return out;
}

/** A note for the report, once however often the file gives a reason for it. */
const note = (c: Ctx, text: string) => {
  if (!c.notes.includes(text)) c.notes.push(text);
};

/** The relationships `ids` of `rels` with every part they reach, transitively. A relationship
 *  to the presentation's structure is never followed: a slide link stays a link to that slide
 *  of the deck (by its id), and anything else of the kind is left out (its id in `dropped`). */
function closure(c: Ctx, rels: readonly Rel[], ids: Iterable<string>, seen: Map<string, CarriedFile>, dropped: Set<string>): CarriedRel[] {
  const out: CarriedRel[] = [];
  for (const id of ids) {
    const r = relOf(rels, id);
    if (!r) continue;
    if (r.external !== null) {
      out.push({ id, type: r.type, target: { external: r.external } });
      continue;
    }
    if (!r.part) continue;
    const kind = relKind(r.type);
    if (STRUCTURE_RELS.has(kind)) {
      const slide = kind === "slide" ? c.slideIds?.get(r.part) : undefined;
      if (slide) out.push({ id, type: r.type, target: { slide } });
      else {
        dropped.add(id);
        if (kind === "slide") note(c, "a link to a slide that is not part of the presentation was left out");
      }
      continue;
    }
    let f = seen.get(r.part);
    if (!f) {
      f = { name: r.part, contentType: c.pkg.contentType(r.part) ?? "application/octet-stream", data: c.pkg.bytes(r.part), rels: [] };
      seen.set(r.part, f);
      const own = c.pkg.rels(r.part);
      f.rels = closure(c, own, own.map((x) => x.id), seen, new Set());
    }
    out.push({ id, type: r.type, target: { part: f } });
  }
  return out;
}

function carry(c: Ctx, src: string, el: XmlEl, rels: readonly Rel[]): CarriedPart {
  const ids = rIdsIn(el);
  for (const id of diagramDrawingIds(c.pkg, rels, ids)) ids.add(id);
  const dropped = new Set<string>();
  const out = closure(c, rels, ids, new Map(), dropped);
  return { xml: dropLinks(rawElement(src, el), dropped), rels: out };
}

/** The relationships of the holding part that a SmartArt graphic's data reaches outside the
 *  relationships namespace: its data part names the drawing that caches the graphic's shapes
 *  by a plain `relId` on its `dataModelExt`, an id of the part that holds the graphic frame.
 *  Without it, a carried graphic goes out with nothing for an application to draw. */
function diagramDrawingIds(pkg: PackageReader, rels: readonly Rel[], ids: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const r = relOf(rels, id);
    if (r?.type !== REL.diagramData || !r.part) continue;
    let root: XmlEl;
    try {
      root = pkg.xml(r.part).root;
    } catch {
      continue;
    }
    const walk = (e: XmlEl) => {
      if (/(^|:)dataModelExt$/.test(e.name)) {
        const v = attr(e, "relId");
        if (v && relOf(rels, v)) out.push(v);
      }
      for (const ch of e.children) if (typeof ch !== "string") walk(ch);
    };
    walk(root);
  }
  return out;
}

// ---- charts ----

function chartOf(c: Ctx, part: string): ChartModel | null {
  const { root } = c.pkg.xml(part);
  const plot = path(root, "c:chart", "c:plotArea");
  const kinds = kids(plot).filter((k) => k.name.endsWith("Chart"));
  if (kinds.length !== 1) return null;
  const k = kinds[0]!;
  let kind: ChartModel["kind"];
  if (k.name === "c:barChart") kind = attr(kid(k, "c:barDir"), "val") === "bar" ? "horizontal-bar" : "bar";
  else if (k.name === "c:lineChart") kind = "line";
  else if (k.name === "c:areaChart") kind = "area";
  else if (k.name === "c:doughnutChart") kind = "donut";
  else return null;
  const cache = (el: XmlEl | undefined) => kid(el, "c:strRef")?.children.find((x): x is XmlEl => typeof x !== "string" && x.name === "c:strCache") ?? kid(kid(el, "c:numRef"), "c:numCache") ?? kid(el, "c:strLit") ?? kid(el, "c:numLit");
  const pts = (cc: XmlEl | undefined) => {
    const n = Math.min(intAttr(kid(cc, "c:ptCount"), "val") ?? 0, 10_000);
    const vals: Array<string | null> = Array.from({ length: n }, () => null);
    for (const p of kids(cc, "c:pt")) {
      const i = intAttr(p, "idx");
      if (i !== undefined && i >= 0 && i < n) vals[i] = textOf(kid(p, "c:v"));
    }
    return vals;
  };
  const sers = kids(k, "c:ser");
  if (!sers.length) return null;
  const categories = pts(cache(kid(sers[0], "c:cat"))).map((v) => v ?? "");
  const fillOf = (sp: XmlEl | undefined) => colorOf(kid(sp, "a:solidFill") ?? kid(kid(sp, "a:ln"), "a:solidFill"), c) ?? undefined;
  const series = sers.map((s) => {
    const name = pts(cache(kid(s, "c:tx")))[0] ?? textOf(path(s, "c:tx", "c:v"));
    const values = pts(cache(kid(s, "c:val"))).map((v) => (v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v)));
    const color = fillOf(kid(s, "c:spPr"));
    return { name: name ?? "", values, ...(color ? { color } : {}) };
  });
  const out: ChartModel = { kind, categories, series, axes: false, legend: !!path(root, "c:chart", "c:legend") };
  if (kind === "donut" || kind === "bar" || kind === "horizontal-bar") {
    const pcs = kids(sers[0], "c:dPt").map((d) => fillOf(kid(d, "c:spPr")));
    if (pcs.length && pcs.every((x) => x)) out.pointColors = pcs as Color[];
  }
  if (kind !== "donut") {
    const cat = kid(plot, "c:catAx") ?? kid(plot, "c:dateAx");
    out.axes = !!cat && attr(kid(cat, "c:delete"), "val") !== "1";
    // A line or area without axes is a sparkline (written as an area under its line).
    if ((kind === "line" || kind === "area") && !out.axes) out.kind = "sparkline";
  }
  return out;
}

// ---- slides ----

const PICTURE_TYPES = new Set(["image/png", "image/jpeg", "image/gif"]);

function pictureOf(c: Ctx, rels: readonly Rel[], blip: XmlEl | undefined): Picture | null {
  const r = relOf(rels, attr(blip, "r:embed"));
  if (!r?.part) return null;
  const ct = c.pkg.contentType(r.part) ?? "";
  if (!PICTURE_TYPES.has(ct)) return null;
  return { contentType: ct as Picture["contentType"], data: c.pkg.bytes(r.part) };
}

function geomOf(sp: XmlEl): { prst: string | null; custom: boolean } {
  const spPr = kid(sp, "p:spPr");
  return { prst: attr(kid(spPr, "a:prstGeom"), "prst") ?? null, custom: !!kid(spPr, "a:custGeom") };
}

/** Why a shape's look is outside the core, if it is. */
function outsideLook(sp: XmlEl): string | null {
  const spPr = kid(sp, "p:spPr");
  for (const k of ["a:gradFill", "a:pattFill", "a:blipFill", "a:grpFill"]) if (kid(spPr, k) || kid(kid(spPr, "a:ln"), k)) return "a fill the core does not draw";
  if (kids(kid(spPr, "a:effectLst")).length || kid(spPr, "a:effectDag")) return "an effect";
  if (kid(spPr, "a:scene3d") || kid(spPr, "a:sp3d")) return "3-D";
  return null;
}

/** Why an element's turn keeps it out of the core: a placeholder's or a picture's. */
function turned(el: XmlEl): string | null {
  const xf = kid(kid(el, "p:spPr"), "a:xfrm") ?? kid(el, "p:xfrm");
  return (intAttr(xf, "rot") ?? 0) !== 0 ? "a rotation" : null;
}

/** A group's map from its children's space to the slide's: a scale and an offset. */
interface Xform {
  sx: number;
  sy: number;
  dx: number;
  dy: number;
}

const applyX = (t: Xform | null, r: Rect): Rect => (t ? { x: r.x * t.sx + t.dx, y: r.y * t.sy + t.dy, w: r.w * t.sx, h: r.h * t.sy } : r);

/** The presets the core draws, by the free layer's shape (their adjustments left at the
 *  format's defaults, or written as them). */
const PRESETS: Record<string, { shape: ShapeKind; defaults: Record<string, number> }> = {
  rect: { shape: "rect", defaults: {} },
  roundRect: { shape: "rect", defaults: { adj: 16667 } },
  ellipse: { shape: "ellipse", defaults: {} },
  rightArrow: { shape: "right-arrow", defaults: { adj1: 50000, adj2: 50000 } },
  leftArrow: { shape: "left-arrow", defaults: { adj1: 50000, adj2: 50000 } },
  leftBrace: { shape: "left-brace", defaults: { adj1: 8333, adj2: 50000 } },
  rightBrace: { shape: "right-brace", defaults: { adj1: 8333, adj2: 50000 } },
};

/** The presets that hold words in the core. */
const WORDS_PRESETS = new Set(["rect", "roundRect", "ellipse", "rightArrow", "leftArrow"]);

/** Whether a preset's adjustments are its defaults (a rounded rectangle's radius is read). */
function defaultAdjust(sp: XmlEl, prst: string): boolean {
  const d = PRESETS[prst]?.defaults ?? {};
  for (const gd of kids(kid(path(sp, "p:spPr", "a:prstGeom"), "a:avLst"), "a:gd")) {
    const name = attr(gd, "name") ?? "";
    if (prst === "roundRect" && name === "adj") continue;
    const v = Number(/^val (-?\d+)$/.exec(attr(gd, "fmla") ?? "")?.[1]);
    if (!(name in d) || v !== d[name]) return false;
  }
  return true;
}

/** A theme style's colour (`a:fillRef`, `a:lnRef`, `a:fontRef`), when it names one. */
function refColor(ref: XmlEl | undefined, c: Ctx): Color | null {
  if (!ref) return null;
  const k = kids(ref).find((x) => /Clr$/.test(x.name));
  return k ? colorOf(ref, c) : null;
}

/** A shape's fill: its own, else its theme style's (a plain colour only); "outside" when
 *  that style fills in a way the core does not draw. */
function fillOf(sp: XmlEl, c: Ctx): Color | null | "outside" {
  const spPr = kid(sp, "p:spPr");
  if (kid(spPr, "a:solidFill")) return colorOf(kid(spPr, "a:solidFill"), c);
  if (kid(spPr, "a:noFill")) return null;
  const ref = path(sp, "p:style", "a:fillRef");
  const idx = intAttr(ref, "idx") ?? 0;
  if (!ref || idx === 0) return null;
  const style = c.fills?.[idx - 1];
  if (style && style.name !== "a:solidFill") return "outside";
  const col = refColor(ref, c);
  // The theme's style may change the colour it is given (a tint of it, a shade).
  if (col && changed(kids(style)[0])) NEAR.add(col);
  return col;
}

/** A shape's outline: its colour and width in canvas pixels, from its own line or its
 *  theme style's. */
function strokeOf(sp: XmlEl, c: Ctx): { color: Color | null; weight: number } {
  const ln = path(sp, "p:spPr", "a:ln");
  const ref = path(sp, "p:style", "a:lnRef");
  const idx = intAttr(ref, "idx") ?? 0;
  const themed = idx > 0 ? c.lines?.[idx - 1] : undefined;
  const w = intAttr(ln, "w") ?? intAttr(themed, "w") ?? 12700;
  // The width as written stays with the shape, drawn or not.
  const weight = ln || idx > 0 ? emuToPx(w) : 0;
  if (kid(ln, "a:noFill")) return { color: null, weight };
  if (kid(ln, "a:solidFill")) return { color: colorOf(kid(ln, "a:solidFill"), c), weight };
  if (idx > 0 && !kid(themed, "a:noFill")) {
    const col = refColor(ref, c);
    if (col && changed(kids(kid(themed, "a:solidFill"))[0])) NEAR.add(col);
    return { color: col, weight };
  }
  return { color: null, weight };
}

/** What makes a converted element's own XML worth keeping: what the core does not write
 *  back as it was (a turn, a flip, a theme style, words in a shape, a preset of its own). */
function keepsSource(el: XmlEl): boolean {
  const xf = kid(kid(el, "p:spPr"), "a:xfrm") ?? kid(el, "p:xfrm");
  const prst = attr(path(el, "p:spPr", "a:prstGeom"), "prst");
  // A line's flips are the ends it runs between, written back as they were.
  const line = el.name === "p:cxnSp" || prst === "line";
  if ((intAttr(xf, "rot") ?? 0) !== 0 || (!line && (attr(xf, "flipH") === "1" || attr(xf, "flipV") === "1"))) return true;
  if (kid(el, "p:style")) return true;
  if (el.name !== "p:sp" || attr(path(el, "p:nvSpPr", "p:cNvSpPr"), "txBox") === "1") return false;
  if (kids(kid(el, "p:txBody"), "a:p").some((p) => kids(p).some((r) => (r.name === "a:r" || r.name === "a:fld") && textOf(kid(r, "a:t")).trim()))) return true;
  return !!prst && prst !== "rect" && prst !== "roundRect" && prst !== "ellipse" && prst !== "line";
}

/** Whether a colour is one of the brand's tones as it is: the core draws it exactly. */
const exactColor = (col: Color | null | undefined): boolean => !!col && "tone" in col && col.alpha === undefined && !NEAR.has(col);

/** Whether a shape or a text box is drawn in the brand's tones as they are (a colour between
 *  them would be drawn as the nearest, a worse likeness than the carried element's picture). */
function exactLook(item: Item): boolean {
  const opt = (col: Color | null | undefined) => !col || exactColor(col);
  if (item.kind === "shape") return opt(item.fill) && opt(item.stroke) && opt(item.text?.style.color);
  if (item.kind === "text") return opt(item.style.color);
  return true;
}

function* under(el: XmlEl | undefined): Generator<XmlEl> {
  for (const k of kids(el)) {
    yield k;
    yield* under(k);
  }
}

/** Whether every colour the words under an element state is one of the brand's tones as it is
 *  (a preset or computed colour is not read at all). */
function wordsExact(el: XmlEl | undefined, c: Ctx): boolean {
  for (const e of under(el)) {
    if (e.name !== "a:rPr" && e.name !== "a:defRPr") continue;
    const f = kid(e, "a:solidFill");
    if (f && !exactColor(colorOf(f, c))) return false;
  }
  return true;
}

type FreeGot = { items: Array<{ name: string; shape: number; item: Item }> } | { why: string };

/** The free items an element of the shape tree becomes, at its place on the slide (a group
 *  flattened into its members, `at` mapping a group's space to the slide's), or why it is
 *  carried. */
function freeItems(c: Ctx, el: XmlEl, rels: readonly Rel[], src: string, bodyStyle: TextStyle, at: Xform | null, groups: { n: number }): FreeGot {
  const nvEl = kids(el).find((k) => k.name.startsWith("p:nv"));
  const cNvPr = kid(nvEl, "p:cNvPr");
  const name = attr(cNvPr, "name") ?? "";
  const shape = intAttr(cNvPr, "id") ?? 0;
  const xf = kid(kid(el, "p:spPr"), "a:xfrm") ?? kid(el, "p:xfrm");
  const own = rectOf(xf);
  const frame = own ? applyX(at, own) : null;
  const rot = (intAttr(xf, "rot") ?? 0) / 60000;
  const flipped = attr(xf, "flipH") === "1" || attr(xf, "flipV") === "1";
  // Turning a member of a group stretched unevenly is no turn the core draws.
  const uneven = at !== null && Math.abs(at.sx - at.sy) > 1e-6 * Math.max(Math.abs(at.sx), Math.abs(at.sy));
  const one = (item: Item, turn = rot): FreeGot => {
    const rotate = rotateOf(turn);
    if (rotate !== null && !(item.kind === "shape" && (item.shape === "line" || item.shape === "arrow"))) item.rotate = rotate;
    if (!at && keepsSource(el)) item.source = carry(c, src, el, rels);
    return { items: [{ name, shape, item }] };
  };

  if (el.name === "p:grpSp") {
    const gx = path(el, "p:grpSpPr", "a:xfrm");
    if ((intAttr(gx, "rot") ?? 0) !== 0 || attr(gx, "flipH") === "1" || attr(gx, "flipV") === "1") return { why: "a group" };
    const off = kid(gx, "a:off");
    const ext = kid(gx, "a:ext");
    const chOff = kid(gx, "a:chOff");
    const chExt = kid(gx, "a:chExt");
    const n = (e: XmlEl | undefined, k: string) => intAttr(e, k) ?? 0;
    if (!off || !ext) return { why: "a group" };
    const sx = n(chExt, "cx") ? n(ext, "cx") / n(chExt, "cx") : 1;
    const sy = n(chExt, "cy") ? n(ext, "cy") / n(chExt, "cy") : 1;
    const mine: Xform = { sx, sy, dx: n(off, "x") - n(chOff, "x") * sx, dy: n(off, "y") - n(chOff, "y") * sy };
    const t: Xform = at ? { sx: mine.sx * at.sx, sy: mine.sy * at.sy, dx: mine.dx * at.sx + at.dx, dy: mine.dy * at.sy + at.dy } : mine;
    const items: Array<{ name: string; shape: number; item: Item }> = [];
    for (const k of kids(el)) {
      if (k.name === "p:nvGrpSpPr" || k.name === "p:grpSpPr" || k.name === "p:extLst") continue;
      const got = freeItems(c, k, rels, src, bodyStyle, t, groups);
      if ("why" in got) return { why: "a group" };
      items.push(...got.items);
    }
    // Pictures and charts in a group keep it whole: their models need the deck's files.
    if (!items.length || items.some((m) => m.item.kind === "picture" || m.item.kind === "chart" || m.item.kind === "table")) return { why: "a group" };
    // A group in colours between the brand's tones keeps its likeness as a picture.
    if (!items.every((m) => exactLook(m.item)) || !wordsExact(el, c)) return { why: "a group" };
    // The group is kept whole, its members drawn each as an item: while all of them are as
    // the import made them, the group goes out again as it came.
    if (!at) {
      const group = { key: ++groups.n, part: carry(c, src, el, rels) };
      for (const m of items) m.item.group = group;
    }
    return { items };
  }

  if (el.name === "p:sp") {
    const look = outsideLook(el);
    if (look) return { why: look };
    const tx = kid(el, "p:txBody");
    const lst = kid(tx, "a:lstStyle");
    const { prst, custom } = geomOf(el);
    const text = paragraphsOf(tx, () => 0, rels, c);
    const hasText = text.some((p) => p.runs.some((r) => r.text.trim()));
    const txBox = attr(kid(nvEl, "p:cNvSpPr"), "txBox") === "1";
    if (!frame) return { why: "a shape without a place of its own" };
    if (rot && uneven) return { why: "a rotation" };
    const fill = fillOf(el, c);
    if (fill === "outside") return { why: "a fill the core does not draw" };
    const stroke = strokeOf(el, c);
    const textColor = refColor(path(el, "p:style", "a:fontRef"), c);
    const textStyle = () => full(levelsOf(lst, c)[0] ?? {}, bodyStyle);
    const body = kid(tx, "a:bodyPr");
    const vert = attr(body, "vert");
    const preset = prst && !custom ? PRESETS[prst] : undefined;
    // Words a shape holds as the core draws them: centred top to bottom, across.
    // Only in the brand's tones as they are: else the carried element's picture is the better likeness.
    const inShape = hasText && (!txBox || fill !== null) && !!preset && WORDS_PRESETS.has(prst!) && attr(body, "anchor") === "ctr" && (!vert || vert === "horz") && !flipped && (fill !== null || stroke.color !== null) && (fill === null || exactColor(fill)) && (stroke.color === null || exactColor(stroke.color)) && (!textColor || exactColor(textColor)) && wordsExact(tx, c);
    // A text box's fill is not drawn by a text item: in a group, the group keeps its likeness.
    if (txBox && !inShape && fill !== null && at) return { why: "a text box with a fill" };
    if ((txBox && !inShape) || (!inShape && hasText && (prst === "rect" || prst === null) && fill === null)) {
      // A text box turned over: across, the words read as before; top to bottom, turned.
      const box = { x: Math.min(frame.x, frame.x + frame.w), y: Math.min(frame.y, frame.y + frame.h), w: Math.abs(frame.w), h: Math.abs(frame.h) };
      const style = textStyle();
      return one({ kind: "text", id: "", frame: box, style, paragraphs: paragraphsOf(tx, () => style.size, rels, c) }, rot + (attr(xf, "flipV") === "1" ? 180 : 0));
    }
    if (!preset || !defaultAdjust(el, prst!)) {
      if (prst === "line" && !custom && !hasText) return lineItem(c, el, frame, rot, one);
      return { why: hasText ? "a shape with text in it" : `a shape the core does not draw (${prst ?? "custom"})` };
    }
    if (hasText && !inShape) return { why: "a shape with text in it" };
    // A flip turns over what is not the same both ways: a block arrow, a brace.
    let kind = preset.shape;
    if (flipped) {
      const fh = attr(xf, "flipH") === "1";
      if (kind === "right-arrow" || kind === "left-arrow") kind = fh ? (kind === "right-arrow" ? "left-arrow" : "right-arrow") : kind;
      else if (kind === "left-brace" || kind === "right-brace") kind = fh ? (kind === "left-brace" ? "right-brace" : "left-brace") : kind;
    }
    if ((kind === "left-brace" || kind === "right-brace") && fill) return { why: "a shape the core does not draw (a filled brace)" };
    const box = { x: Math.min(frame.x, frame.x + frame.w), y: Math.min(frame.y, frame.y + frame.h), w: Math.abs(frame.w), h: Math.abs(frame.h) };
    const item = shapeOf(el, prst!, box, fill, stroke) as Extract<Item, { kind: "shape" }>;
    item.shape = kind;
    if (hasText) {
      // The words take the shape's theme colour and the presentation's default size, under what
      // the shape's own list states.
      const own = levelsOf(lst, c)[0] ?? {};
      const style: TextStyle = { ...(textColor ? { color: textColor } : {}), ...full(own, { ...bodyStyle, size: c.wordsPx ?? bodyStyle.size }) };
      item.text = { style, paragraphs: paragraphsOf(tx, () => style.size, rels, c) };
    }
    return one(item);
  }
  if (el.name === "p:cxnSp") {
    const look = outsideLook(el);
    const { prst } = geomOf(el);
    if (look || !frame || (prst !== "line" && prst !== "straightConnector1")) return { why: look ?? "a connector the core does not draw" };
    return lineItem(c, el, frame, rot, one);
  }
  if (el.name === "p:pic") {
    const blipFill = kid(el, "p:blipFill");
    const pic = pictureOf(c, rels, kid(blipFill, "a:blip"));
    const look = outsideLook(el) ?? turned(el) ?? (flipped ? "a flip" : null);
    const media = kid(kid(nvEl, "p:nvPr"), "a:videoFile") ?? kid(kid(nvEl, "p:nvPr"), "a:audioFile");
    if (!pic || look || media) return { why: media ? "a video or sound" : look ?? "a picture in a format the core does not take" };
    if (!frame) return { why: "a picture without a place of its own" };
    const sr = kid(blipFill, "a:srcRect");
    const crop = { l: intAttr(sr, "l") ?? 0, t: intAttr(sr, "t") ?? 0, r: intAttr(sr, "r") ?? 0, b: intAttr(sr, "b") ?? 0 };
    const item: Item = { kind: "picture", id: "", frame, picture: pic, alt: attr(cNvPr, "descr") ?? "" };
    if (crop.l || crop.t || crop.r || crop.b) item.crop = crop;
    return { items: [{ name, shape, item }] };
  }
  if (el.name === "p:graphicFrame") {
    const gd = path(el, "a:graphic", "a:graphicData");
    if (attr(gd, "uri") === TABLE_URI) {
      if (!frame) return { why: "a table without a place of its own" };
      const got = tableItem(c, el, rels, frame);
      if ("why" in got) return got;
      // Another application's table goes back as it came while it is what the import made of it.
      return parseShapeName(name) ? { items: [{ name, shape, item: got.item }] } : one(Object.assign(got.item, at ? {} : { source: carry(c, src, el, rels) }), 0);
    }
    const chartRel = relOf(rels, attr(kid(gd, "c:chart"), "r:id"));
    const read = chartRel?.part ? chartOf(c, chartRel.part) : null;
    const chart = read && (!c.coreChart || c.coreChart(read)) ? read : null;
    if (!chart || !frame) return { why: chartRel ? "a chart of a kind the core does not draw" : `an object the core does not draw (${(attr(gd, "uri") ?? "").split("/").pop()})` };
    return { items: [{ name, shape, item: { kind: "chart", id: "", frame, chart } }] };
  }
  return { why: `an element the core does not read (${el.name})` };
}

// ---- tables ----

const TABLE_URI = "http://schemas.openxmlformats.org/drawingml/2006/table";

/** Foreign tables convert only in the brand's tones as they are (see `tableItem`). */
const TABLE_TONES_EXACT = true;

/** A table line's width, when it is one of the table's weights. */
const tableWeight = (px: number): boolean => Object.values(TABLE_WEIGHT_PX).some((w) => Math.abs(w - px) < 0.05);

/** A cell's anchor (`a:tcPr`'s, the top by default) as where its words sit. */
const CELL_ANCHOR = { t: "top", ctr: "middle", b: "bottom" } as const;

/** A table of the shape tree as a table item, or why it stays carried. Its look is what its
 *  cells state, else what its table style (in the file's `tableStyles.xml`) gives the whole
 *  table, the banded rows and the header row. It converts only when every cell's fill, every
 *  line and every word is drawn in the brand's tones as they are, and the lines are one
 *  colour and width throughout: the core then draws it as the file does. */
function tableItem(c: Ctx, el: XmlEl, rels: readonly Rel[], frame: Rect): { item: TableItem } | { why: string } {
  const tbl = path(el, "a:graphic", "a:graphicData", "a:tbl");
  const pr = kid(tbl, "a:tblPr");
  const on = (k: string) => attr(pr, k) === "1" || attr(pr, k) === "true";
  if (on("firstCol") || on("lastCol") || on("lastRow") || on("bandCol")) return { why: "a table with a first or last column, a last row or column bands" };
  if (kids(pr).some((k) => k.name !== "a:tableStyleId" && k.name !== "a:extLst")) return { why: "a table with a background or an effect" };
  if (attr(pr, "rtl") === "1") return { why: "a table read right to left" };
  const header = on("firstRow");
  const band = on("bandRow");
  const styleId = textOf(kid(pr, "a:tableStyleId")).trim();
  const style = styleId ? (c.tableStyles?.get(styleId)?.el ?? null) : null;
  const unknownStyle = !!styleId && !style;
  const cols = kids(kid(tbl, "a:tblGrid"), "a:gridCol").map((g) => Math.max(0, intAttr(g, "w") ?? 0));
  const trs = kids(tbl, "a:tr");
  if (!cols.length || !trs.length) return { why: "an empty table" };
  if (cols.length > TABLE_MAX.cols || trs.length > TABLE_MAX.rows) return { why: `a table of more than ${TABLE_MAX.rows} rows or ${TABLE_MAX.cols} columns` };
  const nrows = trs.length;
  const ncols = cols.length;
  const parts = (row: number): XmlEl[] => {
    if (!style) return [];
    const banded = band && !(header && row === 0) && (row - (header ? 1 : 0)) % 2 === 0;
    return [kid(style, "a:wholeTbl"), band && !(header && row === 0) ? kid(style, banded ? "a:band1H" : "a:band2H") : undefined, header && row === 0 ? kid(style, "a:firstRow") : undefined].filter((x): x is XmlEl => !!x);
  };
  let exact = true;
  let why: string | null = null;
  const miss = (w: string) => {
    why ??= w;
  };
  const color = (fill: XmlEl | undefined): Color | null => {
    const col = colorOf(fill, c);
    if (col && !exactColor(col)) exact = false;
    return col;
  };
  // A fill element (solid or none) as a colour; "other" for anything else.
  const fillEl = (host: XmlEl | undefined): Color | null | "other" | undefined => {
    if (!host) return undefined;
    if (kid(host, "a:noFill")) return null;
    const s = kid(host, "a:solidFill");
    if (s) return color(s);
    if (kids(host).some((k) => /^a:(grad|patt|blip|grp)Fill$/.test(k.name)) || kid(host, "a:fillRef")) return "other";
    return undefined;
  };
  const lineOf = (ln: XmlEl | undefined): string | null => {
    if (!ln) return null;
    if (kid(ln, "a:noFill") || !kid(ln, "a:solidFill")) return "none";
    if (kids(ln).some((k) => k.name === "a:prstDash" && attr(k, "val") !== "solid") || (attr(ln, "cmpd") ?? "sng") !== "sng") miss("a table with dashed or double lines");
    return JSON.stringify({ c: color(kid(ln, "a:solidFill")), w: emuToPx(intAttr(ln, "w") ?? 12700) });
  };
  const styleLine = (row: number, name: string): string | null => {
    for (const p of [...parts(row)].reverse()) {
      const b = path(p, "a:tcStyle", "a:tcBdr", name);
      if (kid(b, "a:lnRef")) miss("a table whose style draws lines by the theme's reference");
      const l = lineOf(kid(b, "a:ln"));
      if (l) return l;
    }
    return null;
  };
  const textStyleOf = (row: number) => {
    let bold = false;
    let italic = false;
    let face: "body" | "heading" = "body";
    let col: Color | null = null;
    for (const p of parts(row)) {
      const tx = kid(p, "a:tcTxStyle");
      if (!tx) continue;
      if (attr(tx, "b") === "on") bold = true;
      else if (attr(tx, "b") === "off") bold = false;
      if (attr(tx, "i") === "on") italic = true;
      else if (attr(tx, "i") === "off") italic = false;
      const fr = kid(tx, "a:fontRef");
      if (fr) face = attr(fr, "idx") === "major" ? "heading" : "body";
      const direct = kids(tx).find((k) => /Clr$/.test(k.name));
      const viaRef = kids(fr).find((k) => /Clr$/.test(k.name));
      const host = direct ? tx : viaRef ? fr : null;
      if (host) col = colorOf(host, c);
    }
    return { bold, italic, face, col };
  };

  const base = c.wordsPx ?? c.brand.typeScale.body;
  const rows: TableModel["rows"] = [];
  const edges = new Set<string>();
  const lineHeights = new Set<string>();
  for (let r = 0; r < nrows; r++) {
    const tcs = kids(trs[r], "a:tc");
    const cells: Array<TableCellModel | null> = [];
    const ts = textStyleOf(r);
    for (let col = 0; col < ncols; col++) {
      const tc = tcs[col];
      if (!tc) {
        miss("a table whose rows are shorter than its grid");
        break;
      }
      if (attr(tc, "hMerge") === "1" || attr(tc, "vMerge") === "1") {
        cells.push(null);
        continue;
      }
      const tcPr = kid(tc, "a:tcPr");
      const span = Math.max(1, Math.min(ncols - col, intAttr(tc, "gridSpan") ?? 1));
      const down = Math.max(1, Math.min(nrows - r, intAttr(tc, "rowSpan") ?? 1));
      if ((attr(tcPr, "vert") ?? "horz") !== "horz") miss("a table with text turned in a cell");
      const anchor = attr(tcPr, "anchor") ?? "t";
      if (!Object.hasOwn(CELL_ANCHOR, anchor)) miss("a table with words spread from a cell's top to its bottom");
      // Its fill: its own, else its style's.
      let fill: Color | null | "other" | undefined = fillEl(tcPr);
      if (fill === undefined) for (const p of [...parts(r)].reverse()) if ((fill = fillEl(path(p, "a:tcStyle", "a:fill"))) !== undefined) break;
      if (fill === "other") miss("a table cell filled in a way the core does not draw");
      if (fill === undefined && unknownStyle) miss("a table in a style the file does not hold");
      // Its four lines: its own, else its style's for that edge.
      const last = (n: number, of: number) => n >= of;
      const sides: Array<[string, string]> = [
        ["a:lnL", col === 0 ? "a:left" : "a:insideV"],
        ["a:lnR", last(col + span, ncols) ? "a:right" : "a:insideV"],
        ["a:lnT", r === 0 ? "a:top" : "a:insideH"],
        ["a:lnB", last(r + down, nrows) ? "a:bottom" : "a:insideH"],
      ];
      for (const [own, edge] of sides) {
        let l = lineOf(kid(tcPr, own));
        if (l === null) l = styleLine(r, edge);
        if (l === null && unknownStyle) miss("a table in a style the file does not hold");
        edges.add(l ?? "none");
      }
      // Its words, each run's type its own or the style's.
      const paragraphs: Paragraph[] = [];
      const wordPx = new Set<number>();
      const blankPx = new Set<number>();
      for (const p of kids(kid(tc, "a:txBody"), "a:p")) {
        const ppr = kid(p, "a:pPr");
        // The core sets a cell's lines one under the other at one spacing: space before or
        // after a paragraph moves the words and grows the row where the file does not.
        const spaced = ["a:spcBef", "a:spcAft"].some((k) => (intAttr(kid(kid(ppr, k), "a:spcPts"), "val") ?? 0) > 0 || (intAttr(kid(kid(ppr, k), "a:spcPct"), "val") ?? 0) > 0);
        if (spaced) miss("a table with space before or after the paragraphs of a cell");
        const pts = intAttr(kid(kid(ppr, "a:lnSpc"), "a:spcPts"), "val");
        lineHeights.add(pts === undefined ? (kid(ppr, "a:lnSpc") ? "pct" : "single") : String(pts));
        if ((intAttr(ppr, "lvl") ?? 0) > 0 || kid(ppr, "a:buChar") || kid(ppr, "a:buAutoNum")) miss("a table with bullets or indented levels in a cell");
        const runs: Run[] = [];
        for (const k of kids(p)) {
          if (k.name === "a:br") {
            const lastRun = runs[runs.length - 1];
            if (lastRun) lastRun.text += "\n";
            continue;
          }
          if (k.name !== "a:r" && k.name !== "a:fld") continue;
          const rpr = kid(k, "a:rPr");
          const m = marksOf(rpr, base, rels, c);
          delete m.tone;
          const own = kid(rpr, "a:solidFill");
          const col = own ? color(own) : ts.col;
          if (col && "tone" in col) m.tone = col.tone;
          else if (col) exact = false;
          if (attr(rpr, "b") === undefined && ts.bold) m.bold = true;
          if (attr(rpr, "i") === undefined && ts.italic) m.italic = true;
          const face = attr(kid(rpr, "a:latin"), "typeface");
          if ((face !== undefined && face !== "+mn-lt" && face !== c.brand.fonts.body) || (face === undefined && ts.face === "heading")) exact = false;
          const text = textOf(kid(k, "a:t"));
          if (!text) continue;
          const sz = intAttr(rpr, "sz");
          wordPx.add(sz === undefined ? base : szToPx(sz));
          const prev = runs[runs.length - 1];
          if (prev && sameMarks(prev.marks, m)) prev.text += text;
          else runs.push({ text, marks: m });
        }
        if (!runs.length) {
          const sz = intAttr(kid(p, "a:endParaRPr"), "sz");
          if (sz !== undefined) blankPx.add(szToPx(sz));
        }
        const para: Paragraph = { level: 0, runs };
        const algn = attr(ppr, "algn");
        if (algn && ALIGN[algn]) para.align = ALIGN[algn];
        else if (algn && algn !== "l") miss("a table with justified or distributed text");
        paragraphs.push(para);
      }
      // A blank line is drawn as tall as the cell's words: one the file sets in a size of its
      // own (a small spacer line above them) would move them.
      if ([...blankPx].some((b) => [...wordPx].every((w) => Math.abs(w - b) > 0.5))) miss("a table with a blank line in a size of its own in a cell");
      if (paragraphs.length === 1 && paragraphs[0]!.runs.length === 0 && !paragraphs[0]!.align) paragraphs.length = 0;
      const cell: TableCellModel = { paragraphs, fill: fill === "other" || fill === undefined ? null : fill };
      if (span > 1) cell.span = span;
      if (down > 1) cell.down = down;
      const valign = CELL_ANCHOR[anchor as keyof typeof CELL_ANCHOR];
      if (valign && valign !== "top") cell.valign = valign;
      cells.push(cell);
    }
    while (cells.length < ncols) cells.push({ paragraphs: [], fill: null });
    rows.push({ h: Math.max(0, intAttr(trs[r], "h") ?? 0), cells });
  }
  if (why) return { why };
  if (edges.size > 1) return { why: "a table whose lines differ from edge to edge" };
  const edge = [...edges][0] ?? "none";
  const drawn = edge === "none" ? null : (JSON.parse(edge) as { c: Color; w: number });
  // A width the core draws is read as that weight exactly (the file holds it to the EMU).
  const weight = drawn ? (Object.values(TABLE_WEIGHT_PX).find((w) => Math.abs(w - drawn.w) < 0.05) ?? drawn.w) : TABLE_WEIGHT_PX.hair;
  const lines: TableModel["lines"] = { color: drawn ? drawn.c : null, weight };
  if (lines.color && !tableWeight(lines.weight)) exact = false;
  if (!exact && TABLE_TONES_EXACT) return { why: "a table in colours between the brand's tones" };
  const lh = lineHeights.size === 1 ? [...lineHeights][0]! : null;
  const table = normalizeTable({ cols, rows, header, band, fills: { head: null, body: null, band: null }, lines, style: { size: base, font: "body", color: { tone: "text" } } });
  // Exact spacing, as a multiple of the size the table's words take.
  if (lh && /^\d+$/.test(lh)) table.style = orderedStyle({ ...table.style, lineHeight: lineHeightOf(Number(lh), table.style.size) });
  return { item: { kind: "table", id: "", frame: { ...frame, w: cols.reduce((a, b) => a + b, 0) }, table } };
}

/** A line or an arrow from its ends: a turned one's ends turned about its middle. */
function lineItem(c: Ctx, el: XmlEl, frame: Rect, rot: number, one: (item: Item) => FreeGot): FreeGot {
  const { color, weight } = strokeOf(el, c);
  const head = attr(path(el, "p:spPr", "a:ln", "a:tailEnd"), "type");
  let f = frame;
  if (rot) {
    const cx = frame.x + frame.w / 2;
    const cy = frame.y + frame.h / 2;
    const a = (rot * Math.PI) / 180;
    const turn = (x: number, y: number) => ({ x: cx + x * Math.cos(a) - y * Math.sin(a), y: cy + x * Math.sin(a) + y * Math.cos(a) });
    const s = turn(-frame.w / 2, -frame.h / 2);
    const e = turn(frame.w / 2, frame.h / 2);
    f = { x: Math.round(s.x), y: Math.round(s.y), w: Math.round(e.x - s.x), h: Math.round(e.y - s.y) };
  }
  return one({ kind: "shape", id: "", frame: f, shape: head && head !== "none" ? "arrow" : "line", fill: null, stroke: color, weight, radius: 0 });
}

interface Found {
  el: XmlEl;
  name: string;
  shape: number;
  item?: Item;
  part?: PartValue;
}

/** The elements of a slide's shape tree. `drawing`: a master's or layout's tree, read for
 *  what it draws on its slides (its placeholders are left out: they hold no slide's text). */
/** The most shapes a slide's, layout's or master's shape tree may hold, its groups' members
 *  counted: a file within the size limits stays readable in bounded time. */
export const SHAPES_MAX = 10_000;

/** The elements of a shape tree, its groups' members included, counted until past the cap. */
function shapeCount(tree: XmlEl | undefined): number {
  let n = 0;
  const stack = tree ? [tree] : [];
  while (stack.length && n <= SHAPES_MAX) {
    for (const k of kids(stack.pop()!)) {
      n++;
      if (k.name === "p:grpSp") stack.push(k);
    }
  }
  return n;
}

/** A file beyond what the reader takes: a shape tree of more than `SHAPES_MAX` shapes. */
export class TooManyShapes extends PptxError {}

/** Refuses a shape tree of more than `SHAPES_MAX` shapes, with what to do about it. */
function checkShapes(part: string, tree: XmlEl | undefined): void {
  if (shapeCount(tree) > SHAPES_MAX) throw new TooManyShapes(`${part} holds more than ${SHAPES_MAX} shapes, more than a slide this reader takes; split the slide or simplify its drawing, then import it again`);
}

function readSlide(c: Ctx, part: string, layout: LayoutModel | null, drawing = false) {
  const { root, src } = c.pkg.xml(part);
  const rels = c.pkg.rels(part);
  const cSld = kid(root, "p:cSld");
  const tree = kid(cSld, "p:spTree");
  checkShapes(part, tree);
  const found: Found[] = [];
  const carriedWhy: Array<{ el: XmlEl; why: string }> = [];
  /** The slide's own slide-number field: it shows its layout's (no place of its own). */
  let number: { el: XmlEl; place: NumberPlace; before: string; after: string } | null = null;
  const bodyStyle: TextStyle = { size: c.brand.typeScale.body, font: "body" };
  const groups = { n: 0 };

  for (const el of kids(tree)) {
    if (el.name === "p:nvGrpSpPr" || el.name === "p:grpSpPr" || el.name === "p:extLst") continue;
    const nvEl = kids(el).find((k) => k.name.startsWith("p:nv"));
    const cNvPr = kid(nvEl, "p:cNvPr");
    const name = attr(cNvPr, "name") ?? "";
    const shape = intAttr(cNvPr, "id") ?? 0;
    const ph = kid(kid(nvEl, "p:nvPr"), "p:ph");
    if (drawing && ph) continue;
    // A date, footer, slide number or header placeholder never fills a content place, even
    // where its index is one of the layout's (a kept footer of another application's layout
    // put back on a slide of ours).
    const meta = ph && ["dt", "ftr", "sldNum", "hdr"].includes(attr(ph, "type") ?? "");
    const holder = ph && layout && !meta ? layout.placeholders.find((p) => (attr(ph, "type") === "title" || attr(ph, "type") === "ctrTitle" ? p.type === attr(ph, "type") : p.idx === (intAttr(ph, "idx") ?? -1) && p.type !== "title" && p.type !== "ctrTitle")) : undefined;
    const frameEl = kid(kid(el, "p:spPr"), "a:xfrm") ?? kid(el, "p:xfrm");
    const frame = rectOf(frameEl);
    const out = (why: string) => carriedWhy.push({ el, why });
    const words: { before: string; after: string } | null = !drawing && !frame && !number && meta && el.name === "p:sp" ? numberWords(el) : null;
    if (words) {
      number = { el, place: attr(ph, "type") as NumberPlace, ...words };
      continue;
    }

    if (el.name === "p:sp" && holder) {
      const look = outsideLook(el);
      if (look) {
        out(look);
        continue;
      }
      const tx = kid(el, "p:txBody");
      const lst = kid(tx, "a:lstStyle");
      const own = levelsOf(lst, c);
      const base = (l: number) => (l === 0 ? own[0]?.size : undefined) ?? holder.levels[l]?.size ?? holder.levels[0].size;
      const v: PartValue = { part: holder.part, content: { paragraphs: paragraphsOf(tx, base, rels, c) } };
      if (frame) v.frame = frame;
      // A line height or letter spacing restated only because the size changed (both are
      // written in points) is the layout's own, not an override.
      const st = own[0] ? { ...own[0] } : undefined;
      const same = (a: number, b: number | undefined) => b !== undefined && Math.abs(a - b) < 0.002;
      if (st?.lineHeight !== undefined && same(st.lineHeight, holder.levels[0].lineHeight)) delete st.lineHeight;
      if (st?.tracking !== undefined && same(st.tracking, holder.levels[0].tracking)) delete st.tracking;
      if (st && Object.keys(st).length) v.style = st;
      // The part's text moved inside its inherited place: its top inset beyond what its
      // type needs (see fonts.ts).
      const tIns = intAttr(kid(tx, "a:bodyPr"), "tIns");
      if (tIns !== undefined) {
        const offset = Math.round((emuToPx(tIns) - textShift({ ...holder.levels[0], ...(own[0] ?? {}) }, c.brand)) * 2) / 2;
        if (Math.abs(offset) >= 1) v.offset = offset;
      }
      found.push({ el, name, shape, part: v });
      continue;
    }
    if (el.name === "p:pic" && holder) {
      const blipFill = kid(el, "p:blipFill");
      const pic = pictureOf(c, rels, kid(blipFill, "a:blip"));
      const look = outsideLook(el) ?? turned(el);
      const media = kid(kid(nvEl, "p:nvPr"), "a:videoFile") ?? kid(kid(nvEl, "p:nvPr"), "a:audioFile");
      if (!pic || look || media) {
        out(media ? "a video or sound" : look ?? "a picture in a format the core does not take");
        continue;
      }
      const v: PartValue = { part: holder.part, content: { picture: pic, alt: attr(cNvPr, "descr") ?? "" } };
      if (frame) v.frame = frame;
      found.push({ el, name, shape, part: v });
      continue;
    }
    if (el.name === "p:graphicFrame" && holder && attr(path(el, "a:graphic", "a:graphicData"), "uri") !== TABLE_URI) {
      const gd = path(el, "a:graphic", "a:graphicData");
      const chartRel = relOf(rels, attr(kid(gd, "c:chart"), "r:id"));
      const read = chartRel?.part ? chartOf(c, chartRel.part) : null;
      const chart = read && (!c.coreChart || c.coreChart(read)) ? read : null;
      if (!chart || !frame) {
        out(chartRel ? "a chart of a kind the core does not draw" : `an object the core does not draw (${(attr(gd, "uri") ?? "").split("/").pop()})`);
        continue;
      }
      const v: PartValue = { part: holder.part, content: { chart } };
      if (frame.x !== holder.frame.x || frame.y !== holder.frame.y || frame.w !== holder.frame.w || frame.h !== holder.frame.h) v.frame = frame;
      found.push({ el, name, shape, part: v });
      continue;
    }
    const got = freeItems(c, el, rels, src, bodyStyle, null, groups);
    if ("why" in got) {
      out(got.why);
      continue;
    }
    for (const g of got.items) found.push({ el, name: g.name, shape: g.shape, item: g.item });
  }

  // Carried elements become items too, in their place in the drawing order.
  const foundOf = new Map<XmlEl, Found[]>();
  for (const x of found) {
    const list = foundOf.get(x.el);
    if (list) list.push(x);
    else foundOf.set(x.el, [x]);
  }
  const whyOf = new Map<XmlEl, { el: XmlEl; why: string }>();
  for (const x of carriedWhy) if (!whyOf.has(x.el)) whyOf.set(x.el, x);
  const all: Found[] = [];
  for (const el of kids(tree)) {
    const f = foundOf.get(el);
    if (f) {
      all.push(...f);
      continue;
    }
    const cw = whyOf.get(el);
    if (!cw) continue;
    if (drawing && kid(kid(kids(el).find((k) => k.name.startsWith("p:nv")), "p:nvPr"), "p:ph")) continue;
    const nvEl = kids(el).find((k) => k.name.startsWith("p:nv"));
    const cNvPr = kid(nvEl, "p:cNvPr");
    const frame = rectOf(kid(kid(el, "p:spPr"), "a:xfrm") ?? kid(el, "p:xfrm") ?? kid(kid(el, "p:grpSpPr"), "a:xfrm")) ?? { x: 0, y: 0, w: 0, h: 0 };
    all.push({ el, name: attr(cNvPr, "name") ?? "", shape: intAttr(cNvPr, "id") ?? 0, item: { kind: "carried", id: "", frame, picture: null, why: cw.why, part: carry(c, src, el, rels) } });
  }
  // A master's or layout's drawing is drawn by the backdrop, never written back.
  if (drawing) for (const f of all) if (f.item && f.item.kind !== "carried") {
    delete f.item.source;
    delete f.item.group;
  }
  // A slide whose groups would flatten into more items than a layer list is read with
  // keeps its groups whole.
  if (all.filter((f) => f.item).length > LAYER_ITEMS_MAX) {
    for (let k = all.length - 1; k >= 0; k--) {
      const g = all[k]!.item?.group;
      if (!g) continue;
      const first = all.findIndex((f) => f.item?.group === g);
      const el = all[first]!.el;
      const nvEl = kids(el).find((x) => x.name.startsWith("p:nv"));
      const cNvPr = kid(nvEl, "p:cNvPr");
      const frame = rectOf(path(el, "p:grpSpPr", "a:xfrm")) ?? { x: 0, y: 0, w: 0, h: 0 };
      all.splice(first, k - first + 1, { el, name: attr(cNvPr, "name") ?? "", shape: intAttr(cNvPr, "id") ?? 0, item: { kind: "carried", id: "", frame, picture: null, why: "a group", part: g.part } });
      k = first;
    }
  }
  return { root, src, rels, cSld, found: all, number };
}

const NUMBER_WORDS_MAX = 60;

/** The most items a slide's free layer is read with (the editor's own limit). */
const LAYER_ITEMS_MAX = 200;

/** The words around the slide's number, when a placeholder holds one line with one number
 *  field in it ("Page 3"); null for anything else. */
function numberWords(sp: XmlEl): { before: string; after: string } | null {
  let field = false;
  let before = "";
  let after = "";
  const paras = kids(kid(sp, "p:txBody"), "a:p");
  if (paras.length !== 1) return null;
  for (const k of kids(paras[0])) {
    if (k.name === "a:fld") {
      if (attr(k, "type") !== "slidenum" || field) return null;
      field = true;
    } else if (k.name === "a:r") {
      const t = textOf(kid(k, "a:t"));
      if (field) after += t;
      else before += t;
    } else if (k.name === "a:br") return null;
  }
  if (!field || before.length > NUMBER_WORDS_MAX || after.length > NUMBER_WORDS_MAX) return null;
  return { before, after };
}

/** A slide-number placeholder's look: its frame less its insets, and its first level's
 *  style over what it inherits. */
function numberOf(sp: XmlEl, inherited: { frame: Rect | null; style: Partial<TextStyle>; bodyPr: XmlEl | undefined }, c: Ctx, start: number): SlideNumber | null {
  const box = rectOf(path(sp, "p:spPr", "a:xfrm")) ?? inherited.frame;
  if (!box || box.w <= 0 || box.h <= 0) return null;
  const own = styleOf(path(sp, "p:txBody", "a:lstStyle", "a:lvl1pPr"), c);
  const style = full({ ...inherited.style, ...own }, { size: 18, font: "body" });
  delete style.bullet;
  const bodyPr = path(sp, "p:txBody", "a:bodyPr");
  const inset = (k: string, d: number) => intAttr(bodyPr, k) ?? intAttr(inherited.bodyPr, k) ?? d;
  const l = inset("lIns", 91440);
  const r = inset("rIns", 91440);
  const t = inset("tIns", 45720);
  const b = inset("bIns", 45720);
  const frame = { x: box.x + l, y: box.y + t, w: Math.max(0, box.w - l - r), h: Math.max(0, box.h - t - b) };
  const out: SlideNumber = { frame, style, start };
  const anchor = attr(bodyPr, "anchor") ?? attr(inherited.bodyPr, "anchor");
  if (anchor === "ctr" || anchor === "b") out.anchor = anchor;
  return out;
}

function shapeOf(el: XmlEl, prst: string, frame: Rect, fill: Color | null, stroke: { color: Color | null; weight: number }): Item {
  let radius = 0;
  if (prst === "roundRect") {
    const gd = kid(kid(path(el, "p:spPr", "a:prstGeom"), "a:avLst"), "a:gd");
    const adj = Number(/^val (\d+)$/.exec(attr(gd, "fmla") ?? "")?.[1] ?? 16667);
    radius = emuToPx(Math.round((Math.min(Math.abs(frame.w), Math.abs(frame.h)) * adj) / 100000));
    radius = Math.round(radius);
  }
  return { kind: "shape", id: "", frame, shape: prst === "ellipse" ? "ellipse" : "rect", fill, stroke: stroke.color, weight: stroke.weight, radius };
}

function notesOf(c: Ctx, rels: readonly Rel[]): string {
  const r = relByType(rels, REL.notesSlide);
  if (!r?.part) return "";
  const { root } = c.pkg.xml(r.part);
  for (const sp of kids(path(root, "p:cSld", "p:spTree"), "p:sp")) {
    const ph = path(sp, "p:nvSpPr", "p:nvPr", "p:ph");
    if (ph && attr(ph, "type") === "body") return kids(kid(sp, "p:txBody"), "a:p").map((p) => kids(p).map((k) => (k.name === "a:br" ? "\n" : k.name === "a:r" || k.name === "a:fld" ? textOf(kid(k, "a:t")) : "")).join("")).join("\n");
  }
  return "";
}

function backgroundOf(c: Ctx, bg: XmlEl | undefined, rels: readonly Rel[]): { color?: Color; picture?: Picture } | "carry" | null {
  if (!bg) return null;
  const pr = kid(bg, "p:bgPr");
  const ref = kid(bg, "p:bgRef");
  if (!pr && ref) {
    // A fill of the theme's background styles (1001 and up) in the colour the reference
    // names: read when that fill is a plain colour.
    const fill = c.bgFills?.[(intAttr(ref, "idx") ?? 0) - 1001];
    if (fill?.name === "a:solidFill") {
      const col = colorOf(ref, c);
      if (col) return { color: col };
    }
    return "carry";
  }
  if (!pr) return "carry";
  const solid = kid(pr, "a:solidFill");
  if (solid) {
    const col = colorOf(solid, c);
    return col ? { color: col } : "carry";
  }
  const blip = kid(pr, "a:blipFill");
  if (blip) {
    const pic = pictureOf(c, rels, kid(blip, "a:blip"));
    return pic ? { picture: pic } : "carry";
  }
  return "carry";
}

// ---- the deck ----

/** Read a .pptx into the deck model. Throws PptxError for a file it will not read. */
export function readPptx(bytes: Uint8Array, opts: { limits?: ZipLimits; knownSlides?: ReadonlySet<string>; coreChart?: (chart: ChartModel) => boolean } = {}): ReadResult {
  const pkg = openPackage(bytes, opts.limits);
  const main = pkg.rootRels().find((r) => r.type === REL.officeDocument && r.part);
  if (!main?.part || !/presentationml\.(presentation|slideshow|template)\.main\+xml$/.test(pkg.contentType(main.part) ?? "")) throw new PptxError("not a presentation");
  const presPart = main.part;
  const { root: pres } = pkg.xml(presPart);
  const presRels = pkg.rels(presPart);
  const sz = kid(pres, "p:sldSz");
  const notes: string[] = [];
  const firstNumber = Math.max(0, Math.min(9999, intAttr(pres, "firstSlideNum") ?? 1));

  // The manifest: a custom XML part of ours, if the file kept one.
  let manifest: Manifest | null = null;
  for (const r of presRels) {
    if (r.type !== REL.customXml || !r.part) continue;
    try {
      manifest = readManifest(pkg.xml(r.part).root);
    } catch (e) {
      if (!(e instanceof PptxError)) throw e;
      notes.push("a custom XML part that could not be read was left out");
    }
    if (manifest) break;
  }

  // The master: its theme, colour map, styles and background.
  const masterRel = relOf(presRels, attr(path(pres, "p:sldMasterIdLst", "p:sldMasterId"), "r:id"));
  if (!masterRel?.part) throw new PptxError("the presentation has no slide master");
  const masterPart = masterRel.part;
  const { root: master } = pkg.xml(masterPart);
  const masterRels = pkg.rels(masterPart);
  const themeRel = relByType(masterRels, REL.theme);
  const theme = themeRel?.part ? pkg.xml(themeRel.part).root : null;
  const scheme: Record<string, string> = {};
  for (const slot of kids(path(theme, "a:themeElements", "a:clrScheme"))) {
    const v = hex6(attr(kid(slot, "a:srgbClr"), "val")) ?? hex6(attr(kid(slot, "a:sysClr"), "lastClr"));
    if (v) scheme[slot.name.replace(/^a:/, "")] = v;
  }
  const clrMap: Record<string, string> = { ...kid(master, "p:clrMap")?.attrs };
  const via = (role: string) => scheme[clrMap[role] ?? role] ?? null;
  const fonts = path(theme, "a:themeElements", "a:fontScheme");
  const heading = attr(path(fonts, "a:majorFont", "a:latin"), "typeface") || "sans-serif";
  const body = attr(path(fonts, "a:minorFont", "a:latin"), "typeface") || heading;
  const mt = manifest?.brand;
  const tones = {} as Record<TextTone, string>;
  const fallback = via("accent1") ?? "000000";
  for (const t of TEXT_TONES) tones[t] = mt?.tones[t] ?? fallback;
  // The theme wins for every tone it holds: a colour changed in the theme is the deck's.
  const fromTheme: Array<[TextTone, string | null]> = [
    ["text", via("tx1")],
    ["muted", via("tx2")],
    ["primary", via("accent1")],
    ["accent", via("accent2")],
    ["accent2", via("accent3")],
    ["viz-3", via("accent4")],
    ["viz-4", via("accent5")],
    ["viz-5", via("accent6")],
  ];
  for (const [t, v] of fromTheme) if (v) tones[t] = v;
  if (!mt) {
    tones["viz-0"] = tones.primary;
    tones["viz-1"] = tones.accent2;
    tones["viz-2"] = tones.accent;
  }
  const ts = kid(master, "p:txStyles");
  const pxOf = (...p: string[]) => {
    const v = intAttr(path(ts, ...p, "a:defRPr"), "sz");
    return v === undefined ? undefined : szToPx(v);
  };
  const bodyPx = pxOf("p:bodyStyle", "a:lvl1pPr") ?? 24;
  const brand: BrandModel = {
    name: mt?.name ?? (slideId(attr(theme, "name")) || "imported"),
    tones,
    bg: via("bg1") ?? mt?.bg ?? "FFFFFF",
    surface: via("bg2") ?? mt?.surface ?? "F0F0F0",
    fonts: { heading, body, mono: mt?.mono ?? "monospace" },
    typeScale: { title: pxOf("p:titleStyle", "a:lvl1pPr") ?? 44, body: bodyPx, detail: pxOf("p:bodyStyle", "a:lvl2pPr") ?? bodyPx, kicker: mt?.kicker ?? Math.round(bodyPx * 0.6) },
  };
  // Link colours of the theme's own, when they are not the accent the deck draws links in.
  const hlink = scheme.hlink;
  const folHlink = scheme.folHlink ?? hlink;
  if (hlink && folHlink && (hlink !== tones.accent || folHlink !== tones.accent)) brand.links = { hlink, folHlink };
  const foreign = !manifest;
  const schemeOf = (th: XmlEl | null) => {
    const out: Record<string, string> = {};
    for (const slot of kids(path(th, "a:themeElements", "a:clrScheme"))) {
      const v = hex6(attr(kid(slot, "a:srgbClr"), "val")) ?? hex6(attr(kid(slot, "a:sysClr"), "lastClr"));
      if (v) out[slot.name.replace(/^a:/, "")] = v;
    }
    return out;
  };
  const bgFills = (th: XmlEl | null) => kids(path(th, "a:themeElements", "a:fmtScheme", "a:bgFillStyleLst"));
  const styles = (th: XmlEl | null) => ({ fills: kids(path(th, "a:themeElements", "a:fmtScheme", "a:fillStyleLst")), lines: kids(path(th, "a:themeElements", "a:fmtScheme", "a:lnStyleLst")) });
  const c: Ctx = { pkg, brand, clrMap, bgFills: bgFills(theme), ...styles(theme), notes, slideIds: new Map(), ...(opts.coreChart ? { coreChart: opts.coreChart } : {}) };
  c.wordsPx = styleOf(path(pres, "p:defaultTextStyle", "a:lvl1pPr"), c).size ?? szToPx(1800);
  // The table styles the file holds, by id.
  const tsPart = relByType(presRels, REL.tableStyles)?.part;
  if (tsPart && pkg.has(tsPart)) {
    c.tableStyles = new Map();
    const ts = pkg.xml(tsPart);
    for (const st of kids(ts.root, "a:tblStyle")) {
      const id = attr(st, "styleId");
      if (id && c.tableStyles.size < TABLE_STYLES_MAX.count) c.tableStyles.set(id, { el: st, xml: rawElement(ts.src, st) });
    }
  }
  const mbg = backgroundOf(c, kid(kid(master, "p:cSld"), "p:bg"), masterRels);
  const backdrop: DeckModel["backdrop"] = { color: mbg && mbg !== "carry" && mbg.color ? mbg.color : { rgb: brand.bg } };
  if (mbg && mbg !== "carry" && mbg.picture) backdrop.picture = mbg.picture;
  if (mbg === "carry") notes.push("the master's background is drawn in a way the core does not read; its colour is the brand's ground");

  // Layouts, in the order of their masters and of each master's list. A file of ours has
  // one master; another application's may have several, each with its own theme, colour
  // map, text styles, places, background and drawing, which its layouts inherit.
  const layouts: LayoutModel[] = [];
  const layoutByPart = new Map<string, LayoutModel | null>();
  /** The writer's title-only layouts (a walked slide with a title sits on one). */
  const titleOnly = new Set<string>();
  /** Each layout's reading context: its master's colours. */
  const layoutCtx = new Map<LayoutModel, Ctx>();
  const names = new Set<string>();
  const masterParts = kids(kid(pres, "p:sldMasterIdLst"), "p:sldMasterId").flatMap((m) => relOf(presRels, attr(m, "r:id"))?.part ?? []);
  masterParts.forEach((mPart, mi) => {
    if (mi > 0 && !foreign) return;
    const mRoot = mi === 0 ? master : pkg.xml(mPart).root;
    const mRels = mi === 0 ? masterRels : pkg.rels(mPart);
    let mc = c;
    if (mi > 0) {
      const tRel = relByType(mRels, REL.theme);
      const th = tRel?.part ? pkg.xml(tRel.part).root : null;
      const own = schemeOf(th);
      const map: Record<string, string> = { ...kid(mRoot, "p:clrMap")?.attrs };
      mc = { ...c, clrMap: map, bgFills: bgFills(th), ...styles(th), ...(JSON.stringify(own) !== JSON.stringify(scheme) || JSON.stringify(map) !== JSON.stringify(clrMap) ? { scheme: own } : {}) };
    }
    const mBg = mi === 0 ? mbg : backgroundOf(mc, kid(kid(mRoot, "p:cSld"), "p:bg"), mRels);

    // The master's text styles: what a layout's placeholder draws where it states nothing
    // (read for another application's file; a file of ours states every level).
    const mts = kid(mRoot, "p:txStyles");
    const titleStyle = styleOf(path(mts, "p:titleStyle", "a:lvl1pPr"), mc);
    const bodyStyles = [styleOf(path(mts, "p:bodyStyle", "a:lvl1pPr"), mc), styleOf(path(mts, "p:bodyStyle", "a:lvl2pPr"), mc)] as const;
    const mBodyPx = bodyStyles[0].size ?? bodyPx;

    // The master's own places: a layout's placeholder without a frame of its own sits where
    // the master's of its kind does.
    const masterFrames = new Map<string, Rect>();
    const masterAnchors = new Map<string, string>();
    for (const sp of kids(path(mRoot, "p:cSld", "p:spTree"), "p:sp")) {
      const ph = path(sp, "p:nvSpPr", "p:nvPr", "p:ph");
      const frame = rectOf(path(sp, "p:spPr", "a:xfrm"));
      if (!ph || !frame) continue;
      const t = attr(ph, "type") ?? "body";
      const kind = t === "ctrTitle" || t === "title" ? "title" : t === "obj" || t === "subTitle" || t === "pic" || t === "chart" ? "body" : t;
      if (!masterFrames.has(kind)) masterFrames.set(kind, frame);
      const anchor = attr(path(sp, "p:txBody", "a:bodyPr"), "anchor");
      if (anchor && !masterAnchors.has(kind)) masterAnchors.set(kind, anchor);
    }
    // The master's slide number: where a layout's sits when it states no place of its own,
    // and the style it inherits (the master's other text, then its own placeholder).
    const masterPlace = (type: NumberPlace) => {
      const sp = kids(path(mRoot, "p:cSld", "p:spTree"), "p:sp").find((x) => attr(path(x, "p:nvSpPr", "p:nvPr", "p:ph"), "type") === type);
      const other = styleOf(path(mts, "p:otherStyle", "a:lvl1pPr"), mc);
      if (!sp) return { frame: null, style: other, bodyPr: undefined };
      return { frame: rectOf(path(sp, "p:spPr", "a:xfrm")), style: { ...other, ...styleOf(path(sp, "p:txBody", "a:lstStyle", "a:lvl1pPr"), mc) }, bodyPr: path(sp, "p:txBody", "a:bodyPr") };
    };
    // What the master draws on every slide (another application's file).
    const named = (items: Item[], prefix: string) => items.map((it, k) => ({ ...it, id: `layer.${prefix}${k + 1}` }) as Item);
    const mDrawing = foreign ? named(readSlide(mc, mPart, null, true).found.flatMap((f) => (f.item ? [f.item] : [])), `m${mi + 1}-`) : [];

    for (const lid of kids(kid(mRoot, "p:sldLayoutIdLst"), "p:sldLayoutId")) {
      const r = relOf(mRels, attr(lid, "r:id"));
      if (!r?.part || layoutByPart.has(r.part)) continue;
      const { root: lay } = pkg.xml(r.part);
      let name = cap(attr(kid(lay, "p:cSld"), "name"), 64) || "Layout";
      // The writer's own layouts: a free slide's blank one, and the one a walked slide's
      // title sits on (that slide's items, its title among them, are its own).
      if ((name === BLANK_LAYOUT || name === TITLE_ONLY_LAYOUT) && !foreign) {
        layoutByPart.set(r.part, null);
        if (name === TITLE_ONLY_LAYOUT) titleOnly.add(r.part);
        continue;
      }
      // Names are a layout's key: another master's layout of the same name is told apart.
      if (names.has(name) || name === BLANK_LAYOUT) for (let k = 2; names.has(name) || name === BLANK_LAYOUT; k++) name = `${cap(attr(kid(lay, "p:cSld"), "name"), 58) || "Layout"} (${k})`;
      names.add(name);
      const placeholders: PlaceholderModel[] = [];
      for (const sp of kids(path(lay, "p:cSld", "p:spTree"), "p:sp")) {
        const ph = path(sp, "p:nvSpPr", "p:nvPr", "p:ph");
        if (!ph) continue;
        // A content placeholder (`obj`, or no type) holds text like a body.
        const raw = attr(ph, "type") ?? "body";
        const frame = rectOf(path(sp, "p:spPr", "a:xfrm")) ?? masterFrames.get(raw === "ctrTitle" || raw === "title" ? "title" : "body");
        if (!frame) continue;
        const type = (raw === "obj" ? "body" : raw) as PlaceholderModel["type"];
        if (!["title", "ctrTitle", "subTitle", "body", "pic", "chart"].includes(type)) continue;
        const lv = levelsOf(path(sp, "p:txBody", "a:lstStyle"), mc);
        const isTitle = type === "title" || type === "ctrTitle";
        // Another application's layout inherits what it leaves out from its master's styles.
        const inherit = (k: 0 | 1): Partial<TextStyle> => (!foreign ? {} : isTitle ? (k === 0 ? titleStyle : {}) : { ...bodyStyles[k] });
        const l0 = full({ ...inherit(0), ...(lv[0] ?? {}) }, { size: isTitle && foreign ? (titleStyle.size ?? 44) : mBodyPx, font: isTitle && foreign ? "heading" : "body" });
        const l1 = lv[1] ?? (foreign && !isTitle && Object.keys(bodyStyles[1]).length ? {} : undefined);
        const levels: PlaceholderModel["levels"] = l1 ? [l0, full({ ...inherit(1), ...l1 }, { size: l0.size, font: l0.font })] : [l0];
        const prompt = textOf(path(sp, "p:txBody", "a:p"));
        const p: PlaceholderModel = { part: itemId(attr(path(sp, "p:nvSpPr", "p:cNvPr"), "name")) ?? `${type}${intAttr(ph, "idx") ?? 0}`, type, idx: type === "title" || type === "ctrTitle" ? 0 : (intAttr(ph, "idx") ?? 0), frame, levels };
        if (prompt) p.prompt = prompt;
        const anchor = attr(path(sp, "p:txBody", "a:bodyPr"), "anchor") ?? (foreign ? masterAnchors.get(isTitle ? "title" : "body") : undefined);
        if (anchor === "ctr" || anchor === "b") p.anchor = anchor;
        placeholders.push(p);
      }
      const lt = attr(lay, "type") ?? "";
      const model: LayoutModel = { name, type: (LAYOUT_TYPES as readonly string[]).includes(lt) ? (lt as LayoutType) : lt === "tx" ? "obj" : "cust", placeholders };
      const lbg = backgroundOf(mc, kid(kid(lay, "p:cSld"), "p:bg"), pkg.rels(r.part));
      if (lbg && lbg !== "carry") model.background = lbg;
      else if (foreign && !lbg && mBg && mBg !== "carry") model.background = mBg;
      if (foreign) {
        const own = named(readSlide(mc, r.part, null, true).found.flatMap((f) => (f.item ? [f.item] : [])), `l${layouts.length + 1}-`);
        const drawing = [...(attr(lay, "showMasterSp") === "0" || attr(lay, "showMasterSp") === "false" ? [] : mDrawing), ...own];
        if (drawing.length) model.drawing = drawing;
        // The places a slide's number may fill: the layout's own, where the master's are.
        const places: Partial<Record<NumberPlace, SlideNumber>> = {};
        for (const sp of kids(path(lay, "p:cSld", "p:spTree"), "p:sp")) {
          const type = attr(path(sp, "p:nvSpPr", "p:nvPr", "p:ph"), "type") as NumberPlace | undefined;
          if (!type || !["sldNum", "dt", "ftr", "hdr"].includes(type) || places[type]) continue;
          const n = numberOf(sp, masterPlace(type), mc, firstNumber);
          if (n) places[type] = n;
        }
        if (Object.keys(places).length) model.number = places;
      }
      layouts.push(model);
      layoutByPart.set(r.part, model);
      layoutCtx.set(model, mc);
    }
  });
  if (masterParts.length > 1 && !foreign) notes.push("the file has more than one slide master; the first is read as the deck's");

  // Slides: their carriers first, then their ids, then their content.
  const sldIds = kids(kid(pres, "p:sldIdLst"), "p:sldId").map((s) => ({ sldId: intAttr(s, "id") ?? 0, rel: relOf(presRels, attr(s, "r:id")) }));
  const raw = sldIds.flatMap(({ sldId, rel }) => {
    if (!rel?.part) return [];
    const part = rel.part;
    const rels = pkg.rels(part);
    const { root } = pkg.xml(part);
    const cSld = kid(root, "p:cSld");
    // Refused before anything else reads it (a slide's part is parsed again for its content).
    checkShapes(part, kid(cSld, "p:spTree"));
    let tag: string | null = null;
    const tagRel = relOf(rels, attr(path(cSld, "p:custDataLst", "p:tags"), "r:id"));
    if (tagRel?.part) for (const t of kids(pkg.xml(tagRel.part).root, "p:tag")) if (attr(t, "name") === SLIDE_TAG) tag = attr(t, "val") ?? null;
    const m = manifest?.slides.find((s) => s.sldId === sldId) ?? null;
    return [{ sldId, part, rels, root, claims: { tag, name: parseSlideName(attr(cSld, "name")), manifest: m?.id ?? null }, m }];
  });
  const matches = matchSlides(raw.map((r) => r.claims), { known: opts.knownSlides });
  const taken = new Set(matches.flatMap((m) => (m.id ? [m.id] : [])));
  let fresh = 0;
  const newSlideId = () => {
    let id: string;
    do id = `new-${++fresh}`;
    while (taken.has(id));
    taken.add(id);
    return id;
  };

  const report: ReadReport = { size: { w: intAttr(sz, "cx") ?? 0, h: intAttr(sz, "cy") ?? 0 }, manifest: manifest ? { deck: manifest.deck, slides: manifest.slides.map((m) => ({ id: m.id, state: m.state })) } : null, slides: [], notes };
  // Every slide's id before any is read: a carried slide link names another slide by it.
  const slideIdList = matches.map((m) => m.id ?? newSlideId());
  raw.forEach((r, i) => c.slideIds!.set(r.part, slideIdList[i]!));
  const slides: SlideModel[] = raw.map((r, i) => {
    const match = matches[i]!;
    const id = slideIdList[i]!;
    const m = match.id ? manifest?.slides.find((s) => s.id === match.id) ?? r.m : r.m;
    const layoutRel = relByType(r.rels, REL.slideLayout);
    const layout = layoutRel?.part ? (layoutByPart.get(layoutRel.part) ?? null) : null;
    const sc = (layout && layoutCtx.get(layout)) ?? c;
    const read = readSlide(sc, r.part, layout);
    const itemMatches = matchItems(
      match.id,
      read.found.map((f) => {
        const named = parseShapeName(f.name);
        return { name: named?.item ?? null, nameSlide: named?.slide ?? null, manifest: m?.items.get(f.shape) ?? null };
      }),
    );
    const usedItems = new Set<string>();
    // The ids the file's shapes claim: a fresh id is none of them.
    const claimed = new Set(itemMatches.flatMap((im) => (im.id ? [im.id] : [])));
    // What each of the file's shapes became, by its id there: an item or a part.
    const keyOf = new Map<number, string>();
    const itemOf = new Map<number, Item>();
    let freshItem = 0;
    const parts: PartValue[] = [];
    const items: Item[] = [];
    const itemReport: ReadReport["slides"][number]["items"] = [];
    const carriedReport: Array<{ id: string; why: string }> = [];
    // Items before the first part are drawn under the parts: the free layer's items behind.
    const firstPart = read.found.findIndex((f) => !!f.part);
    read.found.forEach((f, k) => {
      const im = itemMatches[k]!;
      if (f.part) {
        parts.push(f.part);
        itemReport.push({ id: f.part.part, match: im });
        if (!keyOf.has(f.shape)) keyOf.set(f.shape, f.part.part);
        return;
      }
      let iid = im.id && !usedItems.has(im.id) ? im.id : null;
      if (!iid) {
        do iid = `layer.n${++freshItem}`;
        while (usedItems.has(iid) || claimed.has(iid));
      }
      usedItems.add(iid);
      const item = { ...f.item!, id: iid, ...(firstPart >= 0 && k < firstPart ? { behind: true } : {}) } as Item;
      items.push(item);
      if (!keyOf.has(f.shape)) {
        keyOf.set(f.shape, iid);
        itemOf.set(f.shape, item);
      }
      itemReport.push({ id: iid, match: im });
      if (item.kind === "carried") carriedReport.push({ id: iid, why: item.why });
    });
    const slide: SlideModel = { id, layout: layout?.name ?? null, parts, items, hidden: attr(r.root, "show") === "0" || attr(r.root, "show") === "false", notes: notesOf(c, r.rels) };
    if (foreign && (attr(r.root, "showMasterSp") === "0" || attr(r.root, "showMasterSp") === "false")) slide.hidesDrawing = true;
    const bg = backgroundOf(sc, kid(read.cSld, "p:bg"), r.rels);
    const slideXml: NonNullable<SlideModel["slideXml"]> = {};
    if (bg === "carry") slideXml.bg = carry(sc, read.src, kid(read.cSld, "p:bg")!, r.rels);
    else if (bg) slide.background = bg;
    // A fade or a push is the slide's transition; any other is kept for the export.
    const dropped: string[] = [];
    const tr = kid(r.root, "p:transition") ?? kids(r.root).find((k) => k.name.endsWith(":AlternateContent") && rawElement(read.src, k).includes("transition"));
    if (tr) {
      const t = readTransition(tr);
      if ("model" in t) {
        if (t.model) slide.transition = t.model;
      }
      else {
        slideXml.transition = carry(c, read.src, tr, r.rels);
        dropped.push(t.other);
      }
    }
    // On-click entrances of whole items are the items' steps; anything else is kept as it
    // came, naming the shapes by what they became.
    const timing = kid(r.root, "p:timing");
    if (timing) {
      const b = readBuilds(timing);
      const steps = "steps" in b ? b.steps : null;
      if (steps && [...steps.keys()].every((spid) => itemOf.has(spid))) {
        const rank = revealRanks([...steps.values()]);
        for (const [spid, step] of steps) itemOf.get(spid)!.reveal = rank.get(step)!;
      } else {
        const kept = carry(c, read.src, timing, r.rels);
        slideXml.timing = { ...kept, xml: timingRefsByKey(kept.xml, keyOf) };
        dropped.push("other" in b ? b.other : "animations of a slide's layout text");
      }
    }
    if (read.number) {
      slideXml.number = carry(sc, read.src, read.number.el, r.rels);
      slide.number = { place: read.number.place, before: read.number.before, after: read.number.after };
    }
    if (Object.keys(slideXml).length) slide.slideXml = slideXml;
    if (m?.carried && match.id) {
      const pic = items.find((x) => x.id === "carried" && x.kind === "picture");
      const t = m.carried.walked ? m.carried.trace : null;
      // A picture of the whole slide keeps a place the file moved it to.
      const moved = pic && (pic.frame.x !== 0 || pic.frame.y !== 0 || pic.frame.w !== CANVAS_EMU.w || pic.frame.h !== CANVAS_EMU.h) ? { frame: pic.frame } : {};
      // A walked slide on the writer's title-only layout: its title is the title placeholder.
      const titled = m.carried.walked && !!layoutRel?.part && titleOnly.has(layoutRel.part);
      slide.carried = { picture: pic && pic.kind === "picture" ? pic.picture : null, why: m.carried.why, ...(m.carried.sha256 ? { source: { file: m.carried.file, sha256: m.carried.sha256, text: m.carried.text } } : {}), ...(m.carried.walked ? { walked: true } : {}), ...(titled ? { titled: true } : {}), ...moved, ...(t ? ("problem" in t ? { traceProblem: t.problem } : { trace: t }) : {}) };
      slide.items = items.filter((x) => x !== pic);
      slide.layout = m.layout || null;
    }
    report.slides.push({ id, match, items: itemReport, carried: carriedReport, dropped });
    return slide;
  });

  // Sections: the file's list, else the manifest's.
  const idBySld = new Map(raw.map((r, i) => [r.sldId, slides[i]!.id]));
  let sections: SectionModel[] = [];
  for (const ext of kids(kid(pres, "p:extLst"), "p:ext")) {
    const lst = kid(ext, "p14:sectionLst");
    if (!lst) continue;
    sections = kids(lst, "p14:section").map((s) => ({ name: cap(attr(s, "name")), slides: kids(kid(s, "p14:sldIdLst"), "p14:sldId").flatMap((x) => idBySld.get(intAttr(x, "id") ?? -1) ?? []) }));
  }
  if (!sections.length && manifest?.sections.length) {
    const ids = new Set(slides.map((s) => s.id));
    sections = manifest.sections.map((s) => ({ name: s.name, slides: s.slides.filter((x) => ids.has(x)) }));
  }

  const deck: DeckModel = {
    id: manifest?.deck ?? "imported",
    title: manifest?.title || textOf(kid(pkg.has("docProps/core.xml") ? pkg.xml("docProps/core.xml").root : null, "dc:title")) || "Untitled",
    brand,
    backdrop,
    layouts,
    slides,
    sections,
  };
  // The file's own table styles that the tables it keeps or carries as they came name.
  const named = new Set<string>();
  // Carried parts may reach each other (and share parts): each object is walked once.
  const walked = new Set<object>();
  const walk = (v: unknown): void => {
    if (!v || typeof v !== "object" || v instanceof Uint8Array || walked.has(v)) return;
    walked.add(v);
    if (Array.isArray(v)) return v.forEach(walk);
    for (const [k, x] of Object.entries(v)) {
      if (k === "xml" && typeof x === "string") for (const id of tableStyleIds(x)) named.add(id);
      else walk(x);
    }
  };
  walk([layouts, slides]);
  const ownStyles = [...named].flatMap((id) => {
    const xml = c.tableStyles?.get(id)?.xml;
    return xml && tableStyleXml(xml) ? [xml] : [];
  });
  if (ownStyles.length) deck.tableStyles = ownStyles;
  return { deck, report };
}
