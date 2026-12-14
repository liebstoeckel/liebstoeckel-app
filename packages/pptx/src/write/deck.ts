// The writer: a deck model as a .pptx, written from ECMA-376 Part 1 (PresentationML, 19;
// DrawingML, 20 and 21) with no template and no other writer's output behind it. One slide
// master carries the brand (the theme), the type scale (its text styles) and the backdrop
// (its background); one slide layout per layout used, its placeholders named after the
// layout's parts; slides state their values and what they override. Ids ride along four
// ways (see ids.ts): shape names, slide names, slide tags and the deck manifest, a custom
// XML part.
//
// One element is not from ECMA-376: the list of sections (`p14:sectionLst`), which exists
// only as an extension of [MS-PPTX], a Microsoft Open Specification published under the
// Microsoft Open Specifications Promise. The manifest keeps the sections too, so a reader
// that drops the extension loses nothing of ours.

import { BLANK_LAYOUT, TITLE_ONLY_LAYOUT, type Background, type BrandModel, type CarriedPart, type CarriedRel, type ChartModel, type Color, type DeckModel, type Item, type LayoutModel, type Paragraph, type PartValue, type Picture, type PlaceholderModel, type Rect, type ShapeItem, type SlideModel, type TextStyle } from "../model";
import { clrMapAttrs, colorXml, schemeOf } from "../colors";
import { CANVAS_EMU, NOTES_EMU, pxToEmu } from "../emu";
import { DECK_TAG, MANIFEST_NS, SLIDE_TAG, sha256, shapeName, slideName } from "../ids";
import { CT, dropLinks, REL } from "../opc";
import { slideState } from "../state";
import { esc, XML_HEAD } from "../xml";
import { traceXml } from "../trace/format";
import { textShift } from "../fonts";
import { chartXml, workbookXlsx } from "./chart";
import { tableGraphicXml } from "./table";
import { TABLE_STYLES_MAX, tableStyleXml } from "../table";
import { PackageWriter } from "./package";
import { levelXml, listStyleXml, paragraphsXml, type TextContext } from "./text";
import { notesThemeXml, themeXml } from "./theme";
import { resolveTimingRefs, timingXml, transitionXml, type Build } from "../animation";

const NS_PML = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
/** The extension that holds the list of sections ([MS-PPTX] 2.3.17). */
const SECTIONS_EXT = "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}";
const P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main";

/** What the writer did with each slide, for the commands' report. */
export interface WriteReport {
  slides: Array<{ id: string; part: string; sldId: number; layout: string | null; carried?: string }>;
}

export interface Written {
  bytes: Uint8Array;
  report: WriteReport;
}

/** A rectangle as `a:xfrm`; a line's signs become flips. */
export function xfrmXml(r: Rect, tag = "a:xfrm", rotate?: number): string {
  const rot = rotate ? ` rot="${Math.round(((rotate % 360) + 360) % 360 * 60000)}"` : "";
  const flipH = r.w < 0 ? ' flipH="1"' : "";
  const flipV = r.h < 0 ? ' flipV="1"' : "";
  const x = r.w < 0 ? r.x + r.w : r.x;
  const y = r.h < 0 ? r.y + r.h : r.y;
  return `<${tag}${rot}${flipH}${flipV}><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(Math.abs(r.w))}" cy="${Math.round(Math.abs(r.h))}"/></${tag}>`;
}

const fillXml = (c: Color | null, brand: BrandModel): string => (c ? `<a:solidFill>${colorXml(c, brand)}</a:solidFill>` : "<a:noFill/>");
const EXT: Record<Picture["contentType"], string> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif" };

/** A GUID of fixed form from a seed, so the same deck writes the same file. */
function guid(seed: string): string {
  const h = sha256(seed).toUpperCase();
  return `{${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}}`;
}

/** Where a text style of a level comes from: the level's own size, for marks that size. */
const levelSize = (levels: readonly TextStyle[], fallback: number) => (lvl: number) => levels[lvl]?.size ?? levels[0]?.size ?? fallback;

interface SlideCtx {
  pkg: PackageWriter;
  /** The slide's id (empty on the master). */
  slideId: string;
  deck: DeckModel;
  part: string;
  nextId: number;
  media: Map<string, string>;
  /** Shape ids by item id, for the manifest. */
  shapes: Array<{ item: string; shape: number }>;
}

function textCtx(c: SlideCtx): TextContext {
  return { brand: c.deck.brand, link: (href) => c.pkg.relate(c.part, REL.hyperlink, href, true) };
}

function mediaRel(c: SlideCtx, p: Picture): string {
  const key = sha256(p.data);
  let name = c.media.get(key);
  if (!name) {
    name = c.pkg.freeName("ppt/media", "image", EXT[p.contentType]);
    c.pkg.add(name, p.contentType, p.data);
    c.media.set(key, name);
  }
  return c.pkg.relate(c.part, REL.image, name);
}

function chartRel(c: SlideCtx, chart: ChartModel): string {
  const part = c.pkg.freeName("ppt/charts", "chart", "xml");
  const book = c.pkg.freeName("ppt/embeddings", "workbook", "xlsx");
  c.pkg.add(book, CT.xlsx, workbookXlsx(chart));
  c.pkg.add(part, CT.chart, "");
  const wb = c.pkg.relate(part, REL.package, book);
  c.pkg.parts.get(part)!.data = chartXml(chart, c.deck.brand, wb, c.deck.brand.typeScale.body * 0.75);
  return c.pkg.relate(c.part, REL.chart, part);
}

/** The part of the deck's slide at `i` (from 0). */
const slidePart = (i: number) => `ppt/slides/slide${i + 1}.xml`;

/** Where the deck has the slide of an id, or -1. */
const slideRef = (deck: DeckModel, id: string): number => deck.slides.findIndex((s) => s.id === id);

/** A carried part's closure written into the package; its XML with the relationship ids of
 *  the part it now sits in. */
function writeCarried(c: SlideCtx, cp: CarriedPart, written = new Map<object, string>()): string {
  const ids = new Map<string, string>();
  const dropped = new Set<string>();
  for (const rel of cp.rels) {
    const id = relateCarried(c, c.part, rel, written, null);
    if (id === null) dropped.add(rel.id);
    else ids.set(rel.id, id);
  }
  // A SmartArt graphic's data names its drawing by an id of this slide's relationships (a
  // plain `relId`, outside the relationships namespace): its copy here names the new one.
  for (const rel of cp.rels) {
    if (rel.type !== REL.diagramData || !("part" in rel.target)) continue;
    const name = written.get(rel.target.part);
    const part = name ? c.pkg.parts.get(name) : undefined;
    if (!part) continue;
    const xml = typeof part.data === "string" ? part.data : new TextDecoder().decode(part.data);
    const next = renumberDrawingRef(xml, ids);
    if (next !== xml) part.data = next;
  }
  return renumber(dropLinks(cp.xml, dropped), ids);
}

/** A diagram data part's `relId` on its `dataModelExt` renamed by `ids`. */
export function renumberDrawingRef(xml: string, ids: ReadonlyMap<string, string>): string {
  return xml.replace(/(<(?:[\w.-]+:)?dataModelExt\b[^>]*?\srelId\s*=\s*)(["'])([^"']*)\2/g, (m, head: string, q: string, v: string) => (ids.has(v) ? `${head}${q}${ids.get(v)}${q}` : m));
}

/** A carried relationship written from the part `from`: its id there, or null for a link to
 *  a slide the deck does not have (left out). */
function relateCarried(c: SlideCtx, from: string, rel: CarriedRel, written: Map<object, string>, keepId: string | null): string | null {
  const pkg = c.pkg;
  let target: string;
  let external = false;
  if ("external" in rel.target) {
    target = rel.target.external;
    external = true;
  } else if ("slide" in rel.target) {
    const at = slideRef(c.deck, rel.target.slide);
    if (at < 0) return null;
    target = slidePart(at);
  } else {
    const f = rel.target.part;
    let name = written.get(f);
    if (!name) {
      const base = (f.name.split("/").pop() ?? "part").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_-]+/g, "") || "part";
      const ext = (f.name.match(/\.([A-Za-z0-9]{1,8})$/)?.[1] ?? "bin").toLowerCase();
      const folder = f.name.includes("/") ? f.name.slice(0, f.name.lastIndexOf("/")).replace(/[^A-Za-z0-9_/-]+/g, "") || "ppt/carried" : "ppt/carried";
      name = pkg.freeName(folder.startsWith("ppt/") ? folder : `ppt/${folder}`, base.replace(/\d+$/, ""), ext);
      pkg.add(name, f.contentType, f.data);
      written.set(f, name);
      // The part's own relationships keep their ids: its XML uses them.
      for (const r of f.rels) relateCarried(c, name, r, written, r.id);
    }
    target = name;
  }
  if (keepId) {
    pkg.relateAs(from, keepId, rel.type, target, external);
    return keepId;
  }
  return pkg.relate(from, rel.type, target, external);
}

/** Relationship ids in an element's XML renamed: every attribute in the relationships
 *  namespace whose value is an old id. */
export function renumber(xml: string, ids: ReadonlyMap<string, string>): string {
  if (!ids.size) return xml;
  const prefixes = [...xml.matchAll(/xmlns:([\w.-]+)="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships"/g)].map((m) => m[1]!);
  if (!prefixes.length) return xml;
  const re = new RegExp(`(\\s(?:${prefixes.map((p) => p.replace(/[.-]/g, "\\$&")).join("|")}):[\\w.-]+\\s*=\\s*)(["'])([^"']*)\\2`, "g");
  return xml.replace(re, (m, head: string, q: string, v: string) => (ids.has(v) ? `${head}${q}${ids.get(v)}${q}` : m));
}

// ---- items ----

function nv(c: SlideCtx, item: string, tag: "p:cNvSpPr" | "p:cNvPicPr" | "p:cNvCxnSpPr" | "p:cNvGraphicFramePr", inner = "", descr?: string, ph?: string): string {
  const id = c.nextId++;
  c.shapes.push({ item, shape: id });
  const d = descr !== undefined ? ` descr="${esc(descr)}"` : "";
  return `<p:cNvPr id="${id}" name="${esc(shapeName(c.slideId, item))}"${d}/><${tag}${inner ? `>${inner}</${tag}>` : "/>"}<p:nvPr>${ph ?? ""}</p:nvPr>`;
}

/** A text body's insets: none at the sides, and the text moved down (or up) inside its box
 *  so its first baseline sits where the deck draws it (see fonts.ts). Top and bottom move
 *  together, so the box's text area keeps its height under any anchor. */
function insetsAttrs(s: Partial<TextStyle> | undefined, brand: BrandModel, offset = 0): string {
  const shift = pxToEmu(textShift(s, brand) + offset);
  return `lIns="0" tIns="${shift}" rIns="0" bIns="${-shift}"`;
}

function textBodyXml(paras: readonly Paragraph[], levels: ReadonlyArray<Partial<TextStyle> | undefined>, base: (l: number) => number, c: SlideCtx, bodyPr: string): string {
  return `<p:txBody>${bodyPr}${listStyleXml(levels, c.deck.brand)}${paragraphsXml(paras, base, textCtx(c))}</p:txBody>`;
}

/** The format's presets for the free layer's shapes beyond the rectangle and the ellipse. */
const PRESET: Partial<Record<ShapeItem["shape"], string>> = { "right-arrow": "rightArrow", "left-arrow": "leftArrow", "left-brace": "leftBrace", "right-brace": "rightBrace" };

/** A carried part's XML on this slide: its shapes take fresh ids, the first one the item's. */
function carriedXml(c: SlideCtx, id: string, part: CarriedPart): string {
  let first = true;
  return writeCarried(c, part).replace(/(<(?:[\w.-]+:)?cNvPr\b[^>]*?\sid\s*=\s*)(["'])\d+\2/g, (_m, head: string, q: string) => {
    const n = c.nextId++;
    if (first) c.shapes.push({ item: id, shape: n });
    first = false;
    return `${head}${q}${n}${q}`;
  });
}

function itemXml(c: SlideCtx, it: Item): string {
  const brand = c.deck.brand;
  // An item still as the import made it goes out as the element it came from; a group's
  // later members are in their first member's.
  if (it.kind !== "carried" && it.sourceOf) return "";
  if (it.kind !== "carried" && it.source) return carriedXml(c, it.id, it.source);
  switch (it.kind) {
    case "text":
      return (
        `<p:sp><p:nvSpPr>${nv(c, it.id, "p:cNvSpPr", "", undefined)}</p:nvSpPr>`.replace("<p:cNvSpPr/>", '<p:cNvSpPr txBox="1"/>') +
        `<p:spPr>${xfrmXml(it.frame, "a:xfrm", it.rotate)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
        textBodyXml(it.paragraphs, [it.style], () => it.style.size, c, `<a:bodyPr wrap="square" ${insetsAttrs(it.style, brand)} anchor="t"><a:spAutoFit/></a:bodyPr>`) +
        "</p:sp>"
      );
    case "picture": {
      const rid = mediaRel(c, it.picture);
      const crop = it.crop ? `<a:srcRect l="${it.crop.l}" t="${it.crop.t}" r="${it.crop.r}" b="${it.crop.b}"/>` : "";
      return (
        `<p:pic><p:nvPicPr>${nv(c, it.id, "p:cNvPicPr", '<a:picLocks noChangeAspect="1"/>', it.alt)}</p:nvPicPr>` +
        `<p:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
        `<p:spPr>${xfrmXml(it.frame, "a:xfrm", it.rotate)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
      );
    }
    case "shape": {
      const ln = (end: boolean) => `<a:ln w="${pxToEmu(it.weight)}"${end ? ' cap="rnd"' : ""}>${fillXml(it.stroke, brand)}${it.shape === "arrow" ? '<a:tailEnd type="triangle" w="med" len="med"/>' : ""}</a:ln>`;
      if (it.shape === "line" || it.shape === "arrow") {
        return `<p:cxnSp><p:nvCxnSpPr>${nv(c, it.id, "p:cNvCxnSpPr")}</p:nvCxnSpPr><p:spPr>${xfrmXml(it.frame)}<a:prstGeom prst="line"><a:avLst/></a:prstGeom>${ln(true)}</p:spPr></p:cxnSp>`;
      }
      const side = Math.min(Math.abs(it.frame.w), Math.abs(it.frame.h));
      const preset = PRESET[it.shape];
      const geom = preset
        ? `<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>`
        : it.shape === "ellipse"
          ? '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>'
          : it.radius > 0 && side > 0
            ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${Math.min(50000, Math.round((pxToEmu(it.radius) / side) * 100000))}"/></a:avLst></a:prstGeom>`
            : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
      // Words inside, centred top to bottom at the format's own insets for a shape.
      const t = it.text;
      const body = t ? textBodyXml(t.paragraphs, [t.style], () => t.style.size, c, '<a:bodyPr rtlCol="0" anchor="ctr"><a:noAutofit/></a:bodyPr>') : '<p:txBody><a:bodyPr rtlCol="0" anchor="ctr"/><a:lstStyle/><a:p/></p:txBody>';
      return `<p:sp><p:nvSpPr>${nv(c, it.id, "p:cNvSpPr")}</p:nvSpPr><p:spPr>${xfrmXml(it.frame, "a:xfrm", it.rotate)}${geom}${fillXml(it.fill, brand)}${ln(false)}</p:spPr>${body}</p:sp>`;
    }
    case "chart":
      return chartFrameXml(c, it.id, it.frame, it.chart, undefined, it.rotate);
    case "table":
      return `<p:graphicFrame><p:nvGraphicFramePr>${nv(c, it.id, "p:cNvGraphicFramePr", '<a:graphicFrameLocks noGrp="1"/>')}</p:nvGraphicFramePr>${xfrmXml(it.frame, "p:xfrm", it.rotate)}${tableGraphicXml(it.table, textCtx(c))}</p:graphicFrame>`;
    case "carried":
      if (it.part) return carriedXml(c, it.id, it.part);
      if (!it.picture) return "";
      return itemXml(c, { kind: "picture", id: it.id, frame: it.frame, picture: it.picture, alt: it.why });
  }
}

function chartFrameXml(c: SlideCtx, item: string, frame: Rect, chart: ChartModel, ph?: string, rotate?: number): string {
  const rid = chartRel(c, chart);
  return (
    `<p:graphicFrame><p:nvGraphicFramePr>${nv(c, item, "p:cNvGraphicFramePr", ph ? '<a:graphicFrameLocks noGrp="1"/>' : "", undefined, ph)}</p:nvGraphicFramePr>${xfrmXml(frame, "p:xfrm", rotate)}` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

// ---- placeholders ----

const phXml = (p: PlaceholderModel): string => (p.type === "title" || p.type === "ctrTitle" ? `<p:ph type="${p.type}"/>` : `<p:ph type="${p.type}" idx="${p.idx}"/>`);

function layoutPlaceholderXml(p: PlaceholderModel, id: number, brand: BrandModel, styled = true): string {
  const prompt = p.prompt ? `<a:r><a:rPr lang="en-US"/><a:t>${esc(p.prompt)}</a:t></a:r>` : "";
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(p.part)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${phXml(p)}</p:nvPr></p:nvSpPr>` +
    `<p:spPr>${xfrmXml(p.frame)}</p:spPr>` +
    `<p:txBody><a:bodyPr ${insetsAttrs(p.levels[0], brand)} anchor="${p.anchor ?? "t"}"><a:noAutofit/></a:bodyPr>${styled ? listStyleXml(p.levels, brand) : "<a:lstStyle/>"}<a:p>${prompt}</a:p></p:txBody></p:sp>`
  );
}

function partXml(c: SlideCtx, layout: LayoutModel, v: PartValue): string {
  const p = layout.placeholders.find((x) => x.part === v.part);
  if (!p) throw new Error(`the layout ${layout.name} has no part ${v.part}`);
  const content = v.content;
  const frame = v.frame ? xfrmXml(v.frame) : "";
  if ("chart" in content) return chartFrameXml(c, v.part, v.frame ?? p.frame, content.chart, phXml(p));
  if ("picture" in content) {
    const rid = mediaRel(c, content.picture);
    return `<p:pic><p:nvPicPr>${nv(c, v.part, "p:cNvPicPr", '<a:picLocks noGrp="1" noChangeAspect="1"/>', content.alt, phXml(p))}</p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${frame}</p:spPr></p:pic>`;
  }
  const base = levelSize(p.levels, c.deck.brand.typeScale.body);
  const sized = (l: number) => (l === 0 && v.style?.size !== undefined ? v.style.size : base(l));
  // Line height and letter spacing are written in points, worked out from the size: a slide
  // that states another size states them again for it, or they stay those of the layout's.
  const own = p.levels[0];
  const style = v.style?.size !== undefined && v.style.size !== own.size ? { ...(own.lineHeight ? { lineHeight: own.lineHeight } : {}), ...(own.tracking ? { tracking: own.tracking } : {}), ...v.style } : v.style;
  return (
    `<p:sp><p:nvSpPr>${nv(c, v.part, "p:cNvSpPr", '<a:spLocks noGrp="1"/>', undefined, phXml(p))}</p:nvSpPr><p:spPr>${frame}</p:spPr>` +
    // The slide states its own insets when its text moves: another size, or a shift of the
    // layout's centred column (the part's place itself stays the layout's).
    textBodyXml(content.paragraphs, style ? [style] : [], sized, c, style !== v.style || v.offset ? `<a:bodyPr ${insetsAttrs({ ...own, ...style }, c.deck.brand, v.offset ?? 0)}/>` : "<a:bodyPr/>") +
    "</p:sp>"
  );
}

// ---- backgrounds ----

function bgXml(c: SlideCtx, b: Background): string {
  if (b.picture) return `<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="${mediaRel(c, b.picture)}"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
  if (b.color) return `<p:bg><p:bgPr>${fillXml(b.color, c.deck.brand)}<a:effectLst/></p:bgPr></p:bg>`;
  return "";
}

// ---- the deck ----

const MASTER_ID = 2147483648;

/** Write a deck model as a .pptx. `states`: the recorded state of the slides named, in
 *  place of the one computed from their model (a drawn slide records what a reader reads
 *  back of it, since its items go out as elements written as they are). */
export function writePptx(deck: DeckModel, opts: { states?: ReadonlyMap<string, ReadonlyMap<string, string>> } = {}): Written {
  const pkg = new PackageWriter();
  const brand = deck.brand;
  const scheme = schemeOf(brand);
  const media = new Map<string, string>();
  const report: WriteReport = { slides: [] };

  pkg.add("ppt/presentation.xml", CT.presentation, "");
  pkg.relate("", REL.officeDocument, "ppt/presentation.xml");
  pkg.add("docProps/core.xml", CT.coreProps, `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(deck.title)}</dc:title><dc:creator>liebstoeckel</dc:creator></cp:coreProperties>`);
  pkg.relate("", REL.coreProps, "docProps/core.xml");
  pkg.add("docProps/app.xml", CT.extendedProps, `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>liebstoeckel</Application><Slides>${deck.slides.length}</Slides></Properties>`);
  pkg.relate("", REL.extendedProps, "docProps/app.xml");

  // The theme and the master.
  pkg.add("ppt/theme/theme1.xml", CT.theme, themeXml(brand));
  const master = "ppt/slideMasters/slideMaster1.xml";
  pkg.add(master, CT.slideMaster, "");
  const masterRel = pkg.relate("ppt/presentation.xml", REL.slideMaster, master);
  const masterCtx: SlideCtx = { pkg, deck, slideId: "", part: master, nextId: 2, media, shapes: [] };

  // Layouts: every layout the model has, then the blank one free slides use, and the
  // title-only one when a walked slide has a title (its title placeholder at the master's).
  const ts = brand.typeScale;
  const titleStyle: TextStyle = { size: ts.title, font: "heading", bold: true, color: { tone: "text" } };
  const masterTitle: PlaceholderModel = { part: "title", type: "title", idx: 0, frame: { x: pxToEmu(96), y: pxToEmu(64), w: pxToEmu(1088), h: pxToEmu(120) }, levels: [titleStyle] };
  const titled = deck.slides.some((s) => s.carried?.walked && s.carried.titled);
  const layouts: LayoutModel[] = [
    ...deck.layouts.filter((l) => l.name !== BLANK_LAYOUT && l.name !== TITLE_ONLY_LAYOUT),
    { name: BLANK_LAYOUT, type: "blank", placeholders: [] },
    ...(titled ? [{ name: TITLE_ONLY_LAYOUT, type: "titleOnly", placeholders: [masterTitle] } satisfies LayoutModel] : []),
  ];
  const layoutPart = new Map<string, string>();
  const layoutIds: string[] = [];
  layouts.forEach((l, i) => {
    const part = `ppt/slideLayouts/slideLayout${i + 1}.xml`;
    const layoutCtx: SlideCtx = { pkg, deck, slideId: `layout.${l.name}`, part, nextId: 2 + l.placeholders.length, media, shapes: [] };
    const drawn = (l.graphics ?? []).map((g) => itemXml(layoutCtx, g)).join("");
    const sps = drawn + l.placeholders.map((p, k) => layoutPlaceholderXml(p, k + 2, brand)).join("");
    pkg.add(part, CT.slideLayout, `${XML_HEAD}<p:sldLayout ${NS_PML} type="${l.type}" preserve="1"><p:cSld name="${esc(l.name)}"><p:spTree>${GRP}${sps}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    pkg.relate(part, REL.slideMaster, master);
    layoutIds.push(`<p:sldLayoutId id="${MASTER_ID + 1 + i}" r:id="${pkg.relate(master, REL.slideLayout, part)}"/>`);
    layoutPart.set(l.name, part);
  });
  pkg.relate(master, REL.theme, "ppt/theme/theme1.xml");

  const bodyStyle: TextStyle = { size: ts.body, font: "body", color: { tone: "text" } };
  const detailStyle: TextStyle = { size: ts.detail, font: "body", color: { tone: "muted" } };
  const masterBody: PlaceholderModel = { part: "body", type: "body", idx: 1, frame: { x: pxToEmu(96), y: pxToEmu(200), w: pxToEmu(1088), h: pxToEmu(440) }, levels: [bodyStyle, detailStyle] };
  const backdrop = bgXml(masterCtx, { color: deck.backdrop.color, picture: deck.backdrop.picture }) || bgXml(masterCtx, { color: { rgb: brand.bg } });
  pkg.parts.get(master)!.data =
    `${XML_HEAD}<p:sldMaster ${NS_PML}><p:cSld name="${esc(brand.name)}">${backdrop}<p:spTree>${GRP}${[masterTitle, masterBody].map((p, k) => layoutPlaceholderXml(p, k + 2, brand, false)).join("")}</p:spTree></p:cSld>` +
    `<p:clrMap ${clrMapAttrs(scheme.dark)}/><p:sldLayoutIdLst>${layoutIds.join("")}</p:sldLayoutIdLst>` +
    `<p:txStyles><p:titleStyle>${levelXml(0, { ...titleStyle, bullet: false }, brand, true)}</p:titleStyle><p:bodyStyle>${levelXml(0, { ...bodyStyle, bullet: false }, brand, true)}${levelXml(1, { ...detailStyle, bullet: false }, brand, true)}</p:bodyStyle><p:otherStyle>${levelXml(0, bodyStyle, brand, true)}</p:otherStyle></p:txStyles></p:sldMaster>`;

  // The notes master, on a plain theme of its own.
  const notesMaster = "ppt/notesMasters/notesMaster1.xml";
  pkg.add("ppt/theme/theme2.xml", CT.theme, notesThemeXml(brand));
  pkg.add(
    notesMaster,
    CT.notesMaster,
    `${XML_HEAD}<p:notesMaster ${NS_PML}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GRP}` +
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr>${xfrmXml({ x: 381000, y: 685800, w: 6096000, h: 3429000 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr></p:sp>` +
      `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrmXml({ x: 685800, y: 4343400, w: 5486400, h: 4114800 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>` +
      `</p:spTree></p:cSld><p:clrMap ${clrMapAttrs(false)}/><p:notesStyle>${levelXml(0, { size: 16, font: "body", color: { rgb: "000000" } }, { ...brand, bg: "FFFFFF" })}</p:notesStyle></p:notesMaster>`,
  );
  pkg.relate(notesMaster, REL.theme, "ppt/theme/theme2.xml");
  const notesMasterRel = pkg.relate("ppt/presentation.xml", REL.notesMaster, notesMaster);

  pkg.add("ppt/presProps.xml", CT.presProps, `${XML_HEAD}<p:presentationPr ${NS_PML}/>`);
  pkg.relate("ppt/presentation.xml", REL.presProps, "ppt/presProps.xml");
  pkg.add("ppt/viewProps.xml", CT.viewProps, `${XML_HEAD}<p:viewPr ${NS_PML}><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`);
  pkg.relate("ppt/presentation.xml", REL.viewProps, "ppt/viewProps.xml");
  // The default table style is named by its identifier, never copied.
  // A file's own styles that kept or carried tables name go back in as the file had them.
  const ownStyles = (deck.tableStyles ?? []).slice(0, TABLE_STYLES_MAX.count).flatMap((x) => tableStyleXml(x) ?? []);
  pkg.add("ppt/tableStyles.xml", CT.tableStyles, `${XML_HEAD}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"${ownStyles.length ? `>${ownStyles.join("")}</a:tblStyleLst>` : "/>"}`);
  pkg.relate("ppt/presentation.xml", REL.tableStyles, "ppt/tableStyles.xml");

  // Slides.
  const byLayout = new Map(layouts.map((l) => [l.name, l]));
  const sldIds: string[] = [];
  const manifestSlides: string[] = [];
  deck.slides.forEach((s, i) => {
    const part = slidePart(i);
    const sldId = 256 + i;
    pkg.add(part, CT.slide, "");
    const c: SlideCtx = { pkg, deck, part, nextId: 2, media, shapes: [], slideId: s.id };
    const layoutName = s.layout && byLayout.has(s.layout) && !s.carried ? s.layout : s.carried?.walked && s.carried.titled ? TITLE_ONLY_LAYOUT : BLANK_LAYOUT;
    if (s.layout && !byLayout.has(s.layout)) throw new Error(`the slide ${s.id} uses the layout ${s.layout}, which the deck does not have`);
    pkg.relate(part, REL.slideLayout, layoutPart.get(layoutName)!);
    const layout = byLayout.get(layoutName)!;

    let body = "";
    // Items with a step, by the shape they became, in drawing order.
    const builds: Build[] = [];
    const put = (it: Item): string => {
      const at = c.shapes.length;
      const xml = itemXml(c, it);
      if (it.reveal && c.shapes.length > at) builds.push({ spid: c.shapes[at]!.shape, step: it.reveal, element: /^<p:sp\b/.test(xml) ? "sp" : /^<p:graphicFrame\b/.test(xml) ? "graphicFrame" : "other" });
      return xml;
    };
    if (s.carried && !s.carried.walked) {
      if (s.carried.picture) body += itemXml(c, { kind: "picture", id: "carried", frame: { x: 0, y: 0, w: CANVAS_EMU.w, h: CANVAS_EMU.h }, picture: s.carried.picture, alt: s.carried.alt ?? s.carried.why });
    } else {
      // Items behind go under the parts, the rest in front, each group in list order.
      for (const it of s.items) if (it.behind) body += put(it);
      for (const v of s.parts) body += partXml(c, layout, v);
      for (const it of s.items) if (!it.behind) body += put(it);
      // The slide's own slide-number field, in front, as it came.
      if (s.slideXml?.number) body += itemXml(c, { kind: "carried", id: "slide-number", frame: { x: 0, y: 0, w: 0, h: 0 }, picture: null, why: "", part: s.slideXml.number });
    }
    const bg = s.slideXml?.bg ? writeCarried(c, s.slideXml.bg) : s.background ? bgXml(c, s.background) : "";
    const tags = `ppt/tags/tag${i + 1}.xml`;
    pkg.add(tags, CT.tags, `${XML_HEAD}<p:tagLst ${NS_PML}><p:tag name="${SLIDE_TAG}" val="${esc(s.id)}"/><p:tag name="${DECK_TAG}" val="${esc(deck.id)}"/></p:tagLst>`);
    const tagRel = pkg.relate(part, REL.tags, tags);
    // A transition or animations kept from another application's file go back as they came;
    // the deck's own steps, when it has any, are its animations.
    const transition = s.slideXml?.transition ? writeCarried(c, s.slideXml.transition) : transitionXml(s.transition);
    const timing = builds.length ? timingXml(builds) : s.slideXml?.timing ? resolveTimingRefs(writeCarried(c, s.slideXml.timing), c.shapes) : "";
    pkg.parts.get(part)!.data =
      `${XML_HEAD}<p:sld ${NS_PML}${s.hidden ? ' show="0"' : ""}><p:cSld name="${esc(slideName(s.id))}">${bg}<p:spTree>${GRP}${body}</p:spTree><p:custDataLst><p:tags r:id="${tagRel}"/></p:custDataLst></p:cSld>` +
      `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${transition}${timing}</p:sld>`;

    // Notes, always: the notes page is where a presenter looks for them.
    const notes = `ppt/notesSlides/notesSlide${i + 1}.xml`;
    const paras = s.notes ? s.notes.split("\n").map((line) => `<a:p>${line ? `<a:r><a:rPr lang="en-US"/><a:t>${esc(line)}</a:t></a:r>` : ""}</a:p>`).join("") : "<a:p/>";
    pkg.add(
      notes,
      CT.notesSlide,
      `${XML_HEAD}<p:notes ${NS_PML}><p:cSld><p:spTree>${GRP}` +
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>` +
        `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp>` +
        `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`,
    );
    pkg.relate(notes, REL.notesMaster, notesMaster);
    pkg.relate(notes, REL.slide, part);
    pkg.relate(part, REL.notesSlide, notes);

    sldIds.push(`<p:sldId id="${sldId}" r:id="${pkg.relate("ppt/presentation.xml", REL.slide, part)}"/>`);
    const walk = s.carried?.walked ? ' walk="1"' : "";
    const carried = s.carried?.source
      ? `<lst:carried${walk} why="${esc(s.carried.why)}" file="${esc(s.carried.source.file)}" sha256="${s.carried.source.sha256}">${esc(s.carried.source.text)}${s.carried.walked && s.carried.trace ? traceXml(s.carried.trace) : ""}</lst:carried>`
      : s.carried
        ? `<lst:carried${walk} why="${esc(s.carried.why)}"/>`
        : "";
    manifestSlides.push(
      `<lst:slide id="${esc(s.id)}" sldId="${sldId}" layout="${esc(s.layout ?? "")}" hidden="${s.hidden ? 1 : 0}">${c.shapes.map((x) => `<lst:item id="${esc(x.item)}" shape="${x.shape}"/>`).join("")}${carried}${[...(opts.states?.get(s.id) ?? slideState(s))].map(([k, h]) => `<lst:state key="${esc(k)}" hash="${h}"/>`).join("")}</lst:slide>`,
    );
    report.slides.push({ id: s.id, part, sldId, layout: s.carried ? null : s.layout, ...(s.carried ? { carried: s.carried.why } : {}) });
  });

  // Sections: the extension list, and the manifest.
  const idOf = new Map(deck.slides.map((s, i) => [s.id, 256 + i]));
  const sections = deck.sections.length
    ? `<p:extLst><p:ext uri="${SECTIONS_EXT}"><p14:sectionLst xmlns:p14="${P14}">${deck.sections
        .map((sec, k) => `<p14:section name="${esc(sec.name)}" id="${guid(`${deck.id}/section/${k}/${sec.name}`)}"><p14:sldIdLst>${sec.slides.filter((id) => idOf.has(id)).map((id) => `<p14:sldId id="${idOf.get(id)}"/>`).join("")}</p14:sldIdLst></p14:section>`)
        .join("")}</p14:sectionLst></p:ext></p:extLst>`
    : "";
  pkg.parts.get("ppt/presentation.xml")!.data =
    `${XML_HEAD}<p:presentation ${NS_PML} saveSubsetFonts="1">` +
    `<p:sldMasterIdLst><p:sldMasterId id="${MASTER_ID}" r:id="${masterRel}"/></p:sldMasterIdLst>` +
    `<p:notesMasterIdLst><p:notesMasterId r:id="${notesMasterRel}"/></p:notesMasterIdLst>` +
    `<p:sldIdLst>${sldIds.join("")}</p:sldIdLst>` +
    `<p:sldSz cx="${CANVAS_EMU.w}" cy="${CANVAS_EMU.h}"/><p:notesSz cx="${NOTES_EMU.w}" cy="${NOTES_EMU.h}"/>` +
    `<p:defaultTextStyle>${levelXml(0, { ...bodyStyle, bullet: false }, brand, true)}</p:defaultTextStyle>${sections}</p:presentation>`;

  // The manifest, a custom XML part of the presentation.
  const tones = Object.entries(brand.tones).map(([t, v]) => `<lst:tone name="${esc(t)}" rgb="${esc(v)}"/>`).join("");
  const manifest =
    `${XML_HEAD}<lst:deck xmlns:lst="${MANIFEST_NS}" version="1" id="${esc(deck.id)}" title="${esc(deck.title)}">` +
    `<lst:brand name="${esc(brand.name)}" bg="${esc(brand.bg)}" surface="${esc(brand.surface)}" mono="${esc(brand.fonts.mono)}" kicker="${ts.kicker}">${tones}</lst:brand>` +
    manifestSlides.join("") +
    deck.sections.map((sec) => `<lst:section name="${esc(sec.name)}">${sec.slides.map((id) => `<lst:in slide="${esc(id)}"/>`).join("")}</lst:section>`).join("") +
    "</lst:deck>";
  pkg.add("customXml/item1.xml", CT.xml, manifest);
  pkg.add("customXml/itemProps1.xml", CT.customXmlProps, `${XML_HEAD}<ds:datastoreItem ds:itemID="${guid(`${deck.id}/manifest`)}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${MANIFEST_NS}"/></ds:schemaRefs></ds:datastoreItem>`);
  pkg.relate("customXml/item1.xml", REL.customXmlProps, "customXml/itemProps1.xml");
  pkg.relate("ppt/presentation.xml", REL.customXml, "customXml/item1.xml");

  return { bytes: pkg.toZip(), report };
}

