// A new slide made from a layout by hand: the layouts a gallery offers, in an order a
// person reads (the opener first, the closing last, any layout added later after
// them), each with its name and what it is for, and the file a new slide of it gets:
// one import of the layout and its props written from the schema's placeholders, in
// the schema's order, as literals (words a person replaces, a list's first items, a
// column's heading and points). A chart layout takes the chart the person chose,
// written by Insert; a picture place starts empty. Everything comes from the layout
// schema, so a layout added to the components appears here with no other change.
// The change itself is an Insert of the layout (model/insert.ts). Pure and
// browser-safe.

import { LAYOUT_SCHEMA, type LayoutField, type LayoutSchema } from "@liebstoeckel/components/markup";
import { literalText } from "../literal-value";
import { attrString } from "../image";

/** The order a gallery shows the layouts in; one not named here comes after them. */
const ORDER = ["TitleSlide", "SectionSlide", "BulletsSlide", "TwoColumnSlide", "BigStatSlide", "ChartSlide", "ImageSlide", "QuoteSlide", "ClosingSlide"];

/** A layout as a gallery offers it. */
export interface GalleryLayout {
  /** The component (`TwoColumnSlide`). */
  layout: string;
  /** Its name (`Two columns`). */
  name: string;
  /** What it is for, in one line. */
  summary: string;
  /** It holds a chart, which the person chooses next. */
  chart: boolean;
}

/** The prop that holds a layout's chart: a slot with the figure role it needs. */
function chartProp(schema: LayoutSchema): string | null {
  for (const [k, f] of Object.entries(schema.props)) if (f.kind === "slot" && f.role === "figure" && f.required) return k;
  return null;
}

/** Whether a new slide can be made of a layout: every prop it needs has a placeholder
 *  (a picture place may start empty, a chart is chosen). */
function makeable(schema: LayoutSchema): boolean {
  return Object.values(schema.props).every((f) => !f.required || f.placeholder !== undefined || f.kind === "picture" || (f.kind === "slot" && f.role === "figure"));
}

/** The layouts a gallery offers, in its order. */
export function galleryLayouts(schema: Readonly<Record<string, LayoutSchema>> = LAYOUT_SCHEMA): GalleryLayout[] {
  const names = Object.keys(schema).filter((n) => makeable(schema[n]!));
  const rank = (n: string) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length);
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return names.map((layout) => {
    const s = schema[layout]!;
    return { layout, name: s.name, summary: s.summary, chart: chartProp(s) !== null };
  });
}

/** The heading of a new slide of a layout, as an editor selects it for typing: its
 *  part and the placeholder words it starts with. */
export function newSlideTitle(layout: string, schema: Readonly<Record<string, LayoutSchema>> = LAYOUT_SCHEMA): { part: string; text: string } | null {
  if (!Object.hasOwn(schema, layout)) return null;
  for (const f of Object.values(schema[layout]!.props)) {
    if (f.role === "title" && f.kind === "text" && f.part && typeof f.placeholder === "string") return { part: f.part, text: f.placeholder };
  }
  return null;
}

/** A file name word for a layout: `two-column` for `TwoColumnSlide`. */
export function layoutSuffix(layout: string): string {
  const base = layout.replace(/Slide$/, "") || layout;
  return base.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9-]/g, "") || "slide";
}

/** The import name a new slide of a layout starts from: `newTwoColumn`. */
export function layoutHint(layout: string): string {
  const base = (layout.replace(/Slide$/, "") || layout).replace(/[^A-Za-z0-9]/g, "");
  return `new${base.charAt(0).toUpperCase()}${base.slice(1)}` || "newSlide";
}

/** A prop's placeholder as a JSX attribute, or null when it cannot be written. */
function attrText(name: string, f: LayoutField, indent: string): string | null {
  const v = f.placeholder;
  if (typeof v === "string") return `${name}=${attrString(v)}`;
  if (Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === "object" && !Array.isArray(x))) {
    // Rows of objects, one per line.
    const rows = v.map((r) => literalText(r));
    if (rows.some((r) => r === null)) return null;
    return `${name}={[\n${rows.map((r) => `${indent}  ${r}`).join(",\n")},\n${indent}]}`;
  }
  const t = literalText(v);
  return t === null ? null : `${name}={${t}}`;
}

/** The text of a new slide of `layout`, with `__NAME__` for its component's name;
 *  `chart`: the chart element and its import (with `__CHART__` for the chart's module)
 *  for a chart layout. Null for a layout the schema does not describe, or a chart
 *  layout without its chart. */
export function layoutSlideText(layout: string, chart?: { element: string; name: string } | null, schema: Readonly<Record<string, LayoutSchema>> = LAYOUT_SCHEMA): string | null {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(layout) || !Object.hasOwn(schema, layout)) return null;
  const s = schema[layout]!;
  if (!makeable(s)) return null;
  const slot = chartProp(s);
  if (slot !== null && !chart) return null;
  if (slot !== null && slot !== "children") return null;
  const indent = "      ";
  const attrs: string[] = [];
  for (const [k, f] of Object.entries(s.props)) {
    if (f.placeholder === undefined) continue;
    const a = attrText(k, f, indent);
    if (a === null) return null;
    attrs.push(a);
  }
  const imports = [`import { ${layout} } from "@liebstoeckel/components";`];
  if (slot !== null && chart) imports.push(`import { ${chart.name} } from "__CHART__";`);
  const open = `    <${layout}${attrs.map((a) => `\n${indent}${a}`).join("")}`;
  const body = slot !== null && chart ? `${open}\n    >\n${indent}${chart.element}\n    </${layout}>` : `${open}\n    />`;
  return `${imports.join("\n")}\n\nexport default function __NAME__() {\n  return (\n${body}\n  );\n}\n`;
}
