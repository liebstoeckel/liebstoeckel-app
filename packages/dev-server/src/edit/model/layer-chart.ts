// A chart on the free layer: one of the deck's registry charts placed by numbers, as an
// item `{ id, kind: "chart", chart: BarChart, x, y, w, h, data: [...] }`. `chart` is the
// binding of a named import of the chart's registry file (`import { BarChart } from
// "../charts/BarChart"`), the second place the layer reads an identifier after a
// picture's `src`; whatever brings a chart from outside (a menu, a paste, a duplicate)
// names it by its registry item (`bar-chart`), and the import is written for it. `data`
// is checked against the item's own row schema from the registry's catalog. The registry
// files and dependencies a chart needs are the caller's to add (from the server's plan),
// in the same change set. Pure and browser-safe.

import catalogJson from "@liebstoeckel/registry/catalog.json";
import { deref, namedImports, resolveSpec, specFor, stripExt, type CatalogEntry, type ComponentEdit, type PropSchema } from "../components";
import type { Splice } from "../splice";

const CATALOG = catalogJson as unknown as CatalogEntry[];

/** The registry charts a person may place freely by hand: the ones the cloud assistant
 *  adds and the chart slide offers. */
export const FREE_CHARTS = ["bar-chart", "horizontal-bar-chart", "line-chart", "area-chart", "donut-chart"] as const;

/** A free chart's own size, in canvas pixels. */
export const CHART_SIZE = { w: 560, h: 400 } as const;

export const CHART_WORDS = {
  unknown: "This chart cannot be placed on the slide by hand. Ask the assistant.",
  data: "That data does not fit this chart.",
  import: "This slide already uses the chart's name for something else. Ask the assistant.",
  /** Delete on a layout's own chart (a chart slide's): what to do instead. */
  layout: "A chart slide keeps its chart. To show the slide without it, use Change layout in the slide's menu; to take the whole slide out, delete it in the slide list.",
} as const;

/** The catalog entry of a chart a person may place freely, by its registry item name. */
export function freeChart(name: unknown, catalog: readonly CatalogEntry[] = CATALOG): CatalogEntry | null {
  if (typeof name !== "string" || !(FREE_CHARTS as readonly string[]).includes(name)) return null;
  const c = catalog.find((e) => e.name === name);
  return c && c.propsSchema && c.dataProp && c.targets[0] && exportOf(c) ? c : null;
}

const exportOf = (c: CatalogEntry): string => (c.exports ?? "").split(",")[0]!.trim();

/** The registry chart an identifier of a slide names: the binding of a named import of
 *  a free chart's file under its export; null for anything else. */
export function chartOfBinding(file: string, src: string, ident: string): CatalogEntry | null {
  const b = namedImports(src).find((x) => x.local === ident);
  if (!b) return null;
  const path = resolveSpec(file, b.spec);
  if (path === null) return null;
  for (const name of FREE_CHARTS) {
    const c = freeChart(name);
    if (c && stripExt(c.targets[0]!) === stripExt(path) && exportOf(c) === b.imported) return c;
  }
  return null;
}

/** The name a slide file shows a chart under, and the import to write when it has none. */
export function chartBinding(file: string, src: string, c: CatalogEntry): { name: string; splice: Splice | null } | null {
  const target = c.targets[0]!;
  const exported = exportOf(c);
  const has = namedImports(src).find((b) => b.imported === exported && resolveSpec(file, b.spec) !== null && stripExt(resolveSpec(file, b.spec)!) === stripExt(target));
  if (has) return { name: has.local, splice: null };
  // The export's own name, unless the file uses it for something else.
  const code = src.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
  if (new RegExp(`(?<![\\w$.])${exported}(?![\\w$])`).test(code)) return null;
  return { name: exported, splice: namedImportAtTop(src, exported, specFor(file, target)) };
}

/** The splice that imports a chart's export under its own name at the top of a file
 *  (the caller has checked the name is free). */
export function chartImport(file: string, src: string, c: CatalogEntry): Splice {
  return namedImportAtTop(src, exportOf(c), specFor(file, c.targets[0]!));
}

/** A named import at the top of a file, after the imports it has. */
function namedImportAtTop(src: string, name: string, spec: string): Splice {
  const re = /^[ \t]*import\s[^;]*?(?:from\s*)?["'][^"'\n]+["'][ \t]*;?[ \t]*(?:\r?\n|$)/gm;
  let at = 0;
  for (const m of src.matchAll(re)) {
    const before = src.slice(at, m.index);
    if (before.trim() && !/^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*$/.test(before)) break;
    at = m.index! + m[0].length;
  }
  const semi = /import[^\n]*;\s*$/m.test(src) || !/^\s*import\s/m.test(src);
  const line = `import { ${name} } from ${JSON.stringify(spec)}${semi ? ";" : ""}\n`;
  const needsBreak = at > 0 && src[at - 1] !== "\n";
  const blank = at === 0 && src.length > 0 && !/^\s*import\s/.test(src) ? "\n" : "";
  return { from: at, to: at, expect: "", insert: (needsBreak ? "\n" : "") + line + blank };
}

/** The schema of one row of a chart's data. */
function rowSchema(c: CatalogEntry): PropSchema | null {
  const root = c.propsSchema;
  const dp = c.dataProp;
  if (!root || !dp || !root.properties[dp]) return null;
  const s = deref(root.properties[dp]!, root);
  return s.items ? deref(s.items, root) : null;
}

const MAX_ROWS = 100;
const MAX_CELL = 200;
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;

/** A value as a row's field takes it, from its schema; undefined when it does not fit. */
function cleanField(s: PropSchema, v: unknown, root: CatalogEntry["propsSchema"], depth: number): unknown {
  const t = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  if (typeof v === "string" && (t.includes("string") || (s.enum && s.enum.includes(v)))) {
    if (s.enum && !s.enum.includes(v)) return undefined;
    return v.length <= MAX_CELL && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v) ? v : undefined;
  }
  if (typeof v === "number" && t.includes("number")) return Number.isFinite(v) && Math.abs(v) < 1e15 ? v : undefined;
  if (typeof v === "boolean" && t.includes("boolean")) return v;
  if (Array.isArray(v) && t.includes("array") && s.items && depth < 2) {
    if (v.length > MAX_ROWS) return undefined;
    const inner = deref(s.items, root!);
    const out = v.map((x) => cleanRow(inner, x, root, depth + 1));
    return out.every((x) => x !== undefined) ? out : undefined;
  }
  return undefined;
}

/** A row as a chart's row schema takes it: its own fields (and extra series where the
 *  schema allows them), every required one there; undefined when it does not fit. */
function cleanRow(s: PropSchema, v: unknown, root: CatalogEntry["propsSchema"], depth: number): Record<string, unknown> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const props = s.properties ?? {};
  const extra = s.additionalProperties && typeof s.additionalProperties === "object" ? s.additionalProperties : null;
  for (const [k, x] of Object.entries(o)) {
    if (!SAFE_KEY.test(k)) return undefined;
    const f = Object.hasOwn(props, k) ? deref(props[k]!, root!) : extra;
    if (!f) return undefined;
    const c = cleanField(f, x, root, depth);
    if (c === undefined) return undefined;
    out[k] = c;
  }
  for (const r of s.required ?? []) if (!Object.hasOwn(out, r)) return undefined;
  return Object.keys(out).length > 12 ? undefined : out;
}

/** A chart's rows checked against its registry item's row schema: the rows as written,
 *  or null when one does not fit (or there are none, or too many). */
export function cleanChartRows(c: CatalogEntry, v: unknown): Array<Record<string, unknown>> | null {
  const s = rowSchema(c);
  if (!s || !Array.isArray(v) || v.length === 0 || v.length > MAX_ROWS) return null;
  const out = v.map((r) => cleanRow(s, r, c.propsSchema, 0));
  return out.every((r): r is Record<string, unknown> => r !== undefined) ? out : null;
}

/** The rows a new chart starts with: its schema's own sample. */
export function chartDefaults(c: CatalogEntry): Array<Record<string, unknown>> {
  const dp = c.dataProp!;
  const d = c.propsSchema?.properties[dp]?.default;
  return cleanChartRows(c, d) ?? [];
}

/** A change from the chart inspector's table applied to a free chart's rows: the rows
 *  afterwards, or why not. Cells, rows added (a copy of the last one), deleted and
 *  moved; a chart needs one row at least. */
export function chartRowsEdit(c: CatalogEntry, rows: readonly unknown[], e: ComponentEdit): { rows: unknown[] } | { why: string } {
  const next = rows.map((r) => (r && typeof r === "object" && !Array.isArray(r) ? { ...(r as Record<string, unknown>) } : r));
  const at = (i: number) => Number.isInteger(i) && i >= 0 && i < next.length;
  if (e.kind === "cell") {
    if (!at(e.row) || !SAFE_KEY.test(e.key)) return { why: CHART_WORDS.data };
    const row = next[e.row] as Record<string, unknown>;
    row[e.key] = e.value;
  } else if (e.kind === "add-row") {
    if (next.length >= MAX_ROWS || next.length === 0) return { why: CHART_WORDS.data };
    next.push(structuredClone(next[next.length - 1]));
  } else if (e.kind === "delete-row") {
    if (!at(e.row)) return { why: CHART_WORDS.data };
    if (next.length <= 1) return { why: "A chart needs at least one row." };
    next.splice(e.row, 1);
  } else if (e.kind === "move-row") {
    if (!at(e.row) || !at(e.to)) return { why: CHART_WORDS.data };
    const [r] = next.splice(e.row, 1);
    next.splice(e.to, 0, r);
  } else return { why: CHART_WORDS.data };
  return cleanChartRows(c, next) ? { rows: next } : { why: CHART_WORDS.data };
}
