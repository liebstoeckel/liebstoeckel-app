// Walk nodes as the slide's items: each top-level node one item, written as DrawingML
// (ECMA-376 Part 1, 19 and 20) and handed to the package's writer as an element it writes
// back as it is, with the parts it reaches (a picture's PNG, a link). The writer gives each
// element fresh shape ids and its pictures fresh part names, and lists the first shape of
// each item in the manifest under the item's id.
//
// Text keeps the browser's line breaks (a soft break where the slide wrapped) and does not
// wrap by itself (`wrap="none"`), so the other application never wraps a line the slide did
// not; its box is a little wider than the browser's lines, for the selection. Colours within
// a small distance of the brand's tones are written as them (a theme colour where the tone
// has a slot in the theme's colour scheme), so the file follows its theme; the slide's title
// is the title placeholder (see structure.ts).

import type { BrandModel, CarriedPart, CarriedRel, Color } from "../model";
import { colorXml } from "../colors";
import { pxToEmu, pxToSz } from "../emu";
import { shapeName } from "../ids";
import { REL } from "../opc";
import { esc } from "../xml";
import { baselineShift } from "../fonts";
import { parseColor } from "./css";
import { matchColor, matchTone } from "./structure";
import { PITCH_FAMILY, type Generic } from "./font";
import type { Box, Paint, WalkNode, WalkParagraph, WalkRun, WalkShape, WalkText } from "./types";

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

/** One item of a walked slide: its id and the element that draws it. */
export interface WalkItem {
  id: string;
  frame: { x: number; y: number; w: number; h: number };
  part: CarriedPart;
}

interface Out {
  slide: string;
  brand: BrandModel;
  rels: CarriedRel[];
  pictures: Map<WalkNode, Uint8Array>;
}

const LETTER = { text: "t", shape: "s", picture: "p", group: "g" } as const;

/** Extra width a text box gets beyond the browser's line, so no line wraps earlier there. */
export const textSlack = (w: number): number => Math.max(4, Math.round(w * 0.03 * 100) / 100);

function rect(b: Box): Box {
  return { x: pxToEmu(b.x), y: pxToEmu(b.y), w: Math.max(1, pxToEmu(b.w)), h: Math.max(1, pxToEmu(b.h)) };
}
const xfrm = (b: Box, tag = "a:xfrm") => {
  const r = rect(b);
  return `<${tag}><a:off x="${r.x}" y="${r.y}"/><a:ext cx="${r.w}" cy="${r.h}"/></${tag}>`;
};

/** A colour as the brand tone it is within the tolerance (a theme colour where the tone has
 *  a slot), else as itself. */
function color(hex: string, alpha: number, brand: BrandModel): string {
  const m = matchTone(hex.replace(/^#/, ""), brand);
  if (m.kind === "slot") {
    const a = alpha < 1 ? `<a:alpha val="${Math.round(Math.max(0, alpha) * 100000)}"/>` : "";
    return a ? `<a:schemeClr val="${m.slot}">${a}</a:schemeClr>` : `<a:schemeClr val="${m.slot}"/>`;
  }
  const c = matchColor(m) as Color;
  return colorXml(alpha < 1 ? { ...c, alpha } : c, brand);
}

function paintXml(p: Paint, brand: BrandModel): string {
  switch (p.kind) {
    case "none":
      return "<a:noFill/>";
    case "solid":
      return `<a:solidFill>${color(p.color, p.alpha, brand)}</a:solidFill>`;
    case "linear":
    case "radial": {
      const gs = p.stops.map((s) => `<a:gs pos="${Math.round(s.pos * 100000)}">${color(s.color, s.alpha, brand)}</a:gs>`).join("");
      const how =
        p.kind === "linear"
          ? `<a:lin ang="${Math.round(p.angle * 60000) % 21600000}" scaled="0"/>`
          : `<a:path path="circle"><a:fillToRect l="${Math.round(p.cx * 100000)}" t="${Math.round(p.cy * 100000)}" r="${Math.round((1 - p.cx) * 100000)}" b="${Math.round((1 - p.cy) * 100000)}"/></a:path>`;
      return `<a:gradFill rotWithShape="1"><a:gsLst>${gs}</a:gsLst>${how}</a:gradFill>`;
    }
  }
}

/** A family as the theme's font where it is one (the heading or body face), else by name. */
export function typeface(family: string, brand: BrandModel): string {
  const norm = (f: string) => f.toLowerCase().replace(/["']/g, "").replace(/\s+variable$/, "").trim();
  const f = norm(family);
  if (f === norm(brand.fonts.heading)) return "+mj-lt";
  if (f === norm(brand.fonts.body)) return "+mn-lt";
  if (f === norm(brand.fonts.mono)) return brand.fonts.mono;
  return family.replace(/["']/g, "").trim();
}

/** A font element (`a:latin`, `a:buFont`): the typeface, and for a named face the kind of
 *  face it is (`pitchFamily`), so an application without it substitutes one of that kind. A
 *  theme font (`+mj-lt`) takes the theme's own. */
export function fontXml(tag: string, family: string, generic: Generic | undefined, brand: BrandModel): string {
  const face = typeface(family, brand);
  const pitch = generic && !face.startsWith("+") ? ` pitchFamily="${PITCH_FAMILY[generic]}"` : "";
  return `<${tag} typeface="${esc(face)}"${pitch}/>`;
}

function runPr(r: WalkRun, o: Out, tag = "a:rPr"): string {
  const at = [' lang="en-US"', ` sz="${Math.max(100, pxToSz(r.size))}"`, r.bold ? ' b="1"' : ' b="0"', r.italic ? ' i="1"' : ' i="0"'];
  if (r.underline) at.push(' u="sng"');
  if (r.strike) at.push(' strike="sngStrike"');
  if (r.caps) at.push(' cap="all"');
  if (r.spacing) at.push(` spc="${Math.round(r.spacing * 75)}"`);
  at.push(' kern="100"');
  let inner = `<a:solidFill>${color(r.color, r.alpha, o.brand)}</a:solidFill>${fontXml("a:latin", r.family, r.generic, o.brand)}`;
  if (r.href) {
    const id = `rId${o.rels.length + 1}`;
    o.rels.push({ id, type: REL.hyperlink, target: { external: r.href } });
    inner += `<a:hlinkClick r:id="${id}"/>`;
  }
  return `<${tag}${at.join("")}>${inner}</${tag}>`;
}

function paragraphXml(p: WalkParagraph, t: WalkText, o: Out): string {
  const ln = t.lineHeight > 0 ? `<a:lnSpc><a:spcPts val="${Math.round(t.lineHeight * 75)}"/></a:lnSpc>` : "";
  const bef = `<a:spcBef><a:spcPts val="${Math.round((p.spaceBefore ?? 0) * 75)}"/></a:spcBef>`;
  const b = p.bullet;
  const first = p.runs[0];
  const bullet = b
    ? `<a:buClr>${color(parseColor(b.color)?.hex ?? "000000", 1, o.brand)}</a:buClr>` +
      `<a:buSzPct val="${Math.min(400000, Math.max(25000, Math.round(((b.size / (first?.size ?? b.size)) * 100000) / 1000) * 1000))}"/>` +
      `${fontXml("a:buFont", b.family, b.generic, o.brand)}<a:buChar char="${esc(b.char)}"/>`
    : "<a:buNone/>";
  const marg = b ? ` marL="${pxToEmu(b.marL)}" indent="${pxToEmu(b.indent)}"` : ' marL="0" indent="0"';
  const algn = { l: "l", ctr: "ctr", r: "r", just: "just" }[t.align];
  let body = "";
  for (const r of p.runs) {
    r.text.split("\n").forEach((line, i) => {
      if (i > 0) body += `<a:br>${runPr(r, o)}</a:br>`;
      if (line) body += `<a:r>${runPr(r, o)}<a:t>${esc(line)}</a:t></a:r>`;
    });
  }
  const end = first ? runPr(first, o, "a:endParaRPr") : "";
  return `<a:p><a:pPr${marg} algn="${algn}">${ln}${bef}${bullet}</a:pPr>${body}${end}</a:p>`;
}

/** The text box's frame in the file: the browser's, wider by the slack on the side its
 *  lines grow to. */
export function textFrame(t: WalkText): Box {
  const s = textSlack(t.frame.w);
  const f = { ...t.frame, h: Math.max(t.frame.h, 1) };
  if (t.align === "ctr") return { ...f, x: f.x - s / 2, w: f.w + s };
  if (t.align === "r") return { ...f, x: f.x - s, w: f.w + s };
  return { ...f, w: f.w + s };
}

function textXml(t: WalkText, name: string, o: Out): string {
  const shift = t.lineHeight > 0 ? Math.round(baselineShift(t.size, t.lineHeight / t.size, t.family) * 4) / 4 : 0;
  const ins = pxToEmu(shift);
  // The slide's title is the title placeholder of its layout: its place and look are stated
  // here (the slide's own), the outline and screen readers find it as the title.
  const nv = t.title ? '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr>' : '<p:cNvSpPr txBox="1"/><p:nvPr/>';
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="1" name="${esc(name)}"/>${nv}</p:nvSpPr>` +
    `<p:spPr>${xfrm(textFrame(t))}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="${ins}" rIns="0" bIns="${-ins}" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>` +
    t.paragraphs.map((p) => paragraphXml(p, t, o)).join("") +
    "</p:txBody></p:sp>"
  );
}

function geomXml(s: WalkShape): string {
  const g = s.geom;
  if (g.kind === "rect") return '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
  if (g.kind === "ellipse") return '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>';
  if (g.kind === "roundRect") {
    const side = Math.min(s.frame.w, s.frame.h);
    return `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${Math.min(50000, Math.round((g.radius / side) * 100000))}"/></a:avLst></a:prstGeom>`;
  }
  const r = rect(s.frame);
  const pt = (x: number, y: number) => `<a:pt x="${Math.min(r.w, Math.max(0, pxToEmu(x)))}" y="${Math.min(r.h, Math.max(0, pxToEmu(y)))}"/>`;
  const path = g.cmds
    .map((k) => {
      if (k.op === "Z") return "<a:close/>";
      if (k.op === "M") return `<a:moveTo>${pt(k.p[0]!, k.p[1]!)}</a:moveTo>`;
      if (k.op === "L") return `<a:lnTo>${pt(k.p[0]!, k.p[1]!)}</a:lnTo>`;
      const c = k.p as readonly number[];
      return `<a:cubicBezTo>${pt(c[0]!, c[1]!)}${pt(c[2]!, c[3]!)}${pt(c[4]!, c[5]!)}</a:cubicBezTo>`;
    })
    .join("");
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:pathLst><a:path w="${r.w}" h="${r.h}"${s.fill.kind === "none" ? ' fill="none"' : ""}>${path}</a:path></a:pathLst></a:custGeom>`;
}

function shapeXml(s: WalkShape, name: string, o: Out): string {
  const ln = s.stroke.kind === "none" || s.weight <= 0 ? "<a:ln><a:noFill/></a:ln>" : `<a:ln w="${pxToEmu(s.weight)}" cap="rnd">${paintXml(s.stroke, o.brand)}<a:round/></a:ln>`;
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="1" name="${esc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(s.frame)}${geomXml(s)}${paintXml(s.fill, o.brand)}${ln}</p:spPr>` +
    '<p:txBody><a:bodyPr rtlCol="0" anchor="ctr"/><a:lstStyle/><a:p/></p:txBody></p:sp>'
  );
}

function pictureXml(n: Extract<WalkNode, { kind: "picture" }>, name: string, o: Out): string {
  const png = o.pictures.get(n) ?? n.png;
  if (!png) throw new Error(`the picture ${name} was not drawn`);
  const id = `rId${o.rels.length + 1}`;
  o.rels.push({ id, type: REL.image, target: { part: { name: "ppt/media/walk.png", contentType: "image/png", data: png, rels: [] } } });
  return (
    `<p:pic><p:nvPicPr><p:cNvPr id="1" name="${esc(name)}" descr="${esc(n.alt ?? n.why)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr>${xfrm(n.frame)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
  );
}

function nodeXml(n: WalkNode, id: string, o: Out): string {
  const name = shapeName(o.slide, id);
  switch (n.kind) {
    case "text":
      return textXml(n, name, o);
    case "shape":
      return shapeXml(n, name, o);
    case "picture":
      return pictureXml(n, name, o);
    case "group": {
      const kids = n.children.map((k, j) => nodeXml(k, `${id}.${LETTER[k.kind]}${j + 1}`, o)).join("");
      const r = rect(n.frame);
      return (
        `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="1" name="${esc(name)}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
        `<p:grpSpPr><a:xfrm><a:off x="${r.x}" y="${r.y}"/><a:ext cx="${r.w}" cy="${r.h}"/><a:chOff x="${r.x}" y="${r.y}"/><a:chExt cx="${r.w}" cy="${r.h}"/></a:xfrm></p:grpSpPr>${kids}</p:grpSp>`
      );
    }
  }
}

/** The frame of a node as the file places it. */
function frameOf(n: WalkNode): Box {
  return n.kind === "text" ? textFrame(n) : n.frame;
}

/** The slide's items: one per top-level node, ids `walk.<kind><n>` in drawing order. */
export function walkItems(nodes: readonly WalkNode[], slide: string, brand: BrandModel): WalkItem[] {
  return nodes.map((n, k) => {
    const id = `walk.${LETTER[n.kind]}${k + 1}`;
    const o: Out = { slide, brand, rels: [], pictures: new Map() };
    const xml = nodeXml(n, id, o).replace(/^<(p:\w+)/, `<$1 ${NS}`);
    return { id, frame: rect(frameOf(n)), part: { xml, rels: o.rels } };
  });
}
