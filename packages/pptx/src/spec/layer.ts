// The free layer's writer: a slide's layer items as the literal list a layout's `layer`
// prop (or an MDX slide's `<Layer items={...} />`) holds, one item per line, in the form
// the hand editor reads back. The same rule as the slide renderer: every value is a JSON
// literal, never interpolated code, so nothing an item holds can inject source. The two
// names an item may hold (a picture's file, a chart's component) are the bindings of the
// slide's own imports, checked as identifiers before they are written.

import { LAYER_ITEM_FIELDS } from "@liebstoeckel/components/markup";

interface ItemBase {
  /** A short name unique on the slide: letters, digits and hyphens. */
  id: string;
  x: number;
  y: number;
  w: number;
  h?: number;
  behind?: boolean;
  /** Degrees clockwise about its middle (not a line's or an arrow's). */
  rotate?: number;
  /** The step of the slide it shows on, a whole number from 1 to 20. */
  reveal?: number;
}

/** One item of a slide's free layer, values only. `src` and `chart` name the binding of
 *  an import the slide writes for them (`import logo from "../assets/logo.png"`). */
export type LayerItemSpec =
  | (ItemBase & { kind: "text"; text: string; look?: string; tone?: string; step?: number; align?: string; bold?: boolean; italic?: boolean })
  | (ItemBase & { kind: "image"; src: { binding: string }; alt: string; fit?: string; focus?: string; zoom?: number })
  | (ItemBase & { kind: "shape"; shape: string; fill?: string; stroke?: string; weight?: string; radius?: string; text?: string; tone?: string; step?: number; align?: string })
  | (ItemBase & { kind: "chart"; chart: { binding: string }; data: Array<Record<string, unknown>> })
  | (ItemBase & { kind: "table"; rows: Array<Array<string | { text: string; span?: number; down?: number; fill?: string; tone?: string; align?: string; valign?: string } | null>>; cols?: number[]; heights?: number[]; header?: boolean; head?: string; fill?: string; band?: string; stroke?: string; weight?: string; tone?: string; step?: number; align?: string; valign?: string });

const ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const BINDING = /^[A-Za-z_$][\w$]{0,63}$/;
const RESERVED = new Set(["undefined", "null", "true", "false", "NaN", "Infinity", "eval", "arguments", "this", "new", "function", "class", "import", "export", "await", "yield"]);

/** The fields each kind writes, in the order they are written. */
const ORDER: Readonly<Record<LayerItemSpec["kind"], readonly string[]>> = {
  text: ["text", ...Object.keys(LAYER_ITEM_FIELDS.text).filter((k) => k !== "text")],
  image: ["src", "alt", "fit", "focus", "zoom"],
  shape: Object.keys(LAYER_ITEM_FIELDS.shape),
  chart: ["chart", "data"],
  table: Object.keys(LAYER_ITEM_FIELDS.table),
};
const COMMON = ["id", "kind", "x", "y", "w", "h", "rotate", "behind", "reveal"] as const;

/** Thrown for an item the writer will not write: the reason in words. */
export class LayerWriteError extends Error {}

function binding(v: unknown, what: string): string {
  const b = (v as { binding?: unknown } | undefined)?.binding;
  if (typeof b !== "string" || !BINDING.test(b) || RESERVED.has(b)) throw new LayerWriteError(`${what} names no import binding the slide can hold`);
  return b;
}

/** JSON with the line and paragraph separators (U+2028, U+2029) written as escapes: valid
 *  JavaScript either way, but visible in the source. */
export const visibleSeparators = (json: string): string => json.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

function literal(v: unknown, what: string): string {
  if (typeof v === "number" && !Number.isFinite(v)) throw new LayerWriteError(`${what} is not a finite number`);
  const s = JSON.stringify(v);
  if (s === undefined) throw new LayerWriteError(`${what} is not plain data`);
  return visibleSeparators(s);
}

/** One item as the line the layer list writes for it. */
export function layerItemLine(item: LayerItemSpec): string {
  if (!ID.test(item.id)) throw new LayerWriteError(`the item id ${JSON.stringify(item.id)} is not a short name`);
  const out: string[] = [];
  const rec = item as unknown as Record<string, unknown>;
  for (const k of COMMON) if (rec[k] !== undefined) out.push(`${k}: ${literal(rec[k], `${item.id}.${k}`)}`);
  for (const k of ORDER[item.kind]) {
    const v = rec[k];
    if (v === undefined) continue;
    if (k === "src" || k === "chart") out.push(`${k}: ${binding(v, `${item.id}.${k}`)}`);
    else out.push(`${k}: ${literal(v, `${item.id}.${k}`)}`);
  }
  return `{ ${out.join(", ")} }`;
}

/** The whole list, one item per line, indented to sit in a prop at `indent`. */
export function layerLiteral(items: readonly LayerItemSpec[], indent = "      "): string {
  const seen = new Set<string>();
  for (const i of items) {
    if (seen.has(i.id)) throw new LayerWriteError(`two items are named ${JSON.stringify(i.id)}`);
    seen.add(i.id);
  }
  if (items.length === 0) return "[]";
  return `[\n${items.map((i) => `${indent}  ${layerItemLine(i)},`).join("\n")}\n${indent}]`;
}
