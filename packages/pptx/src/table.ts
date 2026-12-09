// A table's one form. A table is resolved per cell (each cell's fill, its words' colour,
// side and size), and what most cells of a kind share is said once at the table: its
// header's, body's and bands' fills, its words' colour, side and size. Both directions
// read a table into this form, a deck's table from its fields and a file's from its cells,
// so the same table reads back the same however it was written.

import type { CharMarks, PartAlign, TableVAlign } from "@liebstoeckel/components/markup";
import type { Color, Paragraph, TableCellModel, TableModel } from "./model";
import { runPx } from "./write/text";
import { sizeMarks } from "./read/size";
import { attr, parseXml } from "./xml";

const key = (c: Color | null | undefined): string => (c ? JSON.stringify(c) : "null");

/** The value most entries hold, the first of them on a tie; `fallback` for none. */
function most<T>(values: readonly T[], k: (v: T) => string, fallback: T): T {
  const count = new Map<string, { v: T; n: number; at: number }>();
  values.forEach((v, at) => {
    const id = k(v);
    const c = count.get(id);
    if (c) c.n++;
    else count.set(id, { v, n: 1, at });
  });
  let best: { v: T; n: number; at: number } | null = null;
  for (const c of count.values()) if (!best || c.n > best.n || (c.n === best.n && c.at < best.at)) best = c;
  return best ? best.v : fallback;
}

/** The cells of a table, with their rows, in reading order. */
export function tableCells(t: TableModel): Array<{ cell: TableCellModel; row: number; col: number }> {
  const out: Array<{ cell: TableCellModel; row: number; col: number }> = [];
  t.rows.forEach((r, row) => r.cells.forEach((cell, col) => cell && out.push({ cell, row, col })));
  return out;
}

/** Whether a body row (counted from the first row under the header) is a banded one. */
export const bandedRow = (t: Pick<TableModel, "header" | "band">, row: number): boolean => t.band && (row - (t.header ? 1 : 0)) % 2 === 0 && !(t.header && row === 0);

/** Which fill a row takes from the table: the header's, a band's or the body's. */
export const rowKind = (t: Pick<TableModel, "header" | "band">, row: number): "head" | "band" | "body" => (t.header && row === 0 ? "head" : bandedRow(t, row) ? "band" : "body");

const words = (p: Paragraph[]) => p.flatMap((x) => x.runs).filter((r) => r.text.trim());

/** The table in its one form (see the top of the file). Pure: returns a new table. */
export function normalizeTable(input: TableModel): TableModel {
  const t: TableModel = structuredClone(input);
  const cells = tableCells(t);
  const base = t.style.size;

  // The size most cells' words share is the table's; the runs keep their own as marks over it.
  const pxOf = (m: CharMarks) => runPx(base, m) ?? base;
  const cellPx = cells.map(({ cell }) => {
    const ws = words(cell.paragraphs);
    const all = ws.map((r) => pxOf(r.marks));
    return all.length && all.every((v) => v === all[0]) ? all[0]! : null;
  });
  const size = most(cellPx.filter((v): v is number => v !== null), String, base);
  for (const { cell } of cells) {
    for (const p of cell.paragraphs) {
      for (const r of p.runs) {
        const px = pxOf(r.marks);
        const { size: _s, step: _st, ...rest } = r.marks;
        r.marks = { ...rest, ...sizeMarks(px, size) };
      }
    }
  }
  t.style = { ...t.style, size };

  // A cell's side: the one all its paragraphs state, else its own, else the table's.
  const tableAlign: PartAlign = t.style.align ?? "start";
  const sides = cells.map(({ cell }) => {
    const stated = cell.paragraphs.map((p) => p.align);
    if (cell.paragraphs.length && stated.every((a) => a !== undefined && a === stated[0])) {
      for (const p of cell.paragraphs) delete p.align;
      return stated[0]!;
    }
    return cell.align ?? tableAlign;
  });
  const align = most(sides, String, tableAlign);
  cells.forEach(({ cell }, i) => {
    if (sides[i] !== align) cell.align = sides[i];
    else delete cell.align;
  });
  if (align === "start") delete t.style.align;
  else t.style.align = align;

  // Where a cell's words sit from top to bottom: its own, else the table's.
  const tableV: TableVAlign = t.valign ?? "top";
  const vs = cells.map(({ cell }) => cell.valign ?? tableV);
  const valign = most(vs, String, tableV);
  cells.forEach(({ cell }, i) => {
    if (vs[i] !== valign) cell.valign = vs[i];
    else delete cell.valign;
  });
  if (valign === "top") delete t.valign;
  else t.valign = valign;

  // A cell's colour: the one all its words are marked with, else its own, else the table's.
  const tableColor = t.style.color ?? { tone: "text" };
  const colors = cells.map(({ cell }) => {
    const ws = words(cell.paragraphs);
    const tones = ws.map((r) => r.marks.tone);
    if (ws.length && tones.every((x) => x !== undefined && x === tones[0])) return { tone: tones[0]! } as Color;
    return cell.color ?? tableColor;
  });
  const color = most(colors, key, tableColor);
  cells.forEach(({ cell, row }, i) => {
    const own = colors[i]!;
    if (key(own) !== key(color)) cell.color = own;
    else delete cell.color;
    // A run's tone that is the cell's colour says nothing; neither does bold in the header.
    for (const p of cell.paragraphs) {
      for (const r of p.runs) {
        if (r.marks.tone !== undefined && "tone" in own && r.marks.tone === own.tone) delete r.marks.tone;
        if (t.header && row === 0 && r.marks.bold) delete r.marks.bold;
      }
    }
  });
  t.style = { ...t.style, color };

  // The fills most cells of the header, the bands and the body take.
  const fillOf = (k: "head" | "band" | "body") => {
    const of = cells.filter(({ row }) => rowKind(t, row) === k).map(({ cell }) => cell.fill);
    return of.length ? most(of, key, null) : null;
  };
  t.fills = { head: t.header ? fillOf("head") : null, body: fillOf("body"), band: t.band ? fillOf("band") : null };
  // Neighbouring runs of the same marks joined, and every cell's fields in one order.
  for (const r of t.rows) {
    r.cells = r.cells.map((cell) => {
      if (!cell) return null;
      const paragraphs = cell.paragraphs.map((p) => {
        const runs: Paragraph["runs"] = [];
        for (const run of p.runs) {
          const last = runs[runs.length - 1];
          if (last && JSON.stringify(Object.entries(last.marks).sort()) === JSON.stringify(Object.entries(run.marks).sort())) last.text += run.text;
          else if (run.text) runs.push(run);
        }
        return { level: p.level, runs, ...(p.align ? { align: p.align } : {}) };
      });
      return { paragraphs, ...(cell.span && cell.span > 1 ? { span: cell.span } : {}), ...(cell.down && cell.down > 1 ? { down: cell.down } : {}), fill: cell.fill, ...(cell.color ? { color: cell.color } : {}), ...(cell.align ? { align: cell.align } : {}), ...(cell.valign ? { valign: cell.valign } : {}) };
    });
  }
  t.style = orderedStyle(t.style);
  return t;
}

/** The fill a cell takes from its table (the one its own differs from, or not). */
export const tableFill = (t: TableModel, row: number): Color | null => t.fills[rowKind(t, row)];

/** A table's type in one order of keys, whichever side built it: a kept element is
 *  matched by the digest of its model's text. */
export function orderedStyle(st: TableModel["style"]): TableModel["style"] {
  const order = ["size", "font", "bold", "italic", "color", "lineHeight", "align"];
  const style = st as unknown as Record<string, unknown>;
  const keys = [...order.filter((k) => style[k] !== undefined), ...Object.keys(style).filter((k) => !order.includes(k) && style[k] !== undefined).sort()];
  return Object.fromEntries(keys.map((k) => [k, style[k]])) as unknown as TableModel["style"];
}

// ---- a file's own table styles ----

/** How many of a file's table styles a deck keeps, and how long each may be. */
export const TABLE_STYLES_MAX = { count: 100, bytes: 256 * 1024 } as const;

/** A table style of a file's own (an `a:tblStyle` element standing on its own, as the
 *  reader keeps it), or null when it is not one: it goes into a written file's
 *  `tableStyles.xml`, so a table kept or carried as it came keeps its look. */
export function tableStyleXml(v: unknown): string | null {
  if (typeof v !== "string" || v.length > TABLE_STYLES_MAX.bytes || !/^<a:tblStyle[\s>]/.test(v)) return null;
  try {
    const el = parseXml(v);
    return el.name === "a:tblStyle" && /^\{[0-9A-Fa-f-]{36}\}$/.test(attr(el, "styleId") ?? "") ? v : null;
  } catch {
    return null;
  }
}

/** The ids of the table styles that tables in some XML name. */
export function tableStyleIds(xml: string): string[] {
  return [...xml.matchAll(/<(?:\w+:)?tableStyleId>\s*(\{[0-9A-Fa-f-]{36}\})\s*</g)].map((m) => m[1]!);
}
