// The Open Packaging Conventions as both sides need them: relationship types, content
// types, and resolving a relationship's target to a part name. Written from ECMA-376
// Part 2 (Open Packaging Conventions) and Part 1 (the PresentationML and DrawingML part
// types).

const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** Relationship types, by short name. */
export const REL = {
  officeDocument: `${R}/officeDocument`,
  coreProps: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  extendedProps: `${R}/extended-properties`,
  slide: `${R}/slide`,
  slideLayout: `${R}/slideLayout`,
  slideMaster: `${R}/slideMaster`,
  notesMaster: `${R}/notesMaster`,
  notesSlide: `${R}/notesSlide`,
  theme: `${R}/theme`,
  presProps: `${R}/presProps`,
  viewProps: `${R}/viewProps`,
  tableStyles: `${R}/tableStyles`,
  tags: `${R}/tags`,
  chart: `${R}/chart`,
  package: `${R}/package`,
  image: `${R}/image`,
  hyperlink: `${R}/hyperlink`,
  customXml: `${R}/customXml`,
  customXmlProps: `${R}/customXmlProps`,
  diagramData: `${R}/diagramData`,
} as const;

const PML = "application/vnd.openxmlformats-officedocument.presentationml";

/** Content types, by short name. */
export const CT = {
  rels: "application/vnd.openxmlformats-package.relationships+xml",
  xml: "application/xml",
  presentation: `${PML}.presentation.main+xml`,
  slide: `${PML}.slide+xml`,
  slideLayout: `${PML}.slideLayout+xml`,
  slideMaster: `${PML}.slideMaster+xml`,
  notesMaster: `${PML}.notesMaster+xml`,
  notesSlide: `${PML}.notesSlide+xml`,
  presProps: `${PML}.presProps+xml`,
  viewProps: `${PML}.viewProps+xml`,
  tableStyles: `${PML}.tableStyles+xml`,
  tags: `${PML}.tags+xml`,
  theme: "application/vnd.openxmlformats-officedocument.theme+xml",
  chart: "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  coreProps: "application/vnd.openxmlformats-package.core-properties+xml",
  extendedProps: "application/vnd.openxmlformats-officedocument.extended-properties+xml",
  customXmlProps: "application/vnd.openxmlformats-officedocument.customXmlProperties+xml",
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
} as const;

/** Content types a reader refuses outright: macros, ActiveX controls and macro-enabled
 *  main parts (a .pptm or .ppsm renamed .pptx). */
export function refusedContentType(ct: string): boolean {
  return /macroEnabled|vbaProject|vbaData|activeX|ms-office\.vba|\.macro/i.test(ct);
}

/** The folder of a part name (`ppt/slides/slide1.xml` -> `ppt/slides`). */
export const folderOf = (part: string): string => part.slice(0, Math.max(0, part.lastIndexOf("/")));

/** A relationship's target, relative to the part that holds it, as a part name; null when it
 *  would leave the package, names no part a reader may use, or is not a plain path. */
export function resolveTarget(from: string, target: string): string | null {
  let t: string;
  try {
    t = decodeURIComponent(target);
  } catch {
    return null;
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(t) || t.startsWith("//") || /[\\\0#?]/.test(t)) return null;
  const segs = t.startsWith("/") ? [] : folderOf(from).split("/").filter(Boolean);
  for (const s of (t.startsWith("/") ? t.slice(1) : t).split("/")) {
    if (s === "" || s === ".") continue;
    if (s === "..") {
      if (!segs.length) return null;
      segs.pop();
    } else segs.push(s);
  }
  return segs.length ? segs.join("/") : null;
}

/** A target written relative to the part that holds the relationship. */
export function relativeTarget(from: string, to: string): string {
  const a = folderOf(from).split("/").filter(Boolean);
  const b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

/** Where a part's relationships live (`ppt/slides/_rels/slide1.xml.rels`). */
export function relsPartOf(part: string): string {
  const f = folderOf(part);
  const base = part.slice(part.lastIndexOf("/") + 1);
  return `${f ? `${f}/` : ""}_rels/${base}.rels`;
}

/** A relationship type's last segment (`slide`, `image`), the same under the transitional
 *  and the strict namespace. */
export const relKind = (type: string): string => type.slice(type.lastIndexOf("/") + 1);

/** Relationships to the presentation's own structure: a carried element never takes their
 *  targets along (a slide link would pull in the slide, its layout and the master, which
 *  point at each other). A link to a slide is kept as a link to that slide of the deck; the
 *  others are left out. */
export const STRUCTURE_RELS: ReadonlySet<string> = new Set(["officeDocument", "slide", "slideLayout", "slideMaster", "notesSlide", "notesMaster", "handoutMaster", "theme", "presProps", "viewProps", "tableStyles"]);

/** An element's XML without its hyperlinks (`a:hlinkClick`, `a:hlinkHover`,
 *  `a:hlinkMouseOver`) whose relationship id is one of `ids`: a link left out goes whole,
 *  so the XML names no relationship its part does not have. */
export function dropLinks(xml: string, ids: ReadonlySet<string>): string {
  if (!ids.size) return xml;
  return xml.replace(/<((?:[\w.-]+:)?hlink(?:Click|Hover|MouseOver))\b([^>]*?)(?:\/>|>[\s\S]*?<\/\1\s*>)/g, (m, _tag: string, attrs: string) => {
    const id = /\s[\w.-]+:id\s*=\s*(["'])([^"']*)\1/.exec(attrs)?.[2];
    return id !== undefined && ids.has(id) ? "" : m;
  });
}
