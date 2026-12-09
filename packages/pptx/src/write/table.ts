// A table as DrawingML (ECMA-376 Part 1, 21.1.3): a grid of columns, rows of cells, merges
// as spans (`gridSpan`, `rowSpan`) with the places they cover marked (`hMerge`, `vMerge`).
// Every cell states its own fill, lines and words' type, so the table looks the same in any
// application whatever table style it would apply; no table style is named. The header and
// the bands are flagged on the table (`firstRow`, `bandRow`) for the application's own
// table tools.

import type { CharMarks } from "@liebstoeckel/components/markup";
import type { BrandModel, Color, Paragraph, TableCellModel, TableModel, TextStyle } from "../model";
import { colorXml } from "../colors";
import { pxToEmu, pxToSz } from "../emu";
import { esc } from "../xml";
import { lineSpacing, runPx, type TextContext } from "./text";

const ALGN = { start: "l", center: "ctr", end: "r" } as const;
/** A cell's words from top to bottom as `a:tcPr`'s anchor (the top is the format's default). */
const ANCHOR = { top: "", middle: ' anchor="ctr"', bottom: ' anchor="b"' } as const;

const fillXml = (c: Color | null, brand: BrandModel): string => (c ? `<a:solidFill>${colorXml(c, brand)}</a:solidFill>` : "<a:noFill/>");

function fontXml(font: TextStyle["font"], brand: BrandModel): string {
  if (font === "heading") return '<a:latin typeface="+mj-lt"/>';
  if (font === "body") return '<a:latin typeface="+mn-lt"/>';
  return `<a:latin typeface="${esc(brand.fonts.mono)}"/>`;
}

/** A run's properties, all of them stated: its size, weight, colour and face. */
function runXml(m: CharMarks, s: { size: number; bold: boolean; color: Color; font: TextStyle["font"] }, ctx: TextContext, name = "a:rPr"): string {
  const px = runPx(s.size, m) ?? s.size;
  const at = [' lang="en-US"', ` sz="${pxToSz(px)}"`, ` b="${m.bold || s.bold ? 1 : 0}"`, ` i="${m.italic ? 1 : 0}"`];
  if (m.underline) at.push(' u="sng"');
  if (m.strike) at.push(' strike="sngStrike"');
  let inner = `<a:solidFill>${colorXml(m.tone ? { tone: m.tone } : s.color, ctx.brand)}</a:solidFill>${fontXml(s.font, ctx.brand)}`;
  if (m.href && name === "a:rPr") inner += `<a:hlinkClick r:id="${ctx.link(m.href)}"/>`;
  return `<${name}${at.join("")}>${inner}</${name}>`;
}

function cellParagraphs(paras: readonly Paragraph[], cell: TableCellModel | null, t: TableModel, row: number, ctx: TextContext): string {
  const s = { size: t.style.size, bold: (t.header && row === 0) || !!t.style.bold, color: cell?.color ?? t.style.color ?? { tone: "text" as const }, font: t.style.font };
  const align = cell?.align ?? t.style.align ?? "start";
  const ln = t.style.lineHeight ? `<a:lnSpc><a:spcPts val="${lineSpacing(t.style.size, t.style.lineHeight)}"/></a:lnSpc>` : "";
  const list = paras.length ? paras : [{ level: 0 as const, runs: [] }];
  return list
    .map((p) => {
      const ppr = `<a:pPr algn="${ALGN[p.align ?? align]}">${ln}</a:pPr>`;
      let body = "";
      for (const r of p.runs) {
        const props = runXml(r.marks, s, ctx);
        r.text.split("\n").forEach((line, i) => {
          if (i > 0) body += `<a:br>${props}</a:br>`;
          if (line) body += `<a:r>${props}<a:t>${esc(line)}</a:t></a:r>`;
        });
      }
      return `<a:p>${ppr}${body}${runXml({}, s, ctx, "a:endParaRPr")}</a:p>`;
    })
    .join("");
}

/** The cell that covers a place, and where it starts. */
function coverOf(t: TableModel): Array<Array<{ r: number; c: number } | null>> {
  const out = t.rows.map((r) => r.cells.map(() => null as { r: number; c: number } | null));
  t.rows.forEach((row, r) =>
    row.cells.forEach((cell, c) => {
      if (!cell) return;
      for (let dr = 0; dr < (cell.down ?? 1); dr++) for (let dc = 0; dc < (cell.span ?? 1); dc++) if (out[r + dr] && (dr || dc) && c + dc < row.cells.length) out[r + dr]![c + dc] = { r, c };
    }),
  );
  return out;
}

/** The table's `a:graphic`, its frame `w` EMU wide. */
export function tableGraphicXml(t: TableModel, ctx: TextContext): string {
  const brand = ctx.brand;
  const w = pxToEmu(t.lines.weight);
  const line = (tag: string) => (t.lines.color ? `<${tag} w="${w}" cap="flat" cmpd="sng" algn="ctr">${fillXml(t.lines.color, brand)}<a:prstDash val="solid"/></${tag}>` : `<${tag} w="${w}"><a:noFill/></${tag}>`);
  const lines = ["a:lnL", "a:lnR", "a:lnT", "a:lnB"].map(line).join("");
  const cover = coverOf(t);
  const grid = t.cols.map((c) => `<a:gridCol w="${Math.round(c)}"/>`).join("");
  const rows = t.rows
    .map((row, r) => {
      const cells = row.cells
        .map((cell, c) => {
          const by = cover[r]![c];
          if (!cell || by) {
            // A place a spanning cell covers: its marks, an empty body, the cell's look.
            const owner = by ? t.rows[by.r]!.cells[by.c]! : null;
            const merge = by ? `${by.c !== c ? ' hMerge="1"' : ""}${by.r !== r ? ' vMerge="1"' : ""}` : "";
            return `<a:tc${merge}><a:txBody><a:bodyPr/><a:lstStyle/>${cellParagraphs([], owner, t, by?.r ?? r, ctx)}</a:txBody><a:tcPr${ANCHOR[owner?.valign ?? t.valign ?? "top"]}>${lines}${fillXml(owner?.fill ?? null, brand)}</a:tcPr></a:tc>`;
          }
          const span = (cell.span ?? 1) > 1 ? ` gridSpan="${cell.span}"` : "";
          const down = (cell.down ?? 1) > 1 ? ` rowSpan="${cell.down}"` : "";
          return `<a:tc${down}${span}><a:txBody><a:bodyPr/><a:lstStyle/>${cellParagraphs(cell.paragraphs, cell, t, r, ctx)}</a:txBody><a:tcPr${ANCHOR[cell.valign ?? t.valign ?? "top"]}>${lines}${fillXml(cell.fill, brand)}</a:tcPr></a:tc>`;
        })
        .join("");
      return `<a:tr h="${Math.round(row.h)}">${cells}</a:tr>`;
    })
    .join("");
  const flags = `${t.header ? ' firstRow="1"' : ""}${t.band ? ' bandRow="1"' : ""}`;
  return `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr${flags}/><a:tblGrid>${grid}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic>`;
}
