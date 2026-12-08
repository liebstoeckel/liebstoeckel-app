// Text as DrawingML (ECMA-376 Part 1, 21.1.2): a style stated once in a list style's level
// properties, runs carrying only their own marks. Each inline mark of the markup is a run
// property: bold `b`, italic `i`, strike `strike`, underline `u`, a link `a:hlinkClick` (an
// outside relationship), a tone a fill colour, a size or a step `sz`, a highlight
// `a:highlight`. A line break inside a paragraph is `a:br`.

import { stepPx, TEXT_SIZE_PX, type CharMarks } from "@liebstoeckel/components/markup";
import type { BrandModel, Paragraph, TextStyle } from "../model";
import { colorXml, hex6 } from "../colors";
import { pxToEmu, pxToSz } from "../emu";
import { esc } from "../xml";

/** What writing text needs from around it: the brand, and a way to add a link. */
export interface TextContext {
  brand: BrandModel;
  link(href: string): string;
}

const ALGN = { start: "l", center: "ctr", end: "r" } as const;

/** A run's size in pixels from its marks over the size around it. */
export function runPx(base: number, m: CharMarks): number | null {
  if (!m.size && !m.step) return null;
  const from = m.size ? TEXT_SIZE_PX[m.size] : base;
  return m.step ? stepPx(from, m.step) : from;
}

function fontXml(font: TextStyle["font"], brand: BrandModel): string {
  if (font === "heading") return '<a:latin typeface="+mj-lt"/>';
  if (font === "body") return '<a:latin typeface="+mn-lt"/>';
  return `<a:latin typeface="${esc(brand.fonts.mono)}"/>`;
}

/** Pair kerning from this size on, in hundredths of a point: every size, as a browser kerns. */
export const KERN_FROM = 100;

/** A style as `a:defRPr` (with the given element name); `kern` states pair kerning (the
 *  master's styles state it once for every text). */
export function charStyleXml(s: Partial<TextStyle>, brand: BrandModel, name = "a:defRPr", kern = false): string {
  const at = [kern ? ` kern="${KERN_FROM}"` : "", s.size !== undefined ? ` sz="${pxToSz(s.size)}"` : "", s.tracking && s.size ? ` spc="${trackingSpc(s.size, s.tracking)}"` : "", s.bold !== undefined ? ` b="${s.bold ? 1 : 0}"` : "", s.italic !== undefined ? ` i="${s.italic ? 1 : 0}"` : "", s.caps !== undefined ? ` cap="${s.caps ? "all" : "none"}"` : ""].join("");
  const inner = (s.color ? `<a:solidFill>${colorXml(s.color, brand)}</a:solidFill>` : "") + (s.font ? fontXml(s.font, brand) : "");
  return inner ? `<${name}${at}>${inner}</${name}>` : `<${name}${at}/>`;
}

/** A line height (a multiple of `size` pixels) as exact spacing, hundredths of a point. */
export const lineSpacing = (size: number, lineHeight: number): number => Math.round(size * lineHeight * 75);
/** Letter spacing (em of `size` pixels) in hundredths of a point. */
export const trackingSpc = (size: number, em: number): number => Math.round(size * em * 75);
/** Letter spacing back as em, to three places. */
export const trackingOf = (spc: number, size: number): number => Math.round((spc / 75 / size) * 1000) / 1000;
/** Exact spacing back as a multiple of the size, to three places. */
export const lineHeightOf = (spcPts: number, size: number): number => Math.round((spcPts / 75 / size) * 1000) / 1000;

/** Where a level's text starts, in canvas pixels: its own indent, else 1.25 times its size. */
export const levelIndent = (s: Partial<TextStyle>): number => s.indent ?? Math.round((s.size ?? 24) * 1.25);

/** A level's paragraph properties (`a:lvl1pPr`): alignment, the bullet, the type. */
export function levelXml(level: number, s: Partial<TextStyle>, brand: BrandModel, kern = false): string {
  const name = `a:lvl${level + 1}pPr`;
  const hang = levelIndent(s);
  const bullet = s.bullet === undefined ? "" : s.bullet ? '<a:buFontTx/><a:buChar char="&#8226;"/>' : "<a:buNone/>";
  const marg = s.bullet ? ` marL="${pxToEmu(hang + level * hang)}" indent="${-pxToEmu(hang)}"` : s.bullet === false ? ` marL="${level ? pxToEmu(hang) : 0}" indent="0"` : "";
  const algn = s.align ? ` algn="${ALGN[s.align]}"` : "";
  // A line height as exact spacing in hundredths of a point, from the level's own size.
  const ln = s.lineHeight && s.size ? `<a:lnSpc><a:spcPts val="${lineSpacing(s.size, s.lineHeight)}"/></a:lnSpc>` : "";
  const bef = s.spaceBefore ? `<a:spcBef><a:spcPts val="${Math.round(s.spaceBefore * 75)}"/></a:spcBef>` : "";
  return `<${name}${marg}${algn}>${ln}${bef}${bullet}${charStyleXml(s, brand, "a:defRPr", kern)}</${name}>`;
}

/** A list style of the given levels. */
export function listStyleXml(levels: ReadonlyArray<Partial<TextStyle> | undefined>, brand: BrandModel): string {
  const inner = levels.map((s, i) => (s ? levelXml(i, s, brand) : "")).join("");
  return inner ? `<a:lstStyle>${inner}</a:lstStyle>` : "<a:lstStyle/>";
}

function runProps(m: CharMarks, base: number, ctx: TextContext): string {
  const at: string[] = [' lang="en-US"'];
  if (m.bold) at.push(' b="1"');
  if (m.italic) at.push(' i="1"');
  if (m.underline) at.push(' u="sng"');
  if (m.strike) at.push(' strike="sngStrike"');
  const px = runPx(base, m);
  if (px !== null) at.push(` sz="${pxToSz(px)}"`);
  let inner = "";
  if (m.tone) inner += `<a:solidFill>${colorXml({ tone: m.tone }, ctx.brand)}</a:solidFill>`;
  if (m.highlight) inner += `<a:highlight><a:srgbClr val="${hex6(ctx.brand.tones[`${m.highlight}-soft`]) ?? "FFFF00"}"/></a:highlight>`;
  if (m.href) inner += `<a:hlinkClick r:id="${ctx.link(m.href)}"/>`;
  return inner ? `<a:rPr${at.join("")}>${inner}</a:rPr>` : `<a:rPr${at.join("")}/>`;
}

/** The paragraphs of a text body. `base` gives each level's size, to write a step or a
 *  size mark as the size it draws at. */
export function paragraphsXml(paras: readonly Paragraph[], base: (level: number) => number, ctx: TextContext): string {
  if (!paras.length) return "<a:p/>";
  return paras
    .map((p) => {
      const ppr = p.level || p.align ? `<a:pPr${p.level ? ` lvl="${p.level}"` : ""}${p.align ? ` algn="${ALGN[p.align]}"` : ""}/>` : "";
      let body = "";
      for (const r of p.runs) {
        const props = runProps(r.marks, base(p.level), ctx);
        r.text.split("\n").forEach((line, i) => {
          if (i > 0) body += `<a:br>${props}</a:br>`;
          if (line) body += `<a:r>${props}<a:t>${esc(line)}</a:t></a:r>`;
        });
      }
      return `<a:p>${ppr}${body}</a:p>`;
    })
    .join("");
}
