// The theme part, written from ECMA-376 Part 1, 20.1.6 (DrawingML themes): the brand's
// colour scheme and font scheme, and the smallest format scheme the schema asks for (three
// plain fills, lines, effects and background fills, all in the placeholder colour). No
// template's theme is copied: every element here is the standard's, with the brand's values.

import type { BrandModel } from "../model";
import { hex6, schemeOf } from "../colors";
import { esc, XML_HEAD } from "../xml";

const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const three = (x: string) => x + x + x;

function fontScheme(name: string, heading: string, body: string): string {
  const face = (f: string) => `<a:latin typeface="${esc(f)}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  return `<a:fontScheme name="${esc(name)}"><a:majorFont>${face(heading)}</a:majorFont><a:minorFont>${face(body)}</a:minorFont></a:fontScheme>`;
}

function fmtScheme(name: string): string {
  return (
    `<a:fmtScheme name="${esc(name)}">` +
    `<a:fillStyleLst>${three(solid)}</a:fillStyleLst>` +
    `<a:lnStyleLst>${[12700, 19050, 25400].map((w) => `<a:ln w="${w}">${solid}</a:ln>`).join("")}</a:lnStyleLst>` +
    `<a:effectStyleLst>${three("<a:effectStyle><a:effectLst/></a:effectStyle>")}</a:effectStyleLst>` +
    `<a:bgFillStyleLst>${three(solid)}</a:bgFillStyleLst>` +
    "</a:fmtScheme>"
  );
}

/** The deck's theme: the brand's colours and fonts. */
export function themeXml(brand: BrandModel): string {
  const s = schemeOf(brand);
  const c = (slot: string, v: string) => `<a:${slot}><a:srgbClr val="${hex6(v) ?? "000000"}"/></a:${slot}>`;
  const slots = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"] as const;
  return (
    `${XML_HEAD}<a:theme ${A} name="${esc(brand.name)}"><a:themeElements>` +
    `<a:clrScheme name="${esc(brand.name)}">${slots.map((k) => c(k, s[k])).join("")}</a:clrScheme>` +
    fontScheme(brand.name, brand.fonts.heading, brand.fonts.body) +
    fmtScheme(brand.name) +
    "</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>"
  );
}

/** The notes pages' theme: black on white in the brand's fonts, so notes print plainly. */
export function notesThemeXml(brand: BrandModel): string {
  const slots: Array<[string, string]> = [
    ["dk1", "000000"],
    ["lt1", "FFFFFF"],
    ["dk2", "444444"],
    ["lt2", "EEEEEE"],
    ["accent1", hex6(brand.tones.primary) ?? "444444"],
    ["accent2", hex6(brand.tones.accent) ?? "444444"],
    ["accent3", hex6(brand.tones.accent2) ?? "444444"],
    ["accent4", "666666"],
    ["accent5", "888888"],
    ["accent6", "AAAAAA"],
    ["hlink", "1F5FBF"],
    ["folHlink", "7F3F9F"],
  ];
  return (
    `${XML_HEAD}<a:theme ${A} name="${esc(brand.name)} notes"><a:themeElements>` +
    `<a:clrScheme name="notes">${slots.map(([k, v]) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join("")}</a:clrScheme>` +
    fontScheme("notes", brand.fonts.heading, brand.fonts.body) +
    fmtScheme("notes") +
    "</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>"
  );
}
